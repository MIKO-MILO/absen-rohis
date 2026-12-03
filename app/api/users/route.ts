import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabaseServer"
import {
  requireAdminSession,
  requireAdminOrPanitiaSession,
} from "@/lib/auth-server"
import type { Database } from "@/lib/supabase-types"
import { withRequestMetrics } from "@/lib/request-metrics"
import { safePagination, COST_SAFETY } from "@/lib/cost-safety"
import { checkRateLimitPreset, rateLimitErrorResponse } from "@/lib/rate-limit"
import { createAuditLog } from "@/lib/audit-log"
import { hashPassword, isHashedPassword } from "@/lib/password"
import { handleRouteError } from "@/lib/api-errors"

type UserRow = Database["public"]["Tables"]["users"]["Row"]

const PUBLIC_USER_COLUMNS = `
  id, nis, nama, kelas, jenis_kelamin, email, created_at, updated_at`

const HARD_LIST_LIMIT = 2000

export const GET = withRequestMetrics(async function GET(req: NextRequest) {
  try {
    const rl = await checkRateLimitPreset({ req, scope: "auth" })
    if (!rl.allowed) return rateLimitErrorResponse(rl.resetAt)

    await requireAdminOrPanitiaSession()
    const { searchParams } = new URL(req.url)

    const wantsPagination =
      searchParams.has("page") ||
      searchParams.has("limit") ||
      searchParams.has("perPage") ||
      searchParams.has("pageSize")

    const search = searchParams.get("search")?.toString().trim() ?? ""
    const kelas = searchParams.get("kelas")?.toString() ?? ""
    const jk = searchParams.get("jk")?.toString() ?? ""

    const supabase = await createClient()

    let countQuery = supabase
      .from("users")
      .select("id", { count: "exact", head: true })
    let listQuery = supabase.from("users").select(PUBLIC_USER_COLUMNS)

    if (search) {
      const pattern = `%${search}%`
      const clause = `nama.ilike.${pattern},nis.ilike.${pattern},kelas.ilike.${pattern}`
      countQuery = countQuery.or(clause)
      listQuery = listQuery.or(clause)
    }
    if (kelas) {
      countQuery = countQuery.eq("kelas", kelas)
      listQuery = listQuery.eq("kelas", kelas)
    }
    if (jk) {
      countQuery = countQuery.eq("jenis_kelamin", jk)
      listQuery = listQuery.eq("jenis_kelamin", jk)
    }

    listQuery = listQuery.order("nama", { ascending: true })

    if (wantsPagination) {
      const { page, pageSize, offset } = safePagination(searchParams)
      listQuery = listQuery.range(offset, offset + pageSize - 1)
      const { count, error: countErr } = await countQuery
      if (countErr) throw countErr
      const { data, error: listErr } = await listQuery
      if (listErr) throw listErr
      return NextResponse.json({
        data: (data ?? []) as unknown as UserRow[],
        total: count ?? 0,
        page,
        pageSize,
        maxPageSize: COST_SAFETY.pagination.maxPageSize,
      })
    }

    listQuery = listQuery.limit(HARD_LIST_LIMIT)
    const { data, error } = await listQuery
    if (error) throw error
    return NextResponse.json((data ?? []) as unknown as UserRow[])
  } catch (error) {
    return handleRouteError("[api/users GET]", error)
  }
})

export const POST = withRequestMetrics(async function POST(req: NextRequest) {
  try {
    const rl = await checkRateLimitPreset({ req, scope: "sensitive" })
    if (!rl.allowed) return rateLimitErrorResponse(rl.resetAt)

    const actor = await requireAdminSession()
    const body = await req.json()

    let users: Array<Partial<Database["public"]["Tables"]["users"]["Insert"]>> =
      []

    if (Array.isArray(body.users)) {
      users = body.users as Array<
        Partial<Database["public"]["Tables"]["users"]["Insert"]>
      >
      if (users.length > 200) {
        return NextResponse.json(
          { error: "Maksimal 200 data per request bulk insert" },
          { status: 413 }
        )
      }
    } else {
      users = [body as Partial<Database["public"]["Tables"]["users"]["Insert"]>]
    }

    const hashedUsers = await Promise.all(
      users.map(async (u) => {
        if (typeof u.password === "string" && u.password.length > 0 && !isHashedPassword(u.password)) {
          return { ...u, password: await hashPassword(u.password) }
        }
        return u
      })
    )

    const supabase = await createClient()
    const { data, error } = await supabase
      .from("users")
      .insert(hashedUsers)
      .select(PUBLIC_USER_COLUMNS)

    if (error) {
      console.error("[api/users POST] Insert error:", error)
      return NextResponse.json(
        { error: "Gagal menambahkan data siswa" },
        { status: 500 }
      )
    }

    for (const item of data ?? []) {
      const typedItem = item as {
        id: number
        nama: string
        kelas: string | null
      }
      await createAuditLog({
        actor,
        action: "create_siswa",
        targetType: "siswa",
        targetId: typedItem.id,
        description: `${actor.nama} created siswa ${typedItem.nama}${typedItem.kelas ? ` (${typedItem.kelas})` : ""}`,
      })
    }

    return NextResponse.json(data)
  } catch (error) {
    return handleRouteError("[api/users POST]", error)
  }
})
