import type { ResultSetHeader } from "mysql2"
import { queryOne, withTransaction } from "@/lib/db"
import { getGlobalConfig } from "@/lib/server-config"
import { getTimeRestrictionError } from "@/lib/client-config"
import {
  requireAdminSession,
  requireAuthenticatedSession,
} from "@/lib/auth-server"
import type { SessionData } from "@/lib/auth-client"
import { withRequestMetrics } from "@/lib/request-metrics"
import {
  checkMemoryRateLimitPreset,
  rateLimitErrorResponse,
} from "@/lib/rate-limit"
import { createAuditLog } from "@/lib/audit-log"
import { isQrTokenExpired, toWIBLocalDateString } from "@/lib/qr-time"

export const dynamic = "force-dynamic"

function toWIBTimeString(d: Date): string {
  const wibMs = d.getTime() + 7 * 60 * 60 * 1000
  const wib = new Date(wibMs)
  return [
    String(wib.getUTCHours()).padStart(2, "0"),
    String(wib.getUTCMinutes()).padStart(2, "0"),
    String(wib.getUTCSeconds()).padStart(2, "0"),
  ].join(":")
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }

  const date = new Date(`${value}T00:00:00.000Z`)
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  )
}

interface QRToken {
  id: string | number
  token?: string
  aktif: boolean | number
  panitia_id: string | number | null
  expired_at?: string | null
  is_simulation?: boolean | number
  claimed_by_user_id?: string | number | null
  claimed_at?: string | null
  scan_count?: number
}

