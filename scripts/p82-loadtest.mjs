/**
 * P8.2 — Orchestrator load test bertahap (LOCAL ONLY).
 *
 * Prasyarat: server production (`next start`) berjalan di 127.0.0.1:3001
 * dengan .env.staging + pool disimulasikan seperti rencana hosting
 * (MYSQL_CONNECTION_LIMIT=10, MAX_IDLE=5, QUEUE_LIMIT=100).
 *
 * Fase:
 *   node scripts/p82-loadtest.mjs prepare          → delegasi p61 prepare
 *   node scripts/p82-loadtest.mjs level <10|25|50> → token segar + k6 + sampling
 *                                                   resource + verifikasi DB
 *   node scripts/p82-loadtest.mjs verify | cleanup  → delegasi p61
 *
 * Semua artefak: test-results/p82/
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import mysql from "mysql2/promise"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..")
const BASE_URL = "http://127.0.0.1:3001"
const OUT = path.join(ROOT, "test-results", "p82")
const P61 = path.join(ROOT, "scripts", "p61-benchmark-harness.mjs")
const K6_STUDENTS = path.join(ROOT, "scripts", "k6-p82-students.js")
const K6_POLL = path.join(ROOT, "scripts", "k6-p82-poll-login.js")
const STATE = path.join(ROOT, "test-results", "p61-state.json")
const STAGING_PASS = "StagingTest#2026!"

const log = (...a) => console.log(...a)

function loadEnv(file) {
  const env = {}
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !env[m[1]]) env[m[1]] = m[2]
  }
  return env
}
const ENV = loadEnv(path.join(ROOT, ".env.staging"))

async function db() {
  return mysql.createConnection({
    host: ENV.MYSQL_HOST,
    port: Number(ENV.MYSQL_PORT || 3306),
    user: ENV.MYSQL_USER,
    password: ENV.MYSQL_PASSWORD,
    database: ENV.MYSQL_DATABASE,
  })
}

async function q(conn, sql, params = []) {
  const [rows] = await conn.execute(sql, params)
  return rows
}


async function login(identifier, password) {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE_URL,
      Referer: `${BASE_URL}/`,
    },
    body: JSON.stringify({ identifier, password }),
  })
  const setCookie =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie")]
  const sc = (setCookie || []).find((c) => c.startsWith("absen_session="))
  const json = await res.json().catch(() => ({}))
  if (res.status !== 200 || !sc)
    throw new Error(`Login ${identifier} gagal: HTTP ${res.status} ${JSON.stringify(json).slice(0, 120)}`)
  return { cookie: sc.split(";")[0], json }
}

async function overviewSnapshot(cookie) {
  const res = await fetch(`${BASE_URL}/api/admin/system-monitoring/overview?range=today`, {
    headers: { Cookie: cookie },
  })
  if (res.status !== 200)
    throw new Error(`Overview gagal: HTTP ${res.status}`)
  return (await res.json()).resources
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", cwd: ROOT, ...opts })
  return r
}

function serverPid() {
  const r = run("powershell", [
    "-NoProfile",
    "-Command",
    "(Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue).OwningProcess",
  ])
  return r.stdout?.trim()
}

/** Sampling CPU (detik kumulatif) + RSS proses node server — kini inline di phaseLevel. */


function analyzeSampler(file) {
  const rows = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((l) => /^\d+(\.\d+)?,\d+(\.\d+)?$/.test(l.trim()))
    .map((l) => l.trim().split(",").map(Number))
  if (rows.length < 2) return { samples: rows.length, cpuPct: null, rssMaxMB: null }
  const first = rows[0]
  const last = rows[rows.length - 1]
  const wall = (rows.length - 1) * 2
  const cpuPct = ((last[0] - first[0]) / wall) * 100
  const rssMax = Math.max(...rows.map((r) => r[1]))
  return {
    samples: rows.length,
    cpuPct: Number(cpuPct.toFixed(1)),
    rssMaxMB: rssMax,
    cpuMaxPct: null,
  }
}

