/**
 * lib/resource-metrics.ts
 * P7.6 — Metrik resource proses untuk pemantauan (superadmin).
 *
 * Ringan & defensif: setiap bagian dibungkus try/catch dan mengembalikan `null`
 * bila tidak tersedia, sehingga TIDAK PERNAH menggagalkan endpoint pemanggil.
 * Hanya boleh diekspos ke superadmin (bukan endpoint publik).
 */

import os from "node:os"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { getPool } from "./db"

export interface ResourceMetrics {
  uptimeSeconds: number
  timestamp: string
  memory: {
    rssMb: number
    heapUsedMb: number
    heapTotalMb: number
    externalMb: number
  }
  cpu: {
    userMs: number
    systemMs: number
  }
  loadAverage: number[]
  eventLoop: {
    /** Rata-rata lag sejak pembacaan terakhir (ms). null bila belum ada sampel. */
    meanLagMs: number | null
    /** Lag maksimum sejak pembacaan terakhir (ms). null bila belum ada sampel. */
    maxLagMs: number | null
  }
  mysqlPool: {
    connectionLimit: number | null
    totalConnections: number | null
    idleConnections: number | null
    activeConnections: number | null
    queuedRequests: number | null
  }
}

// Histogram event loop disimpan global agar tahan HMR dan mengukur jendela
// sejak pembacaan terakhir (histogram di-reset tiap kali dibaca).
const globalForResources = global as unknown as {
  eventLoopHistogram?: ReturnType<typeof monitorEventLoopDelay>
}

function getEventLoopHistogram(): ReturnType<typeof monitorEventLoopDelay> {
  if (!globalForResources.eventLoopHistogram) {
    const histogram = monitorEventLoopDelay({ resolution: 20 })
    histogram.enable()
    globalForResources.eventLoopHistogram = histogram
  }
  return globalForResources.eventLoopHistogram
}

interface PoolInternals {
  pool?: {
    config?: { connectionLimit?: number }
    _allConnections?: { length: number }
    _freeConnections?: { length: number }
    _connectionQueue?: { length: number }
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function readEventLoop(): ResourceMetrics["eventLoop"] {
  try {
    const histogram = getEventLoopHistogram()
    const hasSamples = histogram.count > 0
    // perf_hooks histogram memakai satuan nanosecond.
    const mean = hasSamples ? round2(histogram.mean / 1e6) : null
    const max = hasSamples ? round2(histogram.max / 1e6) : null
    histogram.reset()
    return { meanLagMs: mean, maxLagMs: max }
  } catch {
    return { meanLagMs: null, maxLagMs: null }
  }
}

function readPool(): ResourceMetrics["mysqlPool"] {
  const empty: ResourceMetrics["mysqlPool"] = {
    connectionLimit: null,
    totalConnections: null,
    idleConnections: null,
    activeConnections: null,
    queuedRequests: null,
  }
  try {
    const core = (getPool() as unknown as PoolInternals).pool
    if (!core) return empty
    const total = core._allConnections?.length ?? null
    const idle = core._freeConnections?.length ?? null
    const queued = core._connectionQueue?.length ?? null
    const active = total !== null && idle !== null ? total - idle : null
    return {
      connectionLimit: core.config?.connectionLimit ?? null,
      totalConnections: total,
      idleConnections: idle,
      activeConnections: active,
      queuedRequests: queued,
    }
  } catch {
    return empty
  }
}

/** Kumpulkan metrik resource proses saat ini. Tidak melempar error. */
export function getResourceMetrics(): ResourceMetrics {
  const mem = process.memoryUsage()
  const cpu = process.cpuUsage()

  return {
    uptimeSeconds: round2(process.uptime()),
    timestamp: new Date().toISOString(),
    memory: {
      rssMb: round2(mem.rss / 1024 / 1024),
      heapUsedMb: round2(mem.heapUsed / 1024 / 1024),
      heapTotalMb: round2(mem.heapTotal / 1024 / 1024),
      externalMb: round2(mem.external / 1024 / 1024),
    },
    cpu: {
      userMs: Math.round(cpu.user / 1000),
      systemMs: Math.round(cpu.system / 1000),
    },
    loadAverage: os.loadavg().map(round2),
    eventLoop: readEventLoop(),
    mysqlPool: readPool(),
  }
}
