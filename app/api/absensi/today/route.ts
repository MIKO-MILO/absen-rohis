import { NextResponse } from "next/server"
import { queryOne } from "@/lib/db"
import { requireAuthenticatedSession } from "@/lib/auth-server"
import { canAccessUserData } from "@/lib/auth-client"
import { withRequestMetrics } from "@/lib/request-metrics"
import {
  checkMemoryRateLimitPreset,
  rateLimitErrorResponse,
} from "@/lib/rate-limit"

function toWIBLocalDateString(d: Date): string {
  const wib = new Date(d.getTime() + 7 * 60 * 60 * 1000)
  const yyyy = wib.getUTCFullYear()
  const mm = String(wib.getUTCMonth() + 1).padStart(2, "0")
  const dd = String(wib.getUTCDate()).padStart(2, "0")
  return `${yyyy}-${mm}-${dd}`
}

export const GET = withRequestMetrics(async function GET(req: Request) {
  try {
    const session = await requireAuthenticatedSession()
    const rl = checkMemoryRateLimitPreset({
      req,
      scope: "auth",
      suffix: String(session.id),
    })
    if (!rl.allowed) return rateLimitErrorResponse(rl.resetAt)

    const { searchParams } = new URL(req.url)
    const user_id = searchParams.get("user_id")

    if (!user_id) {
      return NextResponse.json({ error: "user_id wajib" }, { status: 400 })
    }

    const targetUserId = Number(user_id)
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return NextResponse.json({ error: "user_id tidak valid" }, { status: 400 })
    }

    if (!canAccessUserData(session, targetUserId)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const today = toWIBLocalDateString(new Date())

    const row = await queryOne<{ id: number }>(
      "SELECT `id` FROM `absensi` WHERE `user_id` = ? AND `tanggal` = ? AND `status` IN ('hadir', 'berhalangan') LIMIT 1",
      [targetUserId, today]
    )

    return NextResponse.json({ sudahAbsen: row !== null })
  } catch (err) {
    if (err instanceof Error && err.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    if (err instanceof Error && err.message === "Forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    console.error("[api/absensi/today GET]", err)
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 }
    )
  }
})
