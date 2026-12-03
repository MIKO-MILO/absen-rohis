import { query, queryOne } from "@/lib/db"
import { hashPassword, verifyPassword } from "@/lib/password"
import { clearImpersonationCookie, setSessionCookie } from "@/lib/auth-server"
import { createAuditLog } from "@/lib/audit-log"
import type { SessionData } from "@/lib/auth-client"
import { withRequestMetrics } from "@/lib/request-metrics"
import { checkMemoryRateLimit } from "@/lib/rate-limit"
import { getClientIp } from "@/lib/request-client"
import { COST_SAFETY } from "@/lib/cost-safety"

interface AdminLoginRow {
  id: number
  username: string | null
  nama: string | null
  role: string
  password: string | null
}

interface PanitiaLoginRow {
  id: number
  nama: string | null
  password: string | null
  divisi: string | null
}

interface UserLoginRow {
  id: number
  nama: string | null
  password: string | null
  kelas: string | null
}

export const POST = withRequestMetrics(async function POST(req: Request) {
  try {
    // ─── 0. Rate Limiting Check (In-memory, per IP + identifier) ───────────
    const ip = getClientIp(req)
    const body = await req.json()
    const identifier =
      typeof body.identifier === "string" ? body.identifier.trim() : ""
    const password = body.password

    const limitResult = checkMemoryRateLimit({
      key: `rate:login:${ip}:${identifier.slice(0, 100).toLowerCase()}`,
      limit: COST_SAFETY.rateLimit.loginPerMin,
      windowSeconds: 60,
    })

    const loginLimit = COST_SAFETY.rateLimit.loginPerMin
    const headers: Record<string, string> = {
      "X-RateLimit-Limit": String(loginLimit),
      "X-RateLimit-Remaining": String(limitResult.remaining),
      "X-RateLimit-Reset": limitResult.resetAt.toISOString(),
    }

    if (!limitResult.allowed) {
      const retryAfter = Math.max(
        0,
        Math.ceil((limitResult.resetAt.getTime() - Date.now()) / 1000)
      )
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

    // Escape karakter wildcard LIKE agar pencocokan email hanya cocok persis
    const emailPattern = identifier.replace(/([\\%_])/g, "\\$1")
    const isNumericNis = /^\d{1,15}$/.test(identifier)

    let sessionData: SessionData | null = null
    let redirectUrl: string | null = null
    let accountFound = false

    const trySiswaByNis = async (): Promise<boolean> => {
      if (!isNumericNis) return false
      // Gunakan string identifier (sesuai tipe VARCHAR(50)) agar index idx_nis terpakai
      const userData = await queryOne<UserLoginRow>(
        "SELECT `id`, `nama`, `password`, `kelas` FROM `users` WHERE `nis` = ? LIMIT 1",
        [identifier]
      )
      if (!userData) return false
      accountFound = true
      const { valid, needsRehash } = await verifyPassword(password, userData.password)
      if (valid) {
        if (needsRehash) {
          void hashPassword(password)
            .then((hashed) =>
              query(
                "UPDATE `users` SET `password` = ? WHERE `id` = ? AND `password` = ?",
                [hashed, userData.id, userData.password]
              )
            )
            .catch((err) =>
              console.error("[AUTH] Failed to migrate user password hash:", err)
            )
        }
        sessionData = {
          id: userData.id,
          nama: userData.nama ?? "",
          role: "siswa",
          kelas: userData.kelas ?? undefined,
        }
        redirectUrl = "/user/home"
      }
      return true
    }

    const tryAdminAndPanitiaAndEmail = async () => {
      // 1. Cek di tabel Admin
      const adminData = await queryOne<AdminLoginRow>(
        "SELECT `id`, `username`, `nama`, `role`, `password` FROM `admin` WHERE `username` = ? LIMIT 1",
        [identifier]
      )
      if (adminData) {
        accountFound = true
        const { valid, needsRehash } = await verifyPassword(
          password,
          adminData.password
        )
        if (valid) {
          if (needsRehash) {
            void hashPassword(password)
              .then((hashed) =>
                query(
                  "UPDATE `admin` SET `password` = ? WHERE `id` = ? AND `password` = ?",
                  [hashed, adminData.id, adminData.password]
                )
              )
              .catch((err) =>
                console.error("[AUTH] Failed to migrate admin password hash:", err)
              )
          }
          const roleVal = (adminData.role ?? "admin") as "superadmin" | "admin"
          sessionData = {
            id: adminData.id,
            username: adminData.username ?? undefined,
            nama: adminData.nama ?? "",
            role: roleVal,
          }
          redirectUrl = "/admin/dashboard"
          return
        }
      }

      // 2. Cek di tabel Panitia (email, tidak case-sensitive)
      const panitiaData = await queryOne<PanitiaLoginRow>(
        "SELECT `id`, `nama`, `password`, `divisi` FROM `panitia` WHERE `email` LIKE ? LIMIT 1",
        [emailPattern]
      )
      if (panitiaData) {
        accountFound = true
        const { valid, needsRehash } = await verifyPassword(
          password,
          panitiaData.password
        )
        if (valid) {
          if (needsRehash) {
            void hashPassword(password)
              .then((hashed) =>
                query(
                  "UPDATE `panitia` SET `password` = ? WHERE `id` = ? AND `password` = ?",
                  [hashed, panitiaData.id, panitiaData.password]
                )
              )
              .catch((err) =>
                console.error(
                  "[AUTH] Failed to migrate panitia password hash:",
                  err
                )
              )
          }
          sessionData = {
            id: panitiaData.id,
            nama: panitiaData.nama ?? "",
            role: "panitia",
            divisi: panitiaData.divisi ?? undefined,
          }
          redirectUrl = "/rohis/home"
          return
        }
      }

      // 3. Cek di tabel Users/Siswa lewat email
      const userByEmail = await queryOne<UserLoginRow>(
        "SELECT `id`, `nama`, `password`, `kelas` FROM `users` WHERE `email` LIKE ? LIMIT 1",
        [emailPattern]
      )
      if (userByEmail) {
        accountFound = true
        const { valid, needsRehash } = await verifyPassword(
          password,
          userByEmail.password
        )
        if (valid) {
          if (needsRehash) {
            void hashPassword(password)
              .then((hashed) =>
                query(
                  "UPDATE `users` SET `password` = ? WHERE `id` = ? AND `password` = ?",
                  [hashed, userByEmail.id, userByEmail.password]
                )
              )
              .catch((err) =>
                console.error("[AUTH] Failed to migrate user password hash:", err)
              )
          }
          sessionData = {
            id: userByEmail.id,
            nama: userByEmail.nama ?? "",
            role: "siswa",
            kelas: userByEmail.kelas ?? undefined,
          }
          redirectUrl = "/user/home"
        }
      }
    }

    // Fast-path: 99% siswa login dengan NIS angka → cek users.nis dulu (1 query ber-index)
    if (isNumericNis) {
      const matchedNis = await trySiswaByNis()
      if (!matchedNis) {
        await tryAdminAndPanitiaAndEmail()
      }
    } else {
      await tryAdminAndPanitiaAndEmail()
    }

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

    const validSession: SessionData = sessionData

    // Simpan session ke HttpOnly Cookie
    await clearImpersonationCookie()
    await setSessionCookie(validSession)

    // Log login audit tanpa menahan respons HTTP
    void createAuditLog({
      actor: validSession,
      action: "login",
      description: `${validSession.nama} logged in as ${validSession.role}`,
    })

    return Response.json({
      user: validSession,
      role: validSession.role,
      redirect: redirectUrl,
    })
  } catch (error: unknown) {
    const isQueueLimit =
      error instanceof Error && error.message.includes("Queue limit reached")

    if (isQueueLimit) {
      // DB pool penuh — kembalikan 503 Service Unavailable (bukan 500)
      return Response.json(
        { error: "Server sedang sibuk, coba beberapa saat lagi." },
        { status: 503, headers: { "Retry-After": "2" } }
      )
    }

    console.error("[LOGIN API ERROR]")
    if (error instanceof Error) {
      console.error("Message:", error.message)
      console.error("Stack:", error.stack)
    } else {
      console.error("Unknown error:", error)
    }

    return Response.json(
      { error: "Terjadi kesalahan server" },
      { status: 500 }
    )
  }
})
