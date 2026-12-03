/**
 * P8.2 — Fase 2 per level: panitia polling QR (2 VU) + login siswa (1 VU).
 * Dua skenario, keduanya jalan serentak; urutan objek menentukan VU:
 * pollers = VU 1-2, login = VU 3.
 */
import http from "k6/http"
import { sleep } from "k6"
import { Counter } from "k6/metrics"

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:3001"
const panitiaCookie = __ENV.PANITIA_COOKIE || ""
const pollTokenId = String(__ENV.POLL_TOKEN_ID || "")
const loginNis = JSON.parse(__ENV.LOGIN_NIS || "[]")
const DURATION = __ENV.DURATION || "60s"

if (!panitiaCookie) throw new Error("PANITIA_COOKIE wajib diisi")

export const options = {
  scenarios: {
    pollers: {
      executor: "constant-vus",
      vus: 2,
      duration: DURATION,
      exec: "pollFlow",
    },
    login: {
      executor: "constant-vus",
      vus: 1,
      duration: DURATION,
      exec: "loginFlow",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.05"], // login 400 (password salah dummy lama) dihitung failed
  },
}

const pollOk = new Counter("p82_qr_status_ok")
const pollFailed = new Counter("p82_qr_status_failed")
const loginOk = new Counter("p82_login_ok")
const login429 = new Counter("p82_login_429")

const pollCookie = panitiaCookie.startsWith("absen_session=")
  ? panitiaCookie
  : `absen_session=${panitiaCookie}`

export function pollFlow() {
  try {
    const res = http.get(`${BASE_URL}/api/qr/status?id=${pollTokenId}`, {
      headers: { Cookie: pollCookie },
    })
    if (res.status === 200) pollOk.add(1)
    else {
      pollFailed.add(1)
      console.log(
        `[poll] status=${res.status} body=${(res.body || "").slice(0, 140)}`
      )
    }
  } catch (e) {
    console.log(`[poll] EXCEPTION ${e}`)
  }
  sleep(3)
}

let loginIndex = 0

export function loginFlow() {
  const i = loginIndex++
  const nis = loginNis[i % loginNis.length]
  const xff = `10.30.${Math.floor(i / 250) + 1}.${(i % 250) + 1}`
  try {
    const res = http.post(
      `${BASE_URL}/api/auth/login`,
      JSON.stringify({ identifier: nis, password: nis }),
      {
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Referer: `${BASE_URL}/`,
          "X-Forwarded-For": xff,
        },
      }
    )
    if (res.status === 200) loginOk.add(1)
    else {
      if (res.status === 429) login429.add(1)
      console.log(
        `[login] nis=${nis} status=${res.status} body=${(res.body || "").slice(0, 120)}`
      )
    }
  } catch (e) {
    console.log(`[login] EXCEPTION ${e}`)
  }
  sleep(15)
}
