"use client"

import "@/lib/secure-time"

import { useEffect, useRef, useState, useCallback, Suspense } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { useSearchParams } from "next/navigation"
import {
  ArrowLeft,
  FlashlightIcon as Torch,
  SwitchCamera,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
} from "lucide-react"
import QrScanner from "qr-scanner"
import { getActiveConfig } from "@/lib/client-config"
import { getEffectiveUserAsync } from "@/lib/auth-client"
import { fetchWithTimeout } from "@/lib/fetch-with-timeout"
import { useSiswaSessionGuard } from "@/lib/use-siswa-session-guard"
import { SessionInvalidatedModal } from "@/components/SessionInvalidatedModal"
import {
  syncWithServerTime,
  getStoredSyncStats,
  formatSkew,
  getSyncedNow,
  type TimeSyncResult,
} from "@/lib/secure-time"

// ─── Types ───────────────────────────────────────────────────────────────────
type ScanState = "idle" | "scanning" | "scanned" | "pilih" | "success" | "error"
type AbsenPilihan = "hadir" | "berhalangan" | null

interface TorchMediaTrackConstraintSet extends MediaTrackConstraintSet {
  torch?: boolean
}

const PILIHAN_CONFIG = {
  hadir: {
    label: "Hadir",
    desc: "Saya mengikuti sholat Dzuhur",
    icon: CheckCircle2,
    active: "border-primary bg-primary/20",
    inactive: "border-border/10 bg-muted/5",
    iconColor: "text-primary",
    badgeColor: "bg-primary",
    successColor: "text-primary",
    ringTop: "rgba(13,148,136,0.4)",
    ringColor: "rgba(13,148,136,0.4)",
    ringBg: "rgba(13,148,136,0.15)",
    iconSuccess: CheckCircle2,
    iconSuccessColor: "text-teal-400",
    btnClass: "bg-teal-600 hover:bg-teal-500 shadow-teal-900/40",
  },
  berhalangan: {
    label: "Berhalangan",
    desc: "Saya tidak mengikuti sholat Dzuhur",
    icon: XCircle,
    active: "border-red-400 bg-red-500/20",
    inactive: "border-border/10 bg-muted/5",
    iconColor: "text-red-400",
    badgeColor: "bg-red-500",
    successColor: "text-primary",
    ringTop: "rgba(13,148,136,0.4)",
    ringColor: "rgba(13,148,136,0.4)",
    ringBg: "rgba(13,148,136,0.15)",
    iconSuccess: CheckCircle2,
    iconSuccessColor: "text-teal-400",
    btnClass: "bg-teal-600 hover:bg-teal-500 shadow-teal-900/40",
  },
}

