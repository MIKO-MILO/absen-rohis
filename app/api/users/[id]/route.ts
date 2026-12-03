import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabaseServer"
import {
  requireAdminSession,
  requireAdminOrPanitiaSession,
} from "@/lib/auth-server"
import type { Database } from "@/lib/supabase-types"
import { withRequestMetrics } from "@/lib/request-metrics"
import { createAuditLog } from "@/lib/audit-log"
import { hashPassword, isHashedPassword } from "@/lib/password"
import { handleRouteError, handleAuthError, jsonError } from "@/lib/api-errors"

const PUBLIC_USER_COLUMNS = `id, nis, nama, kelas, jenis_kelamin, email, created_at, updated_at`

export const GET = withRequestMetrics(async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdminOrPanitiaSession()
    const { id } = await params
    const targetId = Number(id)
    if (!Number.isInteger(targetId)) {
      return NextResponse.json({ error: "ID tidak valid" }, { status: 400 })
    }
    const supabase = await createClient()

    const { data, error } = await supabase
      .from("users")
      .select(PUBLIC_USER_COLUMNS)
      .eq("id", targetId)
      .maybeSingle()

    if (error) {
      console.error("[api/users/:id GET] DB error:", error)
      return NextResponse.json(
        { error: "Gagal mengambil data user" },
        { status: 500 }
      )
    }

    if (!data) {
      return NextResponse.json(
        { error: "User tidak ditemukan" },
        { status: 404 }
      )
    }

    return NextResponse.json(data)
  } catch (error) {
    return handleRouteError("[api/users/:id GET]", error)
  }
})

export const PUT = withRequestMetrics(async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await requireAdminSession()
    const { id } = await params
    const targetId = Number(id)
    if (!Number.isInteger(targetId)) {
      return NextResponse.json({ error: "ID tidak valid" }, { status: 400 })
    }
    const body = await req.json()
    const { nama, kelas, jenis_kelamin, nis, email, password } =
      body as Partial<Database["public"]["Tables"]["users"]["Update"]>
    const supabase = await createClient()

    const updatePayload: Partial<Database["public"]["Tables"]["users"]["Update"]> = {
      nama,
      kelas,
      jenis_kelamin,
      nis,
      email,
    }
    if (typeof password === "string" && password.length > 0) {
      updatePayload.password = isHashedPassword(password)
        ? password
        : await hashPassword(password)
    }

    const { data, error } = await supabase
      .from("users")
      .update(updatePayload)
      .eq("id", targetId)
      .select(PUBLIC_USER_COLUMNS)
      .single()

    if (error) {
      console.error("[api/users/:id PUT] DB error:", error)
      return NextResponse.json(
        { error: "Gagal memperbarui data user" },
        { status: 500 }
      )
    }

    if (!data) {
      return NextResponse.json(
        { error: "User tidak ditemukan" },
        { status: 404 }
      )
    }

    await createAuditLog({
      actor,
      action: "update_siswa",
      targetType: "siswa",
      targetId,
      description: `${actor.nama} updated siswa ${nama ?? data.nama ?? ""}${kelas ?? data.kelas ? ` (${kelas ?? data.kelas ?? ""})` : ""}`,
    })

    return NextResponse.json(data)
  } catch (error) {
    const authErr = handleAuthError(error)
    if (authErr) return authErr
    console.error("[api/users/:id PUT]", error)
    return jsonError(400, "Invalid request")
  }
})

export const DELETE = withRequestMetrics(async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await requireAdminSession()
    const { id } = await params
    const targetId = Number(id)
    if (!Number.isInteger(targetId)) {
      return NextResponse.json({ error: "ID tidak valid" }, { status: 400 })
    }
    const supabase = await createClient()

    const { data: existingData } = await supabase
      .from("users")
      .select("nama, kelas")
      .eq("id", targetId)
      .maybeSingle()

    const { error } = await supabase.from("users").delete().eq("id", targetId)

    if (error) {
      console.error("[api/users/:id DELETE] DB error:", error)
      return NextResponse.json(
        { error: "Gagal menghapus user" },
        { status: 500 }
      )
    }

    await createAuditLog({
      actor,
      action: "delete_siswa",
      targetType: "siswa",
      targetId,
      description: `${actor.nama} deleted siswa ${existingData?.nama ?? `id:${targetId}`}${existingData?.kelas ? ` (${existingData.kelas})` : ""}`,
    })

    return NextResponse.json({ message: "User deleted successfully" })
  } catch (error) {
    return handleRouteError("[api/users/:id DELETE]", error)
  }
})
