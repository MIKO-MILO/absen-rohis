import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabaseServer"
import { getSession, requireRole } from "@/lib/auth-server"

// Konversi Date ke string tanggal YYYY-MM-DD dalam WIB (UTC+7).
// JANGAN pakai toISOString() karena mengembalikan UTC (bisa bergeser sehari).
function toWIBLocalDateString(d: Date): string {
  const wib = new Date(d.getTime() + 7 * 60 * 60 * 1000)
  const yyyy = wib.getUTCFullYear()
  const mm = String(wib.getUTCMonth() + 1).padStart(2, "0")
  const dd = String(wib.getUTCDate()).padStart(2, "0")
  return `${yyyy}-${mm}-${dd}`
}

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

    const serviceSupabase = await createServiceClient()
    const { data, error } = await serviceSupabase
      .from("qr_token")
      .select("id, aktif, expired_at, panitia_id, created_at")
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

    const qrRaw = data as unknown as {
      aktif: boolean | null
      panitia_id: number | null
      created_at: string | null
      expired_at: string | null
      id: number
    }

    if (
      session?.role === "panitia" &&
      qrRaw.panitia_id !== null &&
      qrRaw.panitia_id !== undefined &&
      Number(qrRaw.panitia_id) !== Number(session.id)
    ) {
      console.warn(
        `[QR STATUS] Panitia id=${session?.id} mencoba akses QR id=${id} milik panitia id=${qrRaw.panitia_id}`
      )
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const aktifDB = qrRaw.aktif ?? false
    let absensiCount = 0
    let absensiCountTodayByPanitia = 0
    const qrData = qrRaw
    const qrCreatedAt = qrData.created_at ? new Date(qrData.created_at) : null

    if (
      qrData.panitia_id !== null &&
      qrData.panitia_id !== undefined &&
      qrCreatedAt &&
      !Number.isNaN(qrCreatedAt.getTime())
    ) {
      const { count: cnt1, error: cntErr } = await serviceSupabase
        .from("absensi")
        .select("*", { count: "exact", head: true })
        .eq("panitia_id", Number(qrData.panitia_id))
        .gte("created_at", new Date(qrCreatedAt.getTime() - 1000).toISOString())

      if (!cntErr && cnt1 !== null && cnt1 !== undefined)
        absensiCount = Number(cnt1)
      console.log(
        `[QR STATUS] Absensi count after QR created_at (${qrCreatedAt.toISOString()}) oleh panitia_id=${
          qrData.panitia_id
        }: ${absensiCount}`
      )

      // Fallback KEDUA: total absensi panitia tsb HARI INI.
      // ⚠️ JANGAN pakai ini sebagai penentu `used_by_absensi` (akan false-positive
      //    jika panitia generate QR KEDUA di hari yg sama). Cukup untuk logging debug.
      const todayStr = toWIBLocalDateString(new Date())
      const { count: cntToday, error: cntTodayErr } = await serviceSupabase
        .from("absensi")
        .select("*", { count: "exact", head: true })
        .eq("panitia_id", Number(qrData.panitia_id))
        .eq("tanggal", todayStr)

      if (!cntTodayErr && cntToday !== null && cntToday !== undefined)
        absensiCountTodayByPanitia = Number(cntToday)
      console.log(
        `[QR STATUS] Absensi panitia_id=${qrData.panitia_id} HARI INI (${todayStr}): ${absensiCountTodayByPanitia}  (hanya untuk debug, TIDAK jadi trigger)`
      )
    }

    const isUsed = absensiCount > 0
    const aktifFinal = aktifDB && !isUsed

    console.log(
      `[QR STATUS] id=${id}  panitia_id=${String(
        qrData.panitia_id
      )}  db.aktif=${JSON.stringify(aktifDB)}  absensiCountAfterQR=${absensiCount}  absensiCountToday=${absensiCountTodayByPanitia}  → aktifFinal=${aktifFinal}`
    )

    return NextResponse.json({
      id: (data as unknown as { id: number }).id,
      aktif: aktifFinal,
      db_aktif: aktifDB,
      used_by_absensi: isUsed,
      absensi_count_after_qr: absensiCount,
      absensi_count_today: absensiCountTodayByPanitia,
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
