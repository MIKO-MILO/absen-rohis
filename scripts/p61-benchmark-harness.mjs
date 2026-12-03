#!/usr/bin/env node
/**
 * P6.1 Dynamic QR — staging benchmark harness (STAGING ONLY).
 *
 * Menyiapkan pasangan (akun siswa + token QR unik) lewat mekanisme resmi,
 * menjalankan smoke, concurrency one-time, dan benchmark k6 1/10/25/50 VU.
 *
 * Fase:
 *   node scripts/p61-benchmark-harness.mjs prepare
 *   node scripts/p61-benchmark-harness.mjs tokens
 *   node scripts/p61-benchmark-harness.mjs smoke
 *   node scripts/p61-benchmark-harness.mjs concurrency
 *   node scripts/p61-benchmark-harness.mjs benchmark
 *   node scripts/p61-benchmark-harness.mjs cleanup
 *   node scripts/p61-benchmark-harness.mjs verify
 *
 * Keamanan:
 *   - Hanya menyentuh MYSQL_DATABASE=absen_rohis_staging (host lokal).
 *   - Token & cookie sesi TIDAK pernah dicetak ke stdout/laporan.
 *   - Setup token memakai X-Forwarded-For berbeda per request (simulasi IP klien).
 */

import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import mysql from "mysql2/promise"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..")
const BASE_URL = "http://127.0.0.1:3001"

const STATE_PATH = path.join(ROOT, "test-results", "p61-state.json")
const PAIRS_DIR = path.join(ROOT, "test-results", "p61-pairs")
const SUMMARY_DIR = path.join(ROOT, "test-results", "p61-k6")

const ADMIN_IDENT = "admin_staging"
const PANITIA_IDENT = "panitia_staging@test.local"
const STAGING_PASS = "StagingTest#2026!"

const N_DUMMY = 88 // 86 benchmark + 1 smoke owner + 1 cross-user/concurrency
const BENCH_PAIRS = 86
const NIS_BASE = 991000

// Pembagian token benchmark (one-time, sekali pakai) per level VU.
const VU_PLAN = [
  { vus: 1, from: 0, to: 1 },
  { vus: 10, from: 1, to: 11 },
  { vus: 25, from: 11, to: 36 },
  { vus: 50, from: 36, to: 86 },
]

function log(...a) {
  console.log(...a)
}

function loadStagingEnv() {
  const p = path.join(ROOT, ".env.staging")
  if (!fs.existsSync(p))
    throw new Error("SAFETY ABORT: .env.staging tidak ditemukan")
  const env = {}
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) env[m[1].trim()] = m[2].trim()
  }
  if (env.MYSQL_DATABASE !== "absen_rohis_staging") {
    throw new Error(`SAFETY ABORT: MYSQL_DATABASE='${env.MYSQL_DATABASE}'`)
  }
  if (!["127.0.0.1", "localhost"].includes(env.MYSQL_HOST)) {
    throw new Error(`SAFETY ABORT: MYSQL_HOST='${env.MYSQL_HOST}' bukan lokal`)
  }
  return env
}

const ENV = loadStagingEnv()

function wibToday(d = new Date()) {
  const wib = new Date(d.getTime() + 7 * 60 * 60 * 1000)
  return wib.toISOString().slice(0, 10)
}

async function connectDb() {
  return mysql.createConnection({
    host: ENV.MYSQL_HOST,
    port: Number(ENV.MYSQL_PORT || 3306),
    user: ENV.MYSQL_USER,
    password: ENV.MYSQL_PASSWORD || "",
    database: ENV.MYSQL_DATABASE,
    timezone: "+07:00",
    dateStrings: true,
    supportBigNumbers: true,
  })
}

async function q(conn, sql, params = []) {
  const [rows] = await conn.execute(sql, params)
  return rows
}

// ─── HTTP client dengan cookie jar sederhana ─────────────────────────────────
function extractSessionCookie(res) {
  let list = []
  if (typeof res.headers.getSetCookie === "function") {
    list = res.headers.getSetCookie()
  } else {
    const v = res.headers.get("set-cookie")
    if (v) list = [v]
  }
  for (const c of list) {
    const m = c.match(/absen_session=([^;]+)/)
    if (m) return m[1]
  }
  return null
}

