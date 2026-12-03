import { describe, it, expect } from "vitest"
import { createHmac } from "crypto"
import { NextRequest } from "next/server"
import {
  getSessionSecret,
  parseSignedSessionCookie,
} from "@/lib/auth-server"
import { verifyCsrfOrigin } from "@/lib/csrf"

function signPayload(obj: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(obj)).toString("base64url")
  const sig = createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest("base64url")
  return `${payload}.${sig}`
}

describe("P2 Final Patch — Strict Session Expiration", () => {
  it("rejects legacy session without exp field", () => {
    const token = signPayload({ id: 1, role: "admin", nama: "Admin" })
    expect(parseSignedSessionCookie(token)).toBeNull()
  })

  it("rejects session with non-integer exp (float or string)", () => {
    const floatToken = signPayload({
      id: 1,
      role: "admin",
      nama: "Admin",
      exp: Date.now() / 1000 + 3600,
    })
    expect(parseSignedSessionCookie(floatToken)).toBeNull()

    const strToken = signPayload({
      id: 1,
      role: "admin",
      nama: "Admin",
      exp: String(Math.floor(Date.now() / 1000) + 3600),
    })
    expect(parseSignedSessionCookie(strToken)).toBeNull()
  })

  it("rejects expired session", () => {
    const expiredToken = signPayload({
      id: 1,
      role: "siswa",
      nama: "Siswa",
      exp: Math.floor(Date.now() / 1000) - 10,
    })
    expect(parseSignedSessionCookie(expiredToken)).toBeNull()
  })

  it("accepts valid session with integer future exp", () => {
    const validToken = signPayload({
      id: 1,
      role: "siswa",
      nama: "Siswa",
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
    const parsed = parseSignedSessionCookie(validToken)
    expect(parsed).not.toBeNull()
    expect(parsed?.id).toBe(1)
    expect(parsed?.role).toBe("siswa")
  })

  it("rejects tampered or malformed session", () => {
    expect(parseSignedSessionCookie("invalid.token")).toBeNull()
    expect(parseSignedSessionCookie("not-even-two-parts")).toBeNull()
  })
})

describe("P2 Final Patch — CSRF Origin/Referer Protection", () => {
  it("blocks cross-origin POST/PUT/DELETE with 403", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const req = new NextRequest("http://localhost:3000/api/users/1", {
        method,
        headers: {
          host: "localhost:3000",
          origin: "https://evil.example.com",
        },
      })
      const res = verifyCsrfOrigin(req)
      expect(res).not.toBeNull()
      expect(res?.status).toBe(403)
    }
  })

  it("blocks mutating request without Origin or Referer with 403", () => {
    const req = new NextRequest("http://localhost:3000/api/absensi/1", {
      method: "DELETE",
      headers: {
        host: "localhost:3000",
      },
    })
    const res = verifyCsrfOrigin(req)
    expect(res).not.toBeNull()
    expect(res?.status).toBe(403)
  })

  it("allows valid same-origin POST request", () => {
    const req = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
      },
    })
    expect(verifyCsrfOrigin(req)).toBeNull()
  })

  it("allows safe GET request without Origin", () => {
    const req = new NextRequest("http://localhost:3000/api/absensi", {
      method: "GET",
      headers: { host: "localhost:3000" },
    })
    expect(verifyCsrfOrigin(req)).toBeNull()
  })

  it("allows Bearer-authenticated cron POST without Origin", () => {
    const req = new NextRequest(
      "http://localhost:3000/api/cron/system-monitoring-cleanup",
      {
        method: "POST",
        headers: {
          host: "localhost:3000",
          authorization: "Bearer cron-secret",
        },
      }
    )
    expect(verifyCsrfOrigin(req)).toBeNull()
  })
})
