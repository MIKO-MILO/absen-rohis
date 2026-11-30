import { query } from "@/lib/db"
import { COST_SAFETY } from "./cost-safety"
import type { NextRequest } from "next/server"

type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "OPTIONS"
  | "HEAD"

const METHOD_ALLOWLIST: Array<HttpMethod> = [
  "GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD",
]

function sanitizeMethod(method: string): HttpMethod {
  const upper = method.toUpperCase() as HttpMethod
  return METHOD_ALLOWLIST.includes(upper) ? upper : "GET"
}

function sanitizePath(path: string, maxLen = 255): string {
  if (!path) return "/"
  return path.length > maxLen ? path.slice(0, maxLen - 3) + "..." : path
}

function categorizeEndpoint(path: string): string {
  const clean = sanitizePath(path)
  const parts = clean.split("/").filter(Boolean)
  if (parts.length === 0) return "root"
  if (parts[0] !== "api") {
    const top = parts[0]
    if (!top) return "page"
    if (parts.length === 1) return `page/${top}`
    return `page/${top}/:rest`
  }
  const segments = parts.slice(1)
  const normalized = segments
    .slice(0, 4)
    .map((seg, i) => {
      if (i === 0) return seg
      if (/^\d+$/.test(seg)) return ":id"
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) {
        return ":uuid"
      }
      return seg
    })
    .join("/")
  return `api/${normalized}`
}

export function withRequestMetrics<
  A extends [Request | NextRequest, ...unknown[]],
  R extends Response | Promise<Response>,
>(handler: (...args: A) => R): (...args: A) => R {
  return async function wrappedHandler(...args: A): Promise<Response> {
    const req = args[0] as Request | NextRequest
    const cfg = COST_SAFETY.requestMetrics
    if (!cfg.enabled) {
      return handler(...args) as Promise<Response>
    }

    const shouldSample =
      cfg.samplingHighTrafficRate >= 1 ||
      Math.random() < cfg.samplingHighTrafficRate
    if (!shouldSample) {
      return handler(...args) as Promise<Response>
    }

    const start = performance.now()
    const response = (await handler(...args)) as Response
    const elapsed = performance.now() - start

    const url =
      "nextUrl" in req && req.nextUrl
        ? req.nextUrl.pathname
        : "url" in req
          ? req.url
          : ""

    void recordMetricsSafe({
      method: sanitizeMethod(req.method),
      route: categorizeEndpoint(url),
      status: response?.status || 200,
      elapsed,
    }).catch((e) => { void e })

    return response
  } as unknown as (...args: A) => R
}

async function recordMetricsSafe(input: {
  method: HttpMethod
  route: string
  status: number
  elapsed: number
}): Promise<void> {
  const { method, route, status, elapsed } = input

  const wibNow = new Date(Date.now() + 7 * 60 * 60 * 1000)
  const dateStr = wibNow.toISOString().slice(0, 10)
  const hour = wibNow.getUTCHours()

  const incTotal = 1
  const incSuccess = status < 400 ? 1 : 0
  const incError = status >= 400 ? 1 : 0
  const incRt = Math.max(0, Math.round(elapsed))

  try {
    await query(
      `INSERT INTO \`request_metrics\`
         (bucket_date, bucket_hour, endpoint, method,
          total_requests, success_count, error_count, total_response_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         total_requests      = total_requests + VALUES(total_requests),
         success_count       = success_count  + VALUES(success_count),
         error_count         = error_count    + VALUES(error_count),
         total_response_time = total_response_time + VALUES(total_response_time),
         updated_at          = CURRENT_TIMESTAMP`,
      [dateStr, hour, route, method, incTotal, incSuccess, incError, incRt]
    )
  } catch {
    /* swallow — metrics tidak boleh ganggu alur utama */
  }
}
