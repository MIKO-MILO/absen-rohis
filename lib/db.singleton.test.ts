import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { DB_POOL_GLOBAL_KEY } from "@/lib/db"

/**
 * P8.3 — Bukti pool SINGLETON per proses (tanpa koneksi MySQL nyata).
 *
 * `mysql2/promise` di-mock agar `createPool` dapat dihitung. Dua instance modul
 * `lib/db.ts` (kasus nyata: bundle `proxy` vs bundle route handler) disimulasikan
 * dengan `vi.resetModules()` lalu `import()` ulang — modul dievaluasi ulang,
 * namun `globalThis` (dan registry `Symbol.for`) tetap satu proses.
 *
 * Invarian yang dibuktikan:
 *  1. Import modul berulang tidak membuat pool baru.
 *  2. Dua jalur modul memakai pool yang sama.
 *  3. `connectionLimit` berlaku untuk satu pool.
 *  4. `withTransaction` tetap benar (commit & rollback).
 *  5. Acquire timeout tetap berfungsi.
 *  6. Koneksi tetap dilepas (release), tidak bocor.
 *  7. Pool tidak dibuat ulang saat pemulihan DB maupun per request.
 */

const createPoolMock = vi.fn()

vi.mock("mysql2/promise", () => ({
  default: {
    createPool: (...args: unknown[]) => createPoolMock(...args),
  },
}))

function makeFakePool() {
  const conn = {
    beginTransaction: vi.fn(async () => {}),
    commit: vi.fn(async () => {}),
    rollback: vi.fn(async () => {}),
    release: vi.fn(() => {}),
    destroy: vi.fn(() => {}),
    execute: vi.fn(async () => [[], []]),
    query: vi.fn(async () => [[], []]),
  }
  const pool = {
    getConnection: vi.fn(async () => conn),
    execute: vi.fn(async () => [[], []]),
    query: vi.fn(async () => [[], []]),
  }
  return { pool, conn }
}

const globalStore = () =>
  globalThis as unknown as Record<symbol, unknown>

function resetGlobalPool(): void {
  delete globalStore()[DB_POOL_GLOBAL_KEY]
}

