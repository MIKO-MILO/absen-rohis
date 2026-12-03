import { describe, it, expect, vi, beforeEach } from "vitest"
import { NextRequest } from "next/server"
import {
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from "@/lib/auth-server"

// Track DB mutations to prove database is never modified on unauthorized requests
const mockDbUpdate = vi.fn()
const mockDbDelete = vi.fn()
const mockDbInsert = vi.fn()
const mockDbSelect = vi.fn()

// Mock next/headers cookies()
let currentSessionCookie: string | undefined
const mockCookieGet = vi.fn((name: string) => {
  if (name === SESSION_COOKIE_NAME && currentSessionCookie !== undefined) {
    return { name, value: currentSessionCookie }
  }
  return undefined
})
const mockCookieSet = vi.fn((name: string, value: string) => {
  if (name === SESSION_COOKIE_NAME) {
    currentSessionCookie = value
  }
})
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: mockCookieGet,
    set: mockCookieSet,
    delete: vi.fn(),
  })),
}))

// Mock supabaseServer
vi.mock("@/lib/supabaseServer", () => ({
  createClient: vi.fn(async () => ({
    from: vi.fn((table: string) => {
      const chain: Record<string, unknown> = {
        select: vi.fn((cols?: string) => {
          mockDbSelect(table, cols)
          return chain
        }),
        insert: vi.fn((payload: unknown) => {
          mockDbInsert(table, payload)
          return chain
        }),
        update: vi.fn((payload: unknown) => {
          mockDbUpdate(table, payload)
          return chain
        }),
        delete: vi.fn(() => {
          mockDbDelete(table)
          return chain
        }),
        eq: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => Promise.resolve({ data: [], error: null })),
        range: vi.fn(() => Promise.resolve({ data: [], error: null })),
        maybeSingle: vi.fn(() => Promise.resolve({ data: null, error: null })),
        single: vi.fn(() => Promise.resolve({ data: { id: 1, nama: "Test" }, error: null })),
      }
      return chain
    }),
  })),
}))

// Mock audit-log & request-metrics & cost-guard side effects
vi.mock("@/lib/audit-log", () => ({
  createAuditLog: vi.fn(async () => {}),
}))

import { GET as absensiGet } from "@/app/api/absensi/route"
import {
  GET as absensiByIdGet,
  PUT as absensiByIdPut,
  DELETE as absensiByIdDelete,
} from "@/app/api/absensi/[id]/route"
import {
  GET as usersByIdGet,
  PUT as usersByIdPut,
  DELETE as usersByIdDelete,
} from "@/app/api/users/[id]/route"
import {
  GET as panitiaByIdGet,
  PUT as panitiaByIdPut,
} from "@/app/api/panitia/[id]/route"
import {
  GET as adminGet,
  POST as adminPost,
} from "@/app/api/admin/route"
import { GET as exportGet } from "@/app/api/absensi/export/route"

function setRawSessionCookie(value: string | undefined) {
  currentSessionCookie = value
}

async function loginAs(session: {
  id: number
  role: "siswa" | "panitia" | "admin"
  nama: string
  nis?: string
  kelas?: string
}) {
  await setSessionCookie(session)
}

