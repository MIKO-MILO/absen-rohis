"use client"

import { useState, useRef, useCallback, useEffect } from "react"
import { useRouter } from "next/navigation"
import { AdminShell } from "../_components/AdminShell"
import * as XLSX from "xlsx"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  UserPlus,
  FileSpreadsheet,
  Upload,
  Download,
  CheckCircle2,
  XCircle,
  AlertCircle,
  ArrowLeft,
  ChevronRight,
  FileText,
  X,
  Filter,
  Users,
  ChevronDown,
  Eye,
  EyeOff,
} from "lucide-react"

// ─── Types ───────────────────────────────────────────────────────────────────
type Mode = "pilih" | "manual" | "import"
type ImportStatus = "valid" | "error" | "duplikat"

interface ManualFormType {
  nama: string
  divisi: string
  jenisKelamin: string
  email: string
  password: string
  confirmPassword: string
}

interface ImportRow {
  no: number
  nama: string
  divisi: string
  jenisKelamin: string
  email: string
  password: string
  status: ImportStatus
  pesan?: string
}

const DUMMY_EMAIL_EXISTING = ["contoh@panitia.id"]

// ─── Helpers ─────────────────────────────────────────────────────────────────
function parseCSV(text: string): string[][] {
  const lines = text.trim().split("\n")
  return lines.map((line) => line.split(",").map((v) => String(v || "").trim()))
}

const mapGender = (val: string) => {
  if (val === undefined || val === null) return ""
  const v = String(val).trim().toUpperCase()
  if (v === "L" || v === "LAKI-LAKI") return "Laki-laki"
  if (v === "P" || v === "PEREMPUAN") return "Perempuan"
  return String(val).trim()
}

function validateRow(
  row: {
    nama: string
    divisi: string
    jenisKelamin: string
    email: string
    password: string
  },
  idx: number
): ImportRow {
  const base = { no: idx + 1, ...row }
  if (!row.nama) return { ...base, status: "error", pesan: "Nama kosong" }
  if (!row.divisi) return { ...base, status: "error", pesan: "Divisi kosong" }
  if (!row.email) return { ...base, status: "error", pesan: "Email kosong" }
  if (DUMMY_EMAIL_EXISTING.includes(row.email))
    return {
      ...base,
      status: "duplikat",
      pesan: `Email ${row.email} sudah terdaftar`,
    }
  return { ...base, status: "valid" }
}

