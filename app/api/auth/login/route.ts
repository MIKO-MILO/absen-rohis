import { createClient } from "@/lib/supabaseServer"
import { clearImpersonationCookie, setSessionCookie } from "@/lib/auth-server"
import { createAuditLog } from "@/lib/audit-log"
import type { SessionData } from "@/lib/auth-client"
import { withRequestMetrics } from "@/lib/request-metrics"
import { checkRateLimit } from "@/lib/rate-limit"
import { getClientIp } from "@/lib/request-client"

export const POST = withRequestMetrics(async function POST(req: Request) {
  try {
    // ─── 0. Rate Limiting Check ────────────────────────────────────────────
    // Key memakai IP + identifier (bukan IP saja) karena di sekolah banyak siswa
    // berbagi satu IP (NAT/WiFi). Fail-open supaya gangguan database rate limit
    // tidak mengunci seluruh login.
    const ip = getClientIp(req)
    const body = await req.json()
    const identifier =
      typeof body.identifier === "string" ? body.identifier.trim() : ""
    const password = body.password

    const limitResult = await checkRateLimit({
      key: `rate:login:${ip}:${identifier.slice(0, 100).toLowerCase()}`,
      limit: 5,
      windowSeconds: 60,
      failClosed: false,
    })

    const headers: Record<string, string> = {
      "X-RateLimit-Limit": "5",
      "X-RateLimit-Remaining": String(limitResult.remaining),
      "X-RateLimit-Reset": limitResult.resetAt.toISOString(),
    }

    if (!limitResult.allowed) {
      const retryAfter = Math.max(0, Math.ceil((limitResult.resetAt.getTime() - Date.now()) / 1000))
      headers["Retry-After"] = String(retryAfter)
      return Response.json(
        { error: "Too many requests. Please try again later.", retryAfter },
        { status: 429, headers }
      )
    }

    if (!identifier || !password) {
      return Response.json(
        { error: "Username/Email/NIS dan Password wajib diisi" },
        { status: 400, headers }
      )
    }

    const supabase = await createClient()
    // Escape karakter wildcard LIKE agar pencocokan email hanya cocok persis
    const emailPattern = identifier.replace(/([\\%_])/g, "\\$1")
    let sessionData: SessionData | null = null
    let redirectUrl: string | null = null
    // Penanda apakah identifier terdaftar di salah satu tabel akun (untuk pesan error)
    let accountFound = false

    // 1. Cek di tabel Admin
    const { data: adminRaw } = await supabase
      .from("admin")
      .select("*")
      .eq("username", identifier)
      .maybeSingle()
    const adminData = adminRaw as { id: number; username: string | null; nama: string | null; role: string; password: string | null } | null

    console.log("[LOGIN API] Admin data:", adminData)
    if (adminData) accountFound = true

    if (adminData && adminData.password === password) {
      const roleVal = (adminData.role ?? "admin") as "superadmin" | "admin"
      sessionData = {
        id: adminData.id,
        username: adminData.username ?? undefined,
        nama: adminData.nama ?? "",
        role: roleVal,
      }
      redirectUrl = "/admin/dashboard"
    } else {
      // 2. Cek di tabel Panitia (email, tidak case-sensitive)
      const { data: panitiaData } = await supabase
        .from("panitia")
        .select("*")
        .ilike("email", emailPattern)
        .maybeSingle()
      const panitiaData = panitiaRaw as { id: number; nama: string | null; password: string | null; divisi: string | null } | null

      console.log("[LOGIN API] Panitia data:", panitiaData)
      if (panitiaData) accountFound = true

      if (panitiaData && panitiaData.password === password) {
        sessionData = {
          id: panitiaData.id,
          nama: panitiaData.nama ?? "",
          role: "panitia",
          divisi: panitiaData.divisi ?? undefined,
        }
        redirectUrl = "/rohis/home"
      } else {
        // 3. Cek di tabel Users/Siswa: cocokkan lewat email ATAU NIS
        const { data: userByEmail } = await supabase
          .from("users")
          .select("*")
          .ilike("email", emailPattern)
          .maybeSingle()
        const userData = userRaw as { id: number; nama: string | null; password: string | null; kelas: string | null } | null

        // Email siswa berformat "<NIS>@absen.id", jadi login dengan NIS polos
        // harus dicocokkan ke kolom `nis` yang bertipe angka.
        const nisNumber = /^\d{1,15}$/.test(identifier) ? Number(identifier) : null

        let userData = userByEmail
        if (!userData && nisNumber !== null) {
          const { data: userByNis } = await supabase
            .from("users")
            .select("*")
            .eq("nis", nisNumber)
            .maybeSingle()
          userData = userByNis
        }

        console.log("[LOGIN API] User data:", userData)
        if (userData) accountFound = true

        if (userData && userData.password === password) {
          sessionData = {
            id: userData.id,
            nama: userData.nama ?? "",
            role: "siswa",
            kelas: userData.kelas ?? undefined,
          }
          redirectUrl = "/user/home"
        }
      }
    }

    console.log("[LOGIN API] Final session data to return:", sessionData)

    if (!sessionData || !redirectUrl) {
      return Response.json(
        {
          error: accountFound
            ? "Password salah. Password default kamu adalah NIS."
            : "NIS/Email tidak terdaftar. Periksa kembali atau hubungi panitia.",
        },
        { status: 401, headers }
      )
    }

    // Simpan session ke HttpOnly Cookie
    await clearImpersonationCookie()
    await setSessionCookie(sessionData)

    // Log login audit
    await createAuditLog({
      actor: sessionData,
      action: "login",
      description: `${sessionData.nama} logged in as ${sessionData.role}`,
    })

    const responseJson = {
      user: sessionData,
      role: sessionData.role,
      redirect: redirectUrl,
    }

    console.log("[LOGIN API] Full API response:", responseJson)

    return Response.json(responseJson)
  } catch (error: unknown) {
    console.error("Login error:", error)
    return Response.json({ error: "Terjadi kesalahan server" }, { status: 500 })
  }
})