async function httpReq(method, pathname, opts = {}) {
  const { body, cookie = null, extraHeaders = {}, origin = true } = opts
  const headers = { ...extraHeaders }
  if (origin) {
    headers.Origin = BASE_URL
    headers.Referer = `${BASE_URL}/`
  }
  if (body !== undefined) headers["Content-Type"] = "application/json"
  if (cookie) headers.Cookie = `absen_session=${cookie}`

  const res = await fetch(`${BASE_URL}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "manual",
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* bukan JSON */
  }
  const sessionCookie = extractSessionCookie(res)
  return { status: res.status, json, text, sessionCookie }
}

async function login(identifier, password, xff) {
  const res = await httpReq("POST", "/api/auth/login", {
    body: { identifier, password },
    extraHeaders: xff ? { "X-Forwarded-For": xff } : {},
  })
  if (res.status !== 200) {
    throw new Error(
      `Login gagal untuk ${identifier}: HTTP ${res.status} ${res.text.slice(0, 160)}`
    )
  }
  if (!res.sessionCookie)
    throw new Error(`Cookie sesi tidak diterima untuk ${identifier}`)
  return res
}

// ─── State ────────────────────────────────────────────────────────────────────
function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true })
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2))
}

function loadState() {
  if (!fs.existsSync(STATE_PATH))
    throw new Error("State belum ada. Jalankan 'prepare' dulu.")
  return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"))
}

// ─── PHASE: prepare ────────────────────────────────────────────────────────────
async function phasePrepare() {
  const conn = await connectDb()
  try {
    const [cfgRow] = await q(
      conn,
      "SELECT `config` FROM `system_settings` WHERE `id` = 1"
    )
    const configBackup =
      typeof cfgRow.config === "string"
        ? JSON.parse(cfgRow.config)
        : cfgRow.config

    const [{ max_id: baselineTokenId }] = await q(
      conn,
      "SELECT MAX(`id`) AS max_id FROM `qr_token`"
    )
    const [{ max_id: baselineAuditId }] = await q(
      conn,
      "SELECT MAX(`id`) AS max_id FROM `audit_logs`"
    )
    const [{ n: usersBefore }] = await q(
      conn,
      "SELECT COUNT(*) AS n FROM `users`"
    )
    const today = wibToday()
    const [{ n: absensiTodayBefore }] = await q(
      conn,
      "SELECT COUNT(*) AS n FROM `absensi` WHERE `tanggal` = ?",
      [today]
    )

    log(
      `[prepare] baseline token id=${baselineTokenId} audit id=${baselineAuditId} users=${usersBefore} absensi(today)=${absensiTodayBefore}`
    )
    log("[prepare] config backup:", JSON.stringify(configBackup))

    // State disimpan BERTAHAP agar cleanup selalu punya data bila prepare gagal di tengah.
    const state = {
      createdAt: new Date().toISOString(),
      baseUrl: BASE_URL,
      today,
      baselineTokenId,
      baselineAuditId,
      usersBefore,
      configBackup,
      adminCookie: null,
      panitiaCookie: null,
      dummyIds: [],
      dummyNis: [],
      studentCookies: [],
      tokens: [],
      smoke: null,
      concurrency: null,
      expiredToken: null,
      pairsFiles: {},
      pairsCount: 0,
    }
    saveState(state)

    // 1) Login admin & panitia
    const admin = await login(ADMIN_IDENT, STAGING_PASS)
    const panitia = await login(PANITIA_IDENT, STAGING_PASS)
    state.adminCookie = admin.sessionCookie
    state.panitiaCookie = panitia.sessionCookie
    saveState(state)
    const sessionCheck = await httpReq("GET", "/api/auth/session", {
      cookie: admin.sessionCookie,
      origin: false,
    })
    log(
      `[prepare] admin session: HTTP ${sessionCheck.status} role=${sessionCheck.json?.user?.role ?? sessionCheck.json?.role}`
    )

    // 2) Set jadwal sementara: izinkan hari & jam apa pun (proteksi tetap aktif)
    const cfgSet = await httpReq("POST", "/api/config", {
      cookie: admin.sessionCookie,
      body: { ALLOW_ANY_DAY: true, ALLOW_ANY_TIME: true },
    })
    if (cfgSet.status !== 200)
      throw new Error(
        `Config set gagal: HTTP ${cfgSet.status} ${cfgSet.text.slice(0, 160)}`
      )
    const cfgRead = await httpReq("GET", "/api/config", {
      cookie: admin.sessionCookie,
      origin: false,
    })
    log(
      `[prepare] config sementara: ALLOW_ANY_DAY=${cfgRead.json?.ALLOW_ANY_DAY} ALLOW_ANY_TIME=${cfgRead.json?.ALLOW_ANY_TIME} ONE_TIME=${cfgRead.json?.ENABLE_ONE_TIME_SCAN} SIM=${cfgRead.json?.ENABLE_SIMULATION}`
    )

    // 3) Buat siswa dummy via endpoint resmi
    const dummySpecs = Array.from({ length: N_DUMMY }, (_, i) => ({
      nis: String(NIS_BASE + i),
      nama: `P6 Dummy ${String(i).padStart(3, "0")}`,
      kelas: "XII TEST",
      jenis_kelamin: i % 2 === 0 ? "L" : "P",
      email: `p61_dummy_${i}@test.local`,
      password: String(NIS_BASE + i),
    }))

    const createRes = await httpReq("POST", "/api/users", {
      cookie: admin.sessionCookie,
      body: { users: dummySpecs },
    })
    if (createRes.status !== 200 || !Array.isArray(createRes.json)) {
      throw new Error(
        `Create users gagal: HTTP ${createRes.status} ${createRes.text.slice(0, 200)}`
      )
    }
    const nisToId = new Map()
    for (const row of createRes.json) nisToId.set(String(row.nis), row.id)
    log(`[prepare] dibuat ${createRes.json.length} siswa dummy`)

    const dummyIds = dummySpecs.map((s) => nisToId.get(s.nis))
    if (dummyIds.some((v) => !v))
      throw new Error("Sebagian id siswa dummy tidak terpetakan")
    state.dummyIds = dummyIds
    state.dummyNis = dummySpecs.map((s) => s.nis)
    saveState(state)

    // 4) Login tiap siswa dummy (identifier = NIS, password = NIS).
    //    XFF unik per siswa: rate limit login per-IP (5/mnt, produksi) tetap
    //    aktif dan TIDAK dilonggarkan — tiap siswa = satu IP sekolah yang
    //    berbeda, realistis untuk simulasi banyak klien.
    const studentCookies = []
    for (let i = 0; i < dummySpecs.length; i++) {
      const spec = dummySpecs[i]
      const xff = `10.41.${Math.floor(i / 250)}.${(i % 250) + 1}`
      const r = await login(spec.nis, spec.password, xff)
      studentCookies.push(r.sessionCookie)
    }
    state.studentCookies = studentCookies
    saveState(state)
    log(`[prepare] ${studentCookies.length} sesi siswa dummy aktif`)

    // 5) Generate token QR unik lewat endpoint resmi (XFF unik per request)
    const { tokens, expiredToken } = await generateQrTokens(
      panitia.sessionCookie
    )
    state.tokens = tokens
    state.expiredToken = expiredToken
    log(
      `[prepare] ${tokens.length} token QR aktif + 1 token kedaluwarsa dibuat`
    )

    // 6) Susun pairs benchmark + smoke/concurrency
    buildPairsAndPersist(state)
    saveState(state)
    log("[prepare] selesai. State tersimpan.")
  } finally {
    await conn.end()
  }
}

function expireResToken(res) {
  return { token: res.json.token, tokenId: res.json.qrData?.id }
}

/**
 * Generate token QR unik lewat endpoint resmi. X-Forwarded-For berbeda per
 * request agar rate limit per-IP `qr-generate` tidak menabrak satu bucket.
 * Mengembalikan BENCH_PAIRS+3 token aktif (disimpan di state.tokens) plus 1
 * token kedaluwarsa.
 */
async function generateQrTokens(panitiaCookie) {
  const tokens = []
  for (let i = 0; i < BENCH_PAIRS + 3; i++) {
    const xff = `10.20.${Math.floor(i / 250)}.${(i % 250) + 1}`
    const res = await httpReq("POST", "/api/qr/generate", {
      cookie: panitiaCookie,
      body: {},
      extraHeaders: { "X-Forwarded-For": xff },
    })
    if (res.status !== 200 || !res.json?.token) {
      throw new Error(
        `Generate QR #${i} gagal: HTTP ${res.status} ${res.text.slice(0, 160)}`
      )
    }
    tokens.push({ token: res.json.token, tokenId: res.json.qrData?.id })
  }
  const expiredRes = await httpReq("POST", "/api/qr/generate", {
    cookie: panitiaCookie,
    body: { expired_at: new Date(Date.now() - 5 * 60 * 1000).toISOString() },
    extraHeaders: { "X-Forwarded-For": "10.20.0.200" },
  })
  if (expiredRes.status !== 200 || !expiredRes.json?.token) {
    throw new Error(`Generate QR expired gagal: HTTP ${expiredRes.status}`)
  }
  return { tokens, expiredToken: expireResToken(expiredRes) }
}

