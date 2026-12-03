import { NextResponse } from "next/server"

/**
 * Bentuk respons error API yang konsisten: { success: false, error: "..." }.
 * Dipakai oleh seluruh route handler agar pesan error seragam dan tidak
 * membocorkan detail internal.
 */
export function jsonError(status: number, message: string) {
  return NextResponse.json({ success: false, error: message }, { status })
}

/**
 * Handler error standar untuk catch-block route handler:
 * - Error auth (Unauthorized/Forbidden) → 401/403.
 * - Error tak terduga → log di server + 500 generik (tanpa membocorkan
 *   detail internal seperti pesan error SQL/DB).
 *
 * Menggantikan pola catch manual yang diduplikasi di banyak route.
 */
export function handleRouteError(
  context: string,
  error: unknown
): NextResponse {
  const authResponse = handleAuthError(error)
  if (authResponse) return authResponse
  return serverErrorResponse(context, error)
}

/**
 * Menangani error otentikasi/otorisasi yang dilempar helper sesi
 * (requireAdminSession, requireAdminOrPanitiaSession, dll.) memakai
 * `new Error("Unauthorized" | "Forbidden")`.
 *
 * Mengembalikan NextResponse bila error adalah auth error, atau null jika bukan.
 */
export function handleAuthError(error: unknown): NextResponse | null {
  if (error instanceof Error && error.message === "Unauthorized") {
    return jsonError(401, "Unauthorized")
  }
  if (error instanceof Error && error.message === "Forbidden") {
    return jsonError(403, "Forbidden")
  }
  return null
}

/**
 * Mencatat error tak terduga di server dan mengembalikan respons 500 generik.
 * Detail asli (mis. pesan error SQL) TIDAK dikirim ke client agar tidak
 * membocorkan struktur database/implementasi.
 */
export function serverErrorResponse(context: string, error: unknown) {
  console.error(`[api] ${context}`, error)
  return jsonError(500, "Internal Server Error")
}
