import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabaseServer"
import { getSession, requireRole } from "@/lib/auth-server"
import { getGlobalConfig } from "@/lib/server-config"
import {
  checkMemoryRateLimitPreset,
  rateLimitErrorResponse,
} from "@/lib/rate-limit"

export const dynamic = "force-dynamic"

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const idRaw = searchParams.get("id")
    const id = Number(idRaw)

    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "ID tidak valid" }, { status: 400 })
    }

    await requireRole(["admin", "superadmin", "panitia"] as const)
    const session = await getSession()

    // Proteksi ringan per-user (in-memory, 0 query DB): mencegah runaway loop
    // dari satu klien tanpa memblokir 10 panitia yang polling normal.
    const rl = checkMemoryRateLimitPreset({
      req,
      scope: "qr-status",
      suffix: session?.id ? String(session.id) : undefined,
    })
    if (!rl.allowed) return rateLimitErrorResponse(rl.resetAt)

    const serviceSupabase = await createServiceClient()
    const { data, error } = await serviceSupabase
      .from("qr_token")
      .select("id, aktif, expired_at, panitia_id, created_at, scan_count")
      .eq("id", id)
      .maybeSingle()

    if (error) throw error

    if (!data) {
      console.warn(`[QR STATUS] QR id=${id} tidak ditemukan di database`)
      return NextResponse.json(
        { error: "QR tidak ditemukan", aktif: false, used: true },
        { status: 404 }
      )
    }

    const qrData = data as unknown as {
      aktif: boolean | number | null
      panitia_id: number | null
      created_at: string | null
      expired_at: string | null
      id: number
      scan_count?: number | null
    }

    if (
      session?.role === "panitia" &&
      qrData.panitia_id !== null &&
      qrData.panitia_id !== undefined &&
      Number(qrData.panitia_id) !== Number(session.id)
    ) {
      console.warn(
        `[QR STATUS] Panitia id=${session?.id} mencoba akses QR id=${id} milik panitia id=${qrData.panitia_id}`
      )
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const aktifDB = qrData.aktif ?? false
    let absensiCount = 0
    const qrCreatedAt = qrData.created_at ? new Date(qrData.created_at) : null

    // Hanya satu query COUNT (setelah QR dibuat) — cukup untuk menentukan `used`.
    // Query COUNT "hari ini" yang lama sudah dihapus: dulu hanya dipakai untuk
    // logging debug dan tidak pernah menjadi trigger redirect di frontend.
    if (
      qrData.panitia_id !== null &&
      qrData.panitia_id !== undefined &&
      qrCreatedAt &&
      !Number.isNaN(qrCreatedAt.getTime())
    ) {
      const { count, error: cntErr } = await serviceSupabase
        .from("absensi")
        .select("*", { count: "exact", head: true })
        .eq("panitia_id", Number(qrData.panitia_id))
        .gte("created_at", new Date(qrCreatedAt.getTime() - 1000).toISOString())

      if (!cntErr && count !== null && count !== undefined)
        absensiCount = Number(count)
    }

    const config = await getGlobalConfig()
    const maxScan = Math.max(1, Number(config.MAX_QR_SCAN) || 3)
    const scanCount = Number(qrData.scan_count ?? 0)
    const isUsed = !aktifDB || scanCount >= maxScan
    const aktifFinal = Boolean(aktifDB) && scanCount < maxScan

    return NextResponse.json({
      id: qrData.id,
      aktif: aktifFinal,
      db_aktif: aktifDB,
      used_by_absensi: isUsed,
      scan_count: scanCount,
      max_scan: maxScan,
      absensi_count_after_qr: absensiCount,
      expired_at: qrData.expired_at,
      created_at: qrData.created_at,
    })
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    console.error("QR status error:", error)
    return NextResponse.json(
      { error: "Gagal memeriksa status QR", aktif: false },
      { status: 500 }
    )
  }
}
