import { createClient } from "@/lib/supabaseServer"
import { withRequestMetrics } from "@/lib/request-metrics"

export const GET = withRequestMetrics(async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const user_id = searchParams.get("user_id")

  if (!user_id) {
    return Response.json({ error: "user_id wajib" }, { status: 400 })
  }

  const today = new Date().toLocaleDateString("sv-SE")

  const db = await createClient()
  const { data, error } = await db
    .from("absensi")
    .select("id")
    .eq("user_id", user_id)
    .eq("tanggal", today)
    .in("status", ["hadir", "berhalangan"])
    .limit(1)

  if (error) {
    return Response.json({ error: error.message }, { status: 500 })
  }

  const sudahAbsen = Array.isArray(data) && data.length > 0

  return Response.json({ sudahAbsen })
})