describe("P2 Real API Authorization Tests (HTTP Route Handlers)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setRawSessionCookie(undefined)
  })

  it("1. Siswa A reading Siswa B's attendance (GET /api/absensi?user_id=202) -> 403 Forbidden", async () => {
    await loginAs({
      id: 101,
      role: "siswa",
      nama: "Siswa A",
      nis: "1001",
      kelas: "X TL - A",
    })

    const req = new NextRequest("http://localhost:3000/api/absensi?user_id=202", {
      method: "GET",
    })
    const res = await absensiGet(req)
    expect(res.status).toBe(403)
    expect(mockDbSelect).not.toHaveBeenCalled()
  })

  it("2. Siswa A modifying Siswa B's attendance (PUT /api/absensi/202) -> 403 Forbidden, DB unchanged", async () => {
    await loginAs({
      id: 101,
      role: "siswa",
      nama: "Siswa A",
    })

    const req = new NextRequest("http://localhost:3000/api/absensi/202", {
      method: "PUT",
      body: JSON.stringify({ status: "Hadir" }),
      headers: { "content-type": "application/json" },
    })
    const res = await absensiByIdPut(req, { params: Promise.resolve({ id: "202" }) })
    expect(res.status).toBe(403)
    expect(mockDbUpdate).not.toHaveBeenCalled()
  })

  it("3. Siswa A deleting another student's data (DELETE /api/absensi/202 & DELETE /api/users/202) -> 403 Forbidden, DB unchanged", async () => {
    await loginAs({
      id: 101,
      role: "siswa",
      nama: "Siswa A",
    })

    const reqAbsensi = new NextRequest("http://localhost:3000/api/absensi/202", {
      method: "DELETE",
    })
    const resAbsensi = await absensiByIdDelete(reqAbsensi, {
      params: Promise.resolve({ id: "202" }),
    })
    expect(resAbsensi.status).toBe(403)

    const reqUser = new NextRequest("http://localhost:3000/api/users/202", {
      method: "DELETE",
    })
    const resUser = await usersByIdDelete(reqUser, {
      params: Promise.resolve({ id: "202" }),
    })
    expect(resUser.status).toBe(403)
    expect(mockDbDelete).not.toHaveBeenCalled()
  })

  it("4. Panitia accessing admin-only endpoints (GET /api/admin, POST /api/admin, GET /api/absensi/202, GET /api/absensi/export) -> 403 Forbidden", async () => {
    await loginAs({
      id: 50,
      role: "panitia",
      nama: "Panitia 1",
    })

    const resAdminGet = await adminGet(new NextRequest("http://localhost:3000/api/admin"))
    expect(resAdminGet.status).toBe(403)

    const reqAdminPost = new NextRequest("http://localhost:3000/api/admin", {
      method: "POST",
      body: JSON.stringify({
        username: "evil",
        password: "Password123!",
        nama: "Evil",
        role: "admin",
      }),
      headers: { "content-type": "application/json" },
    })
    const resAdminPost = await adminPost(reqAdminPost)
    expect(resAdminPost.status).toBe(403)
    expect(mockDbInsert).not.toHaveBeenCalled()

    const reqAbsensiId = new NextRequest("http://localhost:3000/api/absensi/202", {
      method: "GET",
    })
    const resAbsensiId = await absensiByIdGet(reqAbsensiId, {
      params: Promise.resolve({ id: "202" }),
    })
    expect(resAbsensiId.status).toBe(403)

    const reqExport = new NextRequest("http://localhost:3000/api/absensi/export", {
      method: "GET",
    })
    const resExport = await exportGet(reqExport)
    expect(resExport.status).toBe(403)
  })

  it("5. Panitia trying to escalate role to admin (PUT /api/panitia/50) -> 403 Forbidden, DB unchanged", async () => {
    await loginAs({
      id: 50,
      role: "panitia",
      nama: "Panitia 1",
    })

    const req = new NextRequest("http://localhost:3000/api/panitia/50", {
      method: "PUT",
      body: JSON.stringify({ role: "admin", nama: "Panitia 1" }),
      headers: { "content-type": "application/json" },
    })
    const res = await panitiaByIdPut(req, { params: Promise.resolve({ id: "50" }) })
    expect(res.status).toBe(403)
    expect(mockDbUpdate).not.toHaveBeenCalled()
  })

  it("6. User trying mass assignment role escalation (PUT /api/users/101) -> 403 Forbidden", async () => {
    await loginAs({
      id: 101,
      role: "siswa",
      nama: "Siswa A",
    })

    const req = new NextRequest("http://localhost:3000/api/users/101", {
      method: "PUT",
      body: JSON.stringify({ role: "admin", nama: "Hacked" }),
      headers: { "content-type": "application/json" },
    })
    const res = await usersByIdPut(req, { params: Promise.resolve({ id: "101" }) })
    expect(res.status).toBe(403)
    expect(mockDbUpdate).not.toHaveBeenCalled()
  })

  it("7. Request without session -> 401 Unauthorized", async () => {
    setRawSessionCookie(undefined)

    const res1 = await absensiGet(new NextRequest("http://localhost:3000/api/absensi"))
    expect(res1.status).toBe(401)

    const res2 = await usersByIdGet(new NextRequest("http://localhost:3000/api/users/1"), {
      params: Promise.resolve({ id: "1" }),
    })
    expect(res2.status).toBe(401)

    const res3 = await panitiaByIdGet(new NextRequest("http://localhost:3000/api/panitia/1"), {
      params: Promise.resolve({ id: "1" }),
    })
    expect(res3.status).toBe(401)

    const res4 = await adminGet(new NextRequest("http://localhost:3000/api/admin"))
    expect(res4.status).toBe(401)
  })

  it("8. Request with invalid/tampered session -> 401 Unauthorized", async () => {
    setRawSessionCookie("eyJpZCI6MSwicm9sZSI6ImFkbWluIn0.invalid_signature")

    const res1 = await absensiGet(new NextRequest("http://localhost:3000/api/absensi"))
    expect(res1.status).toBe(401)

    const res2 = await adminGet(new NextRequest("http://localhost:3000/api/admin"))
    expect(res2.status).toBe(401)
  })

  it("9. Request with expired session -> 401 Unauthorized", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000)
    await loginAs({
      id: 1,
      role: "admin",
      nama: "Admin",
    })
    nowSpy.mockRestore()

    const res1 = await absensiGet(new NextRequest("http://localhost:3000/api/absensi"))
    expect(res1.status).toBe(401)

    const res2 = await adminGet(new NextRequest("http://localhost:3000/api/admin"))
    expect(res2.status).toBe(401)
  })
})
