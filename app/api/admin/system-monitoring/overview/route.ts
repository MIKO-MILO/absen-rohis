import { NextResponse, NextRequest } from "next/server"
import { requireSuperadminSession } from "@/lib/auth-server"
import { emergencyModeResponseIfActive } from "@/lib/cost-guard"
import {
  aggregateByEndpoint,
  aggregateByTimeBucket,
} from "@/lib/request-metrics-query"
import { getResourceMetrics } from "@/lib/resource-metrics"

type TrendRange = "today" | "24h" | "7d" | "30d"

interface TrendBucket {
  bucketLabel: string
  totalRequests: number
  successCount: number
  errorCount: number
  totalResponseTime: number
}

interface TopEndpoint {
  endpoint: string
  method: string
  totalRequests: number
  successCount: number
  errorCount: number
  errorRate: number
  averageResponseTime: number
}

function getRangeConfig(range: TrendRange): {
  fromStartOfDay: boolean
  lookbackHours: number
  labelMode: "hour" | "day"
} {
  switch (range) {
    case "today":
      return { fromStartOfDay: true, lookbackHours: 24, labelMode: "hour" }
    case "24h":
      return { fromStartOfDay: false, lookbackHours: 24, labelMode: "hour" }
    case "7d":
      return { fromStartOfDay: false, lookbackHours: 7 * 24, labelMode: "day" }
    case "30d":
      return { fromStartOfDay: false, lookbackHours: 30 * 24, labelMode: "day" }
    default:
      return { fromStartOfDay: true, lookbackHours: 24, labelMode: "hour" }
  }
}

