/**
 * lib/db.ts
 * MySQL connection pool (mysql2/promise).
 * Semua query ke DB harus lewat getPool() atau query().
 *
 * Env yang dibutuhkan:
 *   MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE
 */

import mysql from "mysql2/promise"

/**
 * P8.3 — Penyimpanan pool global (SINGLETON).
 *
 * Root cause pool ganda: `proxy.ts` (runtime Node.js, Next 16) dan route handler
 * di-bundle TERPISAH, sehingga modul ini dievaluasi >1 kali dan `let pool` di
 * scope modul menghasilkan >1 pool. Menyimpan pool di `globalThis` (per proses)
 * membuat SEMUA bundle/instance modul berbagi SATU pool.
 *
 * `Symbol.for` dipakai agar key:
 *  - stabil lintas evaluasi modul & HMR,
 *  - collision-safe (registry simbol global dengan namespace unik).
 * Yang disimpan HANYA objek pool — tidak ada kredensial tambahan di globalThis.
 */
export const DB_POOL_GLOBAL_KEY = Symbol.for("absen-rohis.db.mysqlPool")

const globalForDb = globalThis as unknown as Record<
  symbol,
  mysql.Pool | undefined
>

/**
 * Nilai pool yang sudah divalidasi & di-clamp.
 * Dipisah sebagai fungsi murni agar dapat diuji tanpa koneksi MySQL nyata.
 */
export interface ResolvedPoolConfig {
  connectionLimit: number
  maxIdle: number
  idleTimeout: number
  queueLimit: number
  connectTimeout: number
}

/**
 * Resolusi konfigurasi pool dari environment (P7.5).
 *
 * Catatan penting: `maxIdle` WAJIB `< connectionLimit` agar mysql2
 * mengaktifkan reaper koneksi idle (lihat node_modules/mysql2/lib/base/pool.js).
 */
export function resolvePoolConfig(
  env: NodeJS.ProcessEnv = process.env
): ResolvedPoolConfig {
  // Kapasitas burst (peak). JANGAN diturunkan tanpa mengetahui `max_connections`
  // akun MySQL provider — nilai produksi ditandai NOT VERIFIED.
  const envLimit = parseInt(env.MYSQL_CONNECTION_LIMIT ?? "50", 10)
  const connectionLimit =
    Number.isFinite(envLimit) && envLimit > 0 ? Math.min(envLimit, 500) : 50

  const envQueueLimit = parseInt(env.MYSQL_QUEUE_LIMIT ?? "5000", 10)
  const queueLimit =
    Number.isFinite(envQueueLimit) && envQueueLimit > 0 ? envQueueLimit : 5000

  // P7.5 — Idle connection reaping.
  // mysql2 HANYA menjalankan reaper idle bila `maxIdle < connectionLimit`.
  // Default lama (`maxIdle` = connectionLimit = 50) membuat reaper mati sehingga
  // koneksi idle menumpuk dan tidak pernah ditutup. Di sini `maxIdle` dipisah
  // dari connectionLimit (default kecil) agar koneksi idle dilepas kembali setelah
  // `idleTimeout`, TANPA menurunkan `connectionLimit` (kapasitas burst tetap).
  const envMaxIdle = parseInt(env.MYSQL_MAX_IDLE ?? "", 10)
  const desiredMaxIdle =
    Number.isFinite(envMaxIdle) && envMaxIdle >= 0
      ? envMaxIdle
      : Math.min(10, Math.max(connectionLimit - 1, 0))
  const maxIdle = Math.min(desiredMaxIdle, Math.max(connectionLimit - 1, 0))

  const envIdleTimeout = parseInt(env.MYSQL_IDLE_TIMEOUT_MS ?? "60000", 10)
  const idleTimeout =
    Number.isFinite(envIdleTimeout) && envIdleTimeout >= 1000
      ? envIdleTimeout
      : 60000

  const envConnectTimeout = parseInt(
    env.MYSQL_CONNECT_TIMEOUT_MS ?? "10000",
    10
  )
  const connectTimeout =
    Number.isFinite(envConnectTimeout) && envConnectTimeout > 0
      ? envConnectTimeout
      : 10000

  return {
    connectionLimit,
    maxIdle,
    idleTimeout,
    queueLimit,
    connectTimeout,
  }
}

function createPool(): mysql.Pool {
  const host = process.env.MYSQL_HOST ?? "localhost"
  const port = parseInt(process.env.MYSQL_PORT ?? "3306", 10)
  const user = process.env.MYSQL_USER ?? "root"
  const password = process.env.MYSQL_PASSWORD ?? ""
  const database = process.env.MYSQL_DATABASE ?? "absen_rohis"

  if (process.env.NODE_ENV === "production") {
    // Fail-safe: production TIDAK boleh jatuh ke fallback kredensial/DB.
    if (!process.env.MYSQL_DATABASE) {
      throw new Error(
        "[DB] MYSQL_DATABASE wajib diisi di environment production."
      )
    }
    if (!process.env.MYSQL_USER) {
      throw new Error("[DB] MYSQL_USER wajib diisi di environment production.")
    }
  } else if (!process.env.MYSQL_DATABASE) {
    console.warn(
      "[DB] MYSQL_DATABASE tidak diset, menggunakan default 'absen_rohis'"
    )
  }

  const { connectionLimit, maxIdle, idleTimeout, queueLimit, connectTimeout } =
    resolvePoolConfig()

  const newPool = mysql.createPool({
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit,
    maxIdle,
    idleTimeout,
    queueLimit,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    timezone: "+07:00", // WIB
    dateStrings: true, // kembalikan DATE/DATETIME sebagai string, bukan Date object
    supportBigNumbers: true,
    bigNumberStrings: false,
    charset: "utf8mb4",
    connectTimeout,
  })

  console.log(
    `[DB] Pool MySQL dibuat: db=${database}, connectionLimit=${connectionLimit}, ` +
      `maxIdle=${maxIdle}, idleTimeout=${idleTimeout}ms, ` +
      `queueLimit=${queueLimit}, connectTimeout=${connectTimeout}ms`
  )
  return newPool
}

