import { describe, it, expect } from "vitest"
import { hashPassword, isHashedPassword, verifyPassword } from "./password"

describe("lib/password", () => {
  it("hashes a password with scrypt prefix and random salt", async () => {
    const h1 = await hashPassword("rahasia123")
    const h2 = await hashPassword("rahasia123")

    expect(isHashedPassword(h1)).toBe(true)
    expect(isHashedPassword(h2)).toBe(true)
    expect(h1).not.toBe(h2)
    expect(h1).not.toContain("rahasia123")
  })

  it("verifies a valid hashed password without needing rehash", async () => {
    const hash = await hashPassword("siswa-password-2026")
    const res = await verifyPassword("siswa-password-2026", hash)
    expect(res).toEqual({ valid: true, needsRehash: false })
  })

  it("rejects an invalid password against a hashed password", async () => {
    const hash = await hashPassword("correct-password")
    const res = await verifyPassword("wrong-password", hash)
    expect(res).toEqual({ valid: false, needsRehash: false })
  })

  it("verifies legacy plaintext password and flags needsRehash=true", async () => {
    const res = await verifyPassword("legacy123", "legacy123")
    expect(res).toEqual({ valid: true, needsRehash: true })

    const bad = await verifyPassword("legacy123", "other")
    expect(bad).toEqual({ valid: false, needsRehash: false })
  })

  it("handles null, undefined, empty, and malformed hashes safely", async () => {
    expect(await verifyPassword("", "abc")).toEqual({
      valid: false,
      needsRehash: false,
    })
    expect(await verifyPassword("abc", null)).toEqual({
      valid: false,
      needsRehash: false,
    })
    expect(await verifyPassword("abc", "$scrypt$invalid")).toEqual({
      valid: false,
      needsRehash: false,
    })
  })
})
