import type { ResultSetHeader } from "mysql2"
import { query, queryOne } from "@/lib/db"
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

export const dynamic = "force-dynamic"

function toWIBLocalDateString(d: Date): string {
  const wibMs = d.getTime() + 7 * 60 * 60 * 1000
  const wib = new Date(wibMs)
  const yyyy = wib.getUTCFullYear()
  const mm = String(wib.getUTCMonth() + 1).padStart(2, "0")
  const dd = String(wib.getUTCDate()).padStart(2, "0")
  return `${yyyy}-${mm}-${dd}`
}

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
        "SELECT `id`, `aktif`, `panitia_id`, `expired_at`, `is_simulation` FROM `qr_token` WHERE `token` = ? LIMIT 1",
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
      return Response.json(
        {
          error: "QR Code ini sudah dinonaktifkan / sudah dipakai sebelumnya.",
          redirectTo: "/admin",
        },
        { status: 400 }
      )
    }

    if (qr.expired_at && new Date() > new Date(qr.expired_at)) {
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

    // Atomic UPSERT: aman terhadap double-tap / concurrent retry tanpa SELECT cek awal.
    // LAST_INSERT_ID(id) membuat result.insertId selalu mengembalikan ID baris absensi.
    const upsertResult = await query<ResultSetHeader>(
      `INSERT INTO \`absensi\` (\`user_id\`, \`tanggal\`, \`waktu\`, \`status\`, \`panitia_id\`, \`admin_id\`)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         \`id\`         = LAST_INSERT_ID(\`id\`),
         \`waktu\`      = VALUES(\`waktu\`),
         \`status\`     = VALUES(\`status\`),
         \`panitia_id\` = IF(VALUES(\`admin_id\`) IS NOT NULL, \`panitia_id\`, VALUES(\`panitia_id\`)),
         \`admin_id\`   = COALESCE(VALUES(\`admin_id\`), \`admin_id\`),
         \`updated_at\` = CURRENT_TIMESTAMP`,
      [targetUserId, targetDate, waktu, mappedStatus, panitiaIdVal, adminIdVal]
    )

    const absensiId = upsertResult.insertId || undefined

    // Ambil nama siswa: untuk siswa sendiri sudah ada di session (0 query),
    // hanya query users jika admin melakukan manual update untuk siswa lain.
    let targetNama = "Siswa"
    if (!isAdminUpdate && actorForAudit?.id === targetUserId && actorForAudit.nama) {
      targetNama = actorForAudit.nama
    } else {
      const targetUser = await queryOne<{ nama: string }>(
        "SELECT `nama` FROM `users` WHERE `id` = ? LIMIT 1",
        [targetUserId]
      )
      if (targetUser?.nama) targetNama = targetUser.nama
    }

    const isPanitiaQR = qr.panitia_id !== null && qr.panitia_id !== undefined
    if (!qr.is_simulation && (isPanitiaQR || config.ENABLE_ONE_TIME_SCAN)) {
      try {
        await query(
          "UPDATE `qr_token` SET `aktif` = 0 WHERE `id` = ? AND `aktif` = 1",
          [Number(qr.id)]
        )
      } catch (svcErr: unknown) {
        console.error("[SCAN QR] Exception saat nonaktifkan QR:", svcErr)
      }
    }

    if (actorForAudit) {
      void createAuditLog({
        actor: actorForAudit,
        action: "scan_qr",
        targetType: "absensi",
        targetId: absensiId,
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
    const msg = err instanceof Error ? err.message : "Terjadi kesalahan server"
    return Response.json({ error: msg }, { status: 500 })
  }
})
