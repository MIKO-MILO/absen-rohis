import { NextResponse } from "next/server"
import mysql from "mysql2/promise"
import { getPool } from "./db"
import { COST_SAFETY } from "./cost-safety"

interface RateLimitInput {
  key: string
  limit: number
  windowSeconds: number
  /**
   * Jika database rate limit offline/gagal:
   * - true (Fail-closed): Tolak request (misal untuk Login/Auth demi keamanan).
   * - false (Fail-open): Izinkan request (misal untuk endpoint non-kritis).
   */
  failClosed?: boolean
}

interface RateLimitResult {
  allowed: boolean
  remaining: number
  resetAt: Date
}

// State inisialisasi tabel rate limit (singleton per server instance)
const globalForRateLimit = global as unknown as {
  rateLimitInitialized: boolean | undefined
}

/**
 * Pastikan tabel rate_limit_buckets ada.
 */
async function ensureRateLimitTable(pool: mysql.Pool) {
  if (globalForRateLimit.rateLimitInitialized) return

  try {
    // Pastikan tabel ada
    await pool.execute(
      `CREATE TABLE IF NOT EXISTS \`rate_limit_buckets\` (
        \`key\`        VARCHAR(255) NOT NULL PRIMARY KEY,
        \`count\`      INT UNSIGNED NOT NULL DEFAULT 1,
        \`window_start\` BIGINT UNSIGNED NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    )

    // Cek kolom window_start (MySQL < 8.0 support)
    const [cols] = await pool.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS 
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'rate_limit_buckets' 
       AND COLUMN_NAME = 'window_start' LIMIT 1`
    )
    if ((cols as unknown[]).length === 0) {
      await pool.execute(
        `ALTER TABLE \`rate_limit_buckets\` ADD COLUMN \`window_start\` BIGINT UNSIGNED NOT NULL DEFAULT 0`
      )
    }

    globalForRateLimit.rateLimitInitialized = true
  } catch (err) {
    console.error("[RATE LIMIT] Gagal inisialisasi tabel:", err)
    // Jangan set initialized=true agar bisa coba lagi next time
  }
}

/**
 * Rate limit berbasis tabel `rate_limit_buckets` di MySQL.
 * Pakai sliding window dengan UPSERT atomic.
 */
export async function checkRateLimit(
  input: RateLimitInput
): Promise<RateLimitResult> {
  const failClosed = input.failClosed ?? false
  const nowMs = Date.now()
  const windowMs = input.windowSeconds * 1000
  const windowStart = nowMs - windowMs // start of current sliding window
  const resetAt = new Date(nowMs + windowMs)

  try {
    const pool = getPool()

    // Inisialisasi tabel (hanya sekali)
    await ensureRateLimitTable(pool)

    // Atomic upsert: reset counter jika window sudah lewat, otherwise increment
    await pool.execute(
      `INSERT INTO \`rate_limit_buckets\` (\`key\`, \`count\`, \`window_start\`)
       VALUES (?, 1, ?)
       ON DUPLICATE KEY UPDATE
         \`count\`        = IF(\`window_start\` < ?, 1, \`count\` + 1),
         \`window_start\` = IF(\`window_start\` < ?, VALUES(\`window_start\`), \`window_start\`)`,
      [input.key, nowMs, windowStart, windowStart]
    )

    // Baca nilai setelah upsert
    const [rows] = await pool.execute(
      `SELECT \`count\`, \`window_start\` FROM \`rate_limit_buckets\` WHERE \`key\` = ? LIMIT 1`,
      [input.key]
    )

    const row = (rows as Array<{ count: number; window_start: number }>)[0]
    if (!row) {
      return { allowed: true, remaining: input.limit - 1, resetAt }
    }

    const count = Number(row.count)
    const rowResetAt = new Date(Number(row.window_start) + windowMs)
    const remaining = Math.max(0, input.limit - count)
    const allowed = count <= input.limit

    return { allowed, remaining, resetAt: rowResetAt }
  } catch (err) {
    console.error("[RATE LIMIT] Gagal melakukan checking:", err)
    if (failClosed) {
      return { allowed: false, remaining: 0, resetAt }
    }
    return { allowed: true, remaining: 1, resetAt }
  }
}

export function rateLimitErrorResponse(resetAt?: Date) {
  return NextResponse.json(
    {
      success: false,
      error: "Terlalu banyak request. Silakan coba lagi nanti.",
    },
    {
      status: 429,
      headers: {
        "Retry-After": Math.max(
          1,
          Math.ceil(
            ((resetAt?.getTime() ?? Date.now() + 60_000) - Date.now()) / 1000
          )
        ).toString(),
      },
    }
  )
}

export function getClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for")
  if (xff) return xff.split(",")[0]?.trim() || "unknown"
  const realIp = req.headers.get("x-real-ip")
  return realIp || "unknown"
}

export interface RateLimitPresetInput {
  req: Request
  scope:
    | "public"
    | "auth"
    | "login"
    | "sensitive"
    | "qr-scan"
    | "qr-generate"
    | "system-monitoring"
  /** Optional identifier tambahan (misal user_id) */
  suffix?: string
  /** Override default fail-closed behavior */
  failClosed?: boolean
}

export async function checkRateLimitPreset(input: RateLimitPresetInput) {
  const ip = getClientIp(input.req)
  const suffix = input.suffix ? `:${input.suffix}` : ""
  const key = `${input.scope}:${ip}${suffix}`

  const cfg = COST_SAFETY.rateLimit
  let limit: number
  let failClosed = input.failClosed ?? false

  switch (input.scope) {
    case "public":
      limit = cfg.publicPerMin
      break
    case "auth":
      limit = cfg.authPerMin
      break
    case "login":
      limit = cfg.loginPerMin
      failClosed = input.failClosed ?? true
      break
    case "sensitive":
      limit = cfg.sensitivePerMin
      failClosed = input.failClosed ?? true
      break
    case "qr-scan":
      limit = cfg.qrScanPerMin
      break
    case "qr-generate":
      limit = cfg.sensitivePerMin
      failClosed = input.failClosed ?? true
      break
    case "system-monitoring":
      limit = cfg.systemMonitoringPerMin
      break
  }

  return checkRateLimit({
    key,
    limit,
    windowSeconds: 60,
    failClosed,
  })
}