export async function GET(req: NextRequest) {
  try {
    const emergencyResp = emergencyModeResponseIfActive(req)
    if (emergencyResp) return emergencyResp

    await requireSuperadminSession()

    const { searchParams } = new URL(req.url)
    const range = (searchParams.get("range") as TrendRange | null) ?? "today"
    const cfg = getRangeConfig(range)

    const now = new Date()
    let startTs: Date
    if (cfg.fromStartOfDay) {
      startTs = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        0,
        0,
        0
      )
    } else {
      startTs = new Date(now.getTime() - cfg.lookbackHours * 60 * 60 * 1000)
    }
    const startDateStr = startTs.toISOString().slice(0, 10)
    const endDateStr = now.toISOString().slice(0, 10)

    // Batas jam presisi hanya untuk rentang rolling (bukan "today").
    // Mempertahankan perilaku lama: hanya batas bawah (startTs).
    const hourWindow = cfg.fromStartOfDay
      ? null
      : { startHour: startTs.getHours(), endHour: null, rolling: true }
    const whereInput = { startDateStr, endDateStr, hourWindow }

    // ─── 1. Agregasi bucket waktu di MySQL (GROUP BY) — P7.6 ───────────────
    // Dulu: SELECT seluruh baris lalu SUM di memori Node. Sekarang SUM dikerjakan
    // MySQL; baris yang dikirim ke Node turun ke jumlah bucket (jam/hari) saja.
    const timeBuckets = await aggregateByTimeBucket({
      ...whereInput,
      mode: cfg.labelMode,
    })

    // ─── 2. Agregasi per endpoint+method di MySQL (untuk top endpoints) ────
    const endpointAgg = await aggregateByEndpoint(whereInput)

    // ─── 3. Totals (dijumlahkan dari bucket yang sudah kecil) ──────────────
    let totalRequests = 0
    let successCount = 0
    let errorCount = 0
    let totalResponseTime = 0
    for (const b of timeBuckets) {
      totalRequests += b.totalRequests
      successCount += b.successCount
      errorCount += b.errorCount
      totalResponseTime += b.totalResponseTime
    }

    const successRate =
      totalRequests > 0 ? (successCount / totalRequests) * 100 : 100
    const errorRate = totalRequests > 0 ? (errorCount / totalRequests) * 100 : 0
    const averageResponseTime =
      totalRequests > 0 ? Math.round(totalResponseTime / totalRequests) : 0

    // ─── 4. Yesterday comparison ───────────────────────────────────────────
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    const yesterdayStr = yesterday.toISOString().slice(0, 10)
    const todayStr = now.toISOString().slice(0, 10)
    let yesterdayRequests = 0
    let todayRequests = 0
    for (const b of timeBuckets) {
      if (b.bucketDate === yesterdayStr) yesterdayRequests += b.totalRequests
      if (b.bucketDate === todayStr) todayRequests += b.totalRequests
    }
    const changePct =
      yesterdayRequests > 0
        ? ((todayRequests - yesterdayRequests) / yesterdayRequests) * 100
        : todayRequests > 0
          ? 100
          : 0

    // ─── 5. Trend buckets (array per jam / per hari) ───────────────────────
    const trendMap = new Map<string, TrendBucket>()
    if (cfg.labelMode === "hour") {
      if (cfg.fromStartOfDay) {
        for (let h = 0; h < 24; h++) {
          const label = `${String(h).padStart(2, "0")}:00`
          trendMap.set(label, {
            bucketLabel: label,
            totalRequests: 0,
            successCount: 0,
            errorCount: 0,
            totalResponseTime: 0,
          })
        }
      } else {
        for (let i = 23; i >= 0; i--) {
          const t = new Date(now.getTime() - i * 60 * 60 * 1000)
          const label = `${String(t.getHours()).padStart(2, "0")}:00`
          trendMap.set(`${t.toISOString().slice(0, 10)}_${t.getHours()}`, {
            bucketLabel: label,
            totalRequests: 0,
            successCount: 0,
            errorCount: 0,
            totalResponseTime: 0,
          })
        }
      }
    } else {
      const days = cfg.lookbackHours / 24
      for (let i = days - 1; i >= 0; i--) {
        const t = new Date(now.getTime() - i * 24 * 60 * 60 * 1000)
        const label = t.toISOString().slice(5, 10) // MM-DD
        trendMap.set(t.toISOString().slice(0, 10), {
          bucketLabel: label,
          totalRequests: 0,
          successCount: 0,
          errorCount: 0,
          totalResponseTime: 0,
        })
      }
    }

    for (const b of timeBuckets) {
      let key: string
      if (cfg.labelMode === "hour") {
        key = cfg.fromStartOfDay
          ? `${String(b.bucketHour).padStart(2, "0")}:00`
          : `${b.bucketDate}_${b.bucketHour}`
      } else {
        key = b.bucketDate
      }
      const bucket = trendMap.get(key)
      if (!bucket) continue
      bucket.totalRequests += b.totalRequests
      bucket.successCount += b.successCount
      bucket.errorCount += b.errorCount
      bucket.totalResponseTime += b.totalResponseTime
    }

    const requestTrend = Array.from(trendMap.values())

    // ─── 6. Top endpoints (by requests, by errors) ─────────────────────────
    const endpointsList: TopEndpoint[] = endpointAgg.map((e) => ({
      endpoint: e.endpoint,
      method: e.method,
      totalRequests: e.totalRequests,
      successCount: e.successCount,
      errorCount: e.errorCount,
      errorRate:
        e.totalRequests > 0 ? (e.errorCount / e.totalRequests) * 100 : 0,
      averageResponseTime:
        e.totalRequests > 0 ? Math.round(e.totalResponseTime / e.totalRequests) : 0,
    }))
    const topEndpoints = [...endpointsList]
      .sort((a, b) => b.totalRequests - a.totalRequests)
      .slice(0, 10)
    const mostErrorEndpoints = [...endpointsList]
      .sort((a, b) => b.errorCount - a.errorCount || b.errorRate - a.errorRate)
      .slice(0, 5)

    // ─── 7. System Status ──────────────────────────────────────────────────
    let systemStatus: "HEALTHY" | "DEGRADED" | "CRITICAL" = "HEALTHY"
    if (errorRate >= 15) systemStatus = "CRITICAL"
    else if (errorRate >= 5) systemStatus = "DEGRADED"
    else if (averageResponseTime > 800) systemStatus = "DEGRADED"

    return NextResponse.json({
      range,
      stats: {
        totalRequests,
        successCount,
        errorCount,
        successRate: Math.round(successRate * 10) / 10,
        errorRate: Math.round(errorRate * 10) / 10,
        averageResponseTime,
      },
      comparison: {
        todayRequests,
        yesterdayRequests,
        changePct: Math.round(changePct * 10) / 10,
      },
      topEndpoints,
      mostErrorEndpoints,
      requestTrend,
      systemStatus,
      resources: getResourceMetrics(),
      generatedAt: new Date().toISOString(),
    })
  } catch (error: unknown) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (error instanceof Error && error.message === "Forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    console.error("[System Monitoring Overview] Error:", error)
    return NextResponse.json(
      {
        error: "Gagal mengambil overview monitoring",
      },
      { status: 500 }
    )
  }
}
