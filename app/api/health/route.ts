import { NextResponse } from "next/server"
import { getPool } from "@/lib/db"

export const dynamic = "force-dynamic"

/**
 * Health check operasional: cek proses aplikasi + konektivitas database.
 * Tidak memerlukan session (dipakai load balancer/monitor), tidak membocorkan
 * detail koneksi — hanya status dan latency.
 */
export async function GET() {
  const startedAt = Date.now()
  try {
    await getPool().query("SELECT 1")
    return NextResponse.json(
      {
        status: "ok",
        database: "up",
        latencyMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    )
  } catch (err) {
    console.error("[api/health] Database check gagal:", err)
    return NextResponse.json(
      {
        status: "degraded",
        database: "down",
        timestamp: new Date().toISOString(),
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      }
    )
  }
}
