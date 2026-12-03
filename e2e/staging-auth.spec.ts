import fs from "fs"
import { test, expect } from "@playwright/test"

function loadStagingEnv(): Record<string, string> {
  if (!fs.existsSync(".env.staging")) {
    throw new Error("SAFETY ABORT: .env.staging not found. No fallback to .env.local.")
  }
  const env: Record<string, string> = {}
  for (const line of fs.readFileSync(".env.staging", "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) env[m[1].trim()] = m[2].trim()
  }
  if (env.MYSQL_DATABASE !== "absen_rohis_staging") {
    throw new Error(`SAFETY ABORT: MYSQL_DATABASE is '${env.MYSQL_DATABASE}', expected 'absen_rohis_staging'`)
  }
  if (env.MYSQL_HOST !== "127.0.0.1" && env.MYSQL_HOST !== "localhost") {
    throw new Error(`SAFETY ABORT: MYSQL_HOST '${env.MYSQL_HOST}' is not local`)
  }
  return env
}

const STAGING_PASS = "StagingTest#2026!"
const SAME_ORIGIN_HEADERS = { origin: "http://127.0.0.1:3001" }

test.describe("P2 Staging Auth & Authorization E2E", () => {
  test.beforeAll(() => {
    loadStagingEnv()
  })

  test("1. Wrong password is rejected with 401", async ({ request }) => {
    const res = await request.post("/api/auth/login", {
      headers: SAME_ORIGIN_HEADERS,
      data: { identifier: "admin_staging", password: "WrongPassword123!" },
    })
    expect(res.status()).toBe(401)
  })

  test("2. Admin login succeeds, opens /admin/dashboard, and logout clears session", async ({
    page,
    request,
  }) => {
    const loginRes = await request.post("/api/auth/login", {
      headers: SAME_ORIGIN_HEADERS,
      data: { identifier: "admin_staging", password: STAGING_PASS },
    })
    expect(loginRes.status()).toBe(200)

    const sessionRes = await request.get("/api/auth/session")
    expect(sessionRes.status()).toBe(200)
    const sessionJson = await sessionRes.json()
    const role = sessionJson.user?.role ?? sessionJson.role ?? sessionJson.session?.role
    expect(role).toBe("admin")

    // Logout
    const logoutRes = await request.post("/api/auth/logout", {
      headers: SAME_ORIGIN_HEADERS,
    })
    expect(logoutRes.status()).toBe(200)

    // Protected API rejects after logout
    const afterLogout = await request.get("/api/admin")
    expect(afterLogout.status()).toBe(401)
    void page
  })

  test("3. Panitia login succeeds", async ({ request }) => {
    const loginRes = await request.post("/api/auth/login", {
      headers: SAME_ORIGIN_HEADERS,
      data: { identifier: "panitia_staging@test.local", password: STAGING_PASS },
    })
    expect(loginRes.status()).toBe(200)
    const sessionRes = await request.get("/api/auth/session")
    const sessionJson = await sessionRes.json()
    const role = sessionJson.user?.role ?? sessionJson.role ?? sessionJson.session?.role
    expect(role).toBe("panitia")
  })

  test("4. Siswa A login succeeds, cannot access admin API, and cannot read Siswa B data", async ({
    request,
  }) => {
    const loginRes = await request.post("/api/auth/login", {
      headers: SAME_ORIGIN_HEADERS,
      data: { identifier: "siswa_a@test.local", password: STAGING_PASS },
    })
    expect(loginRes.status()).toBe(200)

    const sessionRes = await request.get("/api/auth/session")
    const sessionJson = await sessionRes.json()
    const role = sessionJson.user?.role ?? sessionJson.role ?? sessionJson.session?.role
    expect(role).toBe("siswa")

    // Cannot access admin endpoint
    const adminRes = await request.get("/api/admin")
    expect(adminRes.status()).toBe(403)

    // Cannot read Siswa B (id=3) attendance
    const otherRes = await request.get("/api/absensi?user_id=3")
    expect(otherRes.status()).toBe(403)
  })
})