export const POST = withRequestMetrics(async function POST(req: Request) {
  const serverReceivedAt = new Date()

  try {
    const body = await req.json()
    const { token, status, user_id, qr_token, tanggal } = body

    const isAdminUpdate = qr_token === "MANUAL_UPDATE"
    const targetUserId = Number(user_id)
    let adminSessionId: number | null = null
    let actorForAudit: SessionData | null = null

    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return Response.json({ error: "User ID tidak valid" }, { status: 400 })
    }

    let isAdminTestingScan = false

    if (isAdminUpdate) {
      const adminSession = await requireAdminSession()
      actorForAudit = adminSession
      const rl = checkMemoryRateLimitPreset({
        req,
        scope: "qr-scan",
        suffix: String(adminSession.id),
      })
      if (!rl.allowed) return rateLimitErrorResponse(rl.resetAt)

      if (!isValidDate(tanggal)) {
        return Response.json(
          { error: "Tanggal absensi tidak valid" },
          { status: 400 }
        )
      }
      if (
        status !== "hadir" &&
        status !== "berhalangan" &&
        status !== "tidak_hadir"
      ) {
        return Response.json({ error: "Status tidak valid" }, { status: 400 })
      }

      adminSessionId = adminSession.id
    } else {
      const session = await requireAuthenticatedSession()
      actorForAudit = session

      isAdminTestingScan =
        (session.role === "admin" ||
          session.role === "superadmin" ||
          session.role === "panitia") &&
        session.id === targetUserId

      if (!isAdminTestingScan) {
        if (session.role !== "siswa" || session.id !== targetUserId) {
          return Response.json({ error: "Forbidden" }, { status: 403 })
        }
      }

      // Rate limit per user_id in-memory (0 DB queries, aman untuk NAT WiFi sekolah)
      const rl = checkMemoryRateLimitPreset({
        req,
        scope: "qr-scan",
        suffix: String(session.id),
      })
      if (!rl.allowed) {
        const retryAfter = Math.max(
          0,
          Math.ceil((rl.resetAt.getTime() - Date.now()) / 1000)
        )
        return Response.json(
          { error: "Too many requests. Please try again later.", retryAfter },
          {
            status: 429,
            headers: {
              "Retry-After": String(retryAfter),
              "X-RateLimit-Limit": "30",
              "X-RateLimit-Remaining": "0",
              "X-RateLimit-Reset": rl.resetAt.toISOString(),
            },
          }
        )
      }

      if (!token || (status !== "hadir" && status !== "berhalangan")) {
        return Response.json(
          { error: "Token atau status tidak valid" },
          { status: 400 }
        )
      }
    }

    // ── Helper idempotency QR (Skenario B / T2) ──────────────────────────────
    // Membuktikan request ini adalah retry SAH dari pemilik QR yang sama:
    // 1. `claimed_by_user_id` disimpan ATOMIK di dalam transaksi yang SAMA
    //    dengan penyimpanan absensi → claim yang ter-commit menjamin absensi
    //    juga ter-commit (rollback membatalkan keduanya).
    // 2. Baris absensi milik user tsb pada tanggal ini benar-benar ada.
    // Pengguna lain TIDAK lolos pemeriksaan ini (tanpa bocor identitas pengklaim).
    const isIdempotentRetry = async (
      claimedByRaw: string | number | null | undefined
    ): Promise<boolean> => {
      if (claimedByRaw === null || claimedByRaw === undefined) return false
      if (Number(claimedByRaw) !== targetUserId) return false
      const existing = await queryOne<{ id: number }>(
        "SELECT `id` FROM `absensi` WHERE `user_id` = ? AND `tanggal` = ? LIMIT 1",
        [targetUserId, toWIBLocalDateString(serverReceivedAt)]
      )
      return existing !== null
    }

    const resolveTargetNama = async (): Promise<string> => {
      if (
        !isAdminUpdate &&
        actorForAudit?.id === targetUserId &&
        actorForAudit.nama
      ) {
        return actorForAudit.nama
      }
      const targetUser = await queryOne<{ nama: string }>(
        "SELECT `nama` FROM `users` WHERE `id` = ? LIMIT 1",
        [targetUserId]
      )
      return targetUser?.nama ?? "Siswa"
    }

    const idempotentSuccess = async (): Promise<Response> =>
      Response.json({
        success: true,
        message: "Absensi sudah tercatat sebelumnya",
        nama: await resolveTargetNama(),
        idempotent: true,
      })

    const config = await getGlobalConfig()

    let qr: QRToken

    if (isAdminUpdate) {
      qr = {
        id: "admin-update",
        aktif: true,
        panitia_id: null,
        is_simulation: true,
      }
    } else if (token === "TOKEN-DZUHUR-SIMULASI-TOKEN") {
      if (!config.ENABLE_SIMULATION) {
        return Response.json(
          { error: "Mode simulasi sedang dinonaktifkan" },
          { status: 403 }
        )
      }

      const dummyPanitia = await queryOne<{ id: number }>(
        "SELECT `id` FROM `panitia` LIMIT 1"
      )

      qr = {
        id: "simulasi",
        aktif: true,
        panitia_id: dummyPanitia?.id ?? null,
        is_simulation: true,
      }
    } else {
      const qrRow = await queryOne<QRToken>(
        "SELECT `id`, `aktif`, `panitia_id`, `expired_at`, `is_simulation`, `claimed_by_user_id`, `claimed_at`, `scan_count` FROM `qr_token` WHERE `token` = ? LIMIT 1",
        [token]
      )

      if (!qrRow) {
        return Response.json(
          {
            error: "QR Code tidak valid atau sudah dihapus",
            redirectTo: "/admin",
          },
          { status: 400 }
        )
      }
      qr = qrRow
    }

    if (!qr.aktif) {
      // QR sudah diklaim/nonaktif. Jika ini retry SAH dari pemilik yang sama
      // (operasi sebelumnya benar-benar berhasil), kembalikan respons
      // sukses idempotent (Skenario B). Pengguna lain tetap ditolak (Skenario C).
      if (await isIdempotentRetry(qr.claimed_by_user_id)) {
        return idempotentSuccess()
      }
      return Response.json(
        {
          error: "QR Code ini sudah dinonaktifkan / sudah dipakai sebelumnya.",
          redirectTo: "/admin",
        },
        { status: 400 }
      )
    }

    if (isQrTokenExpired(qr.expired_at, serverReceivedAt)) {
      return Response.json(
        { error: "QR Code sudah kadaluarsa", redirectTo: "/admin" },
        { status: 400 }
      )
    }

    // ── Test scan bypass untuk Admin/Panitia yang tidak ada di tabel users ──
    if (isAdminTestingScan && !isAdminUpdate) {
      const userExists = await queryOne<{ id: number; nama: string }>(
        "SELECT `id`, `nama` FROM `users` WHERE `id` = ? LIMIT 1",
        [targetUserId]
      )

      if (!userExists) {
        const ses = actorForAudit
        if (ses) {
          void createAuditLog({
            actor: ses,
            action: "scan_qr",
            targetType: null,
            description: `${ses.nama} tested QR scan (admin bypass — no DB insert) — status: ${status}`,
          })
        }

        return Response.json({
          success: true,
          message: "Testing scan berhasil (bypass)",
          nama: actorForAudit?.nama || "Admin",
          _test: true,
        })
      }
    }

    const now = serverReceivedAt
    if (!isAdminUpdate) {
      const restrictionError = getTimeRestrictionError(now, config)
      if (restrictionError) {
        return Response.json({ error: restrictionError }, { status: 403 })
      }
    }

    const targetDate =
      isAdminUpdate && tanggal ? tanggal : toWIBLocalDateString(now)
    const waktu = toWIBTimeString(now)

    const mappedStatus =
      status === "berhalangan"
        ? "berhalangan"
        : status === "tidak_hadir"
          ? "tidak_hadir"
          : "hadir"

    const panitiaIdVal =
      isAdminUpdate || qr.panitia_id === null || qr.panitia_id === undefined
        ? null
        : Number(qr.panitia_id)
    const adminIdVal = isAdminUpdate ? adminSessionId : null

    // Klaim QR one-time + simpan absensi dalam SATU transaksi MySQL (satu koneksi).
    // Jika penyimpanan absensi gagal → ROLLBACK, sehingga QR TIDAK ikut "terbakar".
    let claimConflict = false
    await withTransaction(async (conn) => {
      if (!qr.is_simulation && config.ENABLE_ONE_TIME_SCAN) {
        // Klaim atomik: hanya satu request yang bisa mengubah aktif 1 → 0.
        // Identitas pengklaim disimpan pada operasi atomik yang SAMA, sehingga
        // retry pemilik yang sama dapat dibedakan dari pengguna lain.
        const maxScan = Math.max(1, Number(config.MAX_QR_SCAN) || 3)
        const [claimResult] = await conn.execute<ResultSetHeader>(
          "UPDATE `qr_token` SET `scan_count` = `scan_count` + 1, `aktif` = IF(`scan_count` + 1 >= ?, 0, 1), `claimed_by_user_id` = ?, `claimed_at` = NOW() WHERE `id` = ? AND `aktif` = 1 AND `scan_count` < ?",
          [maxScan, targetUserId, Number(qr.id), maxScan]
        )
        if (!claimResult.affectedRows) {
          claimConflict = true
          return
        }
      }

      if (isAdminUpdate) {
        // FITUR BISNIS TERPISAH (bukan mekanisme retry QR): admin manual update
        // memang boleh memperbarui status/waktu absensi.
        await conn.execute<ResultSetHeader>(
          `INSERT INTO \`absensi\` (\`user_id\`, \`tanggal\`, \`waktu\`, \`status\`, \`panitia_id\`, \`admin_id\`)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             \`id\`         = LAST_INSERT_ID(\`id\`),
             \`waktu\`      = VALUES(\`waktu\`),
             \`status\`     = VALUES(\`status\`),
             \`panitia_id\` = IF(VALUES(\`admin_id\`) IS NOT NULL, \`panitia_id\`, VALUES(\`panitia_id\`)),
             \`admin_id\`   = COALESCE(VALUES(\`admin_id\`), \`admin_id\`),
             \`updated_at\` = CURRENT_TIMESTAMP`,
          [
            targetUserId,
            targetDate,
            waktu,
            mappedStatus,
            panitiaIdVal,
            adminIdVal,
          ]
        )
      } else {
        // QR scan IDEMPOTENT: bila siswa sudah punya absensi pada tanggal yang sama
        // (retry / double-tap / QR berbeda di hari yang sama), baris existing TIDAK
        // diubah sama sekali — waktu, status, dan metadata tetap seperti semula.
        // LAST_INSERT_ID(id) menjaga result.insertId tetap menunjuk baris tsb.
        await conn.execute<ResultSetHeader>(
          `INSERT INTO \`absensi\` (\`user_id\`, \`tanggal\`, \`waktu\`, \`status\`, \`panitia_id\`, \`admin_id\`)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             \`id\` = LAST_INSERT_ID(\`id\`)`,
          [
            targetUserId,
            targetDate,
            waktu,
            mappedStatus,
            panitiaIdVal,
            adminIdVal,
          ]
        )
      }
    })

    if (claimConflict) {
      // Kalah balapan klaim. Jika QR ternyata diklaim oleh pemilik yang sama
      // (double-submit bersamaan), perlakukan sebagai retry sukses idempotent.
      const claimedRow = await queryOne<{ claimed_by_user_id: number | null }>(
        "SELECT `claimed_by_user_id` FROM `qr_token` WHERE `id` = ? LIMIT 1",
        [Number(qr.id)]
      )
      if (await isIdempotentRetry(claimedRow?.claimed_by_user_id)) {
        return idempotentSuccess()
      }
      return Response.json(
        {
          error: "QR Code ini sudah dinonaktifkan / sudah dipakai sebelumnya.",
          redirectTo: "/admin",
        },
        { status: 400 }
      )
    }

    // Nama siswa: untuk siswa sendiri sudah ada di session (0 query),
    // hanya query users jika admin melakukan manual update untuk siswa lain.
    const targetNama = await resolveTargetNama()

    if (actorForAudit) {
      void createAuditLog({
        actor: actorForAudit,
        action: "scan_qr",
        targetType: "absensi",
        // targetId sengaja tidak diisi: FK audit_logs.target_user_id references users.id,
        // sedangkan absensiId adalah ID dari tabel absensi (bukan users).
        description: isAdminUpdate
          ? `${actorForAudit.nama} manually recorded attendance for ${targetNama} (${mappedStatus})`
          : `${actorForAudit.nama} scanned QR and marked attendance as ${mappedStatus}`,
      })
    }

    return Response.json({
      success: true,
      message: "Absensi berhasil dicatat",
      nama: targetNama,
    })
  } catch (err: unknown) {
    if (err instanceof Error && err.message === "Unauthorized") {
      return Response.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (err instanceof Error && err.message === "Forbidden") {
      return Response.json({ error: "Forbidden" }, { status: 403 })
    }
    console.error("Scan QR Route Error:", err)
    return Response.json(
      { error: "Terjadi kesalahan server" },
      { status: 500 }
    )
  }
})
