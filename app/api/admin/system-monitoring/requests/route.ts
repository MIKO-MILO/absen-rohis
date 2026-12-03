import { NextResponse, NextRequest } from "next/server"
import { requireSuperadminSession } from "@/lib/auth-server"
import { emergencyModeResponseIfActive } from "@/lib/cost-guard"
import { aggregateByEndpoint } from "@/lib/request-metrics-query"

type Range = "today" | "24h" | "7d" | "30d" | "custom"
type SortKey =
  | "total_requests"
  | "success_count"
  | "error_count"
  | "error_rate"
  | "avg_response_time"
  | "endpoint"
type SortDir = "asc" | "desc"

const METHODS_ALLOWED = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]

function parseDateSafe(v: string | null): Date | null {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

export async function GET(req: NextRequest) {
  try {
    const emergencyResp = emergencyModeResponseIfActive(req)
    if (emergencyResp) return emergencyResp

    await requireSuperadminSession()
    const { searchParams } = new URL(req.url)

    const range = (searchParams.get("range") as Range | null) ?? "today"
    const fromStr = searchParams.get("from")
    const toStr = searchParams.get("to")
    const method = searchParams.get("method")?.toUpperCase() || null
    const search = searchParams.get("search")?.trim() || null
    const sortKey = (searchParams.get("sort") as SortKey) ?? "total_requests"
    const sortDir = (searchParams.get("dir") as SortDir) ?? "desc"
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10))
    const limit = Math.max(1, Math.min(100, parseInt(searchParams.get("limit") || "20", 10)))

    // ─── 1. Resolve date range ──────────────────────────────────────────────
    const now = new Date()
    let startDate: Date
    let endDate: Date
    switch (range) {
      case "24h":
        endDate = now
        startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000)
        break
      case "7d":
        endDate = now
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
        break
      case "30d":
        endDate = now
        startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
        break
      case "custom": {
        const f = parseDateSafe(fromStr)
        const t = parseDateSafe(toStr)
        if (!f || !t) {
          return NextResponse.json(
            { error: "Parameter from/to tidak valid untuk custom range" },
            { status: 400 },
          )
        }
        startDate = new Date(f.getFullYear(), f.getMonth(), f.getDate(), 0, 0, 0)
        endDate = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 23, 59, 59, 999)
        break
      }
      case "today":
      default:
        startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0)
        endDate = now
        break
    }
    const startDateStr = startDate.toISOString().slice(0, 10)
    const endDateStr = endDate.toISOString().slice(0, 10)
    const filterHourStart = startDate.getHours()
    const filterHourEnd = endDate.getHours()

    // ─── 2. Validate method filter ─────────────────────────────────────────
    if (method && !METHODS_ALLOWED.includes(method)) {
      return NextResponse.json({ error: "Method tidak valid" }, { status: 400 })
    }

    // ─── 3. Agregasi per endpoint+method di MySQL (GROUP BY) — P7.6 ────────
    // Dulu: SELECT seluruh baris lalu SUM di memori Node. Sekarang SUM dikerjakan
    // MySQL; baris yang dikirim ke Node turun ke (endpoint × method) saja.
    const aggregated = await aggregateByEndpoint({
      startDateStr,
      endDateStr,
      hourWindow: { startHour: filterHourStart, endHour: filterHourEnd, rolling: true },
      method,
    })

    // ─── 4. Filter pencarian (substring, case-insensitive) di list kecil ───
    const filtered = search
      ? aggregated.filter((r) => r.endpoint.toLowerCase().includes(search.toLowerCase()))
      : aggregated

    // ─── 5. Build enriched list ────────────────────────────────────────────
    interface EnrichedRow {
      endpoint: string
      method: string
      totalRequests: number
      successCount: number
      errorCount: number
      errorRate: number
      averageResponseTime: number
    }
    const list: EnrichedRow[] = filtered.map((r) => ({
      endpoint: r.endpoint,
      method: r.method,
      totalRequests: r.totalRequests,
      successCount: r.successCount,
      errorCount: r.errorCount,
      errorRate: r.totalRequests > 0 ? (r.errorCount / r.totalRequests) * 100 : 0,
      averageResponseTime:
        r.totalRequests > 0 ? Math.round(r.totalResponseTime / r.totalRequests) : 0,
    }))

    // ─── 6. Sort ───────────────────────────────────────────────────────────
    const dir = sortDir === "asc" ? 1 : -1
    list.sort((a, b) => {
      switch (sortKey) {
        case "endpoint":
          return a.endpoint.localeCompare(b.endpoint) * dir
        case "success_count":
          return (a.successCount - b.successCount) * dir
        case "error_count":
          return (a.errorCount - b.errorCount) * dir
        case "error_rate":
          return (a.errorRate - b.errorRate) * dir
        case "avg_response_time":
          return (a.averageResponseTime - b.averageResponseTime) * dir
        case "total_requests":
        default:
          return (a.totalRequests - b.totalRequests) * dir
      }
    })

    // ─── 7. Pagination ─────────────────────────────────────────────────────
    const total = list.length
    const totalPages = Math.max(1, Math.ceil(total / limit))
    const safePage = Math.min(page, totalPages)
    const offset = (safePage - 1) * limit
    const pageData = list.slice(offset, offset + limit)

    return NextResponse.json({
      data: pageData,
      pagination: {
        page: safePage,
        limit,
        total,
        totalPages,
      },
      filters: {
        range,
        method,
        search,
        sort: sortKey,
        dir: sortDir,
        from: startDate.toISOString(),
        to: endDate.toISOString(),
      },
    })
  } catch (error: unknown) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (error instanceof Error && error.message === "Forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    console.error("[System Monitoring Requests] Error:", error)
    return NextResponse.json(
      {
        error: "Gagal mengambil request metrics",
      },
      { status: 500 },
    )
  }
}
