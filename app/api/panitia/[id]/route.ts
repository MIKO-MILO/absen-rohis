import { NextResponse } from "next/server"
import { hashPassword, isHashedPassword } from "@/lib/password"
import { createClient } from "@/lib/supabaseServer"
import {
  requireAdminSession,
  requireAdminOrPanitiaSession,
} from "@/lib/auth-server"
import type { Database } from "@/lib/supabase-types"
import { withRequestMetrics } from "@/lib/request-metrics"
import { createAuditLog } from "@/lib/audit-log"
import { handleRouteError, handleAuthError, jsonError } from "@/lib/api-errors"

const PUBLIC_PANITIA_COLUMNS = `id, nama, divisi, jenis_kelamin, email, created_at, updated_at`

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
      .from("panitia")
      .select(PUBLIC_PANITIA_COLUMNS)
      .eq("id", targetId)
      .maybeSingle()

    if (error) {
      console.error("[api/panitia/:id GET] DB error:", error)
      return NextResponse.json(
        { error: "Gagal mengambil data panitia" },
        { status: 500 }
      )
    }

    if (!data) {
      return NextResponse.json(
        { error: "Panitia tidak ditemukan" },
        { status: 404 }
      )
    }

    return NextResponse.json(data)
  } catch (error) {
    return handleRouteError("[api/panitia/:id GET]", error)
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
    const { nama, divisi, jenis_kelamin, email, password } = body as Partial<
      Database["public"]["Tables"]["panitia"]["Update"]
    >
    const supabase = await createClient()

    const updatePayload: Partial<Database["public"]["Tables"]["panitia"]["Update"]> = {
      nama,
      divisi,
      jenis_kelamin,
      email,
    }
    if (typeof password === "string" && password.length > 0) {
      updatePayload.password = isHashedPassword(password)
        ? password
        : await hashPassword(password)
    }

    const { data, error } = await supabase
      .from("panitia")
      .update(updatePayload)
      .eq("id", targetId)
      .select(PUBLIC_PANITIA_COLUMNS)
      .single()

    if (error) {
      console.error("[api/panitia/:id PUT] DB error:", error)
      return NextResponse.json(
        { error: "Gagal memperbarui data panitia" },
        { status: 500 }
      )
    }

    if (!data) {
      return NextResponse.json(
        { error: "Panitia tidak ditemukan" },
        { status: 404 }
      )
    }

    await createAuditLog({
      actor,
      action: "update_panitia",
      targetType: "panitia",
      targetId,
      description: `${actor.nama} updated panitia ${nama ?? data.nama ?? ""} (${divisi ?? data.divisi ?? ""})`,
    })

    return NextResponse.json(data)
  } catch (error) {
    const authErr = handleAuthError(error)
    if (authErr) return authErr
    console.error("[api/panitia/:id PUT]", error)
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
      .from("panitia")
      .select("nama, divisi")
      .eq("id", targetId)
      .maybeSingle()

    const { error } = await supabase.from("panitia").delete().eq("id", targetId)

    if (error) {
      console.error("[api/panitia/:id DELETE] DB error:", error)
      return NextResponse.json(
        { error: "Gagal menghapus panitia" },
        { status: 500 }
      )
    }

    await createAuditLog({
      actor,
      action: "delete_panitia",
      targetType: "panitia",
      targetId,
      description: `${actor.nama} deleted panitia ${existingData?.nama ?? `id:${targetId}`} (${existingData?.divisi ?? "unknown"})`,
    })

    return NextResponse.json({ message: "Panitia deleted successfully" })
  } catch (error) {
    return handleRouteError("[api/panitia/:id DELETE]", error)
  }
})