async function withEnv<T>(
  vars: Record<string, string>,
  run: () => Promise<T>
): Promise<T> {
  const prev: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k]
    process.env[k] = v
  }
  try {
    return await run()
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

describe("P8.3 pool singleton (globalThis)", () => {
  beforeEach(() => {
    vi.resetModules()
    createPoolMock.mockReset()
    resetGlobalPool()
  })

  afterEach(() => {
    resetGlobalPool()
    vi.restoreAllMocks()
  })

  it("import modul berulang kali tidak membuat pool baru (tepat 1 pool)", async () => {
    const fake = makeFakePool()
    createPoolMock.mockReturnValue(fake.pool)

    const first = await import("@/lib/db")
    const p1 = first.getPool()

    // Evaluasi ulang modul (simulasi bundle/HMR berbeda) — globalThis sama.
    vi.resetModules()
    const second = await import("@/lib/db")
    const p2 = second.getPool()

    expect(p1).toBe(p2)
    expect(createPoolMock).toHaveBeenCalledTimes(1)
  })

  it("dua jalur modul (proxy vs route) memakai pool yang sama", async () => {
    const fake = makeFakePool()
    createPoolMock.mockReturnValue(fake.pool)

    // Jalur A — "bundle proxy"
    const proxyBundle = await import("@/lib/db")
    const fromProxy = proxyBundle.getPool()

    // Jalur B — "bundle route handler", instance modul terpisah
    vi.resetModules()
    const routeBundle = await import("@/lib/db")
    const fromRoute = routeBundle.getPool()

    expect(fromProxy).toBe(fromRoute)
    expect(createPoolMock).toHaveBeenCalledTimes(1)
  })

  it("connectionLimit diambil dari env & berlaku untuk satu pool", async () => {
    await withEnv({ MYSQL_CONNECTION_LIMIT: "10" }, async () => {
      const fake = makeFakePool()
      createPoolMock.mockReturnValue(fake.pool)

      const db = await import("@/lib/db")
      db.getPool()
      db.getPool() // panggilan kedua TIDAK membuat pool baru

      expect(createPoolMock).toHaveBeenCalledTimes(1)
      const arg = createPoolMock.mock.calls[0][0] as { connectionLimit: number }
      expect(arg.connectionLimit).toBe(10)
    })
  })

  it("getPool tidak membuat pool baru per request (100 panggilan → 1 pool)", async () => {
    const fake = makeFakePool()
    createPoolMock.mockReturnValue(fake.pool)

    const db = await import("@/lib/db")
    const pools = new Set(Array.from({ length: 100 }, () => db.getPool()))

    expect(pools.size).toBe(1)
    expect(createPoolMock).toHaveBeenCalledTimes(1)
  })

  it("query() memakai pool singleton (execute pada pool yang sama)", async () => {
    const fake = makeFakePool()
    createPoolMock.mockReturnValue(fake.pool)

    const db = await import("@/lib/db")
    await db.query("SELECT 1")
    await db.queryOne("SELECT 1")

    expect(createPoolMock).toHaveBeenCalledTimes(1)
    expect(fake.pool.execute).toHaveBeenCalledTimes(2)
  })

  it("withTransaction memakai pool singleton: commit + release tepat 1x", async () => {
    const fake = makeFakePool()
    createPoolMock.mockReturnValue(fake.pool)

    const db = await import("@/lib/db")
    const result = await db.withTransaction(async (c) => {
      expect(c).toBe(fake.conn)
      return "OK"
    })

    expect(result).toBe("OK")
    expect(createPoolMock).toHaveBeenCalledTimes(1)
    expect(fake.conn.beginTransaction).toHaveBeenCalledTimes(1)
    expect(fake.conn.commit).toHaveBeenCalledTimes(1)
    expect(fake.conn.release).toHaveBeenCalledTimes(1)
    expect(fake.conn.destroy).not.toHaveBeenCalled()
  })

  it("withTransaction rollback saat error & tetap release koneksi", async () => {
    const fake = makeFakePool()
    createPoolMock.mockReturnValue(fake.pool)

    const db = await import("@/lib/db")
    await expect(
      db.withTransaction(async () => {
        throw new Error("gagal bisnis")
      })
    ).rejects.toThrow("gagal bisnis")

    expect(fake.conn.rollback).toHaveBeenCalledTimes(1)
    expect(fake.conn.commit).not.toHaveBeenCalled()
    expect(fake.conn.release).toHaveBeenCalledTimes(1)
  })

  it("acquire timeout lewat pool singleton → PoolAcquireTimeoutError, tanpa begin", async () => {
    await withEnv({ MYSQL_ACQUIRE_TIMEOUT_MS: "20" }, async () => {
      const hangPool = { getConnection: vi.fn(() => new Promise(() => {})) }
      createPoolMock.mockReturnValue(hangPool)

      const db = await import("@/lib/db")
      const fn = vi.fn(async () => "TIDAK BOLEH JALAN")

      await expect(db.withTransaction(fn)).rejects.toBeInstanceOf(
        db.PoolAcquireTimeoutError
      )
      expect(fn).not.toHaveBeenCalled()
      expect(hangPool.getConnection).toHaveBeenCalledTimes(1)
    })
  })

  it("recovery: pool gagal (DB mati) lalu sukses → pool TIDAK dibuat ulang", async () => {
    let up = false
    const fake = makeFakePool()
    const flakyPool = {
      getConnection: vi.fn(async () => {
        if (!up) throw new Error("ECONNREFUSED")
        return fake.conn
      }),
    }
    createPoolMock.mockReturnValue(flakyPool)

    const db = await import("@/lib/db")
    await expect(db.withTransaction(async () => 1)).rejects.toThrow(
      "ECONNREFUSED"
    )

    up = true
    await expect(db.withTransaction(async () => "pulih")).resolves.toBe("pulih")

    expect(createPoolMock).toHaveBeenCalledTimes(1)
    expect(fake.conn.beginTransaction).toHaveBeenCalledTimes(1)
    expect(fake.conn.release).toHaveBeenCalledTimes(1)
  })
})
