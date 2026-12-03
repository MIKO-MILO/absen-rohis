import { describe, it, expect, vi, afterEach } from "vitest"
import {
  fetchWithTimeout,
  FetchTimeoutError,
  NetworkOfflineError,
} from "./fetch-with-timeout"

describe("lib/fetch-with-timeout", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("throws NetworkOfflineError when navigator.onLine is false", async () => {
    vi.stubGlobal("navigator", { onLine: false })
    await expect(fetchWithTimeout("/api/test")).rejects.toBeInstanceOf(
      NetworkOfflineError
    )
  })

  it("throws FetchTimeoutError when request exceeds timeoutMs", async () => {
    vi.stubGlobal("navigator", { onLine: true })
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("Aborted")
              err.name = "AbortError"
              reject(err)
            })
          })
      )
    )

    await expect(fetchWithTimeout("/api/slow", {}, 20)).rejects.toBeInstanceOf(
      FetchTimeoutError
    )
  })

  it("returns Response when fetch resolves within timeout", async () => {
    vi.stubGlobal("navigator", { onLine: true })
    const mockRes = new Response(JSON.stringify({ ok: true }), { status: 200 })
    vi.stubGlobal("fetch", vi.fn(async () => mockRes))

    const res = await fetchWithTimeout("/api/ok", {}, 5000)
    expect(res.status).toBe(200)
  })
})
