import { describe, it, expect } from "vitest"
import { resolvePoolConfig } from "@/lib/db"

/**
 * P7.5 — Verifikasi resolusi konfigurasi MySQL connection pool.
 * Menguji tanpa koneksi MySQL nyata (fungsi murni).
 *
 * Invarian utama: `maxIdle < connectionLimit` agar mysql2 mengaktifkan
 * reaper koneksi idle (lihat node_modules/mysql2/lib/base/pool.js).
 */
const env = (o: Record<string, string>): NodeJS.ProcessEnv =>
  o as NodeJS.ProcessEnv

describe("resolvePoolConfig (P7.5)", () => {
  it("default: connectionLimit=50, maxIdle=10 (< limit) sehingga reaper aktif", () => {
    const cfg = resolvePoolConfig(env({}))
    expect(cfg.connectionLimit).toBe(50)
    expect(cfg.maxIdle).toBe(10)
    expect(cfg.maxIdle).toBeLessThan(cfg.connectionLimit)
    expect(cfg.idleTimeout).toBe(60000)
    expect(cfg.queueLimit).toBe(5000)
    expect(cfg.connectTimeout).toBe(10000)
  })

  it("maxIdle selalu < connectionLimit untuk berbagai nilai limit", () => {
    for (const limit of ["1", "2", "3", "10", "15", "50", "100"]) {
      const cfg = resolvePoolConfig(env({ MYSQL_CONNECTION_LIMIT: limit }))
      expect(cfg.maxIdle).toBeLessThan(cfg.connectionLimit)
      expect(cfg.maxIdle).toBeGreaterThanOrEqual(0)
    }
  })

  it("connectionLimit kecil (1) → maxIdle 0 (tidak negatif, reaper tetap aktif)", () => {
    const cfg = resolvePoolConfig(env({ MYSQL_CONNECTION_LIMIT: "1" }))
    expect(cfg.connectionLimit).toBe(1)
    expect(cfg.maxIdle).toBe(0)
    expect(cfg.maxIdle).toBeLessThan(cfg.connectionLimit)
  })

  it("MYSQL_MAX_IDLE eksplisit yang >= limit di-clamp ke limit-1", () => {
    const cfg = resolvePoolConfig(
      env({ MYSQL_CONNECTION_LIMIT: "20", MYSQL_MAX_IDLE: "100" })
    )
    expect(cfg.maxIdle).toBe(19)
    expect(cfg.maxIdle).toBeLessThan(cfg.connectionLimit)
  })

  it("MYSQL_MAX_IDLE eksplisit yang valid dipakai apa adanya", () => {
    const cfg = resolvePoolConfig(
      env({ MYSQL_CONNECTION_LIMIT: "50", MYSQL_MAX_IDLE: "5" })
    )
    expect(cfg.maxIdle).toBe(5)
  })

  it("connectionLimit dibatasi maksimum 500", () => {
    const cfg = resolvePoolConfig(env({ MYSQL_CONNECTION_LIMIT: "9999" }))
    expect(cfg.connectionLimit).toBe(500)
  })

  it("nilai tidak valid / kosong jatuh ke default aman", () => {
    const cfg = resolvePoolConfig(
      env({
        MYSQL_CONNECTION_LIMIT: "abc",
        MYSQL_MAX_IDLE: "xyz",
        MYSQL_IDLE_TIMEOUT_MS: "0",
        MYSQL_QUEUE_LIMIT: "-5",
        MYSQL_CONNECT_TIMEOUT_MS: "not-a-number",
      })
    )
    expect(cfg.connectionLimit).toBe(50)
    expect(cfg.maxIdle).toBe(10)
    expect(cfg.idleTimeout).toBe(60000)
    expect(cfg.queueLimit).toBe(5000)
    expect(cfg.connectTimeout).toBe(10000)
  })

  it("override env valid (idleTimeout, queueLimit, connectTimeout) dipakai", () => {
    const cfg = resolvePoolConfig(
      env({
        MYSQL_IDLE_TIMEOUT_MS: "30000",
        MYSQL_QUEUE_LIMIT: "1000",
        MYSQL_CONNECT_TIMEOUT_MS: "5000",
      })
    )
    expect(cfg.idleTimeout).toBe(30000)
    expect(cfg.queueLimit).toBe(1000)
    expect(cfg.connectTimeout).toBe(5000)
  })

  it("idleTimeout < 1000 dianggap tidak valid → default 60000", () => {
    const cfg = resolvePoolConfig(env({ MYSQL_IDLE_TIMEOUT_MS: "500" }))
    expect(cfg.idleTimeout).toBe(60000)
  })
})
