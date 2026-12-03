/**
 * ⚙️ KONFIGURASI SERVER-SIDE
 * Hanya untuk dipanggil di server-side!
 */

import { queryOne } from "./db"
import { DEFAULT_CONFIG, type TestConfig } from "./client-config"
import type { Json } from "./supabase-types"

const CONFIG_CACHE_TTL_MS = 15_000

let cachedConfig: TestConfig | null = null
let cachedAtMs = 0
let inflightFetch: Promise<TestConfig> | null = null

function isJsonObject(v: Json): v is { [key: string]: Json | undefined } {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

export function invalidateGlobalConfigCache(): void {
  cachedConfig = null
  cachedAtMs = 0
}

async function fetchGlobalConfigFromDb(): Promise<TestConfig> {
  try {
    const row = await queryOne<{
      config: string | Record<string, unknown> | null
    }>("SELECT `config` FROM `system_settings` WHERE `id` = 1 LIMIT 1")

    if (!row || !row.config) return DEFAULT_CONFIG

    // mysql2 otomatis mem-parse kolom JSON menjadi objek JavaScript.
    // Tangani kedua kasus: string (raw) maupun objek (sudah di-parse).
    let parsed: Json
    if (typeof row.config === "string") {
      try {
        parsed = JSON.parse(row.config) as Json
      } catch {
        return DEFAULT_CONFIG
      }
    } else {
      parsed = row.config as Json
    }

    if (!isJsonObject(parsed)) return DEFAULT_CONFIG
    const configObj = parsed as unknown as Partial<TestConfig>
    return { ...DEFAULT_CONFIG, ...configObj }
  } catch (err) {
    // Jangan senyap: config korup/DB gagal harus terlihat di log, tapi
    // tetap fallback ke cache/aman agar request tidak gagal total.
    console.warn("[server-config] Gagal memuat config, memakai fallback:", err)
    return cachedConfig ?? DEFAULT_CONFIG
  }
}

/**
 * Mendapatkan konfigurasi dari Database (Server-side safe) dengan cache TTL 15 detik
 * serta single-flight deduplication agar tidak terjadi cache stampede saat 2.500 user aktif.
 */
export async function getGlobalConfig(): Promise<TestConfig> {
  const now = Date.now()
  if (cachedConfig && now - cachedAtMs < CONFIG_CACHE_TTL_MS) {
    return cachedConfig
  }

  if (!inflightFetch) {
    inflightFetch = fetchGlobalConfigFromDb()
      .then((cfg) => {
        cachedConfig = cfg
        cachedAtMs = Date.now()
        return cfg
      })
      .finally(() => {
        inflightFetch = null
      })
  }

  return inflightFetch
}
