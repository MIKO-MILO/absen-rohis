import { describe, it, expect, vi } from "vitest"
import type mysql from "mysql2/promise"
import {
  PoolAcquireTimeoutError,
  acquireConnectionWithTimeout,
  runTransactionOnPool,
} from "@/lib/db"

/**
 * P8.3 — Uji POOL EXHAUSTION terkontrol pada TEST environment (tanpa MySQL nyata).
 *
 * Pool tiruan MEMODELKAN perilaku mysql2: `connectionLimit` + antrean tunggu.
 * Batas kecil (`limit = 2`) dipakai sesuai instruksi — konfigurasi production
 * TIDAK diubah.
 *
 * Yang dibuktikan:
 *  1. Semua koneksi terpakai → request tambahan MASUK ANTREAN.
 *  2. Acquire timeout terjadi saat antrean menunggu (PoolAcquireTimeoutError).
 *  3. Koneksi yang datang terlambat DI-DESTROY (bukan release) → tidak bocor.
 *  4. Setelah koneksi dilepas, acquire berikutnya sukses (pool pulih).
 *  5. Transaksi konkuren selesai tanpa deadlock; semua koneksi kembali (active 0).
 */

type PoolConnection = mysql.PoolConnection

interface LimitedPool {
  pool: Pick<mysql.Pool, "getConnection">
  readonly active: number
  readonly queued: number
  stats: { acquire: number; release: number; destroy: number }
}

/** Pool tiruan dengan batas koneksi + antrean, meniru mysql2. */
function createLimitedPool(limit: number): LimitedPool {
  let active = 0
  const queue: Array<(c: PoolConnection) => void> = []
  const stats = { acquire: 0, release: 0, destroy: 0 }

  function makeConn(): PoolConnection {
    let held = true
    const conn = {
      beginTransaction: vi.fn(async () => {}),
      commit: vi.fn(async () => {}),
      rollback: vi.fn(async () => {}),
      execute: vi.fn(async () => [[], []]),
      release: vi.fn(() => {
        if (!held) return
        held = false
        active -= 1
        stats.release += 1
        dispatch()
      }),
      destroy: vi.fn(() => {
        if (!held) return
        held = false
        active -= 1
        stats.destroy += 1
        dispatch()
      }),
    } as unknown as PoolConnection
    return conn
  }

  function dispatch(): void {
    while (active < limit && queue.length > 0) {
      const resolve = queue.shift()
      if (!resolve) break
      active += 1
      resolve(makeConn())
    }
  }

  const pool = {
    getConnection: vi.fn(() => {
      stats.acquire += 1
      if (active < limit) {
        active += 1
        return Promise.resolve(makeConn())
      }
      return new Promise<PoolConnection>((resolve) => {
        queue.push((c) => resolve(c))
      })
    }),
  } as unknown as Pick<mysql.Pool, "getConnection">

  return {
    pool,
    get active() {
      return active
    },
    get queued() {
      return queue.length
    },
    stats,
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5))

describe("P8.3 pool exhaustion (limit = 2, TEST env)", () => {
  it("semua koneksi terpakai → request tambahan MASUK ANTREAN", async () => {
    const lp = createLimitedPool(2)
    await lp.pool.getConnection()
    await lp.pool.getConnection()
    expect(lp.active).toBe(2)

    // Ketiga & keempat: antre, belum aktif.
    lp.pool.getConnection()
    lp.pool.getConnection()
    await tick()
    expect(lp.active).toBe(2)
    expect(lp.queued).toBe(2)
  })

  it("antrean penuh → acquire timeout (PoolAcquireTimeoutError)", async () => {
    const lp = createLimitedPool(2)
    await lp.pool.getConnection()
    await lp.pool.getConnection()

    await expect(
      acquireConnectionWithTimeout(lp.pool, 30)
    ).rejects.toBeInstanceOf(PoolAcquireTimeoutError)
    expect(lp.queued).toBe(1)
  })

  it("koneksi datang TERLAMBAT setelah timeout → DI-DESTROY, bukan release (tidak bocor)", async () => {
    const lp = createLimitedPool(2)
    const c1 = await lp.pool.getConnection()
    const c2 = await lp.pool.getConnection()

    await expect(
      acquireConnectionWithTimeout(lp.pool, 30)
    ).rejects.toBeInstanceOf(PoolAcquireTimeoutError)

    // Satu koneksi dilepas → antrean dipenuhi; koneksi telat harus di-destroy.
    c1.release()
    await tick()

    expect(lp.stats.destroy).toBe(1)
    expect(lp.stats.release).toBe(1) // hanya c1 yang release; telat tidak di-release
    expect(lp.active).toBe(1) // c2 masih dipegang
    c2.release()
    expect(lp.active).toBe(0)
  })

  it("setelah koneksi dilepas → acquire berikutnya sukses (pool pulih)", async () => {
    const lp = createLimitedPool(2)
    const c1 = await lp.pool.getConnection()
    await lp.pool.getConnection()

    const pending = lp.pool.getConnection() // antre
    await tick()
    expect(lp.queued).toBe(1)

    c1.release()
    const c3 = await pending
    expect(c3).toBeDefined()
    expect(lp.queued).toBe(0)
    expect(lp.active).toBe(2)
  })

  it("transaksi konkuren (limit 2) selesai tanpa deadlock; semua koneksi kembali", async () => {
    const lp = createLimitedPool(2)
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        runTransactionOnPool(lp.pool, 1000, async () => "ok")
      )
    )
    expect(results).toEqual(["ok", "ok", "ok", "ok", "ok"])
    expect(lp.active).toBe(0)
    expect(lp.stats.release).toBe(5)
    expect(lp.stats.destroy).toBe(0)
    expect(lp.stats.acquire).toBe(5)
  })
})