/**
 * Susun pasangan (akun siswa + token QR) menjadi file per level VU dan simpan
 * referensi smoke/concurrency ke state. Memakai state.tokens/dummyIds/
 * studentCookies yang sudah terisi.
 */
function buildPairsAndPersist(state) {
  const { tokens, dummyIds, studentCookies } = state
  const benchTokens = tokens.slice(0, BENCH_PAIRS)
  const smokeToken = tokens[BENCH_PAIRS]
  const concToken = tokens[BENCH_PAIRS + 1]

  const pairs = benchTokens.map((t, i) => ({
    userId: dummyIds[i],
    token: t.token,
    sessionCookie: studentCookies[i],
    tokenId: t.tokenId,
  }))

  fs.mkdirSync(PAIRS_DIR, { recursive: true })
  const pairsFiles = {}
  for (const plan of VU_PLAN) {
    const subset = pairs.slice(plan.from, plan.to).map((p) => ({
      userId: p.userId,
      token: p.token,
      sessionCookie: p.sessionCookie,
    }))
    const fp = path.join(PAIRS_DIR, `pairs-${plan.vus}vu.json`)
    fs.writeFileSync(fp, JSON.stringify(subset, null, 2))
    pairsFiles[plan.vus] = fp
    log(
      `[prepare] pairs ${plan.vus} VU -> ${subset.length} pasangan -> ${path.basename(fp)}`
    )
  }

  state.smoke = {
    userId: dummyIds[86],
    cookie: studentCookies[86],
    token: smokeToken.token,
    tokenId: smokeToken.tokenId,
  }
  state.concurrency = {
    userId: dummyIds[87],
    cookie: studentCookies[87],
    token: concToken.token,
    tokenId: concToken.tokenId,
  }
  state.pairsFiles = pairsFiles
  state.pairsCount = pairs.length
}

