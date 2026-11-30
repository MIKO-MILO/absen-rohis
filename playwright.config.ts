import { defineConfig, devices } from "@playwright/test"

// Drive C: hampir penuh, jadi cache browser Playwright diarahkan ke drive D:.
// (Bisa dioverride lewat env PLAYWRIGHT_BROWSERS_PATH sebelum menjalankan test.)
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "D:/playwright-browsers"

const PORT = Number(process.env.E2E_PORT ?? 3000)
const BASE_URL = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    // Compile Next.js dev server saat request pertama bisa lama.
    navigationTimeout: 60_000,
    actionTimeout: 15_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run dev -- --port ${PORT}`,
    url: BASE_URL,
    // Pakai ulang dev server yang sudah jalan (mis. `npm run dev` manual).
    // Set E2E_FRESH_SERVER=1 untuk memaksa spawn server baru.
    reuseExistingServer: process.env.E2E_FRESH_SERVER !== "1",
    timeout: 120_000,
  },
})
