/**
 * lib/supabase-types.ts
 * Stub types untuk kompatibilitas setelah migrasi ke MySQL.
 * Import `Database` dan `Json` dari sini masih bekerja di semua file yang
 * sebelumnya referensi ke Supabase generated types.
 */

// ─── Json ─────────────────────────────────────────────────────────────────────
export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

// ─── Row shapes (sinkron dengan skema MySQL) ───────────────────────────────────

export interface AdminRow {
  id: number
  username: string | null
  password: string | null
  nama: string | null
  role: "superadmin" | "admin" | null
  created_at: string | null
  updated_at: string | null
}

export interface UserRow {
  id: number
  nis: string | null
  nama: string | null
  kelas: string | null
  jenis_kelamin: string | null
  email: string | null
  password: string | null
  avatar: string | null
  created_at: string | null
  updated_at: string | null
}

export interface PanitiaRow {
  id: number
  nama: string | null
  divisi: string | null
  jenis_kelamin: string | null
  email: string | null
  password: string | null
  avatar: string | null
  created_at: string | null
  updated_at: string | null
}

export interface AbsensiRow {
  id: number
  user_id: number | null
  panitia_id: number | null
  admin_id: number | null
  tanggal: string | null
  waktu: string | null
  status: string | null
  created_at: string | null
  updated_at: string | null
}

export interface QrTokenRow {
  id: number
  token: string | null
  aktif: boolean | null
  claimed_by_user_id: number | null
  claimed_at: string | null
  panitia_id: number | null
  expired_at: string | null
  is_simulation: boolean | null
  created_at: string | null
}

export interface ClassesRow {
  id: number
  nama: string
  created_at: string | null
}

export interface SystemSettingsRow {
  id: number
  config: Json
  created_at: string | null
  updated_at: string | null
}

export interface AuditLogRow {
  id: number
  admin_id: number
  action: string
  target_type: string | null
  target_user_id: number | null
  target_panitia_id: number | null
  description: string | null
  created_at: string | null
}

export interface RequestMetricRow {
  id: number
  bucket_date: string
  bucket_hour: number
  endpoint: string
  method: string
  total_requests: number
  success_count: number
  error_count: number
  total_response_time: number
  created_at: string | null
  updated_at: string | null
}

export interface ImpersonationSessionRow {
  id: number
  admin_id: number
  target_user_id: number
  target_role: string
  active: boolean
  ended_at: string | null
  created_at: string | null
}

export interface CronLockRow {
  id: number
  key: string
  locked_at: string
  lock_expires_at: string
}

// ─── Database namespace shim (untuk import `Database["public"]["Tables"][...]`) ──

type TableDef<Row, Insert = Partial<Row>, Update = Partial<Row>> = {
  Row: Row
  Insert: Insert
  Update: Update
}

type EnumDef = {
  "role admin": "superadmin" | "admin"
}

export interface Database {
  public: {
    Tables: {
      admin: TableDef<AdminRow>
      users: TableDef<UserRow>
      panitia: TableDef<PanitiaRow>
      absensi: TableDef<AbsensiRow>
      qr_token: TableDef<QrTokenRow>
      classes: TableDef<ClassesRow>
      system_settings: TableDef<SystemSettingsRow>
      audit_logs: TableDef<AuditLogRow>
      request_metrics: TableDef<RequestMetricRow>
      impersonation_sessions: TableDef<ImpersonationSessionRow>
      cron_lock: TableDef<CronLockRow>
    }
    Enums: EnumDef
  }
}
