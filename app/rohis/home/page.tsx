"use client"

import { useEffect, useState, useCallback, useRef } from "react"
import { useRouter } from "next/navigation"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Separator } from "@/components/ui/separator"
import ClockWIB from "@/components/mycomponent/clock"
import { Clock, AlignLeft, QrCode } from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { LogOut } from "lucide-react"
import { ModeButton } from "@/components/mode-button"
import {
  getActiveConfig,
  isOutsideAbsensiTime,
  DEFAULT_CONFIG,
  type TestConfig,
} from "@/lib/client-config"
import { ImpersonationBanner } from "@/components/ImpersonationBanner"
import { fetchSession, clearAllLocalStorageSessions } from "@/lib/auth-client"
import { usePanitiaSessionGuard } from "@/lib/use-panitia-session-guard"
import { SessionInvalidatedModal } from "@/components/SessionInvalidatedModal"
import { LogoutConfirmModal } from "@/components/LogoutConfirmModal"

// ─── Types ────────────────────────────────────────────────────────────────────
type Status = "hadir" | "tidak_hadir" | "berhalangan"

interface RiwayatItem {
  id: number
  tanggal: string
  hari: string
  waktu: string
  status: Status
  nama: string
  nis: string | number
  kelas: string
}

interface PanitiaSession {
  id: string | number
  nama: string
  divisi: string
  role?: string
}

interface AbsensiResponse {
  id: number
  status: string
  tanggal: string
  waktu: string
  users: {
    nama: string
    nis: string
    kelas: string
  } | null
}

// ─── Config ───────────────────────────────────────────────────────────────────
const STATUS_LABEL: Record<Status, string> = {
  hadir: "Hadir",
  tidak_hadir: "Tidak Hadir",
  berhalangan: "Berhalangan",
}

const STATUS_STYLE: Record<Status, string> = {
  hadir: "bg-primary/10 text-primary border-primary/20",
  tidak_hadir: "bg-destructive/10 text-destructive border-destructive/20",
  berhalangan: "bg-blue-500/10 text-blue-500 border-blue-500/20",
}

const STATUS_DOT: Record<Status, string> = {
  hadir: "bg-primary",
  tidak_hadir: "bg-destructive",
  berhalangan: "bg-blue-500",
}

