import { describe, it, expect } from "vitest"
import { cn } from "@/lib/utils"

describe("cn()", () => {
  it("menggabungkan beberapa className", () => {
    expect(cn("a", "b")).toBe("a b")
  })

  it("mengabaikan nilai falsy", () => {
    expect(cn("a", false && "b", undefined, null, "c")).toBe("a c")
  })

  it("class Tailwind yang konflik — yang terakhir menang", () => {
    expect(cn("p-2", "p-4")).toBe("p-4")
  })

  it("mendukung conditional object", () => {
    expect(cn({ a: true, b: false })).toBe("a")
  })
})