// ─── PHASE: tokens (provision ulang token + segarkan sesi) ─────────────────────
async function phaseTokens() {
  const state = loadState()
  await resetRunArtifacts(state)
  const panitia = await login(PANITIA_IDENT, STAGING_PASS)
  state.panitiaCookie = panitia.sessionCookie

  const studentCookies = []
  for (let i = 0; i < state.dummyNis.length; i++) {
    const nis = state.dummyNis[i]
    const xff = `10.41.${Math.floor(i / 250)}.${(i % 250) + 1}`
    const r = await login(nis, nis, xff)
    studentCookies.push(r.sessionCookie)
  }
  state.studentCookies = studentCookies

  const { tokens, expiredToken } = await generateQrTokens(panitia.sessionCookie)
  state.tokens = tokens
  state.expiredToken = expiredToken
  buildPairsAndPersist(state)
  saveState(state)
  log(
    `[tokens] ${tokens.length} token QR aktif + 1 kedaluwarsa; ${studentCookies.length} sesi disegarkan; pairs ditulis ulang.`
  )
}

/**
 * Bersihkan artefak run sebelumnya agar asersi smoke deterministik:
 * absensi siswa dummy, token QR baru, dan audit log run ini dihapus.
 * Siswa dummy bersifat sementara sehingga aman dihapus.
 */
