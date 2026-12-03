import { NextResponse } from "next/server"
import { hashPassword, isHashedPassword } from "@/lib/password"
import { createClient } from "@/lib/supabaseServer"
import { requireAdminSession } from "@/lib/auth-server"
import type { Database } from "@/lib/supabase-types"
import { createAuditLog } from "@/lib/audit-log"
import { withRequestMetrics } from "@/lib/request-metrics"
import { handleRouteError } from "@/lib/api-errors"

const PUBLIC_ADMIN_COLUMNS = `id, username, nama, role, created_at`

export const GET = withRequestMetrics(async function GET() {
  try {
    await requireAdminSession()
    const supabase = await createClient()
    const { data, error } = await supabase.from("admin").select(PUBLIC_ADMIN_COLUMNS)

    if (error) {
      console.error("SUPABASE ERROR:", error)
      return NextResponse.json(
        { error: "Internal Server Error" },
        { status: 500 }
      )
    }

    return NextResponse.json((data ?? []) as unknown[])
  } catch (error) {
    return handleRouteError("[api/admin GET]", error)
  }
})

export const POST = withRequestMetrics(async function POST(req: Request) {
  try {
    const actor = await requireAdminSession()
    const body = await req.json()
    const { username, password, nama, role } = body as Partial<
      Database["public"]["Tables"]["admin"]["Insert"]
    >

    if (!username || !password || !nama || !role) {
      return NextResponse.json(
        { error: "Username, password, nama, and role are required" },
        { status: 400 }
      )
    }

    const hashedPassword = isHashedPassword(password)
      ? password
      : await hashPassword(password)

    const supabase = await createClient()
    const { data, error } = await supabase
      .from("admin")
      .insert({ username, password: hashedPassword, nama, role })
      .select(PUBLIC_ADMIN_COLUMNS)
      .single()

    if (error) {
      console.error("[api/admin POST] Insert error:", error)
      return NextResponse.json(
        { error: "Gagal menambahkan admin" },
        { status: 500 }
      )
    }

    await createAuditLog({
      actor,
      action: "create_admin",
      targetType: "admin",
      targetId: (data as unknown as { id: number }).id,
      description: `${actor.nama} created admin ${nama} (${role})`,
    })

    return NextResponse.json(data)
  } catch (error) {
    return handleRouteError("[api/admin POST]", error)
  }
})
