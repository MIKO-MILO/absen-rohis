import fs from "fs"
import { defineConfig, devices } from "@playwright/test"

function loadStagingEnv(): Record<string, string> {
  if (!fs.existsSync(".env.staging")) {
    throw new Error("SAFETY ABORT: .env.staging not found.")
  }
  const env: Record<string, string> = {}
  for (const line of fs.readFileSync(".env.staging", "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) env[m[1].trim()] = m[2].trim()
  }
  if (env.MYSQL_DATABASE !== "absen_rohis_staging") {
    throw new Error(`SAFETY ABORT: MYSQL_DATABASE is '${env.MYSQL_DATABASE}'`)
  }
  return env
}

const stagingEnv = loadStagingEnv()

// process.env values are `string | undefined`; Playwright's webServer.env
// requires `Record<string, string>`. Drop undefined entries before merging.
const inheritedEnv: Record<string, string> = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined
  )
)

export default defineConfig({
  testDir: "./e2e",
  testMatch: /staging-(?:auth|ops)\.spec\.ts/,
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:3001",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run dev -- -p 3001",
    url: "http://127.0.0.1:3001",
    reuseExistingServer: true,
    timeout: 120 * 1000,
    env: {
      ...inheritedEnv,
      ...stagingEnv,
    },
  },
})