async function resetRunArtifacts(state) {
  const conn = await connectDb()
  try {
    const dummyIdList = state.dummyIds.length ? state.dummyIds : [0]
    const idPh = dummyIdList.map(() => "?").join(",")
    const abs = await q(
      conn,
      `DELETE FROM \`absensi\` WHERE \`user_id\` IN (${idPh})`,
      dummyIdList
    )
    const tok = await q(conn, "DELETE FROM `qr_token` WHERE `id` > ?", [
      state.baselineTokenId,
    ])
    const aud = await q(conn, "DELETE FROM `audit_logs` WHERE `id` > ?", [
      state.baselineAuditId,
    ])
    log(
      `[tokens] reset artefak run sebelumnya: absensi=${abs.affectedRows} token=${tok.affectedRows} audit=${aud.affectedRows}`
    )
  } finally {
    await conn.end()
  }
}

// ─── PHASE: smoke ──────────────────────────────────────────────────────────────
async function phaseSmoke() {
  const state = loadState()
  const results = []
  const push = (name, expected, actual, extra = {}) => {
    results.push({ name, expected, actual, ok: expected === actual, ...extra })
    log(
      `[smoke] ${expected === actual ? "PASS" : "FAIL"} :: ${name} (expected ${expected}, got ${actual})`
    )
  }

  const { smoke, concurrency } = state

  // 1. Sesi siswa pemilik valid
  const s = await httpReq("GET", "/api/auth/session", {
    cookie: smoke.cookie,
    origin: false,
  })
  push("session siswa pemilik", 200, s.status)

  // 2. Scan pertama (fresh)
  const scan1 = await httpReq("POST", "/api/qr/scan", {
    cookie: smoke.cookie,
    body: { token: smoke.token, status: "hadir", user_id: smoke.userId },
  })
  push("scan fresh pemilik", 200, scan1.status)

  // 3. Retry idempoten
  const scan2 = await httpReq("POST", "/api/qr/scan", {
    cookie: smoke.cookie,
    body: { token: smoke.token, status: "hadir", user_id: smoke.userId },
  })
  push("retry idempoten pemilik", 200, scan2.status, {
    idempotent: scan2.json?.idempotent === true,
  })

  // 4. Siswa lain memakai token yang sama
  const scan3 = await httpReq("POST", "/api/qr/scan", {
    cookie: concurrency.cookie,
    body: { token: smoke.token, status: "hadir", user_id: concurrency.userId },
  })
  push("siswa lain ditolak (QR terpakai)", 400, scan3.status)

  // 5. Token kedaluwarsa
  const scan4 = await httpReq("POST", "/api/qr/scan", {
    cookie: concurrency.cookie,
    body: {
      token: state.expiredToken.token,
      status: "hadir",
      user_id: concurrency.userId,
    },
  })
  push("token kedaluwarsa ditolak", 400, scan4.status)

  // 6. Token invalid
  const scan5 = await httpReq("POST", "/api/qr/scan", {
    cookie: concurrency.cookie,
    body: {
      token: "TOKEN-INVALID-P61-XYZ",
      status: "hadir",
      user_id: concurrency.userId,
    },
  })
  push("token invalid ditolak", 400, scan5.status)

  // 7. Tanpa autentikasi
  const scan6 = await httpReq("POST", "/api/qr/scan", {
    body: {
      token: concurrency.token,
      status: "hadir",
      user_id: concurrency.userId,
    },
  })
  push("tanpa autentikasi ditolak", 401, scan6.status)

  // 8. Tanpa Origin/Referer (CSRF)
  const scan7 = await httpReq("POST", "/api/qr/scan", {
    cookie: concurrency.cookie,
    body: {
      token: concurrency.token,
      status: "hadir",
      user_id: concurrency.userId,
    },
    origin: false,
  })
  push("tanpa Origin/Referer ditolak CSRF", 403, scan7.status)

  // Verifikasi DB
  const conn = await connectDb()
  try {
    const [tok] = await q(
      conn,
      "SELECT `aktif`, `claimed_by_user_id` FROM `qr_token` WHERE `id` = ?",
      [smoke.tokenId]
    )
    const rows = await q(
      conn,
      "SELECT `status` FROM `absensi` WHERE `user_id` = ? AND `tanggal` = ?",
      [smoke.userId, state.today]
    )
    const otherRows = await q(
      conn,
      "SELECT COUNT(*) AS n FROM `absensi` WHERE `user_id` = ? AND `tanggal` = ?",
      [concurrency.userId, state.today]
    )
    log(
      `[smoke] DB: token aktif=${tok?.aktif} claimed_by=${tok?.claimed_by_user_id} (harap ${smoke.userId})`
    )
    log(
      `[smoke] DB: absensi pemilik baris=${rows.length} status=${rows[0]?.status} | absensi siswa lain=${otherRows[0].n}`
    )
    const dbOk =
      Number(tok?.aktif) === 0 &&
      Number(tok?.claimed_by_user_id) === smoke.userId &&
      rows.length === 1 &&
      rows[0]?.status === "hadir" &&
      Number(otherRows[0].n) === 0
    log(`[smoke] DB verifikasi: ${dbOk ? "PASS" : "FAIL"}`)
    results.push({
      name: "db-verifikasi-smoke",
      expected: true,
      actual: dbOk,
      ok: dbOk,
    })
  } finally {
    await conn.end()
  }

  const allOk = results.every((r) => r.ok)
  log(
    `[smoke] RINGKASAN: ${results.filter((r) => r.ok).length}/${results.length} PASS`
  )
  return allOk
}