async function phasePrepare() {
  fs.mkdirSync(OUT, { recursive: true })
  const r = run("node", [P61, "prepare"])
  log(r.stdout)
  if (r.status !== 0) {
    log(r.stderr)
    throw new Error("p61 prepare gagal")
  }
}

/** Token segar + pasangan file + kembalikan konteks level. */
async function provisionLevel(vus) {
  const r = run("node", [P61, "tokens"])
  if (r.status !== 0) {
    log(r.stdout, r.stderr)
    throw new Error("p61 tokens gagal")
  }
  log(r.stdout.split(/\r?\n/).filter((l) => l.includes("[tokens]")).join("\n"))

  const state = JSON.parse(fs.readFileSync(STATE, "utf8"))
  const pairs = state.tokens.slice(0, vus).map((t, i) => ({
    userId: state.dummyIds[i],
    token: t.token,
    sessionCookie: state.studentCookies[i],
  }))
  const pairsFile = path.join(OUT, `pairs-${vus}vu.json`)
  fs.writeFileSync(pairsFile, JSON.stringify(pairs))

  const pollToken = state.tokens[vus] // token ekstra TIDAK dipakai scan → tetap aktif
  const panitia = await login("panitia_staging@test.local", STAGING_PASS)

  return { state, pairsFile, pollTokenId: pollToken.tokenId, panitiaCookie: panitia.cookie }
}

async function dbVerify(state, vus, levelDir) {
  const conn = await db()
  try {
    const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)
    const ids = state.dummyIds.slice(0, vus)
    const ph = ids.map(() => "?").join(",")

    const [absensiRows] = [await q(conn, `SELECT user_id, COUNT(*) n FROM absensi WHERE tanggal = ? AND user_id IN (${ph}) GROUP BY user_id`, [today, ...ids])]
    const [dupes] = [await q(conn, `SELECT user_id, COUNT(*) n FROM absensi WHERE tanggal = ? GROUP BY user_id, tanggal HAVING n > 1`, [today])]
    const [consumed] = [await q(conn, `SELECT COUNT(*) n FROM qr_token WHERE aktif = 0 AND claimed_by_user_id IS NOT NULL AND id > ?`, [state.baselineTokenId])]
    const [pollTok] = [await q(conn, `SELECT aktif FROM qr_token WHERE id = ?`, [state.tokens[vus].tokenId])]
    const [absensiDetail] = [await q(conn, `SELECT user_id, status, waktu, panitia_id FROM absensi WHERE tanggal = ? AND user_id IN (${ph}) ORDER BY user_id`, [today, ...ids])]

    const result = {
      vus,
      absensiCount: absensiRows.reduce((a, r) => a + Number(r.n), 0),
      usersWithAbsensi: absensiRows.length,
      duplicateRows: dupes.length,
      consumedTokens: Number(consumed[0]?.n ?? 0),
      pollTokenStillActive: Number(pollTok[0]?.aktif ?? -1) === 1,
      statusBreakdown: absensiDetail.reduce((m, r) => {
        m[r.status] = (m[r.status] || 0) + 1
        return m
      }, {}),
    }
    fs.writeFileSync(path.join(levelDir, "db-verify.json"), JSON.stringify(result, null, 2))
    log("[dbverify]", JSON.stringify(result))
    return result
  } finally {
    await conn.end()
  }
}

