/**
 * ⚙️ KONFIGURASI SERVER-SIDE
 * Hanya untuk dipanggil di server-side!
 */

import { queryOne } from "./db"
import { DEFAULT_CONFIG, type TestConfig } from "./client-config"
import type { Json } from "./supabase-types"

function isJsonObject(v: Json): v is { [key: string]: Json | undefined } {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/**
 * Mendapatkan konfigurasi dari Database (Server-side safe)
 */
export async function getGlobalConfig(): Promise<TestConfig> {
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
  } catch {
    return DEFAULT_CONFIG
  }
}