// ─── PHASE: concurrency ────────────────────────────────────────────────────────
async function phaseConcurrency() {
  const state = loadState()
  const { concurrency } = state
  const N = 6
  const reqs = Array.from({ length: N }, () =>
    httpReq("POST", "/api/qr/scan", {
      cookie: concurrency.cookie,
      body: {
        token: concurrency.token,
        status: "hadir",
        user_id: concurrency.userId,
      },
    })
  )
  const res = await Promise.all(reqs)
  const fresh = res.filter(
    (r) => r.status === 200 && r.json?.idempotent !== true
  ).length
  const idem = res.filter(
    (r) => r.status === 200 && r.json?.idempotent === true
  ).length
  const rejected = res.filter((r) => r.status === 400).length
  const err5xx = res.filter((r) => r.status >= 500).length
  const other = res.filter((r) => ![200, 400].includes(r.status)).length

  log(
    `[concurrency] ${N} request paralel -> fresh=${fresh} idempoten=${idem} ditolak400=${rejected} 5xx=${err5xx} lain=${other}`
  )

  const conn = await connectDb()
  try {
    const [tok] = await q(
      conn,
      "SELECT `aktif`, `claimed_by_user_id` FROM `qr_token` WHERE `id` = ?",
      [concurrency.tokenId]
    )
    const rows = await q(
      conn,
      "SELECT COUNT(*) AS n FROM `absensi` WHERE `user_id` = ? AND `tanggal` = ?",
      [concurrency.userId, state.today]
    )
    log(
      `[concurrency] DB: token aktif=${tok?.aktif} claimed_by=${tok?.claimed_by_user_id} | absensi baris=${rows[0].n}`
    )
    const ok =
      fresh === 1 &&
      idem === N - 1 &&
      rejected === 0 &&
      err5xx === 0 &&
      other === 0 &&
      Number(tok?.aktif) === 0 &&
      Number(tok?.claimed_by_user_id) === concurrency.userId &&
      Number(rows[0].n) === 1
    log(`[concurrency] DB verifikasi: ${ok ? "PASS" : "FAIL"}`)
    return ok
  } finally {
    await conn.end()
  }
}

