import { describe, it, expect, vi, afterEach } from "vitest"
import type mysql from "mysql2/promise"
import {
  PoolAcquireTimeoutError,
  acquireConnectionWithTimeout,
  resolveAcquireTimeoutMs,
  runTransactionOnPool,
} from "@/lib/db"

/**
 * P8/T3 — Unit test lifecycle transaksi TANPA MySQL nyata.
 *
 * Diuji:
 *  1. Sukses   : begin → fn → commit → release (tepat 1x).
 *  2. Error fn : rollback → release, error diteruskan.
 *  3. Timeout  : acquire > batas → PoolAcquireTimeoutError, koneksi telat
 *                DI-DESTROY (tidak bocor), transaksi tidak jalan.
 *  4. Rollback gagal → error asli tetap diteruskan, koneksi tetap release.
 *  5. Pemulihan: pool sempat gagal (DB mati) lalu sukses → transaksi berikut jalan.
 */

type PoolConnection = mysql.PoolConnection

function fakeConnection(overrides: Partial<PoolConnection> = {}) {
  const conn = {
    beginTransaction: vi.fn(async () => {}),
    commit: vi.fn(async () => {}),
    rollback: vi.fn(async () => {}),
    release: vi.fn(() => {}),
    destroy: vi.fn(() => {}),
    execute: vi.fn(async () => [[], []]),
    ...overrides,
  } as unknown as PoolConnection & Record<string, ReturnType<typeof vi.fn>>
  return conn
}

function fakePool(handler: () => Promise<PoolConnection>) {
  return { getConnection: vi.fn(handler) } as unknown as Pick<
    mysql.Pool,
    "getConnection"
  >
}

describe("resolveAcquireTimeoutMs", () => {
  const env = (o: Record<string, string>): NodeJS.ProcessEnv =>
    o as unknown as NodeJS.ProcessEnv

  it("default 10000ms; env valid dipakai; nilai tidak valid jatuh ke default", () => {
    expect(resolveAcquireTimeoutMs(env({}))).toBe(10000)
    expect(
      resolveAcquireTimeoutMs(env({ MYSQL_ACQUIRE_TIMEOUT_MS: "5000" }))
    ).toBe(5000)
    expect(
      resolveAcquireTimeoutMs(env({ MYSQL_ACQUIRE_TIMEOUT_MS: "abc" }))
    ).toBe(10000)
    expect(
      resolveAcquireTimeoutMs(env({ MYSQL_ACQUIRE_TIMEOUT_MS: "0" }))
    ).toBe(10000)
  })
})

describe("acquireConnectionWithTimeout", () => {
  it("mengembalikan koneksi langsung jika cepat", async () => {
    const conn = fakeConnection()
    const pool = fakePool(async () => conn)
    const got = await acquireConnectionWithTimeout(pool, 1000)
    expect(got).toBe(conn)
  })

  it("timeout → PoolAcquireTimeoutError; koneksi telat di-destroy, bukan release", async () => {
    let resolveConn: (c: PoolConnection) => void = () => {}
    const lateConn = fakeConnection()
    const pool = fakePool(
      () => new Promise<PoolConnection>((r) => (resolveConn = r))
    )

    const promise = acquireConnectionWithTimeout(pool, 20)
    await expect(promise).rejects.toBeInstanceOf(PoolAcquireTimeoutError)

    // Koneksi datang SETELAH timeout → harus di-destroy
    resolveConn(lateConn)
    await new Promise((r) => setTimeout(r, 10))
    expect(lateConn.destroy).toHaveBeenCalled()
    expect(lateConn.release).not.toHaveBeenCalled()
  })

  it("getConnection gagal (DB mati) → error diteruskan apa adanya", async () => {
    const pool = fakePool(async () => {
      throw new Error("ECONNREFUSED")
    })
    await expect(acquireConnectionWithTimeout(pool, 1000)).rejects.toThrow(
      "ECONNREFUSED"
    )
  })
})

describe("runTransactionOnPool", () => {
  it("sukses: begin → fn → commit → release tepat 1x, tanpa destroy", async () => {
    const conn = fakeConnection()
    const pool = fakePool(async () => conn)
    const result = await runTransactionOnPool(pool, 1000, async (c) => {
      expect(c).toBe(conn)
      return "OK"
    })
    expect(result).toBe("OK")
    expect(conn.beginTransaction).toHaveBeenCalledTimes(1)
    expect(conn.commit).toHaveBeenCalledTimes(1)
    expect(conn.release).toHaveBeenCalledTimes(1)
    expect(conn.destroy).not.toHaveBeenCalled()
  })

  it("fn melempar error → rollback + release, error diteruskan", async () => {
    const conn = fakeConnection()
    const pool = fakePool(async () => conn)
    await expect(
      runTransactionOnPool(pool, 1000, async () => {
        throw new Error("bisnis gagal")
      })
    ).rejects.toThrow("bisnis gagal")
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(conn.release).toHaveBeenCalledTimes(1)
  })

  it("rollback juga gagal → error ASLI yang diteruskan, koneksi tetap release", async () => {
    const conn = fakeConnection({
      rollback: vi.fn(async () => {
        throw new Error("rollback gagal")
      }),
    })
    const pool = fakePool(async () => conn)
    await expect(
      runTransactionOnPool(pool, 1000, async () => {
        throw new Error("error asli")
      })
    ).rejects.toThrow("error asli")
    expect(conn.release).toHaveBeenCalledTimes(1)
  })

  it("pool penuh → acquire timeout → fn TIDAK dijalankan, tidak ada begin", async () => {
    const pool = fakePool(
      () => new Promise<PoolConnection>(() => {} /* hang selamanya */)
    )
    const fn = vi.fn(async () => "TIDAK BOLEH JALAN")
    await expect(runTransactionOnPool(pool, 30, fn)).rejects.toBeInstanceOf(
      PoolAcquireTimeoutError
    )
    expect(fn).not.toHaveBeenCalled()
  })

  it("pemulihan: gagal karena DB mati, lalu sukses → transaksi kedua berjalan normal", async () => {
    let dbUp = false
    const goodConn = fakeConnection()
    const pool = fakePool(async () => {
      if (!dbUp) throw new Error("ECONNREFUSED")
      return goodConn
    })

    await expect(runTransactionOnPool(pool, 200, async () => 1)).rejects.toThrow(
      "ECONNREFUSED"
    )

    dbUp = true
    const result = await runTransactionOnPool(pool, 1000, async () => "pulih")
    expect(result).toBe("pulih")
    expect(goodConn.beginTransaction).toHaveBeenCalledTimes(1)
    expect(goodConn.release).toHaveBeenCalledTimes(1)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})
