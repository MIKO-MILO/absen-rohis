/**
 * Parses a MySQL DATETIME string (e.g. "2026-11-30 12:30:00", stored in WIB +07:00)
 * or an ISO-8601 string into a Date object, independent of the Node.js server's local timezone.
 */
export function parseServerDateTime(value: string | null | undefined): Date | null {
  if (!value || typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed) return null

  // If it already has an explicit timezone offset (Z or +HH:MM / -HH:MM), parse directly
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
    const d = new Date(trimmed)
    return Number.isNaN(d.getTime()) ? null : d
  }

  // MySQL DATETIME format: "YYYY-MM-DD HH:mm:ss" (or with 'T' and optional fractional seconds)
  const match = trimmed.match(
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/
  )
  if (match) {
    const d = new Date(`${match[1]}T${match[2]}+07:00`)
    return Number.isNaN(d.getTime()) ? null : d
  }

  const fallback = new Date(trimmed)
  return Number.isNaN(fallback.getTime()) ? null : fallback
}

/**
 * Checks whether a QR token's expired_at timestamp has passed relative to `now` (server time).
 * Fail-closed: if expired_at is present but unparseable, treat as expired.
 */
export function isQrTokenExpired(
  expiredAt: string | null | undefined,
  now: Date = new Date()
): boolean {
  if (!expiredAt) return false
  const parsed = parseServerDateTime(expiredAt)
  if (!parsed) return true
  return now.getTime() > parsed.getTime()
}

/**
 * Konversi Date ke string tanggal YYYY-MM-DD dalam WIB (UTC+7).
 * JANGAN pakai toISOString() karena mengembalikan UTC (bisa bergeser sehari).
 */
export function toWIBLocalDateString(d: Date): string {
  const wibMs = d.getTime() + 7 * 60 * 60 * 1000
  const wib = new Date(wibMs)
  const yyyy = wib.getUTCFullYear()
  const mm = String(wib.getUTCMonth() + 1).padStart(2, "0")
  const dd = String(wib.getUTCDate()).padStart(2, "0")
  return `${yyyy}-${mm}-${dd}`
}
