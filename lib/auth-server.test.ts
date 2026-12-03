import { describe, it, expect, afterEach } from "vitest"
import { getSessionSecret, parseSignedSessionCookie } from "./auth-server"

describe("lib/auth-server SESSION_SECRET security", () => {
  const originalEnv = process.env.NODE_ENV
  const originalSecret = process.env.SESSION_SECRET

  afterEach(() => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = originalEnv
    if (originalSecret === undefined) {
      delete process.env.SESSION_SECRET
    } else {
      process.env.SESSION_SECRET = originalSecret
    }
  })

  it("throws in production when SESSION_SECRET is missing", () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
    delete process.env.SESSION_SECRET
    expect(() => getSessionSecret()).toThrow(/SESSION_SECRET must be set/)
  })

  it("throws in production when SESSION_SECRET is shorter than 32 chars", () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
    process.env.SESSION_SECRET = "too-short-secret"
    expect(() => getSessionSecret()).toThrow(/at least 32 characters/)
  })

  it("returns SESSION_SECRET in production when valid (>= 32 chars)", () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
    const validSecret = "a".repeat(32)
    process.env.SESSION_SECRET = validSecret
    expect(getSessionSecret()).toBe(validSecret)
  })

  it("rejects tampered or malformed session cookies", () => {
    expect(parseSignedSessionCookie("")).toBeNull()
    expect(parseSignedSessionCookie("invalid.token.parts")).toBeNull()
    expect(parseSignedSessionCookie("eyJpZCI6MX0.invalidsig")).toBeNull()
  })
})