// ─── Page ────────────────────────────────────────────────────────────────────
function ScanQRContent() {
  const router = useRouter()

  // Guard: auto-logout jika data siswa diubah oleh admin
  const { showModal: showSessionModal, handleLogout: handleSessionLogout } =
    useSiswaSessionGuard()
  const [checkingSession, setCheckingSession] = useState(true)
  const config = getActiveConfig()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const codeReaderRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const submittingRef = useRef(false)
  const searchParams = useSearchParams()
  const [token, setToken] = useState<string | null>(searchParams.get("token"))

  // Check session on mount
  useEffect(() => {
    const checkSession = async () => {
      const user = await getEffectiveUserAsync()
      if (
        !user ||
        (user.role !== "siswa" &&
          user.role !== "admin" &&
          user.role !== "superadmin" &&
          user.role !== "panitia")
      ) {
        router.push("/")
        return
      }
      setCheckingSession(false)
    }
    checkSession()
  }, [router])

  const [scanState, setScanState] = useState<ScanState>("idle")
  const [errorMsg, setErrorMsg] = useState("")
  const [facingMode, setFacingMode] = useState<"environment" | "user">(
    "environment"
  )
  const [torch, setTorch] = useState(false)
  const [cameraReady, setCameraReady] = useState(false)
  const [pilihan, setPilihan] = useState<AbsenPilihan>(null)
  const [confirmed, setConfirmed] = useState<AbsenPilihan>(null)
  const [absenNama, setAbsenNama] = useState<string>("")
  const [successRedirect, setSuccessRedirect] = useState<string>("/user/home")
  const [retryKey, setRetryKey] = useState(0)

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

  const isSyncingTimeRef = useRef(false)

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

  const stopScanning = useCallback(() => {
    if (codeReaderRef.current) {
      clearInterval(codeReaderRef.current)
      codeReaderRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause()
      } catch {}
      videoRef.current.srcObject = null
    }
    setCameraReady(false)
  }, [])

  // ── Setelah scan berhasil → freeze frame + animasi, baru tampilkan pilihan ──
  const handleScanSuccess = useCallback(() => {
    // Capture frame terakhir dari video ke canvas (freeze effect)
    const video = videoRef.current
    const canvas = canvasRef.current
    if (video && canvas && video.readyState >= 2) {
      canvas.width = video.videoWidth || video.clientWidth
      canvas.height = video.videoHeight || video.clientHeight
      const ctx = canvas.getContext("2d")
      if (ctx) ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    }

    stopScanning()
    setPilihan(null)
    setScanState("scanned")
    setTimeout(() => setScanState("pilih"), 3000)
  }, [stopScanning])

  // ── Camera & Scan ──
  const startScanning = useCallback(
    async (mode: "environment" | "user", signal: AbortSignal) => {
      setScanState("scanning")
      setCameraReady(false)
      setErrorMsg("")

      // Bersihkan resource lama dengan aman sebelum buka yang baru
      if (codeReaderRef.current) {
        clearInterval(codeReaderRef.current)
        codeReaderRef.current = null
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop())
        streamRef.current = null
      }
      if (videoRef.current) {
        try {
          videoRef.current.pause()
        } catch {}
        videoRef.current.removeAttribute("src")
        videoRef.current.load()
        videoRef.current.srcObject = null
      }

      try {
        let stream: MediaStream
        let exactError: unknown
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { exact: mode },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          })
        } catch (err) {
          exactError = err
          console.warn("Exact camera constraint failed; trying ideal facing mode", err)
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: { ideal: mode },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
              audio: false,
            })
          } catch (idealError) {
            console.warn("Ideal facing mode failed; trying available camera devices", idealError)
            const devices = await navigator.mediaDevices.enumerateDevices()
            const cameras = devices.filter((device) => device.kind === "videoinput")
            if (cameras.length === 0) throw idealError

            const preferredCamera =
              mode === "environment"
                ? [...cameras].reverse()[0]
                : cameras[0]
            const camera = preferredCamera ?? cameras[0]
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                video: { deviceId: { exact: camera.deviceId } },
                audio: false,
              })
            } catch (deviceError) {
              console.error("All camera constraint strategies failed", {
                exactError,
                idealError,
                deviceError,
              })
              throw deviceError
            }
          }
        }

        if (signal.aborted) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }

        streamRef.current = stream

        const videoEl = videoRef.current
        if (!videoEl) {
          stream.getTracks().forEach((t) => t.stop())
          streamRef.current = null
          throw new Error("Video element tidak tersedia")
        }

        // iOS membutuhkan atribut ini SEBELUM srcObject diset
        videoEl.setAttribute("playsinline", "true")
        videoEl.setAttribute("webkit-playsinline", "true")
        videoEl.setAttribute("x-webkit-airplay", "deny")
        videoEl.muted = true
        videoEl.playsInline = true
        videoEl.autoplay = true
        videoEl.srcObject = stream

        // Tunggu metadata video siap dengan timeout lebih panjang untuk iOS
        await new Promise<void>((resolve) => {
          const v = videoEl
          let settled = false

          const finish = () => {
            if (settled) return
            settled = true
            v.removeEventListener("loadedmetadata", onLoaded)
            v.removeEventListener("canplay", onCanPlay)
            v.removeEventListener("error", onErr)
            signal.removeEventListener("abort", onAbort)
            resolve()
          }

          const onLoaded = () => finish()
          const onCanPlay = () => finish()
          const onErr = () => finish()
          const onAbort = () => finish()

          v.addEventListener("loadedmetadata", onLoaded, { once: true })
          v.addEventListener("canplay", onCanPlay, { once: true })
          v.addEventListener("error", onErr, { once: true })
          signal.addEventListener("abort", onAbort, { once: true })

          if (v.readyState >= 1 && v.videoWidth > 0) finish()
          else setTimeout(finish, 5000)
        })

        if (signal.aborted) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }

        // Play video dengan error handling yang lebih baik untuk iOS
        try {
          const playPromise = videoEl.play()
          if (playPromise && typeof playPromise.catch === "function") {
            await playPromise.catch((err) => {
              // iOS sering throw NotAllowedError di sini, tapi sebenarnya video tetap jalan
              console.warn("Play promise rejected (might be OK on iOS):", err)
            })
          }
        } catch (err) {
          console.warn("Play error (might be OK on iOS):", err)
        }

        // Tunggu event playing atau canplay sebagai konfirmasi
        await new Promise<void>((resolve) => {
          const v = videoEl
          let settled = false

          const finish = () => {
            if (settled) return
            settled = true
            v.removeEventListener("playing", onPlaying)
            v.removeEventListener("canplay", onCanPlay)
            v.removeEventListener("error", onErr)
            signal.removeEventListener("abort", onAbort)
            resolve()
          }

          const onPlaying = () => finish()
          const onCanPlay = () => finish()
          const onErr = () => finish()
          const onAbort = () => finish()

          v.addEventListener("playing", onPlaying, { once: true })
          v.addEventListener("canplay", onCanPlay, { once: true })
          v.addEventListener("error", onErr, { once: true })
          signal.addEventListener("abort", onAbort, { once: true })

          // Check jika sudah ready
          if ((v.readyState >= 3 && !v.paused) || v.currentTime > 0) {
            finish()
          } else {
            setTimeout(finish, 2000) // Timeout lebih panjang untuk iOS
          }
        })

        if (signal.aborted) return

        if (videoEl.videoWidth <= 0) {
          const dimensionError = new Error(
            `Kamera belum menghasilkan frame (videoWidth=${videoEl.videoWidth}, readyState=${videoEl.readyState})`
          )
          console.error("QR decode skipped: video dimensions are not ready", dimensionError)
          throw dimensionError
        }

        try {
          let decoding = false
          codeReaderRef.current = setInterval(async () => {
            if (signal.aborted || decoding) return
            if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth <= 0) return
            decoding = true
            try {
              const result = await QrScanner.scanImage(videoEl, {
                returnDetailedScanResult: true,
              })
              if (signal.aborted) return
              const text = result.data
              console.log("Scanned text:", text)

              if (text.includes("token=")) {
                try {
                  const url = new URL(text)
                  const t = url.searchParams.get("token")
                  if (
                    t &&
                    (t.startsWith("ROHIS-DZUHUR-") ||
                      t.startsWith("TOKEN-DZUHUR-"))
                  ) {
                    setToken(t)
                    handleScanSuccess()
                  }
                } catch (parseError) {
                  console.warn("Decoded QR content could not be parsed", parseError)
                }
              } else if (
                text.startsWith("ROHIS-DZUHUR-") ||
                text.startsWith("TOKEN-DZUHUR-")
              ) {
                setToken(text)
                window.history.replaceState(
                  null,
                  "",
                  `/user/scan?token=${encodeURIComponent(text)}`
                )
                handleScanSuccess()
              }
            } catch {
              // No QR code found in this frame
            } finally {
              decoding = false
            }
          }, 150)
        } catch (decodeError) {
          console.error("QR decoder failed to start", decodeError)
          throw decodeError
        }

        if (!signal.aborted) setCameraReady(true)
      } catch (err: unknown) {
        if (signal.aborted) return
        console.error("Camera error:", err)
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => t.stop())
          streamRef.current = null
        }
        if (videoRef.current) {
          try {
            videoRef.current.pause()
          } catch {}
          videoRef.current.srcObject = null
        }
        setScanState("error")

        // Error message lebih informatif untuk iOS
        let msg = "Gagal mengakses kamera."
        if (err instanceof Error) {
          if (err.name === "NotAllowedError") {
            msg =
              "Izin kamera ditolak. Buka Pengaturan Safari → izinkan akses kamera untuk situs ini."
          } else if (err.name === "NotFoundError") {
            msg =
              "Kamera tidak ditemukan. Pastikan perangkat memiliki kamera belakang."
          } else if (err.name === "NotReadableError") {
            msg =
              "Kamera sedang digunakan aplikasi lain. Tutup aplikasi lain dan coba lagi."
          } else if (err.name === "OverconstrainedError") {
            msg = "Kamera tidak mendukung mode yang diminta. Coba ganti kamera."
          } else {
            msg = err.message || "Terjadi kesalahan saat mengakses kamera."
          }
        }
        setErrorMsg(msg)
      }
    },
    [handleScanSuccess]
  )

  useEffect(() => {
    const controller = new AbortController()

    const frameId = window.requestAnimationFrame(() => {
      void runTimeSync(false)
      if (token) {
        handleScanSuccess()
      } else {
        void startScanning(facingMode, controller.signal)
      }
    })

    const timeSyncInterval = setInterval(() => {
      void runTimeSync(false)
    }, 5 * 60_000)

    return () => {
      window.cancelAnimationFrame(frameId)
      clearInterval(timeSyncInterval)
      controller.abort()
      stopScanning()
    }
  }, [
    facingMode,
    token,
    retryKey,
    handleScanSuccess,
    startScanning,
    runTimeSync,
    stopScanning,
  ])

  // ─── Konfirmasi pilihan ───────────────────────────────────────────────────────
  const handleKonfirmasi = async () => {
    if (!pilihan || !token || submittingRef.current) return
    submittingRef.current = true

    try {
      const session = await getEffectiveUserAsync()
      if (!session)
        throw new Error("Sesi tidak ditemukan. Silakan login kembali.")

      const res = await fetchWithTimeout(
        "/api/qr/scan",
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            token,
            status: pilihan,
            user_id: session.id,
          }),
        },
        12000
      )

      const data = await res.json()

      if (!res.ok) {
        if (data.redirectTo) {
          window.location.href = data.redirectTo
          return
        }
        throw new Error(data.error || "Gagal absen")
      }

      setAbsenNama(data.nama || "Siswa")
      setConfirmed(pilihan)
      setScanState("success")

      const scannRole = session.role
      const redirectTarget =
        scannRole === "admin" ||
        scannRole === "superadmin" ||
        scannRole === "panitia"
          ? "/admin"
          : "/user/home"
      setSuccessRedirect(redirectTarget)
      setTimeout(() => {
        router.push(redirectTarget)
      }, 3000)
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Terjadi kesalahan saat absen"
      setErrorMsg(msg)
      setScanState("error")
    }
  }

  const handleBack = () => {
    stopScanning()
    router.back()
  }

  const handleRetry = () => {
    setErrorMsg("")
    setToken(null)
    setRetryKey((k) => k + 1)
  }

  const toggleTorch = useCallback(async () => {
    if (streamRef.current) {
      const track = streamRef.current.getVideoTracks()[0]

      if (!track) return

      try {
        const constraints: MediaTrackConstraints & {
          advanced?: TorchMediaTrackConstraintSet[]
        } = {
          advanced: [{ torch: !torch }],
        }

        await track.applyConstraints(constraints)
        setTorch((p) => !p)
      } catch {}
    }
  }, [torch])

  const switchCamera = useCallback(() => {
    // iOS: jika sedang environment, switch ke user (front camera)
    // front camera tidak perlu exact facingMode
    const next = facingMode === "environment" ? "user" : "environment"
    setFacingMode(next)
  }, [facingMode])

  const cfg = confirmed ? PILIHAN_CONFIG[confirmed] : null
  const SuccessIcon = cfg?.iconSuccess ?? CheckCircle2

  if (checkingSession) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-black">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-teal-500 border-t-transparent" />
          <p className="text-sm text-white/60">Memeriksa sesi...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-black">
      <SessionInvalidatedModal
        open={showSessionModal}
        onLogout={handleSessionLogout}
      />
      {/* Camera feed — atribut lengkap agar iOS Safari mau autoplay */}
      <video
        ref={videoRef}
        className="absolute inset-0 h-full w-full object-cover"
        playsInline
        muted
        autoPlay
        webkit-playsinline="true"
        x-webkit-airplay="deny"
      />

      {/* Freeze frame canvas — tampil hanya saat state scanned */}
      <canvas
        ref={canvasRef}
        className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-100 ${
          scanState === "scanned"
            ? "opacity-100"
            : "pointer-events-none opacity-0"
        }`}
      />

      {/* Dim overlay saat animasi scan berhasil */}
      {scanState === "scanned" && (
        <div className="absolute inset-0 bg-black/70 transition-opacity duration-300" />
      )}

      {/* Top bar — sembunyikan saat pilih/success */}
      {(scanState === "scanning" || scanState === "error") && (
        <div className="absolute top-0 right-0 left-0 z-20 flex items-center justify-between px-4 pt-12 pb-4">
          <button
            onClick={handleBack}
            className="flex items-center rounded-full border border-white/10 bg-black/40 px-2 py-2 text-sm font-medium text-white backdrop-blur-sm transition-transform active:scale-95"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="flex items-center gap-2">
            {facingMode === "environment" && (
              <button
                onClick={toggleTorch}
                className={`flex h-10 w-10 items-center justify-center rounded-full border transition-all active:scale-95 ${
                  torch
                    ? "border-yellow-300 bg-yellow-400 text-black"
                    : "border-white/10 bg-black/40 text-white backdrop-blur-sm"
                }`}
              >
                <Torch className="h-4 w-4" />
              </button>
            )}
            <button
              onClick={switchCamera}
              aria-label="Ganti kamera"
              className="flex h-10 items-center justify-center gap-2 rounded-full border border-white/10 bg-black/40 px-3 text-white backdrop-blur-sm transition-transform active:scale-95"
            >
              <SwitchCamera className="h-4 w-4" />
              <span className="text-xs font-semibold">Ganti kamera</span>
            </button>
          </div>
        </div>
      )}

      {/* Center content */}
      <div className="relative z-10 flex w-full max-w-sm flex-col items-center gap-6 px-6">
        {/* ── SCANNING ── */}
        {scanState === "scanning" && (
          <>
            <div className="text-center">
              <h1 className="text-xl font-bold text-white">Scan QR Code</h1>
              <p className="mt-1 text-sm text-white/60">
                Arahkan kamera ke QR Code absensi
              </p>
            </div>

            {/* Viewfinder */}
            <div className="relative h-64 w-64">
              {[
                "top-0 left-0",
                "top-0 right-0 rotate-90",
                "bottom-0 right-0 rotate-180",
                "bottom-0 left-0 -rotate-90",
              ].map((pos, i) => (
                <span
                  key={i}
                  className={`absolute ${pos} h-10 w-10 border-[3px] border-teal-500`}
                  style={{
                    borderRight: "none",
                    borderBottom: "none",
                    borderRadius: "2px",
                  }}
                />
              ))}
              {cameraReady && (
                <div
                  className="absolute right-1 left-1 h-0.5 rounded-full bg-teal-400/80"
                  style={{
                    boxShadow: "0 0 8px 2px rgba(20,184,166,0.4)",
                    animation: "scanline 2s ease-in-out infinite",
                  }}
                />
              )}
              {!cameraReady && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Loader2 className="h-10 w-10 animate-spin text-teal-500" />
                </div>
              )}
            </div>

            <p className="text-center text-xs text-white/40">
              QR Code akan terdeteksi otomatis
            </p>

            {/* Dev: simulate */}
            {config.ENABLE_SIMULATION && (
              <div className="flex flex-col gap-2">
                <Button
                  onClick={() => {
                    setToken("TOKEN-DZUHUR-SIMULASI-TOKEN")
                    handleScanSuccess()
                  }}
                  disabled={!cameraReady}
                  className="h-12 rounded-2xl bg-teal-600/80 px-8 text-sm font-semibold text-white backdrop-blur-sm hover:bg-teal-600"
                >
                  Simulasi Berhasil Scan
                </Button>
                <div className="flex items-center justify-center gap-2">
                  <div
                    className={`h-2 w-2 rounded-full ${config.ENABLE_TIME_RESTRICTION ? "bg-yellow-500" : "bg-gray-500"}`}
                  />
                  <span className="text-[10px] font-bold tracking-widest text-white/40 uppercase">
                    Time Restriction:{" "}
                    {config.ENABLE_TIME_RESTRICTION ? "ON (Fri 12-14)" : "OFF"}
                  </span>
                </div>
                <p className="text-center text-[9px] text-white/20">
                  Edit lib/test-config.ts to toggle
                </p>
              </div>
            )}
          </>
        )}

        {/* ── SCAN SUCCESS ANIMATION ── */}
        {/* ── SCAN SUCCESS ANIMATION ── */}
        {scanState === "scanned" && (
          <>
            {/* ── Scan sweep line ── */}
            <div
              className="pointer-events-none absolute inset-x-0 h-0.5 bg-teal-400/80"
              style={{
                boxShadow: "0 0 12px 4px rgba(20,184,166,0.6)",
                animation: "qr-sweep 0.6s ease-in-out forwards",
              }}
            />

            {/* ── Center checkmark ── */}
            <div className="relative z-10 flex flex-col items-center gap-4">
              <div
                className="flex h-20 w-20 items-center justify-center rounded-full bg-teal-500/20 ring-2 ring-teal-400/60"
                style={{
                  animation:
                    "qr-check-pop 0.45s cubic-bezier(.17,.67,.48,1.4) 0.3s both",
                }}
              >
                <svg viewBox="0 0 52 52" className="h-10 w-10" fill="none">
                  <polyline
                    points="13,27 22,37 39,16"
                    stroke="#2dd4bf"
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="65"
                    strokeDashoffset="65"
                    style={{
                      animation: "qr-check-draw 0.35s ease-out 0.45s forwards",
                    }}
                  />
                </svg>
              </div>
              <div
                className="text-center"
                style={{ animation: "qr-check-pop 0.4s ease-out 0.5s both" }}
              >
                <p className="text-lg font-black tracking-wide text-white">
                  QR Terdeteksi
                </p>
                <p className="mt-0.5 text-xs text-teal-300/80">
                  Memuat pilihan...
                </p>
              </div>
            </div>
          </>
        )}

        {/* ── PILIH STATUS ── */}
        {scanState === "pilih" && (
          <div className="flex w-full flex-col gap-5">
            {/* Warning skew waktu */}
            {timeSync?.isSkewed && (
              <div className="flex flex-col gap-2 rounded-2xl border border-amber-400/40 bg-amber-500/10 p-3">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
                  <div className="flex flex-col gap-1">
                    <p className="text-xs font-bold text-amber-300">
                      Waktu perangkat tidak sinkron
                    </p>
                    <p className="text-[11px] leading-tight text-amber-200/80">
                      Jam HP Anda {formatSkew(timeSync.offsetMs)} dibanding
                      server. Atur ke Otomatis / Update dari Jaringan. Waktu
                      absensi tetap divalidasi oleh server.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void runTimeSync(true)}
                  className="w-full self-start rounded-xl border-amber-400/40 bg-transparent text-[11px] text-amber-200 hover:bg-amber-500/20 hover:text-amber-100"
                >
                  Sinkronkan Ulang Waktu
                </Button>
              </div>
            )}

            {/* Header */}
            <div className="text-center">
              <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full border-2 border-teal-500/50 bg-teal-500/20">
                <CheckCircle2 className="h-7 w-7 text-teal-400" />
              </div>
              <h2 className="text-xl font-black text-white">
                QR Berhasil Discan!
              </h2>
              <p className="mt-1 text-sm text-white/60">
                Pilih status kehadiranmu
              </p>
            </div>

            {/* Pilihan */}
            <div className="flex flex-col gap-3">
              {(["hadir", "berhalangan"] as const).map((key) => {
                const c = PILIHAN_CONFIG[key]
                const Icon = c.icon
                const isSelected = pilihan === key
                return (
                  <button
                    key={key}
                    onClick={() => setPilihan(key)}
                    className={`flex w-full items-center gap-4 rounded-2xl border-2 p-4 text-left transition-all active:scale-[0.98] ${isSelected ? c.active : c.inactive}`}
                  >
                    <div
                      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${
                        isSelected ? "bg-white/15" : "bg-white/5"
                      }`}
                    >
                      <Icon className={`h-6 w-6 ${c.iconColor}`} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-white">{c.label}</p>
                      <p className="mt-0.5 text-xs text-white/50">{c.desc}</p>
                    </div>
                    {/* Radio indicator */}
                    <div
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-all ${
                        isSelected
                          ? `border-current ${c.iconColor}`
                          : "border-white/20"
                      }`}
                    >
                      {isSelected && (
                        <div
                          className={`h-2.5 w-2.5 rounded-full ${c.badgeColor}`}
                        />
                      )}
                    </div>
                  </button>
                )
              })}
            </div>

            {/* Waktu */}
            <p className="text-center text-xs text-white/30">
              {getSyncedNow().toLocaleTimeString("id-ID", {
                hour: "2-digit",
                minute: "2-digit",
              })}{" "}
              WIB
            </p>

            {/* Actions */}
            <div className="flex gap-3">
              <button
                onClick={handleBack}
                className="h-12 flex-1 rounded-2xl border border-white/15 bg-white/5 text-sm font-semibold text-white/70 transition-all active:scale-[0.98]"
              >
                Batal
              </button>
              <button
                onClick={handleKonfirmasi}
                disabled={!pilihan}
                className={`h-12 flex-2 grow-2 rounded-2xl text-sm font-bold text-white shadow-lg transition-all active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-30 ${
                  pilihan ? PILIHAN_CONFIG[pilihan].btnClass : "bg-white/20"
                }`}
              >
                Konfirmasi
              </button>
            </div>
          </div>
        )}

        {/* ── SUCCESS MODAL ── */}
        {scanState === "success" && cfg && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            {/* Overlay */}
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" />

            {/* Modal Card */}
            <div className="relative w-full max-w-sm overflow-hidden rounded-[2.5rem] border border-white/10 bg-[#0A0A0A] p-8 text-center shadow-2xl">
              {/* Decorative Background */}
              <div
                className="absolute -top-24 -left-24 h-48 w-48 rounded-full blur-[80px]"
                style={{ background: cfg.ringTop }}
              />

              <div className="relative flex flex-col items-center gap-6">
                <div
                  className="flex h-24 w-24 items-center justify-center rounded-full shadow-lg"
                  style={{
                    background: cfg.ringBg,
                    border: `2px solid ${cfg.ringColor}`,
                  }}
                >
                  <SuccessIcon
                    className={`h-12 w-12 ${cfg.iconSuccessColor}`}
                  />
                </div>

                <div className="space-y-2">
                  <h2 className="text-3xl font-black tracking-tight text-white">
                    Absen Berhasil
                  </h2>
                  <div className="flex flex-col items-center gap-1">
                    <p className="text-2xl font-bold text-teal-400">
                      {absenNama}
                    </p>
                  </div>
                </div>

                <div className="mt-2 w-full space-y-4">
                  <Button
                    onClick={() => router.push(successRedirect)}
                    className={`h-14 w-full rounded-2xl text-base font-bold text-white shadow-xl transition-all active:scale-95 ${cfg.btnClass}`}
                  >
                    Kembali ke Beranda
                  </Button>
                  <p className="text-xs text-white/30 italic">
                    Otomatis kembali dalam 3 detik...
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── ERROR ── */}
        {scanState === "error" && (
          <div className="flex flex-col items-center gap-5 text-center">
            <div
              className="flex h-24 w-24 items-center justify-center rounded-full"
              style={{
                background: "rgba(248,113,113,0.15)",
                border: "2px solid rgba(248,113,113,0.3)",
              }}
            >
              <XCircle className="h-14 w-14 text-red-400" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-white">{errorMsg}</h2>
              <p className="mt-2 max-w-xs text-sm leading-relaxed text-red-300">
                {errorMsg}
              </p>
            </div>
            <div className="flex w-full flex-col gap-3">
              <Button
                onClick={handleRetry}
                className="h-12 rounded-2xl bg-primary font-bold text-primary-foreground hover:opacity-90"
              >
                Coba Lagi
              </Button>
              <Button
                variant="outline"
                onClick={handleBack}
                className="h-12 rounded-2xl border-white/20 bg-transparent text-white/70 hover:bg-white/10"
              >
                Kembali
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Scanline animation */}
      <style jsx global>{`
        @keyframes scanline {
          0% {
            top: 8px;
            opacity: 1;
          }
          50% {
            top: calc(100% - 8px);
            opacity: 1;
          }
          100% {
            top: 8px;
            opacity: 1;
          }
        }
      `}</style>
    </div>
  )
}

export default function ScanQRPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-black text-white">
          <Loader2 className="h-10 w-10 animate-spin" />
        </div>
      }
    >
      <ScanQRContent />
    </Suspense>
  )
}
