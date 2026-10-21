"use client"

import "@/lib/secure-time"

import { useEffect, useState, useCallback, useRef } from "react"
import { useRouter } from "next/navigation"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Separator } from "@/components/ui/separator"
import ClockWIB from "@/components/mycomponent/clock"
import {
  CheckCircle2,
  QrCode,
  Clock,
  AlignLeft,
  LogOut,
  AlertTriangle,
} from "lucide-react"
import {
  syncWithServerTime,
  getSyncedNow,
  getStoredSyncStats,
  formatSkew,
  TIME_WARN_THRESHOLD_MS,
  type TimeSyncResult,
} from "@/lib/secure-time"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ModeButton } from "@/components/mode-button"
import {
  getActiveConfig,
  isOutsideAbsensiTime,
  DEFAULT_CONFIG,
} from "@/lib/client-config"
import { ImpersonationBanner } from "@/components/ImpersonationBanner"
import { fetchSession, clearAllLocalStorageSessions } from "@/lib/auth-client"
import { useSiswaSessionGuard } from "@/lib/use-siswa-session-guard"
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
  nama?: string
  nis?: string
  kelas?: string
  users?: {
    nama: string
    nis: string
    kelas: string
  }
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

interface UserSession {
  id: string | number
  nama: string
  kelas: string
  role?: string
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

function getSummary(data: RiwayatItem[]) {
  return {
    hadir: data.filter((d) => d.status === "hadir").length,
    berhalangan: data.filter((d) => d.status === "berhalangan").length,
    tidak_hadir: data.filter((d) => d.status === "tidak_hadir").length,
  }
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function UserHomePage() {
  const router = useRouter()

  // Guard: auto-logout jika data siswa diubah oleh admin
  const { showModal: showSessionModal, handleLogout: handleSessionLogout } =
    useSiswaSessionGuard()
  const [config, setConfig] = useState(getActiveConfig())
  const [data, setData] = useState<RiwayatItem[]>([])
  const [loading, setLoading] = useState(true)
  const [user, setUser] = useState<UserSession | null>(null)
  const [sudahAbsen, setSudahAbsen] = useState(false)
  const [now, setNow] = useState<Date | null>(null)
  const [isImpersonating, setIsImpersonating] = useState(false)
  const isFetchingConfigRef = useRef(false)
  const isSyncingTimeRef = useRef(false)

  const [timeSync, setTimeSync] = useState<TimeSyncResult | null>(() => {
    const s = getStoredSyncStats()

    if (s.ageMs < 24 * 60 * 60_000) {
      const nowMs = Date.now()

      return {
        offsetMs: s.offsetMs,
        absSkewMs: s.absSkewMs,
        deviceTimeMs: nowMs,
        serverTimeMs: nowMs + s.offsetMs,
        isSkewed: s.isSkewed,
        isFresh: s.isFresh,
      }
    }

    return null
  })

  const runTimeSync = useCallback(async (force = false) => {
    if (isSyncingTimeRef.current) return
    isSyncingTimeRef.current = true
    try {
      const r = await syncWithServerTime(force)
      setTimeSync(r)
    } finally {
      isSyncingTimeRef.current = false
    }
  }, [])

  const fetchConfig = useCallback(async () => {
    if (isFetchingConfigRef.current) return

    isFetchingConfigRef.current = true

    try {
      const res = await fetch("/api/config")

      if (res.ok) {
        const dbConfig = await res.json()
        // Merge dengan DEFAULT_CONFIG supaya field baru selalu ada
        const merged = { ...DEFAULT_CONFIG, ...dbConfig }
        setConfig(merged)

        try {
          localStorage.setItem("test_config_superadmin", JSON.stringify(merged))
        } catch {
          /* ignore quota errors */
        }
      }
    } catch (err) {
      console.error("Gagal load config dari DB:", err)
    } finally {
      isFetchingConfigRef.current = false
    }
  }, [])

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => {
      setNow(getSyncedNow())
      void fetchConfig()
      void runTimeSync(false)
    })

    const timeInterval = setInterval(() => {
      setNow(getSyncedNow())
    }, 1000)

    const configInterval = setInterval(() => {
      void fetchConfig()
    }, 60000)

    const timeSyncInterval = setInterval(() => {
      void runTimeSync(false)
    }, 5 * 60_000)

    return () => {
      window.cancelAnimationFrame(frameId)
      clearInterval(timeInterval)
      clearInterval(configInterval)
      clearInterval(timeSyncInterval)
    }
  }, [fetchConfig, runTimeSync])

  const mounted = now !== null

  const isTimeAllowed =
    mounted && now ? !isOutsideAbsensiTime(now, config) : true

  const isRestrictionEnabled = config.ENABLE_TIME_RESTRICTION

  const shouldDisableButton =
    (sudahAbsen && config.ENABLE_ONE_TIME_SCAN) ||
    (mounted && isRestrictionEnabled && !isTimeAllowed) ||
    timeSync?.isSkewed === true

  const summary = getSummary(data)

  const fetchData = useCallback(async (userId: string | number) => {
    setLoading(true)
    try {
      // 🔥 1. ambil riwayat
      const res = await fetch(`/api/absensi?user_id=${userId}`)
      const result = await res.json()

      const riwayatInput: AbsensiResponse[] = Array.isArray(result)
        ? result
        : []

      const formatted: RiwayatItem[] = riwayatInput
        .map((r) => {
          let rawStatus = (r.status || "").trim().toLowerCase()
          if (rawStatus === "tidak hadir") rawStatus = "tidak_hadir"

          const tanggal = r.tanggal ?? "—"

          return {
            id: r.id,
            nama: r.users?.nama || "Tidak diketahui",
            nis: r.users?.nis || "—",
            kelas: r.users?.kelas || "—",
            tanggal,
            hari: getHari(tanggal),
            waktu: r.waktu ?? "—",
            status: (["hadir", "berhalangan", "tidak_hadir"].includes(rawStatus)
              ? rawStatus
              : "tidak_hadir") as Status,
          }
        })
        .sort((a, b) => {
          const dateA = new Date(a.tanggal).getTime()
          const dateB = new Date(b.tanggal).getTime()
          if (dateB !== dateA) return dateB - dateA
          return b.waktu.localeCompare(a.waktu)
        })

      // 🔥 2. cek ke DB
      const resToday = await fetch(`/api/absensi/today?user_id=${userId}`)
      const todayResult = await resToday.json()

      // Pengecekan mounted dilakukan di useEffect yang memanggil fetchData
      // Namun untuk keamanan ekstra kita bisa menggunakan ref atau check state
      setData(formatted)
      setSudahAbsen(todayResult.sudahAbsen)
    } catch {
      // console.error("Error fetching data:", err)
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
          console.warn("[USER HOME] Session check timed out, forcing redirect")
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
        setUser({
          id: apiSession.user.id,
          nama: apiSession.user.nama,
          kelas: apiSession.user.kelas || "Administrator",
          role: apiSession.user.role,
        })
        void fetchData(apiSession.user.id)
        return
      }

      let sessionStr = localStorage.getItem("siswa_session")
      if (!sessionStr) {
        sessionStr =
          localStorage.getItem("admin_session") ||
          localStorage.getItem("panitia_session")
      }

      console.log("[USER HOME] sessionStr =", sessionStr)

      if (!sessionStr) {
        console.log("[USER HOME] SESSION TIDAK ADA")
        if (failSafeTimer) clearTimeout(failSafeTimer)
        clearAllLocalStorageSessions()
        setLoading(false)
        if (isMounted) router.push("/")
        return
      }

      console.log("[USER HOME] SESSION ADA")

      try {
        const session: UserSession & { role?: string } = JSON.parse(sessionStr)
        console.log("[USER HOME] Parsed session:", session)
        console.log("[USER HOME] session.kelas:", session.kelas)
        console.log("[USER HOME] session.role:", session.role)

        const isAdminUser =
          session.role === "admin" || session.role === "superadmin"

        if (failSafeTimer) clearTimeout(failSafeTimer)
        if (isAdminUser) {
          setUser({
            id: session.id,
            nama: session.nama || "Admin",
            kelas: "Administrator",
            role: session.role,
          })
          fetchData(0)
        } else {
          setUser(session)
          console.log("[USER HOME] setUser called with:", session)
          fetchData(session.id)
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
  }, [router, fetchData])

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
    localStorage.removeItem("siswa_session")
    localStorage.removeItem("admin_session")
    localStorage.removeItem("panitia_session")

    // Clear the server-side cookie by calling the API
    await fetch("/api/auth/logout", { method: "POST" })

    // Redirect to login and hard reload to clear state
    window.location.href = "/"
  }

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
              {user?.nama?.substring(0, 2).toUpperCase() || "..."}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base leading-tight font-semibold text-white">
              {user?.nama || "Memuat..."}
            </h1>
            <p className="text-xs text-teal-50">{user?.kelas || "Memuat..."}</p>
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
                className="w-56 rounded-2xl border border-border bg-card p-1.5 shadow-xl"
              >
                {/* Header info user */}
                <DropdownMenuLabel className="px-3 py-2">
                  <div className="flex items-center gap-2.5">
                    <Avatar className="h-8 w-8">
                      <AvatarFallback className="bg-primary text-xs font-bold text-primary-foreground">
                        {user?.nama?.substring(0, 2).toUpperCase() || "..."}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-foreground">
                        {user?.nama || "Memuat..."}
                      </p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {user?.kelas || "..."}
                      </p>
                    </div>
                  </div>
                </DropdownMenuLabel>

                <DropdownMenuSeparator className="bg-border/50" />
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
              <p className="text-xs text-teal-50">12:00 - 14:00 WIB</p>
            </div>
          </div>
          <div className="flex flex-col items-center gap-1">
            <div className="flex flex-col items-center gap-1.5">
              {loading ? (
                // ── Loading ──
                <div className="flex flex-col items-center gap-1">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-white/20">
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/20 border-t-white" />
                  </div>
                  <span className="text-[10px] text-teal-50/50">
                    Mengecek...
                  </span>
                </div>
              ) : sudahAbsen ? (
                // ── Sudah absen hari ini ──
                <div className="flex flex-col items-center gap-1">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-400/20 ring-2 ring-emerald-300/50">
                    <CheckCircle2 className="h-6 w-6 text-emerald-300 drop-shadow" />
                  </div>
                  <span className="text-[10px] font-semibold text-emerald-200">
                    Sudah Absen
                  </span>
                </div>
              ) : (
                // ── Belum absen hari ini ──
                <div className="flex flex-col items-center gap-1">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-dashed border-white/40 bg-white/10">
                    <Clock className="h-5 w-5 text-white/60" />
                  </div>
                  <span className="text-[10px] text-teal-50/70">
                    Belum Absen
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Main Content ── */}
      <div className="flex w-full max-w-md flex-col gap-5 px-4 pt-5 pb-10">
        {/* Summary */}
        <div className="grid grid-cols-3 gap-3">
          {[
            {
              label: "Hadir",
              count: summary.hadir,
              color: "text-primary",
              bg: "bg-primary/10 border-primary/20",
            },
            {
              label: "Berhalangan",
              count: summary.berhalangan,
              color: "text-blue-500",
              bg: "bg-blue-500/10 border-blue-500/20",
            },
            {
              label: "Tidak Hadir",
              count: summary.tidak_hadir,
              color: "text-destructive",
              bg: "bg-destructive/10 border-destructive/20",
            },
          ].map(({ label, count, color, bg }) => (
            <div
              key={label}
              className={`flex flex-col items-center rounded-2xl border py-3 ${bg}`}
            >
              <span className={`text-2xl leading-none font-black ${color}`}>
                {count}
              </span>
              <span className="mt-1 text-center text-[10px] leading-tight text-muted-foreground">
                {label}
              </span>
            </div>
          ))}
        </div>

        {/* ── Tombol Scan QR ── */}
        <div className="flex flex-col gap-2">
          {timeSync?.isSkewed && (
            <div className="flex flex-col gap-2 rounded-2xl border border-amber-400/40 bg-amber-500/10 p-3">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
                <div className="flex flex-col gap-1">
                  <p className="text-xs font-bold text-amber-600 dark:text-amber-400">
                    Waktu perangkat tidak sinkron dengan server
                  </p>
                  <p className="text-[11px] leading-tight text-amber-700/90 dark:text-amber-300/90">
                    Jam di HP Anda {formatSkew(timeSync.offsetMs)} dibanding
                    waktu server (WIB). Atur tanggal &amp; jam HP Anda ke mode{" "}
                    <span className="font-semibold">
                      Otomatis / Update dari Jaringan
                    </span>
                    , lalu tutup dan buka kembali halaman ini.
                  </p>
                  <p className="text-[10px] leading-tight text-amber-700/80 dark:text-amber-300/80">
                    Batas toleransi selisih:{" "}
                    {Math.round(TIME_WARN_THRESHOLD_MS / 1000)} detik. Tombol
                    absensi akan dinonaktifkan sementara.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void runTimeSync(true)}
                className="w-full self-start rounded-xl border-amber-500/40 text-[11px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-300 dark:hover:bg-amber-500/20"
              >
                Sinkronkan Ulang Waktu
              </Button>
            </div>
          )}
          <Button
            onClick={() => router.push("/user/scan")}
            disabled={mounted ? shouldDisableButton : false}
            className={`flex h-16 w-full items-center justify-center gap-3 rounded-2xl text-base font-bold transition-all duration-200 ${
              mounted && shouldDisableButton
                ? "cursor-not-allowed bg-muted text-muted-foreground"
                : "bg-[linear-gradient(135deg,#0d9488_0%,#0891b2_100%)] text-white shadow-lg shadow-primary/20 hover:opacity-90 active:scale-[0.98]"
            } `}
          >
            <QrCode
              className={`h-6 w-6 ${mounted && shouldDisableButton ? "text-muted-foreground" : "text-white"}`}
            />
            {!mounted ? (
              <span className="font-semibold">Scan QR untuk Absen</span>
            ) : timeSync?.isSkewed ? (
              <span className="text-xs font-semibold">
                Sinkronisasi Waktu Dibutuhkan
              </span>
            ) : isRestrictionEnabled && !isTimeAllowed ? (
              <span className="text-xs font-semibold">
                {config.ALLOW_ANY_DAY && !config.ALLOW_ANY_TIME
                  ? "Absensi Hanya Pukul 12:00-14:00"
                  : !config.ALLOW_ANY_DAY && config.ALLOW_ANY_TIME
                    ? "Absensi Hanya Hari Jumat"
                    : "Absensi Hanya Jumat 12:00-14:00"}
              </span>
            ) : sudahAbsen && config.ENABLE_ONE_TIME_SCAN ? (
              <span className="font-semibold">Sudah Absen Hari Ini</span>
            ) : (
              <span className="font-semibold">Scan QR untuk Absen</span>
            )}
          </Button>

          {!mounted ? (
            <p className="text-center text-xs text-muted-foreground">
              Arahkan kamera ke QR Code yang tersedia di masjid
            </p>
          ) : timeSync?.isSkewed ? (
            <p className="text-center text-xs font-semibold text-amber-600 dark:text-amber-400">
              Atur jam HP ke Otomatis lalu tekan &quot;Sinkronkan Ulang
              Waktu&quot;
            </p>
          ) : isRestrictionEnabled && !isTimeAllowed ? (
            <p className="text-center text-xs font-semibold text-destructive">
              {config.ALLOW_ANY_DAY && !config.ALLOW_ANY_TIME
                ? "Absensi hanya tersedia setiap hari pukul 12:00 - 14:00 WIB"
                : !config.ALLOW_ANY_DAY && config.ALLOW_ANY_TIME
                  ? "Absensi hanya tersedia pada hari Jumat (Kapan saja)"
                  : "Absensi hanya tersedia pada hari Jumat pukul 12:00 - 14:00 WIB"}
            </p>
          ) : sudahAbsen ? (
            <p className="text-center text-xs font-semibold text-primary">
              Anda Sudah Absen{" "}
              {!config.ENABLE_ONE_TIME_SCAN && "(Bisa Scan Lagi)"}
            </p>
          ) : (
            <p className="text-center text-xs text-muted-foreground">
              Arahkan kamera ke QR Code yang tersedia di masjid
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
              data.map((r) => (
                <Card
                  key={r.id}
                  className="rounded-2xl border border-border bg-card shadow-sm"
                >
                  <CardContent className="flex items-center gap-3 px-4 py-3">
                    <div
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_DOT[r.status]}`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm leading-tight font-semibold text-foreground">
                        {r.hari}, {r.tanggal}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {r.waktu !== "—"
                          ? `Absen pukul ${r.waktu} WIB`
                          : "Tidak ada catatan"}
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={`shrink-0 rounded-lg border px-2.5 py-0.5 text-[10px] font-semibold ${STATUS_STYLE[r.status]}`}
                    >
                      {STATUS_LABEL[r.status]}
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
                  Belum ada riwayat absensi
                </p>
                <p className="mt-1 text-xs text-muted-foreground/60">
                  Data absensi kamu akan muncul di sini
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
