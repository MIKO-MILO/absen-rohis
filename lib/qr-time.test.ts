import { describe, it, expect } from "vitest"
import {
  parseServerDateTime,
  isQrTokenExpired,
  toWIBLocalDateString,
} from "./qr-time"

describe("lib/qr-time", () => {
  it("parses MySQL DATETIME string as WIB (+07:00) regardless of server timezone", () => {
    const parsed = parseServerDateTime("2026-11-30 12:30:00")
    expect(parsed).not.toBeNull()
    // 12:30:00 WIB == 05:30:00 UTC
    expect(parsed!.toISOString()).toBe("2026-11-30T05:30:00.000Z")
  })

  it("parses ISO strings with explicit Z or offset", () => {
    const utc = parseServerDateTime("2026-11-30T05:30:00.000Z")
    expect(utc?.toISOString()).toBe("2026-11-30T05:30:00.000Z")
  })

  it("correctly detects expired vs valid QR tokens in WIB", () => {
    const expiredAt = "2026-11-30 12:30:00" // 05:30:00Z
    const beforeExpiry = new Date("2026-11-30T05:29:59.000Z")
    const afterExpiry = new Date("2026-11-30T05:30:01.000Z")

    expect(isQrTokenExpired(expiredAt, beforeExpiry)).toBe(false)
    expect(isQrTokenExpired(expiredAt, afterExpiry)).toBe(true)
  })

  it("treats null/undefined expiredAt as not expired, and malformed string as expired (fail-closed)", () => {
    expect(isQrTokenExpired(null)).toBe(false)
    expect(isQrTokenExpired(undefined)).toBe(false)
    expect(isQrTokenExpired("not-a-date")).toBe(true)
  })

  it("formats Date into WIB (UTC+7) YYYY-MM-DD, shifting day correctly across UTC midnight", () => {
    // 2026-11-30T18:00:00Z == 2026-12-01 01:00 WIB -> tanggal harus 2026-12-01
    expect(toWIBLocalDateString(new Date("2026-11-30T18:00:00.000Z"))).toBe(
      "2026-12-01"
    )
    // 2026-11-30T16:59:59Z == 2026-11-30 23:59:59 WIB -> masih 2026-11-30
    expect(toWIBLocalDateString(new Date("2026-11-30T16:59:59.000Z"))).toBe(
      "2026-11-30"
    )
  })
})
