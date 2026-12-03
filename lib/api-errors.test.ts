import { describe, it, expect, vi } from "vitest"
import {
  jsonError,
  handleAuthError,
  serverErrorResponse,
} from "@/lib/api-errors"

describe("lib/api-errors", () => {
  it("jsonError mengembalikan bentuk konsisten { success:false, error } + status", async () => {
    const res = jsonError(418, "teapot")
    expect(res.status).toBe(418)
    expect(await res.json()).toEqual({ success: false, error: "teapot" })
  })

  it("handleAuthError memetakan Unauthorized -> 401 dan Forbidden -> 403", async () => {
    const u = handleAuthError(new Error("Unauthorized"))
    expect(u?.status).toBe(401)
    expect(await u!.json()).toEqual({ success: false, error: "Unauthorized" })

    const f = handleAuthError(new Error("Forbidden"))
    expect(f?.status).toBe(403)
    expect(await f!.json()).toEqual({ success: false, error: "Forbidden" })
  })

  it("handleAuthError mengembalikan null untuk error non-auth", () => {
    expect(handleAuthError(new Error("boom"))).toBeNull()
    expect(handleAuthError("string error")).toBeNull()
    expect(handleAuthError(null)).toBeNull()
    expect(handleAuthError(undefined)).toBeNull()
  })

  it("serverErrorResponse mencatat di server tanpa membocorkan pesan asli ke client", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    const res = serverErrorResponse(
      "api/test",
      new Error("SQL syntax error near 'SELECT password FROM users'")
    )
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ success: false, error: "Internal Server Error" })
    expect(JSON.stringify(body)).not.toContain("SELECT password")
    expect(JSON.stringify(body)).not.toContain("SQL syntax")
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})