async function phaseLevel(vus) {
  const levelDir = path.join(OUT, `${vus}vu`)
  fs.mkdirSync(levelDir, { recursive: true })

  log(`\n=== LEVEL ${vus} VU (LOCAL ONLY) ===`)
  const { state, pairsFile, pollTokenId, panitiaCookie } = await provisionLevel(vus)

  const admin = await login("admin_staging", STAGING_PASS)
  const snapA = await overviewSnapshot(admin.cookie)
  log(`[res] sebelum: rss=${snapA.memory.rssMb}MB heap=${snapA.memory.heapUsedMb}MB pool=${JSON.stringify(snapA.mysqlPool)}`)

  const pid = serverPid()
  if (!pid) throw new Error("Server tidak ditemukan di port 3001")
  log(`[server] pid=${pid}`)

  const samplerFile = path.join(levelDir, "resource-samples.csv")
  const k6Summary1 = path.join(levelDir, `k6-students-${vus}vu.json`)
  const k6Summary2 = path.join(levelDir, `k6-polllogin-${vus}vu.json`)
  const totalSec = 130 // 60s students + 60s pollers/login + buffer

  const { spawn } = await import("node:child_process")
  const psScript = `
$end = (Get-Date).AddSeconds(${totalSec + 10})
"s,wsMB" | Out-File -Encoding ascii -Append '${samplerFile.replace(/\\/g, "\\\\").replace(/'/g, "''")}'
while ((Get-Date) -lt $end) {
  try {
    $p = Get-Process -Id ${pid} -ErrorAction Stop
    "$($p.CPU),$([math]::Round($p.WorkingSet64/1MB,1))" | Out-File -Encoding ascii -Append '${samplerFile.replace(/\\/g, "\\\\").replace(/'/g, "''")}'
  } catch { break }
  Start-Sleep -Seconds 2
}`
  if (fs.existsSync(samplerFile)) fs.unlinkSync(samplerFile)
  const sampler = spawn("powershell", ["-NoProfile", "-Command", psScript], {
    cwd: ROOT,
    stdio: "ignore",
  })

  const commonArgs = [
    "--summary-trend-stats=avg,min,med,max,p(90),p(95),p(99)",
    "-e", `BASE_URL=${BASE_URL}`,
    "-e", `PAIRS_FILE=${pairsFile}`,
    "-e", `PANITIA_COOKIE=${panitiaCookie}`,
    "-e", `POLL_TOKEN_ID=${pollTokenId}`,
    "-e", `STUDENT_VUS=${vus}`,
    "-e", `LOGIN_NIS=${JSON.stringify(state.dummyNis.slice(0, 30))}`,
    "-e", "DURATION=60s",
  ]

  // Fase 1: siswa (scan one-time + read) — skenario tunggal, VU 1..N.
  const r1 = run("k6", ["run", `--summary-export=${k6Summary1}`, ...commonArgs, K6_STUDENTS])
  log(`[k6-students] exit=${r1.status}`)
  fs.writeFileSync(path.join(levelDir, "k6-students.log"), (r1.stdout || "") + (r1.stderr || ""))

  // Fase 2: panitia polling + login.
  const r2 = run("k6", ["run", `--summary-export=${k6Summary2}`, ...commonArgs, K6_POLL])
  log(`[k6-polllogin] exit=${r2.status}`)
  fs.writeFileSync(path.join(levelDir, "k6-polllogin.log"), (r2.stdout || "") + (r2.stderr || ""))

  try { sampler.kill() } catch { /* selesai sendiri */ }

  await new Promise((r) => setTimeout(r, 2000))
  const snapB = await overviewSnapshot(admin.cookie)
  log(`[res] sesudah: rss=${snapB.memory.rssMb}MB heap=${snapB.memory.heapUsedMb}MB pool=${JSON.stringify(snapB.mysqlPool)} evLoopMean=${snapB.eventLoop.meanLagMs}ms`)

  const resource = analyzeSampler(samplerFile)
  log(`[res] CPU≈${resource.cpuPct}% (dari ${resource.samples} sampel), RSS max=${resource.rssMaxMB}MB`)

  fs.writeFileSync(path.join(levelDir, "resources.json"), JSON.stringify({ before: snapA, after: snapB, sampled: resource }, null, 2))

  // Gabungkan metrik kedua fase k6
  const readSummary = (f) =>
    fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")).metrics || {} : {}
  const m1 = readSummary(k6Summary1)
  const m2 = readSummary(k6Summary2)
  const flat = (metric) => metric?.values ?? metric ?? {}
  const pick = (m, name, field, key) => {
    const v = flat(m[name])[key ?? field]
    return v
  }
  const d1 = flat(m1.http_req_duration)
  const d2 = flat(m2.http_req_duration)
  const reqs1 = pick(m1, "http_reqs", "count") ?? 0
  const reqs2 = pick(m2, "http_reqs", "count") ?? 0
  const dur1 = pick(m1, "http_req_duration", "avg") ?? 0
  const dur2 = pick(m2, "http_req_duration", "avg") ?? 0
  const mergedAvgDur = (dur1 * reqs1 + dur2 * reqs2) / Math.max(1, reqs1 + reqs2)
  const row = {
    vus,
    totalRequests: reqs1 + reqs2,
    rpsStudents: flat(m1.http_reqs).rate,
    rpsPollLogin: flat(m2.http_reqs).rate,
    rpsCombined:
      Number(((reqs1 + reqs2) / 120).toFixed(2)),
    avgDurationMs: Number(mergedAvgDur.toFixed(1)),
    p50Students: d1.med,
    p90Students: d1["p(90)"],
    p95Students: d1["p(95)"],
    p99Students: d1["p(99)"],
    p95PollLogin: d2["p(95)"],
    p99PollLogin: d2["p(99)"],
    scansOk: pick(m1, "p82_scans_ok", "count"),
    scansFailed: pick(m1, "p82_scans_failed", "count"),
    todayConfirmed: pick(m1, "p82_today_confirmed_after_scan", "count"),
    sessionOk: pick(m1, "p82_session_ok", "count"),
    pollOk: pick(m2, "p82_qr_status_ok", "count"),
    pollFailed: pick(m2, "p82_qr_status_failed", "count"),
    loginOk: pick(m2, "p82_login_ok", "count"),
    login429: pick(m2, "p82_login_429", "count"),
    failedStudentsPct:
      typeof flat(m1.http_req_failed).rate === "number"
        ? (flat(m1.http_req_failed).rate * 100).toFixed(2)
        : null,
    failedPollLoginPct:
      typeof flat(m2.http_req_failed).rate === "number"
        ? (flat(m2.http_req_failed).rate * 100).toFixed(2)
        : null,
  }
  fs.writeFileSync(path.join(levelDir, "metrics.json"), JSON.stringify(row, null, 2))
  log("[k6-metrics]", JSON.stringify(row))

  const dbres = await dbVerify(state, vus, levelDir)

  const pass =
    dbres.absensiCount === vus &&
    dbres.duplicateRows === 0 &&
    dbres.pollTokenStillActive &&
    Number(row.scansFailed ?? 0) === 0 &&
    Number(row.pollFailed ?? 0) === 0

  log(`[level ${vus} VU] ${pass ? "PASS" : "FAIL"}`)
  return pass
}

const phases = {
  prepare: phasePrepare,
  level: phaseLevel,
  verify: () => {
    const r = run("node", [P61, "verify"])
    const out = r.stdout || ""
    log(out)
    process.exitCode = r.status === 0 && !out.includes("FAIL") ? 0 : 2
  },
  cleanup: async () => {
    const r = run("node", [P61, "cleanup"])
    log(r.stdout || "")
    if (r.status !== 0) log(r.stderr || "")
  },
}

const phase = process.argv[2]
if (!phase || !phases[phase]) {
  log("Usage: node scripts/p82-loadtest.mjs <prepare|level <vus>>")
  process.exit(1)
}
const result = phases[phase](
  phase === "level" ? Number(process.argv[3]) : undefined
)
if (result && typeof result.catch === "function") {
  result.catch((e) => {
    console.error("P82 ERROR:", e)
    process.exitCode = 1
  })
}
