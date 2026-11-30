/**
 * lib/db.ts
 * MySQL connection pool (mysql2/promise).
 * Semua query ke DB harus lewat getPool() atau query().
 *
 * Env yang dibutuhkan:
 *   MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE
 */

import mysql from "mysql2/promise"

let pool: mysql.Pool | null = null

// Cegah kebocoran koneksi di Next.js development (HMR)
const globalForDb = global as unknown as { pool: mysql.Pool | undefined }

function createPool(): mysql.Pool {
  const host = process.env.MYSQL_HOST ?? "localhost"
  const port = parseInt(process.env.MYSQL_PORT ?? "3306", 10)
  const user = process.env.MYSQL_USER ?? "root"
  const password = process.env.MYSQL_PASSWORD ?? ""
  const database = process.env.MYSQL_DATABASE ?? "absen_rohis"

  if (!process.env.MYSQL_DATABASE) {
    console.warn(
      "[DB] MYSQL_DATABASE tidak diset, menggunakan default 'absen_rohis'"
    )
  }

  const envLimit = parseInt(process.env.MYSQL_CONNECTION_LIMIT ?? "50", 10)
  const connectionLimit =
    Number.isFinite(envLimit) && envLimit > 0 ? Math.min(envLimit, 200) : 50

  const newPool = mysql.createPool({
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit,
    maxIdle: Math.min(connectionLimit, 20),
    idleTimeout: 60000,
    queueLimit: 500,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    timezone: "+07:00", // WIB
    dateStrings: true, // kembalikan DATE/DATETIME sebagai string, bukan Date object
    supportBigNumbers: true,
    bigNumberStrings: false,
    charset: "utf8mb4",
    connectTimeout: 10000,
  })

  console.log(`[DB] Pool koneksi MySQL dibuat untuk database: ${database}`)
  return newPool
}

export function getPool(): mysql.Pool {
  if (process.env.NODE_ENV === "production") {
    if (!pool) pool = createPool()
    return pool
  }

  // Development: gunakan global untuk menghindari re-creating pool saat HMR
  if (!globalForDb.pool) {
    globalForDb.pool = createPool()
  }
  return globalForDb.pool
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

/** Escape identifier (nama tabel / kolom). Minimal escaping, hanya izinkan [a-zA-Z0-9_]. */
export function escapeId(id: string): string {
  if (!/^[a-zA-Z0-9_]+$/.test(id)) {
    throw new Error(`Invalid SQL identifier: "${id}"`)
  }
  return `\`${id}\``
}
