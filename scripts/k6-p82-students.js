/**
 * P8.2 — Fase 1 per level: siswa scan + read (LOCAL ONLY).
 * Skenario TUNGGAL sehingga VU 1..N dipetakan 1:1 ke pairs.
 * Iterasi 1 VU = scan one-time; iterasi berikut = session+today (3 dtk).
 */
import http from "k6/http"
import { check, sleep } from "k6"
import { Counter, Trend } from "k6/metrics"

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3001"
const pairs = JSON.parse(open(__ENV.PAIRS_FILE))
const STUDENT_VUS = Number(__ENV.STUDENT_VUS || 10)
const DURATION = __ENV.DURATION || "60s"

if (pairs.length < STUDENT_VUS)
  throw new Error(`pairs (${pairs.length}) < STUDENT_VUS (${STUDENT_VUS})`)

export const options = {
  scenarios: {
    students: {
      executor: "constant-vus",
      vus: STUDENT_VUS,
      duration: DURATION,
      exec: "studentFlow",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
  },
}

const scansOk = new Counter("p82_scans_ok")
const scansFailed = new Counter("p82_scans_failed")
const scanLatency = new Trend("p82_scan_latency")
const todayConfirmed = new Counter("p82_today_confirmed_after_scan")
const sessionOk = new Counter("p82_session_ok")

let scanned = false // per-VU (init context per VU)

export function studentFlow() {
  const pair = pairs[__VU - 1]
  const cookie = `absen_session=${pair.sessionCookie}`

  if (!scanned) {
    const res = http.post(
      `${BASE_URL}/api/qr/scan`,
      JSON.stringify({ token: pair.token, status: "hadir", user_id: pair.userId }),
      {
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Referer: `${BASE_URL}/`,
          Cookie: cookie,
        },
      }
    )
    scanLatency.add(res.timings.duration)
    let body = {}
    try {
      body = res.json()
    } catch {
      console.log(`[scan] VU=${__VU} status=${res.status} NON-JSON ${(res.body || "").slice(0, 120)}`)
    }
    if (res.status === 200 && body?.success === true) {
      scansOk.add(1)
      scanned = true
    } else {
      scansFailed.add(1)
      console.log(
        `[scan] VU=${__VU} status=${res.status} body=${(res.body || "").slice(0, 160)}`
      )
    }
  } else {
    const sess = http.get(`${BASE_URL}/api/auth/session`, {
      headers: { Cookie: cookie },
    })
    if (sess.status === 200) sessionOk.add(1)
    check(sess, { "session 200": (r) => r.status === 200 })

    const today = http.get(
      `${BASE_URL}/api/absensi/today?user_id=${pair.userId}`,
      { headers: { Cookie: cookie } }
    )
    let tBody = {}
    try {
      tBody = today.json()
    } catch {
      /* body non-JSON — dihitung gagal di bawah */
    }
    if (today.status === 200 && tBody?.sudahAbsen === true) {
      todayConfirmed.add(1)
    }
  }
  sleep(3)
}
