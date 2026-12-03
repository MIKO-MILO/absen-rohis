/**
 * lib/request-metrics-query.ts
 * P7.6 — Agregasi `request_metrics` di sisi MySQL (GROUP BY / SUM),
 * menggantikan pola lama "SELECT seluruh baris lalu agregasi di memori Node".
 *
 * Manfaat pada shared hosting (1 core / 1 GB):
 *  - MySQL mengerjakan SUM/COUNT, bukan Node.
 *  - Baris yang dikirim ke Node turun dari (jam × endpoint × method) menjadi
 *    (endpoint × method) atau (jam) saja.
 *
 * Semua nilai user dipakai lewat parameter binding (?). Tidak ada interpolasi.
 */

import { query } from "@/lib/db"

/** Satu baris hasil agregasi per endpoint+method. */
export interface EndpointAggregateRow {
  endpoint: string
  method: string
  totalRequests: number
  successCount: number
  errorCount: number
  totalResponseTime: number
}

/** Satu baris hasil agregasi per bucket waktu (jam atau hari). */
export interface TimeBucketRow {
  bucketDate: string
  /** 0 bila mode "day" (tidak dipakai). */
  bucketHour: number
  totalRequests: number
  successCount: number
  errorCount: number
  totalResponseTime: number
}

export interface MetricsWhereInput {
  /** 'YYYY-MM-DD' (dihitung pemanggil dengan cara yang sama seperti sebelumnya). */
  startDateStr: string
  endDateStr: string
  /**
   * Batas jam pada predicate.
   * - rolling=true  → predikat gabungan tanggal+jam:
   *     lower: `(bucket_date > startDateStr OR bucket_hour >= startHour)`
   *     upper: `(bucket_date < endDateStr   OR bucket_hour <= endHour)` — hanya bila endHour != null.
   *   Dipakai oleh requests & overview (memotong boundary hari presisi jam).
   * - rolling=false → `bucket_hour BETWEEN startHour AND endHour`
   *   (dipakai errors saat rentang berada pada hari yang sama).
   */
  hourWindow?:
    | { startHour: number; endHour: number | null; rolling: boolean }
    | null
  method?: string | null
}

function toNum(value: unknown): number {
  if (value === null || value === undefined) return 0
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * Bangun klausa WHERE yang identik dengan filter lama (in-memory) pada
 * requests/errors/overview. Fungsi murni → dapat diuji tanpa MySQL.
 */
export function buildMetricsWhere(input: MetricsWhereInput): {
  sql: string
  params: unknown[]
} {
  const clauses: string[] = ["bucket_date >= ?", "bucket_date <= ?"]
  const params: unknown[] = [input.startDateStr, input.endDateStr]

  const hw = input.hourWindow
  if (hw) {
    if (hw.rolling) {
      clauses.push("(bucket_date > ? OR bucket_hour >= ?)")
      params.push(input.startDateStr, hw.startHour)
      if (hw.endHour !== null) {
        clauses.push("(bucket_date < ? OR bucket_hour <= ?)")
        params.push(input.endDateStr, hw.endHour)
      }
    } else {
      clauses.push("bucket_hour >= ?", "bucket_hour <= ?")
      params.push(hw.startHour, hw.endHour ?? 23)
    }
  }

  if (input.method) {
    clauses.push("method = ?")
    params.push(input.method)
  }

  return { sql: `WHERE ${clauses.join(" AND ")}`, params }
}

const AGG_SELECT = `SUM(total_requests)      AS total_requests,
       SUM(success_count)       AS success_count,
       SUM(error_count)         AS error_count,
       SUM(total_response_time) AS total_response_time`

type RawAggRow = {
  endpoint?: string
  method?: string
  bucket_date?: string
  bucket_hour?: number | string | null
  total_requests: number | string | null
  success_count: number | string | null
  error_count: number | string | null
  total_response_time: number | string | null
}

/** Agregasi per endpoint+method (untuk daftar endpoint & top endpoints). */
export async function aggregateByEndpoint(
  input: MetricsWhereInput
): Promise<EndpointAggregateRow[]> {
  const where = buildMetricsWhere(input)
  const rows = await query<RawAggRow[]>(
    `SELECT endpoint, method, ${AGG_SELECT}
       FROM \`request_metrics\`
       ${where.sql}
       GROUP BY endpoint, method`,
    where.params
  )
  return rows.map((r) => ({
    endpoint: String(r.endpoint ?? ""),
    method: String(r.method ?? ""),
    totalRequests: toNum(r.total_requests),
    successCount: toNum(r.success_count),
    errorCount: toNum(r.error_count),
    totalResponseTime: toNum(r.total_response_time),
  }))
}

/**
 * Agregasi per bucket waktu.
 * - mode "hour" → GROUP BY (bucket_date, bucket_hour)
 * - mode "day"  → GROUP BY bucket_date
 */
export async function aggregateByTimeBucket(
  input: MetricsWhereInput & { mode: "hour" | "day" }
): Promise<TimeBucketRow[]> {
  const where = buildMetricsWhere(input)

  if (input.mode === "hour") {
    const rows = await query<RawAggRow[]>(
      `SELECT bucket_date, bucket_hour, ${AGG_SELECT}
         FROM \`request_metrics\`
         ${where.sql}
         GROUP BY bucket_date, bucket_hour
         ORDER BY bucket_date ASC, bucket_hour ASC`,
      where.params
    )
    return rows.map((r) => ({
      bucketDate: String(r.bucket_date ?? ""),
      bucketHour: toNum(r.bucket_hour),
      totalRequests: toNum(r.total_requests),
      successCount: toNum(r.success_count),
      errorCount: toNum(r.error_count),
      totalResponseTime: toNum(r.total_response_time),
    }))
  }

  const rows = await query<RawAggRow[]>(
    `SELECT bucket_date, ${AGG_SELECT}
       FROM \`request_metrics\`
       ${where.sql}
       GROUP BY bucket_date
       ORDER BY bucket_date ASC`,
    where.params
  )
  return rows.map((r) => ({
    bucketDate: String(r.bucket_date ?? ""),
    bucketHour: 0,
    totalRequests: toNum(r.total_requests),
    successCount: toNum(r.success_count),
    errorCount: toNum(r.error_count),
    totalResponseTime: toNum(r.total_response_time),
  }))
}
