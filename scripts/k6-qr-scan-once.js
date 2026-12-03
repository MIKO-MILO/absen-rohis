/**
 * Benchmark QR dinamis: satu scan baru per VU.
 *
 * PAIRS_JSON (atau PAIRS_FILE yang menunjuk file JSON) harus berisi JSON array
 * dari harness resmi, setiap item: { userId, token, sessionCookie }.
 * Token dan cookie tidak boleh dicetak.
 */
import http from "k6/http"
import { check } from "k6"
import { Counter, Rate } from "k6/metrics"

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3001"
const pairsRaw = __ENV.PAIRS_FILE
  ? open(__ENV.PAIRS_FILE)
  : __ENV.PAIRS_JSON || "[]"
const pairs = JSON.parse(pairsRaw)

if (!Array.isArray(pairs) || pairs.length === 0) {
  throw new Error("PAIRS_JSON wajib berisi pasangan siswa, token, dan sesi")
}

export const options = {
  scenarios: {
    qr_scan_once: {
      // per-vu-iterations: `iterations` = jumlah iterasi PER VU. Satu VU = satu
      // scan baru, sehingga setiap VU memakai akun + token unik (one-time).
      executor: "per-vu-iterations",
      vus: pairs.length,
      iterations: 1,
      maxDuration: "30s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
    qr_scan_success_rate: ["rate==1"],
  },
}

const successfulScans = new Counter("qr_scan_successful")
const expectedRejections = new Counter("qr_scan_expected_rejections")
const unexpectedFailures = new Counter("qr_scan_unexpected_failures")
const csrfFailures = new Counter("qr_scan_csrf_failures")
const server5xx = new Counter("qr_scan_server_5xx")
const scanSuccessRate = new Rate("qr_scan_success_rate")

function responseError(res) {
  try {
    const body = res.json()
    return typeof body?.error === "string" ? body.error : ""
  } catch (_) {
    return ""
  }
}

function isCsrfFailure(res) {
  const error = responseError(res)
  return (
    res.status === 403 &&
    (error === "Forbidden: Invalid Origin header" ||
      error === "Forbidden: Invalid Referer header" ||
      error === "Forbidden: Missing Origin or Referer" ||
      error === "Forbidden: Cross-origin request blocked")
  )
}

export default function scanOnce() {
  const pair = pairs[__VU - 1]
  const res = http.post(
    `${BASE_URL}/api/qr/scan`,
    JSON.stringify({
      token: pair.token,
      status: "hadir",
      user_id: pair.userId,
    }),
    {
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Referer: `${BASE_URL}/`,
        Cookie: `absen_session=${pair.sessionCookie}`,
      },
      tags: { endpoint: "qr_scan_dynamic" },
    }
  )

  const ok = check(res, { "dynamic QR scan 200": (r) => r.status === 200 })
  scanSuccessRate.add(ok)

  if (ok) successfulScans.add(1)
  else if (isCsrfFailure(res)) csrfFailures.add(1)
  else if (res.status >= 500) server5xx.add(1)
  else if (res.status >= 400 && res.status < 500) expectedRejections.add(1)
  else unexpectedFailures.add(1)
}
