import { NextRequest, NextResponse } from "next/server"
import { query } from "@/lib/db"
import { requireAdminOrPanitiaSession } from "@/lib/auth-server"
import { withRequestMetrics } from "@/lib/request-metrics"
import { handleRouteError } from "@/lib/api-errors"
import {
  checkMemoryRateLimitPreset,
  rateLimitErrorResponse,
} from "@/lib/rate-limit"
import {
  costGuardObserveRequest,
  emergencyModeResponseIfActive,
  withSlowQuerySampling,
  withRequestDeduplication,
} from "@/lib/cost-guard"

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * GET /api/absensi/summary?from=YYYY-MM-DD&to=YYYY-MM-DD&today=YYYY-MM-DD
 *
 * Agregasi ringkas untuk dashboard admin/panitia. Menggantikan pola lama yang
 * menarik SELURUH baris absensi lalu menghitung statistik di memori Node.js
 * (mahal + kena hard-cap MAX_RESPONSE_ITEMS sehingga bisa tidak akurat).
 *
 * Output:
 *  - daily: jumlah `hadir` & `berhalangan` per tanggal (untuk chart tren).
 *  - perKelasToday: jumlah `hadir` (hadir + berhalangan) per kelas pada `today`
 *    (untuk kartu "Per Kelas").
 *
 * Hasil perhitungan identik dengan versi lama: hari yang tidak punya baris
 * absensi tidak muncul di `daily` (frontend memperlakukannya sebagai 0), sama
 * seperti `data.filter(...)` sebelumnya.
 */
export const GET = withRequestMetrics(async function GET(req: NextRequest) {
  costGuardObserveRequest(req)
  const emergencyResp = emergencyModeResponseIfActive(req)
  if (emergencyResp) return emergencyResp

  try {
    const session = await requireAdminOrPanitiaSession()
    const rl = checkMemoryRateLimitPreset({
      req,
      scope: "auth",
      suffix: String(session.id),
    })
    if (!rl.allowed) return rateLimitErrorResponse(rl.resetAt)

    return withRequestDeduplication(req, session.id, async () => {
      const { searchParams } = new URL(req.url)
      const from = searchParams.get("from")
      const to = searchParams.get("to")
      const today = searchParams.get("today")

      if (!from || !DATE_RE.test(from)) {
        return NextResponse.json(
          { error: "from tidak valid" },
          { status: 400 }
        )
      }
      if (!to || !DATE_RE.test(to)) {
        return NextResponse.json({ error: "to tidak valid" }, { status: 400 })
      }
      if (from > to) {
        return NextResponse.json(
          { error: "from tidak boleh lebih besar dari to" },
          { status: 400 }
        )
      }

      // 1) Agregasi harian: hadir & berhalangan per tanggal (GROUP BY di SQL).
      const dailyRows = await withSlowQuerySampling(
        "absensi-summary-daily",
        "select",
        () =>
          query<{ tanggal: string; hadir: number; berhalangan: number }[]>(
            "SELECT `tanggal` AS tanggal, " +
              "SUM(CASE WHEN `status` = 'hadir' THEN 1 ELSE 0 END) AS hadir, " +
              "SUM(CASE WHEN `status` = 'berhalangan' THEN 1 ELSE 0 END) AS berhalangan " +
              "FROM `absensi` " +
              "WHERE `tanggal` >= ? AND `tanggal` <= ? " +
              "GROUP BY `tanggal`",
            [from, to]
          )
      )

      // 2) Agregasi per kelas untuk hari ini (GROUP BY + JOIN users.kelas).
      let perKelasRows: { kelas: string; hadir: number }[] = []
      if (today && DATE_RE.test(today)) {
        perKelasRows = await withSlowQuerySampling(
          "absensi-summary-kelas",
          "select",
          () =>
            query<{ kelas: string; hadir: number }[]>(
              "SELECT u.`kelas` AS kelas, " +
                "SUM(CASE WHEN a.`status` IN ('hadir','berhalangan') THEN 1 ELSE 0 END) AS hadir " +
                "FROM `absensi` a " +
                "JOIN `users` u ON u.`id` = a.`user_id` " +
                "WHERE a.`tanggal` = ? " +
                "GROUP BY u.`kelas`",
              [today]
            )
        )
      }

      return NextResponse.json({
        daily: dailyRows.map((r) => ({
          tanggal: r.tanggal,
          hadir: Number(r.hadir) || 0,
          berhalangan: Number(r.berhalangan) || 0,
        })),
        perKelasToday: perKelasRows.map((r) => ({
          kelas: r.kelas,
          hadir: Number(r.hadir) || 0,
        })),
      })
    })
  } catch (error) {
    return handleRouteError("[api/absensi/summary GET]", error)
  }
})
