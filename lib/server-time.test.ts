import { describe, it, expect } from "vitest"
import { formatSkew, TIME_WARN_THRESHOLD_MS } from "@/lib/server-time"

describe("formatSkew()", () => {
  it("menampilkan detik saat selisih kurang dari 1 menit", () => {
    expect(formatSkew(30_000)).toBe("30 detik terlambat")
  })

  it("menampilkan arah 'lebih cepat' saat offset negatif", () => {
    expect(formatSkew(-45_000)).toBe("45 detik lebih cepat")
  })

  it("menampilkan menit saja saat detik habis dibagi 60", () => {
    expect(formatSkew(120_000)).toBe("2 menit terlambat")
  })

  it("menampilkan menit + detik", () => {
    expect(formatSkew(90_000)).toBe("1 menit 30 detik terlambat")
  })

  it("nilai nol dianggap 'lebih cepat'", () => {
    expect(formatSkew(0)).toBe("0 detik lebih cepat")
  })
})

describe("TIME_WARN_THRESHOLD_MS", () => {
  it("bernilai 60 detik", () => {
    expect(TIME_WARN_THRESHOLD_MS).toBe(60_000)
  })
})
