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

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000"
const QR_TOKEN = __ENV.QR_TOKEN || "TOKEN-DZUHUR-SIMULASI-TOKEN"
const USER_COUNT = Number(__ENV.USER_COUNT || 2500)
const NIS_PREFIX = __ENV.NIS_PREFIX || ""
const NIS_START = Number(__ENV.NIS_START || 10001)

export const options = {
  scenarios: {
    ramp_2500_students: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "20s", target: 500 },
        { duration: "30s", target: 1500 },
        { duration: "40s", target: USER_COUNT },
        { duration: "30s", target: USER_COUNT },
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

export default function runLoadTest() {
  const idx = (__VU - 1) % USER_COUNT
  const nis = `${NIS_PREFIX}${NIS_START + idx}`
  const password = __ENV.TEST_PASSWORD || nis

  const jar = http.cookieJar()

  // 1. Login
  const loginRes = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ identifier: nis, password }),
    { headers: { "Content-Type": "application/json" }, jar }
  )

  const loginOk = check(loginRes, {
    "login status 200": (r) => r.status === 200,
  })
  if (!loginOk) {
    sleep(1)
    return
  }

  let userId = null
  try {
    userId = loginRes.json("user.id")
  } catch {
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
    { headers: { "Content-Type": "application/json" }, jar }
  )

  check(scanRes, {
    "scan status 200": (r) => r.status === 200,
  })

  sleep(2)
}
