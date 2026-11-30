import { describe, it, expect } from "vitest"
import {
  COST_SAFETY,
  clampPage,
  clampPageSize,
  safePagination,
} from "@/lib/cost-safety"

describe("clampPage()", () => {
  it("mengembalikan 1 untuk nilai tidak valid", () => {
    expect(clampPage("abc")).toBe(1)
    expect(clampPage(0)).toBe(1)
    expect(clampPage(-5)).toBe(1)
    expect(clampPage(null)).toBe(1)
    expect(clampPage(undefined)).toBe(1)
  })

  it("membulatkan ke bawah angka desimal", () => {
    expect(clampPage(2.7)).toBe(2)
    expect(clampPage("3.9")).toBe(3)
  })

  it("meneruskan angka bulat positif", () => {
    expect(clampPage(4)).toBe(4)
    expect(clampPage("10")).toBe(10)
  })
})

describe("clampPageSize()", () => {
  it("memakai default saat nilai tidak valid", () => {
    expect(clampPageSize(0)).toBe(COST_SAFETY.pagination.defaultPageSize)
    expect(clampPageSize(-1)).toBe(COST_SAFETY.pagination.defaultPageSize)
    expect(clampPageSize("abc")).toBe(COST_SAFETY.pagination.defaultPageSize)
  })

  it("membatasi ke maxPageSize", () => {
    expect(clampPageSize(999_999)).toBe(COST_SAFETY.pagination.maxPageSize)
    expect(clampPageSize(String(COST_SAFETY.pagination.maxPageSize + 1))).toBe(
      COST_SAFETY.pagination.maxPageSize
    )
  })

  it("meneruskan ukuran yang masih dalam batas", () => {
    expect(clampPageSize(50)).toBe(50)
    expect(clampPageSize("30")).toBe(30)
  })
})

describe("safePagination()", () => {
  it("menghitung offset dari page & limit", () => {
    const r = safePagination(new URLSearchParams("page=2&limit=50"))
    expect(r).toEqual({ page: 2, pageSize: 50, offset: 50 })
  })

  it("memakai nilai default untuk params kosong", () => {
    const r = safePagination(new URLSearchParams(""))
    expect(r.page).toBe(1)
    expect(r.pageSize).toBe(COST_SAFETY.pagination.defaultPageSize)
    expect(r.offset).toBe(0)
  })

  it("meng-clamp nilai yang tidak valid & berlebihan", () => {
    const r = safePagination(new URLSearchParams("page=abc&perPage=999999"))
    expect(r.page).toBe(1)
    expect(r.pageSize).toBe(COST_SAFETY.pagination.maxPageSize)
    expect(r.offset).toBe(0)
  })

  it("mendukung alias perPage & pageSize", () => {
    expect(safePagination(new URLSearchParams("perPage=25")).pageSize).toBe(25)
    expect(safePagination(new URLSearchParams("pageSize=15")).pageSize).toBe(15)
  })
})