function downloadTemplate(divisiOptions: string[] = []) {
  const ex1 = divisiOptions[0] ?? "Acara"
  const ex2 = divisiOptions[1] ?? "Humas"
  const csv = [
    "Nama,Divisi,Jenis_Kelamin,Email,Password",
    `Contoh Panitia,${ex1},Laki-laki,panitia1@panitia.id,123456`,
    `Contoh Panitia 2,${ex2},Perempuan,panitia2@panitia.id,123456`,
  ].join("\n")
  const blob = new Blob([csv], { type: "text/csv" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = "template-import-panitia.csv"
  a.click()
  URL.revokeObjectURL(url)
}

// ═══════════════════════════════════════════════════════════════════
// ── FIELD
// ═══════════════════════════════════════════════════════════════════
function Field({
  label,
  placeholder,
  type = "text",
  value,
  error,
  onChange,
}: {
  label: string
  placeholder: string
  type?: string
  value: string
  error?: string
  onChange: (v: string) => void
}) {
  const [show, setShow] = useState(false)
  const isPassword = type === "password"

  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
        {label}
      </Label>
      <div className="relative">
        <Input
          type={isPassword ? (show ? "text" : "password") : type}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`h-11 rounded-xl border bg-muted/50 text-sm transition-all focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none ${
            isPassword ? "pr-11 pl-4" : "px-4"
          } ${error ? "border-destructive/50" : "border-border"}`}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? "Sembunyikan password" : "Tampilkan password"}
            className="absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
          >
            {show ? (
              <EyeOff className="h-4 w-4" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
          </button>
        )}
      </div>
      {error && (
        <p className="flex items-center gap-1 text-xs text-destructive">
          <AlertCircle className="h-3 w-3" /> {error}
        </p>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════
// ── MODE SELECT
// ═══════════════════════════════════════════════════════════════════
function ModeSelect({ onSelect }: { onSelect: (m: Mode) => void }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <button
          onClick={() => onSelect("manual")}
          className="group flex flex-col gap-4 rounded-2xl border border-border bg-card p-6 text-left shadow-sm transition-all hover:border-primary/50 hover:shadow-md"
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 transition-colors group-hover:bg-primary/20">
            <UserPlus className="h-6 w-6 text-primary" />
          </div>
          <div>
            <p className="text-sm font-bold text-foreground">Input Manual</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Tambah satu panitia dengan mengisi form nama, divisi, dan jenis
              kelamin.
            </p>
          </div>
          <div className="mt-auto flex items-center gap-1 text-xs font-semibold text-primary">
            Pilih <ChevronRight className="h-3.5 w-3.5" />
          </div>
        </button>

        <button
          onClick={() => onSelect("import")}
          className="group flex flex-col gap-4 rounded-2xl border border-border bg-card p-6 text-left shadow-sm transition-all hover:border-blue-500/50 hover:shadow-md"
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/10 transition-colors group-hover:bg-blue-500/20">
            <FileSpreadsheet className="h-6 w-6 text-blue-500" />
          </div>
          <div>
            <p className="text-sm font-bold text-foreground">
              Import Excel / CSV
            </p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Upload file spreadsheet untuk menambah banyak panitia sekaligus
              secara efisien.
            </p>
          </div>
          <div className="mt-auto flex items-center gap-1 text-xs font-semibold text-blue-500">
            Pilih <ChevronRight className="h-3.5 w-3.5" />
          </div>
        </button>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════
// ── MANUAL FORM
// ═══════════════════════════════════════════════════════════════════
function ManualForm({
  onBack,
  onSuccess,
  divisiOptions,
}: {
  onBack: () => void
  onSuccess: () => void
  divisiOptions: string[]
}) {
  const [form, setForm] = useState<ManualFormType>({
    nama: "",
    divisi: "",
    jenisKelamin: "",
    email: "",
    password: "",
    confirmPassword: "",
  })
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<Partial<ManualFormType>>({})

  const validate = () => {
    const e: Partial<ManualFormType> = {}
    if (!form.nama.trim()) e.nama = "Nama wajib diisi"
    if (!form.divisi) e.divisi = "Divisi wajib dipilih"
    if (!form.jenisKelamin) e.jenisKelamin = "Jenis kelamin wajib dipilih"
    if (!form.email.trim()) e.email = "Email wajib diisi"
    else if (DUMMY_EMAIL_EXISTING.includes(form.email))
      e.email = "Email sudah terdaftar"
    if (!form.password.trim()) e.password = "Password wajib diisi"
    if (!form.confirmPassword.trim())
      e.confirmPassword = "Konfirmasi password wajib diisi"
    else if (form.password !== form.confirmPassword)
      e.confirmPassword = "Konfirmasi password tidak sama"
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const handleSubmit = async () => {
    if (!validate()) return
    setLoading(true)
    try {
      const res = await fetch("/api/panitia", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nama: form.nama,
          divisi: form.divisi,
          jenis_kelamin: form.jenisKelamin,
          email: form.email,
          password: form.password,
        }),
      })
      const result = await res.json()
      if (!res.ok) {
        alert(result.error || "Gagal menyimpan")
        return
      }
      onSuccess()
    } catch (err) {
      console.error(err)
      alert("Terjadi kesalahan")
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <button
        onClick={onBack}
        className="flex w-fit items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> Kembali
      </button>
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="flex flex-col gap-5 p-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10">
              <UserPlus className="h-5 w-5 text-primary" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-foreground">
                Input Manual
              </h2>
              <p className="text-xs text-muted-foreground">
                Isi lengkap data panitia baru
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-4 text-foreground sm:grid-cols-2">
            <Field
              label="Nama Lengkap"
              placeholder="cth. Aretha Safira P."
              value={form.nama}
              error={errors.nama}
              onChange={(v) => {
                setForm((p) => ({ ...p, nama: v }))
                setErrors((p) => ({ ...p, nama: undefined }))
              }}
            />

            {/* Divisi */}
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Divisi
              </Label>

              <div className="relative">
                <select
                  value={form.divisi}
                  onChange={(e) => {
                    setForm((p) => ({ ...p, divisi: e.target.value }))
                    setErrors((p) => ({ ...p, divisi: undefined }))
                  }}
                  className={`h-11 w-full appearance-none rounded-xl border bg-muted/50 px-4 pr-10 text-sm text-foreground focus:ring-2 focus:ring-primary focus:outline-none ${
                    errors.divisi ? "border-destructive/50" : "border-border"
                  }`}
                >
                  <option value="" disabled>
                    Pilih divisi...
                  </option>

                  {divisiOptions.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>

                <ChevronDown className="pointer-events-none absolute top-1/2 right-4 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              </div>

              {errors.divisi && (
                <p className="flex items-center gap-1 text-xs text-destructive">
                  <AlertCircle className="h-3 w-3" /> {errors.divisi}
                </p>
              )}
            </div>

            {/* Jenis Kelamin */}
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Jenis Kelamin
              </Label>
              <div className="flex gap-3">
                {["Laki-laki", "Perempuan"].map((jk) => (
                  <button
                    type="button"
                    key={jk}
                    onClick={() => {
                      setForm((p) => ({ ...p, jenisKelamin: jk }))
                      setErrors((p) => ({ ...p, jenisKelamin: undefined }))
                    }}
                    className={`h-11 flex-1 rounded-xl border text-sm font-medium transition-all ${form.jenisKelamin === jk ? "border-primary bg-primary/10 font-semibold text-primary" : "border-border bg-muted/50 text-muted-foreground hover:border-muted-foreground/50"}`}
                  >
                    {jk}
                  </button>
                ))}
              </div>
              {errors.jenisKelamin && (
                <p className="flex items-center gap-1 text-xs text-destructive">
                  <AlertCircle className="h-3 w-3" /> {errors.jenisKelamin}
                </p>
              )}
            </div>

            <Field
              label="Email"
              placeholder="cth. panitia@email.com"
              type="email"
              value={form.email}
              error={errors.email}
              onChange={(v) => {
                setForm((p) => ({ ...p, email: v }))
                setErrors((p) => ({ ...p, email: undefined }))
              }}
            />

            <Field
              label="Password"
              placeholder="cth. 123456"
              type="password"
              value={form.password}
              error={errors.password}
              onChange={(v) => {
                setForm((p) => ({ ...p, password: v }))
                setErrors((p) => ({ ...p, password: undefined }))
              }}
            />

            <Field
              label="Konfirmasi Password"
              placeholder="Ulangi password"
              type="password"
              value={form.confirmPassword}
              error={errors.confirmPassword}
              onChange={(v) => {
                setForm((p) => ({ ...p, confirmPassword: v }))
                setErrors((p) => ({ ...p, confirmPassword: undefined }))
              }}
            />
          </div>

          <div className="flex gap-3 pt-2">
            <Button
              type="button"
              onClick={onBack}
              className="h-11 flex-1 rounded-xl border border-border bg-transparent text-sm font-semibold text-muted-foreground hover:bg-muted"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={handleSubmit}
              disabled={loading}
              className="h-11 flex-1 rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-md shadow-primary/10 hover:opacity-90"
            >
              {loading ? "Menyimpan..." : "Simpan Panitia"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════
// ── IMPORT FORM
// ═══════════════════════════════════════════════════════════════════
function ImportForm({
  onBack,
  onSuccess,
  divisiOptions,
}: {
  onBack: () => void
  onSuccess: (count: number) => void
  divisiOptions: string[]
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [fileName, setFileName] = useState("")
  const [rows, setRows] = useState<ImportRow[]>([])
  const [loading, setLoading] = useState(false)
  const [parsed, setParsed] = useState(false)

  // ── Filter state ──
  const [filterDivisi, setFilterDivisi] = useState<string>("semua")
  const [filterGender, setFilterGender] = useState<string>("semua")

  // ── Checkbox state: Set of email yang dipilih ──
  const [selectedEmails, setSelectedEmails] = useState<Set<string>>(new Set())

  // Rows yang lolos filter
  const filteredRows = rows.filter((r) => {
    const matchDivisi = filterDivisi === "semua" || r.divisi === filterDivisi
    const matchGender =
      filterGender === "semua" || r.jenisKelamin === filterGender
    return matchDivisi && matchGender
  })

  const filteredValidRows = filteredRows.filter((r) => r.status === "valid")

  const allFilteredValidSelected =
    filteredValidRows.length > 0 &&
    filteredValidRows.every((r) => selectedEmails.has(r.email))
  const someFilteredValidSelected =
    filteredValidRows.some((r) => selectedEmails.has(r.email)) &&
    !allFilteredValidSelected

  const toggleSelectAll = () => {
    setSelectedEmails((prev) => {
      const next = new Set(prev)
      if (allFilteredValidSelected) {
        filteredValidRows.forEach((r) => next.delete(r.email))
      } else {
        filteredValidRows.forEach((r) => next.add(r.email))
      }
      return next
    })
  }

  const toggleRow = (email: string, status: ImportStatus) => {
    if (status !== "valid") return
    setSelectedEmails((prev) => {
      const next = new Set(prev)
      if (next.has(email)) next.delete(email)
      else next.add(email)
      return next
    })
  }

  const autoSelectValid = (newRows: ImportRow[]) => {
    const validEmails = new Set(
      newRows.filter((r) => r.status === "valid").map((r) => r.email)
    )
    setSelectedEmails(validEmails)
  }

  const uniqueDivisiInRows = Array.from(
    new Set(rows.map((r) => r.divisi).filter(Boolean))
  )
  const uniqueGenderInRows = Array.from(
    new Set(rows.map((r) => r.jenisKelamin).filter(Boolean))
  )

  const processFile = useCallback((file: File) => {
    setFileName(file.name)
    setParsed(false)
    setRows([])
    setSelectedEmails(new Set())
    setFilterDivisi("semua")
    setFilterGender("semua")
    const ext = file.name.split(".").pop()?.toLowerCase()

    if (ext === "csv") {
      const reader = new FileReader()
      reader.onload = (e) => {
        const text = e.target?.result as string
        const rawRows = parseCSV(text)
        // Header: Nama, Divisi, Jenis_Kelamin, Email, Password
        const filtered = rawRows.slice(1).filter((r) => r.length >= 2 && r[0])
        const newRows = filtered.map((r, i) =>
          validateRow(
            {
              nama: r[0] || "",
              divisi: r[1] || "",
              jenisKelamin: mapGender(r[2] || ""),
              email: r[3] || "",
              password: r[4] || "123456",
            },
            i
          )
        )
        setRows(newRows)
        autoSelectValid(newRows)
        setParsed(true)
      }
      reader.readAsText(file)
    } else if (ext === "xlsx" || ext === "xls") {
      const reader = new FileReader()
      reader.onload = (e) => {
        const data = new Uint8Array(e.target?.result as ArrayBuffer)
        const wb = XLSX.read(data, { type: "array" })
        const ws = wb.Sheets[wb.SheetNames[0]]
        const rawRows = XLSX.utils.sheet_to_json(ws, {
          defval: "",
          header: 1,
        }) as string[][]
        // skip header row
        const filtered = rawRows.slice(1).filter((r) => r[0])
        const newRows = filtered.map((r, i) =>
          validateRow(
            {
              nama: String(r[0] || ""),
              divisi: String(r[1] || ""),
              jenisKelamin: mapGender(String(r[2] || "")),
              email: String(r[3] || ""),
              password: String(r[4] || "123456"),
            },
            i
          )
        )
        setRows(newRows)
        autoSelectValid(newRows)
        setParsed(true)
      }
      reader.readAsArrayBuffer(file)
    } else {
      alert("Format file tidak didukung. Gunakan .csv, .xlsx, atau .xls")
    }
  }, [])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setDragging(false)
      const file = e.dataTransfer.files[0]
      if (file) processFile(file)
    },
    [processFile]
  )

  const handleImport = async () => {
    const rowsToImport = rows.filter(
      (r) => r.status === "valid" && selectedEmails.has(r.email)
    )
    if (!rowsToImport.length) return
    setLoading(true)
    try {
      const res = await fetch("/api/panitia", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          panitia: rowsToImport.map((r) => ({
            nama: r.nama,
            divisi: r.divisi,
            jenis_kelamin: r.jenisKelamin,
            email: r.email,
            password: r.password,
          })),
        }),
      })
      const result = await res.json()
      if (!res.ok) {
        alert(result.error || "Gagal import")
        return
      }
      onSuccess(rowsToImport.length)
    } catch (err) {
      console.error(err)
      alert("Terjadi kesalahan saat import")
    } finally {
      setLoading(false)
    }
  }

  const validCount = rows.filter((r) => r.status === "valid").length
  const duplikatCount = rows.filter((r) => r.status === "duplikat").length
  const errorCount = rows.filter((r) => r.status === "error").length
  const selectedCount = rows.filter(
    (r) => r.status === "valid" && selectedEmails.has(r.email)
  ).length

  const STATUS_ICON: Record<ImportStatus, React.ReactNode> = {
    valid: <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />,
    error: <XCircle className="h-4 w-4 shrink-0 text-destructive" />,
    duplikat: <AlertCircle className="h-4 w-4 shrink-0 text-amber-500" />,
  }

  const STATUS_ROW: Record<ImportStatus, string> = {
    valid: "",
    error: "bg-destructive/10",
    duplikat: "bg-amber-500/10",
  }

  const GENDER_BADGE: Record<string, string> = {
    "Laki-laki": "bg-blue-500/10 text-blue-500 border-blue-500/20",
    Perempuan: "bg-pink-500/10 text-pink-500 border-pink-500/20",
  }

  return (
    <div className="flex flex-col gap-5">
      <button
        onClick={onBack}
        className="flex w-fit items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> Kembali
      </button>

      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="flex flex-col gap-5 p-6">
          {/* Header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10">
                <FileSpreadsheet className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-foreground">
                  Import Excel / CSV
                </h2>
                <p className="text-xs text-muted-foreground">
                  Upload file untuk import data massal
                </p>
              </div>
            </div>
            <button
              onClick={() => downloadTemplate(divisiOptions)}
              className="flex items-center gap-1.5 rounded-xl bg-blue-500/10 px-3 py-2 text-xs font-semibold text-blue-600 transition-colors hover:bg-blue-500/20"
            >
              <Download className="h-3.5 w-3.5" /> Template
            </button>
          </div>

          {/* Format info */}
          <div className="flex flex-col gap-1.5 rounded-2xl border border-border bg-muted/30 px-4 py-3">
            <p className="text-xs font-semibold text-muted-foreground">
              Format yang diterima
            </p>
            <div className="flex flex-wrap gap-2">
              {[".xlsx", ".xls", ".csv"].map((f) => (
                <span
                  key={f}
                  className="rounded-lg border border-border bg-card px-2 py-0.5 text-[10px] font-bold text-muted-foreground"
                >
                  {f}
                </span>
              ))}
            </div>
            <p className="mt-0.5 text-[10px] text-muted-foreground/60">
              Kolom wajib:{" "}
              <span className="font-semibold text-muted-foreground/80">
                Nama, Divisi, Jenis_Kelamin, Email, Password
              </span>
            </p>
          </div>

          {/* Drop zone */}
          {!parsed ? (
            <div
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => inputRef.current?.click()}
              className={`flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-12 transition-all ${
                dragging
                  ? "border-primary bg-blue-500/5"
                  : "border-border bg-muted/30 hover:border-blue-500/50 hover:bg-blue-500/5"
              }`}
            >
              <div
                className={`flex h-14 w-14 items-center justify-center rounded-2xl transition-colors ${dragging ? "bg-blue-500/20" : "border border-border bg-card"}`}
              >
                <Upload
                  className={`h-7 w-7 ${dragging ? "text-blue-500" : "text-muted-foreground"}`}
                />
              </div>
              <div className="text-center">
                <p className="text-sm font-semibold text-foreground/80">
                  {dragging ? "Lepas file di sini" : "Drag & drop file di sini"}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  atau klik untuk memilih file
                </p>
              </div>
              <input
                ref={inputRef}
                type="file"
                accept=".csv,.xlsx,.xls"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) processFile(f)
                }}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {/* File name bar */}
              <div className="flex items-center gap-3 rounded-2xl border border-blue-500/20 bg-blue-500/10 px-4 py-3">
                <FileText className="h-4 w-4 shrink-0 text-blue-500" />
                <p className="flex-1 truncate text-xs font-semibold text-blue-500">
                  {fileName}
                </p>
                <button
                  onClick={() => {
                    setRows([])
                    setParsed(false)
                    setFileName("")
                    setSelectedEmails(new Set())
                    setFilterDivisi("semua")
                    setFilterGender("semua")
                  }}
                  className="text-blue-500/60 hover:text-blue-500"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Stats */}
              <div className="grid grid-cols-3 gap-2">
                {[
                  {
                    label: "Valid",
                    count: validCount,
                    color: "text-primary",
                    bg: "bg-primary/10 border-primary/20",
                  },
                  {
                    label: "Duplikat",
                    count: duplikatCount,
                    color: "text-amber-500",
                    bg: "bg-amber-500/10 border-amber-500/20",
                  },
                  {
                    label: "Error",
                    count: errorCount,
                    color: "text-destructive",
                    bg: "bg-destructive/10 border-destructive/20",
                  },
                ].map(({ label, count, color, bg }) => (
                  <div
                    key={label}
                    className={`flex flex-col items-center rounded-xl border py-3 ${bg}`}
                  >
                    <span
                      className={`text-xl leading-none font-black ${color}`}
                    >
                      {count}
                    </span>
                    <span className="mt-0.5 text-[10px] text-muted-foreground">
                      {label}
                    </span>
                  </div>
                ))}
              </div>

              {/* ── FILTER BAR ── */}
              <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-muted/30 px-4 py-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                  <Filter className="h-3.5 w-3.5" /> Filter:
                </div>

                {/* Filter Divisi */}
                <select
                  value={filterDivisi}
                  onChange={(e) => setFilterDivisi(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
                >
                  <option value="semua">Semua Divisi</option>
                  {uniqueDivisiInRows.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>

                {/* Filter Jenis Kelamin */}
                <select
                  value={filterGender}
                  onChange={(e) => setFilterGender(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
                >
                  <option value="semua">Semua Kelamin</option>
                  {uniqueGenderInRows.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>

                {/* Reset filter */}
                {(filterDivisi !== "semua" || filterGender !== "semua") && (
                  <button
                    onClick={() => {
                      setFilterDivisi("semua")
                      setFilterGender("semua")
                    }}
                    className="flex items-center gap-1 rounded-lg bg-muted px-2.5 py-1 text-[10px] font-semibold text-muted-foreground hover:bg-muted-foreground/10"
                  >
                    <X className="h-3 w-3" /> Reset
                  </button>
                )}

                <span className="ml-auto text-[10px] text-muted-foreground">
                  Tampil {filteredRows.length} dari {rows.length} data
                </span>
              </div>

              {/* ── TABLE ── */}
              <div className="overflow-hidden rounded-2xl border border-border">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-150 text-sm">
                    <thead>
                      <tr className="border-b border-border bg-muted/30">
                        {/* Checkbox select-all */}
                        <th className="w-10 px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={allFilteredValidSelected}
                            ref={(el) => {
                              if (el)
                                el.indeterminate = someFilteredValidSelected
                            }}
                            onChange={toggleSelectAll}
                            disabled={filteredValidRows.length === 0}
                            className="h-4 w-4 cursor-pointer rounded border-border accent-primary"
                            title="Pilih semua yang valid di filter ini"
                          />
                        </th>
                        {[
                          "No",
                          "Nama",
                          "Divisi",
                          "Jenis Kelamin",
                          "Email",
                          "Password",
                          "Status",
                        ].map((h) => (
                          <th
                            key={h}
                            className="px-4 py-2.5 text-left text-[10px] font-semibold text-muted-foreground uppercase"
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {filteredRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={7}
                            className="px-4 py-8 text-center text-xs text-muted-foreground"
                          >
                            Tidak ada data sesuai filter
                          </td>
                        </tr>
                      ) : (
                        filteredRows.map((r) => {
                          const isSelected = selectedEmails.has(r.email)
                          const isDisabled = r.status !== "valid"
                          return (
                            <tr
                              key={r.no}
                              onClick={() => toggleRow(r.email, r.status)}
                              className={`transition-colors last:border-0 ${
                                isDisabled
                                  ? STATUS_ROW[r.status]
                                  : isSelected
                                    ? "bg-primary/10 hover:bg-primary/20"
                                    : "cursor-pointer hover:bg-muted/40"
                              }`}
                            >
                              {/* Checkbox */}
                              <td
                                className="px-3 py-2.5"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  disabled={isDisabled}
                                  onChange={() => toggleRow(r.email, r.status)}
                                  className="h-4 w-4 cursor-pointer rounded border-border accent-primary disabled:cursor-not-allowed disabled:opacity-40"
                                />
                              </td>
                              <td className="px-4 py-2.5 text-xs text-muted-foreground">
                                {r.no}
                              </td>
                              <td className="px-4 py-2.5 text-xs font-medium text-foreground">
                                {r.nama || (
                                  <span className="text-muted-foreground/40 italic">
                                    kosong
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-xs text-muted-foreground">
                                {r.divisi || "—"}
                              </td>
                              {/* Jenis Kelamin */}
                              <td className="px-4 py-2.5">
                                {r.jenisKelamin ? (
                                  <span
                                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${GENDER_BADGE[r.jenisKelamin] ?? "border-border bg-muted text-muted-foreground"}`}
                                  >
                                    {r.jenisKelamin === "Laki-laki"
                                      ? "♂ L"
                                      : "♀ P"}
                                  </span>
                                ) : (
                                  <span className="text-xs text-muted-foreground/40">
                                    —
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-xs text-muted-foreground">
                                {r.email || "—"}
                              </td>
                              <td className="px-4 py-2.5 text-xs text-muted-foreground">
                                {r.password || "—"}
                              </td>
                              <td className="px-4 py-2.5">
                                <div className="flex items-center gap-1.5">
                                  {STATUS_ICON[r.status]}
                                  {r.pesan ? (
                                    <span className="text-[10px] text-muted-foreground">
                                      {r.pesan}
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-semibold text-primary">
                                      Siap import
                                    </span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Selected info */}
              <div className="flex items-center gap-2 rounded-xl border border-primary/20 bg-primary/10 px-4 py-2.5">
                <Users className="h-4 w-4 shrink-0 text-primary" />
                <p className="text-xs text-primary">
                  <strong>{selectedCount}</strong> panitia dipilih untuk
                  diimport
                  {selectedCount < validCount && (
                    <span className="ml-1 text-muted-foreground">
                      (dari {validCount} data valid)
                    </span>
                  )}
                </p>
                {selectedCount < validCount && (
                  <button
                    onClick={() => {
                      const allValidEmails = new Set(
                        rows
                          .filter((r) => r.status === "valid")
                          .map((r) => r.email)
                      )
                      setSelectedEmails(allValidEmails)
                    }}
                    className="ml-auto text-[10px] font-semibold text-primary hover:underline"
                  >
                    Pilih semua valid
                  </button>
                )}
              </div>

              {(duplikatCount > 0 || errorCount > 0) && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/20 bg-amber-500/10 px-4 py-3">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                  <p className="text-xs text-amber-700">
                    Data duplikat dan error tidak bisa dipilih dan akan dilewati
                    otomatis.
                  </p>
                </div>
              )}
            </div>
          )}

          {parsed && (
            <div className="flex gap-3">
              <Button
                onClick={onBack}
                className="h-11 flex-1 rounded-xl border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                Batal
              </Button>
              <Button
                onClick={handleImport}
                disabled={loading || selectedCount === 0}
                className="h-11 flex-1 rounded-xl bg-primary text-sm font-bold text-primary-foreground shadow-md shadow-primary/10 hover:opacity-90 disabled:opacity-40"
              >
                {loading ? "Mengimport..." : `Import ${selectedCount} Panitia`}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════
// ── SUCCESS
// ═══════════════════════════════════════════════════════════════════
function SuccessScreen({
  count,
  onBack,
}: {
  count: number
  onBack: () => void
}) {
  const router = useRouter()
  return (
    <div className="flex flex-col items-center justify-center gap-6 py-16 text-center">
      <div className="flex h-24 w-24 items-center justify-center rounded-full border-2 border-emerald-500/30 bg-emerald-500/10">
        <CheckCircle2 className="h-14 w-14 text-emerald-500" />
      </div>
      <div>
        <h2 className="text-xl font-black text-foreground">Berhasil!</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {count > 1 ? `${count} panitia` : "1 panitia"} berhasil ditambahkan ke
          sistem
        </p>
      </div>
      <div className="flex w-full max-w-xs flex-col gap-2.5">
        <Button
          onClick={() => router.push("/admin/panitia")}
          className="h-11 w-full rounded-xl bg-primary text-sm font-bold text-primary-foreground"
        >
          Lihat Data Panitia
        </Button>
        <Button
          onClick={onBack}
          className="h-11 w-full rounded-xl border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          Tambah Panitia Lagi
        </Button>
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════
// ── PAGE
// ═══════════════════════════════════════════════════════════════════
export default function TambahPanitiaPage() {
  const router = useRouter()
  const [checkingSession, setCheckingSession] = useState(true)
  const [mode, setMode] = useState<Mode>("pilih")
  const [divisiOptions, setDivisiOptions] = useState<string[]>([])
  const [success, setSuccess] = useState<{ show: boolean; count: number }>({
    show: false,
    count: 0,
  })

  // Check session on mount
  useEffect(() => {
    const checkSession = () => {
      const adminSession = localStorage.getItem("admin_session")
      const panitiaSession = localStorage.getItem("panitia_session")

      if (!adminSession && !panitiaSession) {
        router.push("/admin")
        return
      }
      setCheckingSession(false)
    }

    checkSession()
  }, [router])

  // Fetch divisi untuk dropdown dari API /api/divisi (unique dari tabel panitia)
  useEffect(() => {
    const fetchDivisi = async () => {
      try {
        const res = await fetch("/api/divisi", { credentials: "include" })
        if (!res.ok) {
          const fallback = res.headers.get("x-fallback")
          if (fallback !== "true") throw new Error(`HTTP ${res.status}`)
        }
        const data = await res.json()
        if (Array.isArray(data.divisi) && data.divisi.length > 0) {
          setDivisiOptions(data.divisi)
        } else {
          // Fallback ke default jika tabel panitia kosong
          setDivisiOptions(["Rohis - 26"])
        }
      } catch (err) {
        console.error("Gagal memuat daftar divisi:", err)
        setDivisiOptions(["Rohis - 26"])
      }
    }
    if (!checkingSession) fetchDivisi()
  }, [checkingSession])

  const handleReset = () => {
    setMode("pilih")
    setSuccess({ show: false, count: 0 })
  }

  if (checkingSession) {
    return (
      <AdminShell>
        <div className="flex items-center justify-center py-20">
          <div className="flex flex-col items-center gap-3">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            <p className="text-sm text-muted-foreground">Memeriksa sesi...</p>
          </div>
        </div>
      </AdminShell>
    )
  }

  return (
    <AdminShell>
      <div className="mx-auto max-w-3xl px-4 py-5 md:px-6">
        <div className="mb-5">
          <h1 className="text-base font-bold text-foreground">
            Tambah Panitia
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Input manual atau import dari file spreadsheet
          </p>
        </div>

        {success.show ? (
          <SuccessScreen count={success.count} onBack={handleReset} />
        ) : mode === "pilih" ? (
          <ModeSelect onSelect={setMode} />
        ) : mode === "manual" ? (
          <ManualForm
            onBack={() => setMode("pilih")}
            onSuccess={() => setSuccess({ show: true, count: 1 })}
            divisiOptions={divisiOptions}
          />
        ) : (
          <ImportForm
            onBack={() => setMode("pilih")}
            onSuccess={(count) => setSuccess({ show: true, count })}
            divisiOptions={divisiOptions}
          />
        )}
      </div>
    </AdminShell>
  )
}
