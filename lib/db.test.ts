import { describe, it, expect } from "vitest"
import { escapeId } from "@/lib/db"

describe("escapeId()", () => {
  it("membungkus identifier valid dengan backtick", () => {
    expect(escapeId("users")).toBe("`users`")
    expect(escapeId("audit_logs_2024")).toBe("`audit_logs_2024`")
  })

  it("menolak identifier dengan karakter berbahaya (SQL injection)", () => {
    expect(() => escapeId("users; DROP TABLE x")).toThrow(/Invalid SQL identifier/)
    expect(() => escapeId("a`b")).toThrow(/Invalid SQL identifier/)
    expect(() => escapeId("na-ma")).toThrow(/Invalid SQL identifier/)
    expect(() => escapeId("")).toThrow(/Invalid SQL identifier/)
  })
})
