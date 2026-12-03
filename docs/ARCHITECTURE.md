# absen-rohis — Dokumentasi Teknis

> Status: sesuai implementasi aktual per 2026-12-01 (pasca P4).
> Stack: Next.js 16 (App Router, Turbopack) · React 19 · TypeScript · mysql2 · Vitest · Playwright.

---

## 1. Struktur aplikasi

```
app/
  api/                    # Route handler (App Router). Tiap folder = endpoint.
    absensi/              # GET list (filter+pagination), [id] PUT/DELETE, today, export, auto-mark-tidak-hadir
    admin/                # CRUD admin, [id], audit-logs, activity-monitor, impersonate, system-monitoring/*
    auth/                 # login, logout, session, verify-panitia-session, verify-siswa-session
    classes/              # CRUD kelas
    config/               # GET/POST system_settings
    cron/                 # system-monitoring-cleanup (dilindungi cron lock)
    divisi/, panitia/, qr/(generate, scan, status), time/, users/
  admin/                  # Halaman admin (dashboard, siswa, panitia, monitoring, system-monitoring, ...)
  user/, rohis/           # Halaman siswa & panitia (scan QR, home, pageqr)
  login page (app/page.tsx)
lib/
  db.ts                   # Pool mysql2 + query/queryOne/withTransaction + escapeId
  supabaseServer.ts       # QueryBuilder PostgREST-style di atas mysql2 (client & service client)
  supabase-types.ts       # Tipe Database (tabel, kolom, Insert/Update/Row)
  auth-server.ts          # Session HMAC + TTL, require*Session, impersonation
  auth-client.ts          # Session di localStorage + impersonation (client)
  password.ts             # scrypt hash/verify + isHashedPassword
  csrf.ts                 # Proteksi Origin/Referer
  rate-limit.ts           # Rate limit DB (rate_limit_buckets) + varian in-memory
  cost-safety.ts, cost-guard.ts  # Pagination guard, cap response, emergency mode, dedup
  request-metrics.ts      # Wrapper withRequestMetrics (latency, status → request_metrics)
  audit-log.ts            # createAuditLog → audit_logs
  server-config.ts        # getGlobalConfig (cache TTL 15s + single-flight)
  qr-time.ts, exportAbsensi.ts, api-errors.ts, fetch-with-timeout.ts
database/                 # migration_p1_qr_idempotency.sql, migration_p2_integrity.sql
scripts/                  # k6 load test
reports/                  # Laporan P0–P5
```

## 2. Dua lapis akses data (keputusan terdokumentasi)

- **`lib/db.ts`** — mysql2 langsung: dipakai jalur kritis (QR scan, absensi, audit) yang butuh SQL mentah + transaksi atomik.
- **`lib/supabaseServer.ts`** — QueryBuilder bergaya PostgREST: dipakai CRUD sederhana (users, panitia, admin, classes, config).
- Unifikasi kedua dialek ditunda (backlog) — perubahan berantai luas tanpa perbaikan perilaku.

## 3. Database (MySQL 8, `absensi_db`; staging: `absen_rohis_staging`)

Tabel: `users`, `admin`, `panitia`, `classes`, `divisi`(via API divisi), `absensi`, `qr_token`, `audit_logs`, `impersonation_sessions`, `system_settings`, `rate_limit_buckets`, `request_metrics`, `cron_lock`, `cleanup_log`.

Fakta kunci:
- `absensi` punya unique key `(user_id, tanggal)` → dasar idempotency absensi harian.
- `qr_token.aktif = 1 → 0` diklaim atomik via `UPDATE ... WHERE aktif = 1` dalam transaksi yang sama dengan INSERT absensi.
- Migration P1/P2 di `database/` (idempotency QR, FK integrity).

## 4. Authentication & Authorization

- Login: `/api/auth/login` → verifikasi kredensial (scrypt, `lib/password.ts`), session di-sign HMAC `SESSION_SECRET`, disimpan sebagai cookie HttpOnly + mirror data di localStorage (untuk UX client).
- `lib/auth-server.ts`: `requireAdminSession`, `requireAdminOrPanitiaSession`, `requireAuthenticatedSession`, `requireRole`, `canAccessUserData` (anti-IDOR), impersonation admin↔panitia/siswa.
- Error auth dilempar sebagai `Error("Unauthorized"|"Forbidden")` → dipetakan `handleRouteError` (`lib/api-errors.ts`) ke 401/403.
- CSRF: `lib/csrf.ts` memvalidasi Origin/Referer pada mutasi.

## 5. Alur QR scan (POST `/api/qr/scan`)

1. Validasi body (`token`, `status`, `user_id`; `qr_token: "MANUAL_UPDATE"` = cabang admin).
2. Otorisasi: admin (manual update) / siswa (self-scan) / admin-testing-bypass.
3. Rate limit in-memory per user (scope `qr-scan`).
4. QR lookup → cek `aktif`, `expired_at` (WIB, `lib/qr-time.ts`).
5. QR nonaktif → cek **idempotent retry** (pemilik sama + absensi hari itu ada) → sukses idempotent; pemilik lain → 400.
6. Transaksi tunggal: klaim atomik `qr_token` + INSERT absensi `ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)` (no-op).
7. Audit log fire-and-forget; respons sukses.

## 6. Error handling & logging (standar pasca-P4)

- Semua catch-block route memakai `handleRouteError(context, error)`: auth error → 401/403; lainnya → log server (`[api/<route>] <context>`) + respons generik 500.
- **Dilarang** mengirim `error.message`/`details` berisi pesan DB ke client.
- Tidak ada log password/cookie/token QR penuh; QR generate hanya mencatat 20 karakter pertama token.

## 7. Environment variables

Lihat `.env.example` (lengkap, terkategori): MySQL, `SESSION_SECRET` (wajib di server), rate limit, cost guard, pagination. Environment: `.env.local` (dev), `.env.staging`.

## 8. Menjalankan aplikasi & test

```powershell
npm install
npm run dev        # development (Turbopack) — http://localhost:3000
npm run build      # production build
npm start          # jalankan hasil build
npm test           # vitest (unit, 124 test)
npm run typecheck  # tsc --noEmit
npm run lint       # eslint
npx playwright test --config playwright.staging.config.ts   # e2e staging
```

Staging: salin `.env.staging`, arahkan `MYSQL_DATABASE=absen_rohis_staging`, jalankan dev server di port terpisah (mis. 3001).

## 9. Observability

- `request_metrics` (tabel) — diisi `withRequestMetrics`; dashboard `/admin/system-monitoring/*` (overview, requests, errors, logs, alerts).
- Slow-query sampling: `withSlowQuerySampling` (threshold `SLOW_QUERY_THRESHOLD_MS`).
- Cron cleanup 90 hari: `/api/cron/system-monitoring-cleanup` dengan `cron_lock`.