export function getPool(): mysql.Pool {
  // Satu proses Node.js → satu pool, apa pun bundle/instance modul yang memanggil.
  // Berlaku identik untuk production maupun development (HMR): keduanya membaca
  // & menulis slot globalThis yang sama.
  const existing = globalForDb[DB_POOL_GLOBAL_KEY]
  if (existing) return existing

  const created = createPool()
  globalForDb[DB_POOL_GLOBAL_KEY] = created
  return created
}

/** Jalankan query raw dengan parameter. */
type DbExecuteValues = NonNullable<Parameters<mysql.Pool["execute"]>[1]>

/** Jalankan query raw dengan parameter. */
export async function query<T = Record<string, unknown>[]>(
  sql: string,
  params?: unknown[]
): Promise<T> {
  const p = getPool()
  const [rows] = await p.execute(sql, (params ?? []) as DbExecuteValues)
  return rows as T
}

/** Jalankan query dan kembalikan baris pertama atau null. */
export async function queryOne<T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
): Promise<T | null> {
  const rows = await query<T[]>(sql, params)
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null
}

/**
 * P8/T3 — Error khusus: koneksi tidak diperoleh dalam batas waktu.
 * Dibedakan dari error MySQL lain agar caller dapat memetakan ke 503
 * (server sibuk) tanpa membingungkannya dengan error koneksi/SQL.
 */
export class PoolAcquireTimeoutError extends Error {
  readonly timeoutMs: number
  constructor(timeoutMs: number) {
    super(
      `[DB] Gagal memperoleh koneksi dari pool dalam ${timeoutMs}ms (pool penuh / DB tidak merespons).`
    )
    this.name = "PoolAcquireTimeoutError"
    this.timeoutMs = timeoutMs
  }
}

/** Batas waktu menunggu koneksi dari pool (default 10 detik). */
export function resolveAcquireTimeoutMs(
  env: NodeJS.ProcessEnv = process.env
): number {
  const v = parseInt(env.MYSQL_ACQUIRE_TIMEOUT_MS ?? "10000", 10)
  return Number.isFinite(v) && v > 0 ? v : 10000
}

/**
 * P8/T3 — Ambil koneksi dari pool DENGAN batas waktu.
 *
 * mysql2 tidak menyediakan acquire timeout (queue `waitForConnections` bisa
 * menunggu tanpa batas). Race dilakukan terhadap timer; bila timeout menang,
 * koneksi yang datang terlambat DI-DESTROY (bukan release) agar:
 *  - tidak pernah dikembalikan dua kali (leak),
 *  - dihapus dari `_allConnections` sehingga pool membuat yang baru.
 *
 * `destroy()` pada koneksi yang belum pernah dipakai aman: mysql2 menutup
 * socket dan membuang objek dari pool.
 */
export async function acquireConnectionWithTimeout(
  pool: Pick<mysql.Pool, "getConnection">,
  timeoutMs: number
): Promise<mysql.PoolConnection> {
  const pending = pool.getConnection()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new PoolAcquireTimeoutError(timeoutMs)),
      timeoutMs
    )
  })

  try {
    return await Promise.race([pending, timeoutPromise])
  } catch (err) {
    // Koneksi bisa SUDAH diperoleh sesaat setelah timeout → pastikan
    // tidak bocor: destroy dan biarkan pool menggantinya.
    pending.then(
      (conn) => {
        try {
          conn.destroy()
        } catch {
          /* koneksi mungkin sudah mati — abaikan */
        }
      },
      () => {
        /* getConnection sendiri gagal — tidak ada yang perlu dibersihkan */
      }
    )
    throw err
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Jalankan beberapa query dalam satu transaksi MySQL pada SATU koneksi.
 * BEGIN → fn(conn) → COMMIT; jika fn melempar error → ROLLBACK.
 * Koneksi selalu dilepas (release) melalui finally.
 *
 * P8/T3: dipisah sebagai `runTransactionOnPool` (menerima pool apa pun)
 * agar dapat diuji unit tanpa MySQL nyata; `withTransaction` hanyalah
 * wrapper yang memakai pool aplikasi.
 */
export async function runTransactionOnPool<T>(
  pool: Pick<mysql.Pool, "getConnection">,
  acquireTimeoutMs: number,
  fn: (conn: mysql.PoolConnection) => Promise<T>
): Promise<T> {
  const conn = await acquireConnectionWithTimeout(pool, acquireTimeoutMs)
  try {
    await conn.beginTransaction()
    const result = await fn(conn)
    await conn.commit()
    return result
  } catch (err) {
    try {
      await conn.rollback()
    } catch (rollbackErr) {
      console.error("[DB] ROLLBACK gagal:", rollbackErr)
    }
    throw err
  } finally {
    conn.release()
  }
}

export async function withTransaction<T>(
  fn: (conn: mysql.PoolConnection) => Promise<T>
): Promise<T> {
  return runTransactionOnPool(getPool(), resolveAcquireTimeoutMs(), fn)
}

/** Escape identifier (nama tabel / kolom). Minimal escaping, hanya izinkan [a-zA-Z0-9_]. */
export function escapeId(id: string): string {
  if (!/^[a-zA-Z0-9_]+$/.test(id)) {
    throw new Error(`Invalid SQL identifier: "${id}"`)
  }
  return `\`${id}\``
}
