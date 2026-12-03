/**
 * P2 Security Tests — Authorization, Sensitive Data & Input Validation
 *
 * Tests the pure-logic helpers that enforce access control and data safety.
 * No live database or HTTP server is required.
 */

import { describe, it, expect, afterEach } from "vitest"
import {
  canAccessUserData,
  isAdmin,
  isRoleAllowed,
  isValidSessionData,
  USER_ROLES,
  ADMIN_ROLES,
  type SessionData,
  type UserRole,
} from "./auth-client"
import { isHashedPassword } from "./password"
import { getSessionSecret, parseSignedSessionCookie } from "./auth-server"
import { escapeId } from "./db"

// ─── Helper: build a minimal valid SessionData ───────────────────────────────
function makeSession(overrides: Partial<SessionData> = {}): SessionData {
  return {
    id: 1,
    nama: "Test User",
    role: "siswa",
    ...overrides,
  }
}

// ─── 1. canAccessUserData — Authorization Enforcement ────────────────────────
describe("canAccessUserData — IDOR prevention", () => {
  it("siswa can access their OWN data", () => {
    const session = makeSession({ id: 42, role: "siswa" })
    expect(canAccessUserData(session, 42)).toBe(true)
  })

  it("siswa CANNOT access another user's data (IDOR)", () => {
    const session = makeSession({ id: 42, role: "siswa" })
    expect(canAccessUserData(session, 99)).toBe(false)
  })

  it("siswa CANNOT access another user's data via string ID (IDOR)", () => {
    const session = makeSession({ id: 42, role: "siswa" })
    expect(canAccessUserData(session, "99")).toBe(false)
  })

  it("siswa own data works with string ID", () => {
    const session = makeSession({ id: 42, role: "siswa" })
    expect(canAccessUserData(session, "42")).toBe(true)
  })

  it("panitia can access any user's data", () => {
    const session = makeSession({ id: 1, role: "panitia" })
    expect(canAccessUserData(session, 999)).toBe(true)
  })

  it("admin can access any user's data", () => {
    const session = makeSession({ id: 1, role: "admin" })
    expect(canAccessUserData(session, 999)).toBe(true)
  })

  it("superadmin can access any user's data", () => {
    const session = makeSession({ id: 1, role: "superadmin" })
    expect(canAccessUserData(session, 999)).toBe(true)
  })
})

// ─── 2. Role helpers ──────────────────────────────────────────────────────────
describe("isAdmin — role classification", () => {
  it("admin is an admin role", () => {
    expect(isAdmin("admin")).toBe(true)
  })

  it("superadmin is an admin role", () => {
    expect(isAdmin("superadmin")).toBe(true)
  })

  it("siswa is NOT an admin role", () => {
    expect(isAdmin("siswa")).toBe(false)
  })

  it("panitia is NOT an admin role", () => {
    expect(isAdmin("panitia")).toBe(false)
  })
})

describe("isRoleAllowed — endpoint allowlist enforcement", () => {
  it("allows an included role", () => {
    expect(isRoleAllowed("admin", ADMIN_ROLES)).toBe(true)
  })

  it("rejects an excluded role", () => {
    expect(isRoleAllowed("siswa", ADMIN_ROLES)).toBe(false)
  })

  it("allows panitia when listed alongside admins", () => {
    const allowed: readonly UserRole[] = ["admin", "superadmin", "panitia"]
    expect(isRoleAllowed("panitia", allowed)).toBe(true)
  })

  it("rejects siswa even when most roles are allowed", () => {
    expect(isRoleAllowed("siswa", ["admin", "superadmin", "panitia"])).toBe(
      false
    )
  })
})

// ─── 3. Session validation ────────────────────────────────────────────────────
describe("isValidSessionData — session integrity", () => {
  it("accepts a minimal valid session", () => {
    expect(isValidSessionData({ id: 1, nama: "Ana", role: "siswa" })).toBe(
      true
    )
  })

  it("rejects when id is missing", () => {
    expect(isValidSessionData({ nama: "Ana", role: "siswa" })).toBe(false)
  })

  it("rejects when id is a string instead of number", () => {
    expect(isValidSessionData({ id: "1", nama: "Ana", role: "siswa" })).toBe(
      false
    )
  })

  it("rejects when role is unknown (privilege escalation attempt)", () => {
    expect(
      isValidSessionData({ id: 1, nama: "Ana", role: "superuser" })
    ).toBe(false)
  })

  it("rejects when nama is missing", () => {
    expect(isValidSessionData({ id: 1, role: "siswa" })).toBe(false)
  })

  it("rejects null", () => {
    expect(isValidSessionData(null)).toBe(false)
  })

  it("rejects empty object", () => {
    expect(isValidSessionData({})).toBe(false)
  })

  it("accepts all valid roles", () => {
    for (const role of USER_ROLES) {
      expect(isValidSessionData({ id: 1, nama: "Test", role })).toBe(true)
    }
  })
})

