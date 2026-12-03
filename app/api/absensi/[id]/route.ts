import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabaseServer"
import { requireAdminSession } from "@/lib/auth-server"
import type { Database } from "@/lib/supabase-types"
import { withRequestMetrics } from "@/lib/request-metrics"
import { createAuditLog } from "@/lib/audit-log"
import { handleRouteError } from "@/lib/api-errors"

export const GET = withRequestMetrics(async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdminSession()
    const { id } = await params
    const targetId = Number(id)
    if (!Number.isInteger(targetId)) {
      return NextResponse.json({ error: "ID tidak valid" }, { status: 400 })
    }
    const supabase = await createClient()

    const { data, error } = await supabase
      .from("absensi")
      .select("*")
      .eq("id", targetId)
      .maybeSingle()

    if (error) {
      console.error("[api/absensi/:id GET] DB error:", error)
      return NextResponse.json(
        { error: "Gagal mengambil data absensi" },
        { status: 500 }
      )
    }

    if (!data) {
      return NextResponse.json(
        { error: "Absensi tidak ditemukan" },
        { status: 404 }
      )
    }

    return NextResponse.json(data)
  } catch (error) {
    return handleRouteError("[api/absensi/:id GET]", error)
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
    const { status } = body as Partial<
      Database["public"]["Tables"]["absensi"]["Update"]
    >

    if (!status) {
      return NextResponse.json({ error: "Status wajib diisi" }, { status: 400 })
    }

    const supabase = await createClient()

    const { data: beforeData } = await supabase
      .from("absensi")
      .select("id, user_id, status, users(nama)")
      .eq("id", targetId)
      .maybeSingle()

    const { data, error } = await supabase
      .from("absensi")
      .update({ status })
      .eq("id", targetId)
      .select()
      .maybeSingle()

    if (error) {
      console.error("[api/absensi/:id PUT] DB error:", error)
      return NextResponse.json(
        { error: "Gagal memperbarui status absensi" },
        { status: 500 }
      )
    }

    if (!data) {
      return NextResponse.json(
        { error: "Absensi tidak ditemukan" },
        { status: 404 }
      )
    }

    const beforeStatus = (beforeData as { status: string | null } | null)?.status
    const userName = (beforeData as { users: { nama: string | null } | null } | null)?.users?.nama
    if (beforeStatus !== status) {
      await createAuditLog({
        actor,
        action: "approve_absensi",
        targetType: "absensi",
        targetId,
        description: `${actor.nama} changed attendance status ${userName ? `for ${userName} ` : ""}from ${beforeStatus ?? "null"} to ${status}`,
      })
    }

    return NextResponse.json(data)
  } catch (error) {
    return handleRouteError("[api/absensi/:id PUT]", error)
  }
})

export const DELETE = withRequestMetrics(async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdminSession()
    const { id } = await params
    const targetId = Number(id)
    if (!Number.isInteger(targetId)) {
      return NextResponse.json({ error: "ID tidak valid" }, { status: 400 })
    }
    const supabase = await createClient()

    const { error } = await supabase.from("absensi").delete().eq("id", targetId)

    if (error) {
      console.error("[api/absensi/:id DELETE] DB error:", error)
      return NextResponse.json(
        { error: "Gagal menghapus absensi" },
        { status: 500 }
      )
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    return handleRouteError("[api/absensi/:id DELETE]", error)
  }
})
