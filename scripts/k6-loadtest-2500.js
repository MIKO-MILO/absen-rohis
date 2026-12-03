/**
 * Load test script untuk k6: simulasi hingga 2.500 siswa bersamaan
 * (Login -> Buka Home & Config -> Cek Status Hari Ini -> Scan QR Simulasi)
 *
 * Cara pakai:
 *   1. Pastikan server berjalan dalam mode production:
 *      npm run build && npm run start
 *   2. Pastikan ENABLE_SIMULATION=true di config admin agar memakai TOKEN-DZUHUR-SIMULASI-TOKEN,
 *      atau isi QR_TOKEN dengan token aktif dari panitia/admin.
 *   3. Jalankan k6 (ganti BASE_URL, USER_START_NIS, PASSWORD sesuai data uji):
 *      k6 run -e BASE_URL=http://localhost:3000 -e USER_COUNT=2500 scripts/k6-loadtest-2500.js
 */
import http from "k6/http"
import { check, sleep } from "k6"
import { Counter, Rate } from "k6/metrics"

const businessSuccess = new Counter("business_success_requests")
const expectedNegative = new Counter("expected_negative_responses")
const unexpectedError = new Counter("unexpected_http_errors")
const authFailure = new Counter("auth_failures")
const csrfFailure = new Counter("csrf_failures")
const server5xx = new Counter("server_5xx_errors")
const businessSuccessRate = new Rate("business_success_rate")

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000"
const QR_TOKEN = __ENV.QR_TOKEN || "TOKEN-DZUHUR-SIMULASI-TOKEN"
// USER_COUNT: jumlah siswa unik di DB (untuk cycling NIS)
const USER_COUNT = Number(__ENV.USER_COUNT || 2500)
// MAX_VUS: puncak VU yang akan di-ramp (boleh > USER_COUNT, NIS akan di-cycling)
const MAX_VUS = Number(__ENV.MAX_VUS || __ENV.USER_COUNT || 2500)
const NIS_PREFIX = __ENV.NIS_PREFIX || ""
const NIS_START = BigInt(__ENV.NIS_START || 10001)
// NIS_STEP: selisih antar NIS di DB (default 1, set 100001000 jika NIS-mu berselisih segitu)
const NIS_STEP = BigInt(__ENV.NIS_STEP || 1)

export const options = {
  scenarios: {
    ramp_2500_students: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "20s", target: Math.min(500, MAX_VUS) },
        { duration: "30s", target: Math.min(1500, MAX_VUS) },
        { duration: "40s", target: MAX_VUS },
        { duration: "30s", target: MAX_VUS },
        { duration: "15s", target: 0 },
      ],
      gracefulRampDown: "10s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.02"],
    http_req_duration: ["p(95)<2000"],
  },
}

function responseError(res) {
  try {
    const payload = res.json()
    return typeof payload?.error === "string" ? payload.error : ""
  } catch (_) {
    return ""
  }
}

function isCsrfFailure(res) {
  if (res.status !== 403) return false

  const error = responseError(res)
  return (
    error === "Forbidden: Invalid Origin header" ||
    error === "Forbidden: Invalid Referer header" ||
    error === "Forbidden: Missing Origin or Referer" ||
    error === "Forbidden: Cross-origin request blocked"
  )
}

function isExpectedScanRejection(res) {
  if (res.status === 400) return true

  // Token simulasi sengaja ditolak ketika simulation mode nonaktif. Ini bukan
  // kegagalan CSRF meskipun sama-sama memakai HTTP 403.
  return (
    res.status === 403 &&
    responseError(res) === "Mode simulasi sedang dinonaktifkan"
  )
}

export default function runLoadTest() {
  const idx = BigInt((__VU - 1) % USER_COUNT)
  const nis = `${NIS_PREFIX}${NIS_START + idx * NIS_STEP}`
  const password = __ENV.TEST_PASSWORD || nis

  const jar = http.cookieJar()

  // 1. Login
  const loginRes = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ identifier: nis, password }),
    {
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Referer: `${BASE_URL}/`,
      },
      jar,
    }
  )

  const loginOk = check(loginRes, {
    "login status 200": (r) => r.status === 200,
    "login response is JSON": (r) =>
      (r.headers["Content-Type"] || "").includes("application/json"),
  })

  // Log error response hanya untuk VU pertama agar tidak spam
  if (!loginOk && __VU <= 3) {
    console.error(
      `[VU ${__VU}] Login FAILED status=${loginRes.status} nis=${nis} body=${loginRes.body.slice(0, 200)}`
    )
  }

  if (!loginOk) {
    sleep(1)
    return
  }

  let userId = null
  try {
    userId = loginRes.json("user.id")
  } catch (e) {
    console.warn(`[VU ${__VU}] Login JSON parse error: ${e.message} | body: ${loginRes.body.slice(0, 120)}`)
    return
  }

  // 2. Simulasi load halaman home siswa (session, config, time, riwayat, today)
  const batch = http.batch([
    ["GET", `${BASE_URL}/api/auth/session`, null, { jar }],
    ["GET", `${BASE_URL}/api/config`, null, { jar }],
    ["GET", `${BASE_URL}/api/time`, null, { jar }],
    ["GET", `${BASE_URL}/api/absensi?user_id=${userId}`, null, { jar }],
    ["GET", `${BASE_URL}/api/absensi/today?user_id=${userId}`, null, { jar }],
  ])

  check(batch[1], { "config 200": (r) => r.status === 200 })
  check(batch[4], { "today 200": (r) => r.status === 200 })

  sleep(Math.random() * 2 + 1)

  // 3. Scan QR absensi
  const scanRes = http.post(
    `${BASE_URL}/api/qr/scan`,
    JSON.stringify({
      token: QR_TOKEN,
      status: "hadir",
      user_id: userId,
    }),
    {
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Referer: `${BASE_URL}/`,
      },
      jar,
    }
  )

  check(scanRes, {
    "scan status 200": (r) => r.status === 200,
    "scan expected negative": (r) => isExpectedScanRejection(r),
  })

  for (const res of [loginRes, ...batch, scanRes]) {
    if (res.status >= 200 && res.status < 300) {
      businessSuccess.add(1)
      businessSuccessRate.add(true)
    } else if (res === scanRes && isExpectedScanRejection(res)) {
      expectedNegative.add(1)
      businessSuccessRate.add(true)
    } else if (isCsrfFailure(res)) {
      businessSuccessRate.add(false)
      csrfFailure.add(1)
    } else {
      businessSuccessRate.add(false)
      if (res.status === 401) authFailure.add(1)
      else if (res.status >= 500) server5xx.add(1)
      else unexpectedError.add(1)
    }
  }

  sleep(2)
}