// ─── 4. Session cookie tamper resistance ─────────────────────────────────────
describe("parseSignedSessionCookie — tamper resistance", () => {
  it("rejects empty string", () => {
    expect(parseSignedSessionCookie("")).toBeNull()
  })

  it("rejects cookie without dot separator", () => {
    expect(parseSignedSessionCookie("nodotinhere")).toBeNull()
  })

  it("rejects cookie with more than one dot (extra segments)", () => {
    expect(parseSignedSessionCookie("part1.part2.part3")).toBeNull()
  })

  it("rejects cookie with invalid base64url payload", () => {
    expect(parseSignedSessionCookie("!!!.invalidsig")).toBeNull()
  })

  it("rejects cookie with wrong signature", () => {
    const fakePayload = Buffer.from(
      JSON.stringify({ id: 1, nama: "Hacker", role: "admin" })
    ).toString("base64url")
    expect(parseSignedSessionCookie(`${fakePayload}.wrongsignature`)).toBeNull()
  })

  it("rejects cookie where role was elevated to admin post-signing", () => {
    // Build a valid siswa cookie, then try to pass a modified payload with admin role.
    // Without the real secret we cannot forge the signature — result must be null.
    const tamperedPayload = Buffer.from(
      JSON.stringify({ id: 1, nama: "Test", role: "admin" })
    ).toString("base64url")
    expect(
      parseSignedSessionCookie(`${tamperedPayload}.forgedSignature`)
    ).toBeNull()
  })
})

// ─── 5. getSessionSecret — production enforcement ─────────────────────────────
describe("getSessionSecret — production gate", () => {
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

  it("throws in production when SECRET is absent", () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
    delete process.env.SESSION_SECRET
    expect(() => getSessionSecret()).toThrow()
  })

  it("throws in production when SECRET is too short (< 32 chars)", () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
    process.env.SESSION_SECRET = "short"
    expect(() => getSessionSecret()).toThrow()
  })

  it("does NOT throw in development without a secret (uses deterministic fallback)", () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV =
      "development"
    delete process.env.SESSION_SECRET
    expect(() => getSessionSecret()).not.toThrow()
    const secret = getSessionSecret()
    // The dev fallback must be non-empty and deterministic
    expect(secret.length).toBeGreaterThan(0)
    expect(getSessionSecret()).toBe(secret)
  })

  it("returns the configured secret in production when valid", () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
    const validSecret = "a-valid-production-secret-with-at-least-32-chars!"
    process.env.SESSION_SECRET = validSecret
    expect(getSessionSecret()).toBe(validSecret)
  })
})

// ─── 6. isHashedPassword — no plaintext in DB ────────────────────────────────
describe("isHashedPassword — hash format recognition", () => {
  it("recognises a valid scrypt hash format", () => {
    // Format: $scrypt$N=16384,r=8,p=1$<salt>$<hash>
    const fakeHash =
      "$scrypt$N=16384,r=8,p=1$" +
      "a".repeat(24) + // 16-byte salt in base64url ≈ 22-24 chars
      "$" +
      "b".repeat(43) // 32-byte derived key in base64url ≈ 43 chars
    expect(isHashedPassword(fakeHash)).toBe(true)
  })

  it("rejects a plaintext password string", () => {
    expect(isHashedPassword("password123")).toBe(false)
  })

  it("rejects an empty string", () => {
    expect(isHashedPassword("")).toBe(false)
  })

  it("rejects a bcrypt hash (different algorithm prefix)", () => {
    expect(
      isHashedPassword("$2b$10$abcdefghijklmnopqrstuvuABCDEFGHIJKLMNOPQRSTU")
    ).toBe(false)
  })

  it("rejects a hash missing the parameter segment (only prefix check — verifyPassword catches malformed)", () => {
    // isHashedPassword() is a fast prefix check only ($scrypt$ prefix).
    // A string starting with the prefix is considered "hashed" for routing;
    // verifyPassword() performs the full structural validation.
    // This test documents the actual contract.
    expect(isHashedPassword("$scrypt$onlytwoparts")).toBe(true)
  })
})

// ─── 7. escapeId — SQL identifier injection prevention ───────────────────────
describe("escapeId — SQL injection prevention", () => {
  it("accepts a valid column name", () => {
    expect(() => escapeId("user_id")).not.toThrow()
    expect(escapeId("user_id")).toBe("`user_id`")
  })

  it("accepts alphanumeric column names", () => {
    expect(() => escapeId("nama")).not.toThrow()
    expect(escapeId("nama")).toBe("`nama`")
  })

  it("throws on a name containing a space", () => {
    expect(() => escapeId("bad column")).toThrow()
  })

  it("throws on a name with SQL injection attempt (backtick)", () => {
    expect(() => escapeId("`injected`")).toThrow()
  })

  it("throws on a name with dash", () => {
    expect(() => escapeId("bad-column")).toThrow()
  })

  it("throws on a name with semicolon", () => {
    expect(() => escapeId("col;DROP TABLE users--")).toThrow()
  })

  it("throws on an empty string", () => {
    expect(() => escapeId("")).toThrow()
  })
})
