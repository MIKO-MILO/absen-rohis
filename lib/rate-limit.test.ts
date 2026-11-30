import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// Mock pool MySQL sebelum module rate-limit di-import.
const { mockExecute } = vi.hoisted(() => ({ mockExecute: vi.fn() }))

vi.mock("@/lib/db", () => ({
  getPool: () => ({ execute: mockExecute }),
}))

import {
  checkRateLimit,
  checkRateLimitPreset,
  checkMemoryRateLimit,
  checkMemoryRateLimitPreset,
  getClientIp,
  rateLimitErrorResponse,
} from "@/lib/rate-limit"

// Helper: Request palsu — cukup punya headers.get() seperti yang dipakai getClientIp.
const makeReq = (headers: Record<string, string>) =>
  ({
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  }) as unknown as Request

// Simulasi balasan DB yang sukses untuk satu siklus rate limit.
function mockDbSuccess(count: number) {
  mockExecute.mockImplementation((sql: string) => {
    if (sql.includes("information_schema.COLUMNS")) {
      return Promise.resolve([[{ COLUMN_NAME: "window_start" }], []])
    }
    if (sql.includes("SELECT") && sql.includes("count")) {
      return Promise.resolve([[{ count, window_start: Date.now() }], []])
    }
    return Promise.resolve([[], []])
  })
}

describe("getClientIp()", () => {
  it("mengambil IP pertama dari x-forwarded-for", () => {
    expect(getClientIp(makeReq({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }))).toBe(
      "1.2.3.4"
    )
  })

  it("fallback ke x-real-ip", () => {
    expect(getClientIp(makeReq({ "x-real-ip": "9.9.9.9" }))).toBe("9.9.9.9")
  })

  it("mengembalikan 'unknown' bila header kosong", () => {
    expect(getClientIp(makeReq({}))).toBe("unknown")
    expect(getClientIp(makeReq({ "x-forwarded-for": "   " }))).toBe("unknown")
  })
})

describe("checkRateLimit()", () => {
  beforeEach(() => {
    mockExecute.mockReset()
    vi.spyOn(console, "error").mockImplementation(() => {})
    // Reset penanda inisialisasi tabel agar urutan mock deterministik.
    ;(global as unknown as { rateLimitInitialized: boolean }).rateLimitInitialized =
      false
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("mengizinkan request saat count masih di bawah limit", async () => {
    mockDbSuccess(3)
    const res = await checkRateLimit({ key: "k", limit: 5, windowSeconds: 60 })
    expect(res.allowed).toBe(true)
    expect(res.remaining).toBe(2)
  })

  it("menolak request saat count melewati limit", async () => {
    mockDbSuccess(6)
    const res = await checkRateLimit({ key: "k", limit: 5, windowSeconds: 60 })
    expect(res.allowed).toBe(false)
    expect(res.remaining).toBe(0)
  })

  it("fail-open (default) saat DB error — request tetap diizinkan", async () => {
    mockExecute.mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:3306"))
    const res = await checkRateLimit({ key: "k", limit: 5, windowSeconds: 60 })
    expect(res.allowed).toBe(true)
  })

  it("fail-closed saat DB error & failClosed=true — request ditolak", async () => {
    mockExecute.mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:3306"))
    const res = await checkRateLimit({
      key: "k",
      limit: 5,
      windowSeconds: 60,
      failClosed: true,
    })
    expect(res.allowed).toBe(false)
    expect(res.remaining).toBe(0)
  })
})

describe("checkRateLimitPreset()", () => {
  beforeEach(() => {
    mockExecute.mockReset()
    mockExecute.mockRejectedValue(new Error("ECONNREFUSED"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    ;(global as unknown as { rateLimitInitialized: boolean }).rateLimitInitialized =
      false
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("scope 'login' fail-closed (keamanan) saat DB error", async () => {
    const res = await checkRateLimitPreset({
      req: makeReq({ "x-real-ip": "1.1.1.1" }),
      scope: "login",
    })
    expect(res.allowed).toBe(false)
  })

  it("scope 'public' fail-open saat DB error", async () => {
    const res = await checkRateLimitPreset({
      req: makeReq({ "x-real-ip": "1.1.1.1" }),
      scope: "public",
    })
    expect(res.allowed).toBe(true)
  })
})

describe("rateLimitErrorResponse()", () => {
  it("mengembalikan status 429 dengan header Retry-After", async () => {
    const res = rateLimitErrorResponse(new Date(Date.now() + 30_000))
    expect(res.status).toBe(429)
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1)

    const body = (await res.json()) as { success: boolean }
    expect(body.success).toBe(false)
  })

  it("tetap memberi Retry-After valid tanpa argumen", () => {
    const res = rateLimitErrorResponse()
    expect(res.status).toBe(429)
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1)
  })
})

describe("checkMemoryRateLimit() & checkMemoryRateLimitPreset()", () => {
  it("mengizinkan hingga limit lalu memblokir tanpa query DB", () => {
    const key = `test-mem-${Date.now()}-${Math.random()}`
    const r1 = checkMemoryRateLimit({ key, limit: 2, windowSeconds: 60 })
    const r2 = checkMemoryRateLimit({ key, limit: 2, windowSeconds: 60 })
    const r3 = checkMemoryRateLimit({ key, limit: 2, windowSeconds: 60 })

    expect(r1.allowed).toBe(true)
    expect(r1.remaining).toBe(1)
    expect(r2.allowed).toBe(true)
    expect(r2.remaining).toBe(0)
    expect(r3.allowed).toBe(false)
    expect(r3.remaining).toBe(0)
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it("tidak saling memblokir antar siswa berbeda di balik 1 IP WiFi sekolah", () => {
    const sharedWifiReq = makeReq({ "x-forwarded-for": "103.10.20.30" })
    const suffixA = `siswa-a-${Date.now()}`
    const suffixB = `siswa-b-${Date.now()}`

    for (let i = 0; i < 30; i++) {
      const resA = checkMemoryRateLimitPreset({
        req: sharedWifiReq,
        scope: "qr-scan",
        suffix: suffixA,
      })
      expect(resA.allowed).toBe(true)
    }

    // Siswa A sudah habis jatah 30/menit
    const blockedA = checkMemoryRateLimitPreset({
      req: sharedWifiReq,
      scope: "qr-scan",
      suffix: suffixA,
    })
    expect(blockedA.allowed).toBe(false)

    // Siswa B dari IP yang sama tetap diizinkan
    const allowedB = checkMemoryRateLimitPreset({
      req: sharedWifiReq,
      scope: "qr-scan",
      suffix: suffixB,
    })
    expect(allowedB.allowed).toBe(true)
  })
})
