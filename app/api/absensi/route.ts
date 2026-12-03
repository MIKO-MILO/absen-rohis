import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabaseServer"
import { requireAuthenticatedSession } from "@/lib/auth-server"
import { canAccessUserData } from "@/lib/auth-client"
import type { AbsensiWithUserSummary } from "@/lib/app-types"
import { withRequestMetrics } from "@/lib/request-metrics"
import { safePagination, COST_SAFETY } from "@/lib/cost-safety"
import {
  checkMemoryRateLimitPreset,
  rateLimitErrorResponse,
} from "@/lib/rate-limit"
import { handleRouteError } from "@/lib/api-errors"

import {
  costGuardObserveRequest,
  emergencyModeResponseIfActive,
  withSlowQuerySampling,
  capResponseItems,
  withRequestDeduplication,
} from "@/lib/cost-guard"

const ABSENSI_COLUMNS_WITH_USER = `
  id, user_id, panitia_id, tanggal, waktu, status, created_at, updated_at,
  users ( nama, nis, kelas, jenis_kelamin )
`
const HARD_LIST_LIMIT = 5000

export const GET = withRequestMetrics(async function GET(req: NextRequest) {
  costGuardObserveRequest(req)
  const emergencyResp = emergencyModeResponseIfActive(req)
  if (emergencyResp) return emergencyResp

  try {
    const session = await requireAuthenticatedSession()
    const rl = checkMemoryRateLimitPreset({
      req,
      scope: "auth",
      suffix: String(session.id),
    })
    if (!rl.allowed) return rateLimitErrorResponse(rl.resetAt)

    return withRequestDeduplication(req, session.id, async () => {
      const { searchParams } = new URL(req.url)
      const user_id = searchParams.get("user_id")
      const panitia_id = searchParams.get("panitia_id")
      const tanggal = searchParams.get("tanggal")
      const from = searchParams.get("from")
      const to = searchParams.get("to")
      const sholat = searchParams.get("sholat")
      const status = searchParams.get("status")

      const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
      if (from && !DATE_RE.test(from)) {
        return NextResponse.json({ error: "from tidak valid" }, { status: 400 })
      }
      if (to && !DATE_RE.test(to)) {
        return NextResponse.json({ error: "to tidak valid" }, { status: 400 })
      }

      const wantsPagination =
        searchParams.has("page") ||
        searchParams.has("limit") ||
        searchParams.has("perPage") ||
        searchParams.has("pageSize")

      const supabase = await createClient()

      if (user_id && !canAccessUserData(session, user_id)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 })
      }

      let countQuery = supabase
        .from("absensi")
        .select("id", { count: "exact", head: true })
      let listQuery = supabase.from("absensi").select(ABSENSI_COLUMNS_WITH_USER)

      if (session.role === "siswa") {
        countQuery = countQuery.eq("user_id", session.id)
        listQuery = listQuery.eq("user_id", session.id)
      } else if (user_id) {
        const targetUserId = Number(user_id)
        if (!Number.isInteger(targetUserId)) {
          return NextResponse.json(
            { error: "user_id tidak valid" },
            { status: 400 }
          )
        }
        countQuery = countQuery.eq("user_id", targetUserId)
        listQuery = listQuery.eq("user_id", targetUserId)
      }
      if (panitia_id) {
        const pid = Number(panitia_id)
        if (!Number.isInteger(pid)) {
          return NextResponse.json(
            { error: "panitia_id tidak valid" },
            { status: 400 }
          )
        }
        countQuery = countQuery.eq("panitia_id", pid)
        listQuery = listQuery.eq("panitia_id", pid)
      }
      if (tanggal) {
        countQuery = countQuery.eq("tanggal", tanggal)
        listQuery = listQuery.eq("tanggal", tanggal)
      }
      // Rentang tanggal (opsional) untuk membatasi payload tanpa mengambil
      // seluruh riwayat — dipakai dashboard (bulan/minggu berjalan). Additif:
      // parameter lama tetap berfungsi.
      if (from) {
        countQuery = countQuery.gte("tanggal", from)
        listQuery = listQuery.gte("tanggal", from)
      }
      if (to) {
        countQuery = countQuery.lte("tanggal", to)
        listQuery = listQuery.lte("tanggal", to)
      }
      void sholat
      if (status) {
        countQuery = countQuery.eq("status", status)
        listQuery = listQuery.eq("status", status)
      }

      // Urutan deterministik: tambah `id` sebagai tie-breaker agar pagination
      // tidak menghasilkan baris hilang/duplikat saat (tanggal, waktu) kembar.
      listQuery = listQuery
        .order("tanggal", { ascending: false })
        .order("waktu", { ascending: false })
        .order("id", { ascending: false })

      if (wantsPagination) {
        const { page, pageSize, offset } = safePagination(searchParams)
        listQuery = listQuery.range(offset, offset + pageSize - 1)
        const { count, error: countErr } = await withSlowQuerySampling(
          "absensi-get-count",
          "select",
          () => countQuery
        )
        if (countErr) throw countErr
        const { data, error: listErr } = await withSlowQuerySampling(
          "absensi-get-list",
          "select",
          () => listQuery
        )
        if (listErr) throw listErr
        const typedData = (data ?? []) as unknown as AbsensiWithUserSummary[]
        return NextResponse.json({
          data: typedData,
          total: count ?? 0,
          page,
          pageSize,
          maxPageSize: COST_SAFETY.pagination.maxPageSize,
        })
      }

      listQuery = listQuery.limit(HARD_LIST_LIMIT)
      const { data, error } = await withSlowQuerySampling(
        "absensi-get-list-nopage",
        "select",
        () => listQuery
      )
      if (error) {
        console.error("SUPABASE ERROR [absensi GET]:", error)
        return NextResponse.json(
          { error: "Internal Server Error" },
          { status: 500 }
        )
      }
      const typedData = (data ?? []) as unknown as AbsensiWithUserSummary[]
      const cappedData = capResponseItems(typedData, "absensi-get")
      return NextResponse.json(cappedData)
    })
  } catch (error) {
    return handleRouteError("[api/absensi GET]", error)
  }
})