// ─── PHASE: benchmark ──────────────────────────────────────────────────────────
async function phaseBenchmark() {
  fs.mkdirSync(SUMMARY_DIR, { recursive: true })
  const rows = []
  for (const plan of VU_PLAN) {
    const pairsFile = path.join(PAIRS_DIR, `pairs-${plan.vus}vu.json`)
    const summaryFile = path.join(SUMMARY_DIR, `summary-${plan.vus}vu.json`)
    log(`[benchmark] menjalankan k6 ${plan.vus} VU ...`)
    const r = spawnSync(
      "k6",
      [
        "run",
        `--summary-export=${summaryFile}`,
        "--summary-trend-stats=avg,min,med,max,p(90),p(95),p(99)",
        "-e",
        `BASE_URL=${BASE_URL}`,
        "-e",
        `PAIRS_FILE=${pairsFile}`,
        path.join(ROOT, "scripts", "k6-qr-scan-once.js"),
      ],
      { encoding: "utf8", cwd: ROOT }
    )
    if (r.status !== 0) {
      log(`[benchmark] k6 ${plan.vus} VU keluar dengan code ${r.status}`)
      log(r.stdout?.slice(-1500) || "")
      log(r.stderr?.slice(-800) || "")
    }
    let summary = null
    if (fs.existsSync(summaryFile))
      summary = JSON.parse(fs.readFileSync(summaryFile, "utf8"))
    rows.push({ vus: plan.vus, summaryFile, summary })
  }

  // k6 --summary-export menulis metrik secara FLAT (mis. http_req_duration.avg),
  // bukan di bawah `values`. Ambil bentuk flat, fallback ke `.values` bila ada.
  const flat = (metric) => metric?.values ?? metric ?? {}

  log("\n[benchmark] HASIL:")
  log(
    "VU | RPS | avg | p50 | p90 | p95 | p99 | max | 5xx | reject4xx | otherFail | failed%"
  )
  for (const row of rows) {
    const m = row.summary?.metrics
    if (!m) {
      log(`${row.vus} | (tidak ada summary)`)
      continue
    }
    const d = flat(m.http_req_duration)
    const f = (x) =>
      x === undefined || x === null ? "—" : Number(x).toFixed(1)
    const failedPct = (() => {
      const fv = flat(m.http_req_failed)
      if (typeof fv.value === "number") return (fv.value * 100).toFixed(2)
      if (typeof fv.rate === "number") return (fv.rate * 100).toFixed(2)
      return "—"
    })()
    log(
      `${row.vus} | ${f(flat(m.http_reqs).rate)} | ${f(d.avg)} | ${f(d.med)} | ${f(d["p(90)"])} | ${f(d["p(95)"])} | ${f(d["p(99)"])} | ${f(d.max)} | ${flat(m.qr_scan_server_5xx).count ?? 0} | ${flat(m.qr_scan_expected_rejections).count ?? 0} | ${flat(m.qr_scan_unexpected_failures).count ?? 0} | ${failedPct}`
    )
  }
  fs.writeFileSync(
    path.join(SUMMARY_DIR, "benchmark-rows.json"),
    JSON.stringify(rows, null, 2)
  )
  log(`[benchmark] ringkasan tersimpan di ${SUMMARY_DIR}`)
}

