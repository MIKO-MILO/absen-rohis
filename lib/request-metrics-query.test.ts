import { describe, it, expect } from "vitest"
import { buildMetricsWhere } from "@/lib/request-metrics-query"

/**
 * P7.6 — buildMetricsWhere harus mereproduksi PERSIS filter yang dulu
 * dijalankan di memori (requests/overview: rolling; errors: same-day only).
 */
describe("P7.6 buildMetricsWhere", () => {
  it("1. tanpa hourWindow → hanya batas tanggal", () => {
    const { sql, params } = buildMetricsWhere({
      startDateStr: "2026-12-01",
      endDateStr: "2026-12-02",
    })
    expect(sql).toBe("WHERE bucket_date >= ? AND bucket_date <= ?")
    expect(params).toEqual(["2026-12-01", "2026-12-02"])
  })

  it("2. rolling same-day (today) → predikat gabungan + batas atas jam", () => {
    const { sql, params } = buildMetricsWhere({
      startDateStr: "2026-12-02",
      endDateStr: "2026-12-02",
      hourWindow: { startHour: 0, endHour: 14, rolling: true },
    })
    expect(sql).toContain("(bucket_date > ? OR bucket_hour >= ?)")
    expect(sql).toContain("(bucket_date < ? OR bucket_hour <= ?)")
    expect(params).toEqual([
      "2026-12-02",
      "2026-12-02",
      "2026-12-02",
      0,
      "2026-12-02",
      14,
    ])
  })

  it("3. rolling tanpa batas atas jam (perilaku overview) → hanya batas bawah", () => {
    const { sql, params } = buildMetricsWhere({
      startDateStr: "2026-11-02",
      endDateStr: "2026-12-02",
      hourWindow: { startHour: 5, endHour: null, rolling: true },
    })
    expect(sql).toContain("(bucket_date > ? OR bucket_hour >= ?)")
    expect(sql).not.toContain("(bucket_date < ?")
    expect(params).toEqual(["2026-11-02", "2026-12-02", "2026-11-02", 5])
  })

  it("4. non-rolling same-day (perilaku errors) → bucket_hour BETWEEN", () => {
    const { sql, params } = buildMetricsWhere({
      startDateStr: "2026-12-02",
      endDateStr: "2026-12-02",
      hourWindow: { startHour: 3, endHour: 9, rolling: false },
    })
    expect(sql).toContain("bucket_hour >= ?")
    expect(sql).toContain("bucket_hour <= ?")
    expect(sql).not.toContain("bucket_date > ?")
    expect(params).toEqual(["2026-12-02", "2026-12-02", 3, 9])
  })

  it("5. non-rolling tanpa endHour → default 23", () => {
    const { params } = buildMetricsWhere({
      startDateStr: "2026-12-02",
      endDateStr: "2026-12-02",
      hourWindow: { startHour: 6, endHour: null, rolling: false },
    })
    expect(params).toEqual(["2026-12-02", "2026-12-02", 6, 23])
  })

  it("6. method filter ditambahkan dengan parameter binding", () => {
    const { sql, params } = buildMetricsWhere({
      startDateStr: "2026-12-02",
      endDateStr: "2026-12-02",
      method: "POST",
    })
    expect(sql).toContain("method = ?")
    expect(params).toEqual(["2026-12-02", "2026-12-02", "POST"])
  })

  it("7. urutan klausa: tanggal → jam → method", () => {
    const { sql } = buildMetricsWhere({
      startDateStr: "2026-12-02",
      endDateStr: "2026-12-02",
      hourWindow: { startHour: 1, endHour: 2, rolling: false },
      method: "GET",
    })
    expect(sql).toBe(
      "WHERE bucket_date >= ? AND bucket_date <= ? AND bucket_hour >= ? AND bucket_hour <= ? AND method = ?"
    )
  })
})