const getHari = (tanggal: string) => {
  if (!tanggal || tanggal === "—") return "—"

  const [y, m, d] = tanggal.split("-").map(Number)
  const date = new Date(y, m - 1, d)

  return date.toLocaleDateString("id-ID", {
    weekday: "long",
  })
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function AbsenSholatPage() {
  const router = useRouter()

  // Guard: auto-logout jika data panitia diubah oleh admin
  const { showModal: showSessionModal, handleLogout: handleSessionLogout } =
    usePanitiaSessionGuard()
  const [config, setConfig] = useState<TestConfig>(getActiveConfig())
  const [isServerConfigLoaded, setIsServerConfigLoaded] = useState(false)
  const [data, setData] = useState<RiwayatItem[]>([])
  const [loading, setLoading] = useState(true)
  const [panitia, setPanitia] = useState<PanitiaSession | null>(null)
  const [now, setNow] = useState<Date | null>(null)
  const [isImpersonating, setIsImpersonating] = useState(false)
  const isFetchingConfigRef = useRef(false)
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false)

  async function handleLogout() {
    if (isImpersonating) {
      // Jika dalam mode impersonasi, jangan logout
      alert(
        "Anda dalam mode impersonasi! Silakan keluar dari mode impersonasi terlebih dahulu di banner di atas."
      )
      return
    }

    // Clear all localStorage sessions
    localStorage.removeItem("panitia_session")
    localStorage.removeItem("admin_session")
    localStorage.removeItem("siswa_session")

    // Clear the server-side cookie by calling the API
    await fetch("/api/auth/logout", { method: "POST" })

    // Redirect to login and hard reload to clear state
    window.location.href = "/"
  }

  const fetchConfig = useCallback(async () => {
    if (isFetchingConfigRef.current) return
    isFetchingConfigRef.current = true
    try {
      const res = await fetch("/api/config")
      if (res.ok) {
        const dbConfig = await res.json()
        // Merge dengan DEFAULT_CONFIG supaya field baru (ABSENSI_START_HOUR, dll) selalu ada
        const merged = { ...DEFAULT_CONFIG, ...dbConfig }
        setConfig(merged)
        setIsServerConfigLoaded(true)
        try {
          localStorage.setItem("test_config_superadmin", JSON.stringify(merged))
        } catch {
          /* ignore quota errors */
        }
      }
    } catch {
      /* silent error */
    } finally {
      isFetchingConfigRef.current = false
    }
  }, [])

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => {
      setNow(new Date())
      void fetchConfig()
    })

    const timeInterval = setInterval(() => {
      setNow(new Date())
    }, 1000)

    const configInterval = setInterval(() => {
      void fetchConfig()
    }, 60000)

    return () => {
      window.cancelAnimationFrame(frameId)
      clearInterval(timeInterval)
      clearInterval(configInterval)
    }
  }, [fetchConfig])

  const fetchAbsensi = useCallback(async (panitiaId: string | number) => {
    try {
      const res = await fetch(`/api/absensi?panitia_id=${panitiaId}`)
      if (!res.ok) throw new Error("Gagal mengambil data")
      const result = await res.json()

      const formatted: RiwayatItem[] = (result as AbsensiResponse[]).map(
        (e): RiwayatItem => {
          let rawStatus = (e.status || "").trim().toLowerCase()
          if (rawStatus === "tidak hadir") rawStatus = "tidak_hadir"

          const tanggal = e.tanggal ?? "—"

          return {
            id: e.id,
            nama: e.users?.nama || "Tidak diketahui",
            nis: e.users?.nis || "—",
            kelas: e.users?.kelas || "—",
            tanggal,
            hari: getHari(tanggal),
            waktu: e.waktu ?? "—",
            status: (["hadir", "berhalangan", "tidak_hadir"].includes(rawStatus)
              ? rawStatus
              : "tidak_hadir") as Status,
          }
        }
      )

      setData(formatted)
    } catch (err: unknown) {
      console.error("Error fetching absensi:", err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let isMounted = true
    let failSafeTimer: ReturnType<typeof setTimeout> | null = null

    const loadSession = async () => {
      failSafeTimer = setTimeout(() => {
        if (isMounted) {
          console.warn(
            "[PANITIA HOME] Session check timed out, forcing redirect"
          )
          clearAllLocalStorageSessions()
          setLoading(false)
          router.push("/")
        }
      }, 15000)

      const apiSession = await fetchSession()

      if (!isMounted) {
        if (failSafeTimer) clearTimeout(failSafeTimer)
        return
      }

      setIsImpersonating(!!apiSession?.impersonation)

      if (apiSession && apiSession.user) {
        if (failSafeTimer) clearTimeout(failSafeTimer)
        setPanitia({
          id: apiSession.user.id,
          nama: apiSession.user.nama,
          divisi: apiSession.user.divisi || "Administrator",
          role: apiSession.user.role,
        })
        void fetchAbsensi(apiSession.user.id)
        return
      }

      let sessionStr = localStorage.getItem("panitia_session")
      if (!sessionStr) {
        sessionStr =
          localStorage.getItem("admin_session") ||
          localStorage.getItem("siswa_session")
      }
      console.log(
        "[PANITIA HOME] Session string from localStorage:",
        sessionStr
      )

      if (!sessionStr) {
        if (failSafeTimer) clearTimeout(failSafeTimer)
        clearAllLocalStorageSessions()
        setLoading(false)
        if (isMounted) router.push("/")
        return
      }

      try {
        const session: PanitiaSession & { role?: string } =
          JSON.parse(sessionStr)
        console.log("[PANITIA HOME] Parsed session:", session)
        console.log("[PANITIA HOME] session.divisi:", session.divisi)
        console.log("[PANITIA HOME] session.role:", session.role)

        const isAdminUser =
          session.role === "admin" || session.role === "superadmin"

        if (!isAdminUser && session.role !== "panitia") {
          if (failSafeTimer) clearTimeout(failSafeTimer)
          clearAllLocalStorageSessions()
          setLoading(false)
          if (isMounted) router.push("/")
          return
        }

        if (failSafeTimer) clearTimeout(failSafeTimer)
        if (isAdminUser) {
          setPanitia({
            id: session.id,
            nama: session.nama || "Admin",
            divisi: "Administrator",
            role: session.role,
          })
          fetchAbsensi(0)
        } else {
          setPanitia(session)
          console.log("[PANITIA HOME] setPanitia called with:", session)
          fetchAbsensi(session.id)
        }
      } catch {
        if (failSafeTimer) clearTimeout(failSafeTimer)
        clearAllLocalStorageSessions()
        setLoading(false)
        if (isMounted) router.push("/")
      }
    }

    loadSession()

    return () => {
      isMounted = false
      if (failSafeTimer) clearTimeout(failSafeTimer)
    }
  }, [router, fetchAbsensi])

  const isMounted = now !== null

  const isTimeAllowed =
    isMounted && now ? !isOutsideAbsensiTime(now, config) : true

  const isRestrictionEnabled = config.ENABLE_TIME_RESTRICTION

  const shouldDisableButton =
    !isServerConfigLoaded ||
    (isMounted && isRestrictionEnabled && !isTimeAllowed)

  return (
    <div className="flex min-h-screen flex-col items-center bg-background">
      <SessionInvalidatedModal
        open={showSessionModal}
        onLogout={handleSessionLogout}
      />
      <LogoutConfirmModal
        open={showLogoutConfirm}
        onConfirm={() => {
          setShowLogoutConfirm(false)
          handleLogout()
        }}
        onCancel={() => setShowLogoutConfirm(false)}
      />
      <ImpersonationBanner />
      {/* ── Header Banner ── */}
      <div
        className="relative w-full max-w-md overflow-hidden rounded-b-[2rem] px-5 pt-10 pb-8 shadow-lg shadow-teal-900/10"
        style={{
          background: "linear-gradient(135deg, #0d9488 0%, #0891b2 100%)",
        }}
      >
        {/* Decorative circles */}
        <div
          aria-hidden
          className="absolute -top-10 -right-10 h-40 w-40 rounded-full bg-white/10"
        />
        <div
          aria-hidden
          className="absolute -bottom-5 -left-7.5 h-25 w-25 rounded-full bg-white/5"
        />

        {/* User Info */}
        <div className="relative z-10 flex items-center gap-3">
          <Avatar className="h-12 w-12 ring-2 ring-white/40 ring-offset-1 ring-offset-teal-600">
            <AvatarFallback className="bg-teal-700 font-bold text-white">
              {panitia?.nama?.substring(0, 2).toUpperCase() || "..."}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base leading-tight font-semibold text-white">
              {panitia?.nama || "Memuat..."}
            </h1>
            <p className="text-xs text-teal-50">
              {panitia?.divisi || "Memuat..."}
            </p>
            <ClockWIB />
          </div>

          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="rounded-xl bg-white/15 p-2 transition-colors outline-none hover:bg-white/25">
                  <AlignLeft className="h-5 w-5 text-white" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset={8}
                className="w-52 rounded-2xl border border-border bg-card p-1.5 shadow-xl"
              >
                {/* Header info user */}
                <DropdownMenuLabel className="px-3 py-2">
                  <div className="flex items-center gap-2.5">
                    <Avatar className="h-8 w-8">
                      <AvatarFallback className="bg-primary text-xs font-bold text-primary-foreground">
                        {panitia?.nama?.substring(0, 2).toUpperCase() || "..."}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-foreground">
                        {panitia?.nama || "Memuat..."}
                      </p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {panitia?.divisi || "Memuat..."}
                      </p>
                    </div>
                  </div>
                </DropdownMenuLabel>

                <ModeButton />

                <DropdownMenuItem
                  onClick={() => setShowLogoutConfirm(true)}
                  disabled={isImpersonating}
                  className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-medium ${
                    isImpersonating
                      ? "cursor-not-allowed text-muted-foreground opacity-50"
                      : "cursor-pointer text-destructive hover:bg-destructive/10 focus:bg-destructive/10 focus:text-destructive"
                  }`}
                >
                  <LogOut className="h-4 w-4" />
                  <span>Keluar</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Dzuhur Status Card */}
        <div className="relative z-10 mt-5 flex items-center justify-between rounded-2xl border border-white/25 bg-white/20 p-4 backdrop-blur-md">
          <div>
            <p className="mb-0.5 text-[10px] font-semibold tracking-widest text-teal-50 uppercase">
              Absensi Sholat
            </p>
            <p className="text-2xl leading-none font-black text-white">
              Dzuhur
            </p>
            <div className="mt-1.5 flex items-center gap-1">
              <Clock className="h-3 w-3 text-teal-100" />
              <p className="text-xs text-teal-50">12:00 - 13:00 WIB</p>
            </div>
          </div>
        </div>
      </div>

      {/* ── Main Content ── */}
      <div className="flex w-full max-w-md flex-col gap-5 px-4 pt-5 pb-10">
        {/* ── Tombol Scan QR ── */}
        <div className="flex flex-col gap-2">
          <Button
            onClick={() => router.push("/rohis/pageqr")}
            disabled={isMounted ? shouldDisableButton : false}
            className={`flex h-16 w-full items-center justify-center gap-3 rounded-2xl text-base font-bold transition-all duration-200 ${
              isMounted && shouldDisableButton
                ? "cursor-not-allowed bg-muted text-muted-foreground"
                : "bg-[linear-gradient(135deg,#0d9488_0%,#0891b2_100%)] text-white shadow-lg shadow-primary/20 hover:opacity-90 active:scale-[0.98]"
            }`}
          >
            <QrCode
              className={`h-6 w-6 ${
                isMounted && shouldDisableButton
                  ? "text-muted-foreground"
                  : "text-white"
              }`}
            />

            {!isMounted ? (
              <span className="text-sm font-semibold">Generate QR Code</span>
            ) : isRestrictionEnabled && !isTimeAllowed ? (
              <span className="px-2 text-center text-xs font-semibold">
                {config.ALLOW_ANY_DAY && !config.ALLOW_ANY_TIME
                  ? "Generate Hanya Pukul 12:00-14:00"
                  : !config.ALLOW_ANY_DAY && config.ALLOW_ANY_TIME
                    ? "Generate Hanya Hari Jumat"
                    : "Generate Hanya Jumat 12:00-14:00"}
              </span>
            ) : (
              <span className="font-semibold">Generate QR Code</span>
            )}
          </Button>

          {!isServerConfigLoaded && (
            <p className="text-center text-xs text-muted-foreground">
              Memuat pengaturan absensi…
            </p>
          )}

          {!isMounted ? (
            <p className="text-center text-xs text-muted-foreground">
              Klik untuk membuat QR Code absensi siswa
            </p>
          ) : isRestrictionEnabled && !isTimeAllowed ? (
            <p className="text-center text-xs font-semibold text-destructive">
              {config.ALLOW_ANY_DAY && !config.ALLOW_ANY_TIME
                ? "Generate QR hanya tersedia setiap hari pukul 12:00 - 14:00 WIB"
                : !config.ALLOW_ANY_DAY && config.ALLOW_ANY_TIME
                  ? "Generate QR hanya tersedia pada hari Jumat (Kapan saja)"
                  : "Generate QR hanya tersedia pada hari Jumat pukul 12:00 - 14:00 WIB"}
            </p>
          ) : (
            <p className="text-center text-xs text-muted-foreground">
              Klik untuk membuat QR Code absensi siswa
            </p>
          )}
        </div>

        <Separator className="bg-border" />

        {/* ── Riwayat ── */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-foreground">
              Riwayat Absensi Dzuhur
            </h2>
          </div>

          <div className="flex flex-col gap-2">
            {loading ? (
              // Skeleton loading
              [1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-20 w-full animate-pulse rounded-2xl bg-muted"
                />
              ))
            ) : data.length > 0 ? (
              data.map((e) => (
                <Card
                  key={e.id}
                  className="rounded-2xl border border-border bg-card shadow-sm"
                >
                  <CardContent className="flex items-center gap-3 px-4 py-3">
                    <div
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_DOT[e.status]}`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm leading-tight font-semibold text-foreground">
                        {e.nama}
                      </p>
                      <p className="text-xs leading-tight text-muted-foreground">
                        {e.hari}, {e.tanggal} -{" "}
                        {e.waktu !== "—"
                          ? `${e.waktu} WIB`
                          : "Tidak ada catatan"}
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={`shrink-0 rounded-lg border px-2.5 py-0.5 text-[10px] font-semibold ${STATUS_STYLE[e.status]}`}
                    >
                      {STATUS_LABEL[e.status]}
                    </Badge>
                  </CardContent>
                </Card>
              ))
            ) : (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                  <Clock className="h-6 w-6 text-muted-foreground/40" />
                </div>
                <p className="text-sm font-medium text-muted-foreground">
                  Belum ada riwayat scan
                </p>
                <p className="mt-1 text-xs text-muted-foreground/60">
                  Riwayat siswa yang kamu scan akan muncul di sini
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
