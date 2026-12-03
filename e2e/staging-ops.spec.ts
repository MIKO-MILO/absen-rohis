import { execFileSync } from "child_process"
import fs from "fs"
import { test, expect, request as playwrightRequest } from "@playwright/test"

/**
 * P4 (lanjutan) + P5.5 — Uji operasional staging end-to-end.
 *
 * Safety:
 * - Hanya berjalan dengan .env.staging (MYSQL_DATABASE=absen_rohis_staging, host lokal).
 * - Cleanup hanya menyentuh data dummy staging (user 4/5, token test).
 * - ENABLE_TIME_RESTRICTION dinonaktifkan via API config (sebagai admin) untuk
 *   alur absensi, lalu DIKEMBALIKAN ke true (default produksi: Jumat 12:00-14:00 WIB).
 */

const MYSQL = "C:\\laragon\\bin\\mysql\\mysql-8.0.30-winx64\\bin\\mysql.exe"
const STAGING_PASS = "StagingTest#2026!"
const ORIGIN = { origin: "http://127.0.0.1:3001" }

function loadStagingEnv(): Record<string, string> {
  if (!fs.existsSync(".env.staging")) {
    throw new Error("SAFETY ABORT: .env.staging tidak ditemukan.")
  }
  const env: Record<string, string> = {}
  for (const line of fs.readFileSync(".env.staging", "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) env[m[1].trim()] = m[2].trim()
  }
  if (env.MYSQL_DATABASE !== "absen_rohis_staging") {
    throw new Error(`SAFETY ABORT: MYSQL_DATABASE='${env.MYSQL_DATABASE}'`)
  }
  if (env.MYSQL_HOST !== "127.0.0.1" && env.MYSQL_HOST !== "localhost") {
    throw new Error(`SAFETY ABORT: MYSQL_HOST='${env.MYSQL_HOST}' bukan lokal`)
  }
  return env
}

function sql(statement: string): string {
  return execFileSync(MYSQL, [
    "--host=127.0.0.1",
    "--user=root",
    "--database=absen_rohis_staging",
    "-N",
    "-e",
    statement,
  ]).toString()
}

test.describe("P5.5 Staging Operational E2E", () => {
  let adminCtx: Awaited<ReturnType<typeof playwrightRequest.newContext>>
  let panitiaCtx: Awaited<ReturnType<typeof playwrightRequest.newContext>>
  let siswaCtx: Awaited<ReturnType<typeof playwrightRequest.newContext>>
  let originalTimeRestriction = true

  test.beforeAll(async () => {
    loadStagingEnv()

    // Cleanup data dummy staging (idempoten, aman diulang)
    sql(
      "DELETE FROM `absensi` WHERE `user_id` IN (4,5) AND `tanggal` = CURDATE()"
    )
    sql("DELETE FROM `qr_token` WHERE `token` LIKE 'TOKEN-DZUHUR-%'")

    adminCtx = await playwrightRequest.newContext({ baseURL: "http://127.0.0.1:3001" })
    panitiaCtx = await playwrightRequest.newContext({ baseURL: "http://127.0.0.1:3001" })
    siswaCtx = await playwrightRequest.newContext({ baseURL: "http://127.0.0.1:3001" })

    // Login ketiga role
    const adminLogin = await adminCtx.post("/api/auth/login", {
      headers: ORIGIN,
      data: { identifier: "admin_staging", password: STAGING_PASS },
    })
    expect(adminLogin.status()).toBe(200)

    const panitiaLogin = await panitiaCtx.post("/api/auth/login", {
      headers: ORIGIN,
      data: { identifier: "panitia_staging@test.local", password: STAGING_PASS },
    })
    expect(panitiaLogin.status()).toBe(200)

    const siswaLogin = await siswaCtx.post("/api/auth/login", {
      headers: ORIGIN,
      data: { identifier: "siswa_b@test.local", password: STAGING_PASS },
    })
    expect(siswaLogin.status()).toBe(200)

    // Catat konfigurasi awal, lalu matikan time restriction utk alur absensi
    const cfgRes = await adminCtx.get("/api/config")
    expect(cfgRes.status()).toBe(200)
    const cfg = (await cfgRes.json()) as { ENABLE_TIME_RESTRICTION: boolean }
    originalTimeRestriction = cfg.ENABLE_TIME_RESTRICTION !== false

    const offRes = await adminCtx.post("/api/config", {
      headers: ORIGIN,
      data: { ENABLE_TIME_RESTRICTION: false },
    })
    expect(offRes.status()).toBe(200)
    // Verifikasi state aktual (bukan perubahan — bisa sudah false dari sesi sebelumnya)
    const offVerify = await adminCtx.get("/api/config")
    const offState = (await offVerify.json()) as {
      ENABLE_TIME_RESTRICTION: boolean
    }
    expect(offState.ENABLE_TIME_RESTRICTION).toBe(false)
  })

  test.afterAll(async () => {
    // Pulihkan ENABLE_TIME_RESTRICTION ke true (default produksi)
    try {
      if (adminCtx) {
        const onRes = await adminCtx.post("/api/config", {
          headers: ORIGIN,
          data: { ENABLE_TIME_RESTRICTION: true },
        })
        expect(onRes.status()).toBe(200)
        const verify = await adminCtx.get("/api/config")
        const v = (await verify.json()) as { ENABLE_TIME_RESTRICTION: boolean }
        expect(v.ENABLE_TIME_RESTRICTION).toBe(true)
        await adminCtx.post("/api/auth/logout", { headers: ORIGIN })
      }
    } finally {
      await adminCtx?.dispose()
      await panitiaCtx?.dispose()
      await siswaCtx?.dispose()
      void originalTimeRestriction
    }
  })

  test("1. Health check: aplikasi dan database UP", async ({ request }) => {
    const res = await request.get("/api/health")
    expect(res.status()).toBe(200)
    const body = (await res.json()) as {
      status: string
      database: string
      latencyMs: number
    }
    expect(body.status).toBe("ok")
    expect(body.database).toBe("up")
    expect(body.latencyMs).toBeLessThan(5000)
  })

  test("2. QR generate oleh panitia menghasilkan token aktif", async () => {
    const res = await panitiaCtx.post("/api/qr/generate", {
      headers: ORIGIN,
      data: { panitia_id: 3, expired_at: new Date(Date.now() + 10 * 60_000).toISOString() },
    })
    expect(res.status()).toBe(200)
    const body = (await res.json()) as { success: boolean; token: string }
    expect(body.success).toBe(true)
    expect(body.token).toMatch(/^TOKEN-DZUHUR-/)
  })

  test("3. QR scan oleh siswa B mencatat absensi hadir", async () => {
    const gen = await panitiaCtx.post("/api/qr/generate", {
      headers: ORIGIN,
      data: { panitia_id: 3 },
    })
    const token = ((await gen.json()) as { token: string }).token

    const res = await siswaCtx.post("/api/qr/scan", {
      headers: ORIGIN,
      data: { token, status: "hadir", user_id: 5 },
    })
    expect(res.status()).toBe(200)
    const body = (await res.json()) as {
      success: boolean
      message: string
      nama: string
    }
    expect(body.success).toBe(true)
    expect(body.nama).toBe("Siswa Staging B")

    // Verifikasi langsung di DB staging
    const rows = sql(
      "SELECT `status` FROM `absensi` WHERE `user_id` = 5 AND `tanggal` = CURDATE()"
    ).trim()
    expect(rows).toBe("hadir")
  })

  test("4. Retry QR oleh pemilik yang sama → idempotent success, data tidak berubah", async () => {
    // Pakai token yang sudah diklaim di test 3? Token tidak tersimpan antar test —
    // ambil token terakhir yang diklaim user 5 dari DB, lalu retry scan dengannya.
    const token = sql(
      "SELECT `token` FROM `qr_token` WHERE `claimed_by_user_id` = 5 ORDER BY `id` DESC LIMIT 1"
    ).trim()

    const before = sql(
      "SELECT CONCAT(`tanggal`,' ',`waktu`,' ',`status`) FROM `absensi` WHERE `user_id` = 5 AND `tanggal` = CURDATE()"
    ).trim()

    const res = await siswaCtx.post("/api/qr/scan", {
      headers: ORIGIN,
      data: { token, status: "hadir", user_id: 5 },
    })
    expect(res.status()).toBe(200)
    const body = (await res.json()) as { success: boolean; idempotent?: boolean }
    expect(body.success).toBe(true)

    const after = sql(
      "SELECT CONCAT(`tanggal`,' ',`waktu`,' ',`status`) FROM `absensi` WHERE `user_id` = 5 AND `tanggal` = CURDATE()"
    ).trim()
    expect(after).toBe(before)
  })

  test("5. QR yang sudah diklaim ditolak untuk siswa lain (one-time)", async () => {
    const token = sql(
      "SELECT `token` FROM `qr_token` WHERE `claimed_by_user_id` = 5 AND `aktif` = 0 ORDER BY `id` DESC LIMIT 1"
    ).trim()
    expect(token).not.toBe("")

    // Siswa A (user 4) mencoba token yang sudah dipakai Siswa B
    const siswaACtx = await playwrightRequest.newContext({
      baseURL: "http://127.0.0.1:3001",
    })
    const login = await siswaACtx.post("/api/auth/login", {
      headers: ORIGIN,
      data: { identifier: "siswa_a@test.local", password: STAGING_PASS },
    })
    expect(login.status()).toBe(200)

    const res = await siswaACtx.post("/api/qr/scan", {
      headers: ORIGIN,
      data: { token, status: "hadir", user_id: 4 },
    })
    expect(res.status()).toBe(400)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain("sudah")
    await siswaACtx.dispose()
  })

  test("6. Token QR invalid ditolak dengan 400", async () => {
    const res = await siswaCtx.post("/api/qr/scan", {
      headers: ORIGIN,
      data: { token: "TOKEN-DZUHUR-bogus", status: "hadir", user_id: 5 },
    })
    expect(res.status()).toBe(400)
  })

  test("7. today: siswa B sudah absen hari ini", async () => {
    const res = await siswaCtx.get("/api/absensi/today?user_id=5")
    expect(res.status()).toBe(200)
    const body = (await res.json()) as { sudahAbsen: boolean }
    expect(body.sudahAbsen).toBe(true)
  })

  test("8. Rekap absensi admin: data hari ini terlihat (filter tanggal)", async () => {
    const today = new Date().toISOString().slice(0, 10)
    const res = await adminCtx.get(`/api/absensi?tanggal=${today}`)
    expect(res.status()).toBe(200)
    const rows = (await res.json()) as Array<{ user_id: number; tanggal: string }>
    expect(rows.some((r) => r.user_id === 5 && r.tanggal === today)).toBe(true)
  })

  test("9. Export absensi admin menghasilkan file Excel", async () => {
    const res = await adminCtx.get(
      "/api/absensi/export?kelas=" +
        encodeURIComponent("X TL - A") +
        "&tahun=2026/2027"
    )
    expect(res.status()).toBe(200)
    const ct = res.headers()["content-type"] ?? ""
    expect(ct).toContain("spreadsheetml")
    const buf = await res.body()
    expect(buf.length).toBeGreaterThan(1000)
  })

  test("10. Siswa tidak bisa memanggil export (authorization)", async () => {
    const res = await siswaCtx.get("/api/absensi/export")
    expect([401, 403]).toContain(res.status())
  })

  test("11. Session: logout memutus akses API terlindungi", async () => {
    const res = await siswaCtx.post("/api/auth/logout", { headers: ORIGIN })
    expect(res.status()).toBe(200)
    const after = await siswaCtx.get("/api/config")
    expect([401, 403]).toContain(after.status())
  })

  test("12. Dashboard admin termuat (halaman)", async ({ page }) => {
    const loginRes = await page.request.post("/api/auth/login", {
      headers: ORIGIN,
      data: { identifier: "admin_staging", password: STAGING_PASS },
    })
    expect(loginRes.status()).toBe(200)
    const res = await page.goto("/admin/dashboard")
    expect(res?.status()).toBe(200)
    await page.request.post("/api/auth/logout", { headers: ORIGIN })
  })
})