// ─── PHASE: cleanup ────────────────────────────────────────────────────────────
async function phaseCleanup() {
  const state = loadState()
  const dummyIdList = state.dummyIds.length ? state.dummyIds : [0]
  const conn = await connectDb()
  try {
    // 1) Hapus audit_logs yang dibuat run ini (aman untuk FK target_user_id)
    const auditDel = await q(conn, "DELETE FROM `audit_logs` WHERE `id` > ?", [
      state.baselineAuditId,
    ])
    // 2) Hapus absensi semua siswa dummy
    const idPh = dummyIdList.map(() => "?").join(",")
    const absDel = await q(
      conn,
      `DELETE FROM \`absensi\` WHERE \`user_id\` IN (${idPh})`,
      dummyIdList
    )
    // 3) Hapus token QR baru
    const tokDel = await q(conn, "DELETE FROM `qr_token` WHERE `id` > ?", [
      state.baselineTokenId,
    ])
    // 4) Hapus rate limit bucket dari setup token (XFF 10.20.*)
    const rbDel = await q(
      conn,
      "DELETE FROM `rate_limit_buckets` WHERE `key` LIKE 'qr-generate:10.20.%'"
    )
    // 5) Hapus siswa dummy
    const userDel = await q(
      conn,
      `DELETE FROM \`users\` WHERE \`id\` IN (${idPh})`,
      dummyIdList
    )
    log(
      `[cleanup] audit=${auditDel.affectedRows} absensi=${absDel.affectedRows} qr_token=${tokDel.affectedRows} rate_bucket=${rbDel.affectedRows} users=${userDel.affectedRows}`
    )

    // 6) Restore config ke backup persis
    const cfgRes = await httpReq("POST", "/api/config", {
      cookie: state.adminCookie,
      body: state.configBackup,
    })
    log(
      `[cleanup] restore config HTTP ${cfgRes.status} changedKeys=${JSON.stringify(cfgRes.json?.changedKeys)}`
    )
    const cfgRead = await httpReq("GET", "/api/config", {
      cookie: state.adminCookie,
      origin: false,
    })
    log("[cleanup] config akhir:", JSON.stringify(cfgRead.json))
  } finally {
    await conn.end()
  }
}

// ─── PHASE: verify ─────────────────────────────────────────────────────────────
async function phaseVerify() {
  const state = loadState()
  const conn = await connectDb()
  try {
    const [{ max_id: maxTokenId }] = await q(
      conn,
      "SELECT MAX(`id`) AS max_id FROM `qr_token`"
    )
    const [{ n: tokenCount }] = await q(
      conn,
      "SELECT COUNT(*) AS n FROM `qr_token`"
    )
    const [{ n: userCount }] = await q(
      conn,
      "SELECT COUNT(*) AS n FROM `users`"
    )
    const dummyIdList = state.dummyIds.length ? state.dummyIds : [0]
    const idPh = dummyIdList.map(() => "?").join(",")
    const [{ n: dummyAbsensi }] = await q(
      conn,
      `SELECT COUNT(*) AS n FROM \`absensi\` WHERE \`tanggal\` = ? AND \`user_id\` IN (${idPh})`,
      [state.today, ...dummyIdList]
    )
    log(
      `[verify] MAX(qr_token.id)=${maxTokenId} (harap ${state.baselineTokenId})`
    )
    log(`[verify] total qr_token=${tokenCount}`)
    log(`[verify] total users=${userCount} (harap ${state.usersBefore})`)
    log(`[verify] absensi dummy hari ini=${dummyAbsensi} (harap 0)`)
    const ok =
      Number(maxTokenId) === state.baselineTokenId &&
      Number(userCount) === state.usersBefore &&
      Number(dummyAbsensi) === 0
    log(`[verify] ${ok ? "PASS" : "FAIL"}`)
    return ok
  } finally {
    await conn.end()
  }
}

// ─── main ──────────────────────────────────────────────────────────────────────
const phase = process.argv[2]
const phases = {
  prepare: phasePrepare,
  tokens: phaseTokens,
  smoke: phaseSmoke,
  concurrency: phaseConcurrency,
  benchmark: phaseBenchmark,
  cleanup: phaseCleanup,
  verify: phaseVerify,
}

if (!phase || !phases[phase]) {
  log(
    "Usage: node scripts/p61-benchmark-harness.mjs <prepare|tokens|smoke|concurrency|benchmark|cleanup|verify>"
  )
  process.exit(1)
}

phases[phase]()
  .then((ok) => {
    if (ok === false) process.exitCode = 2
  })
  .catch((err) => {
    console.error("HARNESS ERROR:", err)
    process.exitCode = 1
  })
