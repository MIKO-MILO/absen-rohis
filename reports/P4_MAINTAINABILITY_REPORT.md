# LAPORAN P4 — MAINTAINABILITY, CODE QUALITY & ARCHITECTURE

Proyek: `absen-rohis`
Lingkungan audit: lokal dev + MySQL 8 (Laragon, `absensi_db`), Next.js 16.2.4, TypeScript, Vitest, ESLint
Tanggal: 2026-12-01
Prasyarat: P3 VERIFIED (lihat `reports/P3_PERFORMANCE_REPORT.md`)

---

## 1. Status

**VERIFIED**

- Tidak ada masalah maintainability **CRITICAL/HIGH** yang belum ditangani (temuan #1, #2, #3, #4 di bawah telah diperbaiki).
- Typecheck, lint, unit test, dan build lulus setelah seluruh perubahan.
- Error handling kritis (bocor `error.message` ke client, catch senyap) terselesaikan.
- Struktur kode konsisten; tidak ada circular dependency.
- Test jalur bisnis kritis (otorisasi, CSRF, session, password, QR time, rate limit) tetap lulus (124/124).
- Dokumentasi teknis disediakan (`docs/ARCHITECTURE.md`).
- Regresi P0–P3 lulus (test suite + build; tidak ada perubahan pada mekanisme keamanan).

---

## 2. Audit findings

| # | Tingkat | Temuan | Lokasi | Status |
|---|---------|--------|--------|--------|
| 1 | **CRITICAL** | Kebocoran pesan error internal (DB/Supabase `error.message`, kode error DB) ke respons client di 20+ titik, termasuk `details:` pada config, export, QR generate, dan 8 route system-monitoring. Membocorkan struktur DB/pesan SQL mentah. | `app/api/users`, `users/[id]`, `panitia`, `panitia/[id]`, `admin`, `admin/[id]`, `absensi`, `absensi/[id]`, `absensi/export`, `qr/generate`, `qr/scan` (catch akhir), `config`, `cron/system-monitoring-cleanup`, `admin/{activity-monitor,audit-logs,system-monitoring/*}` | **FIXED** |
| 2 | **HIGH** | Duplikasi catch-block auth (`Unauthorized`/`Forbidden` → 401/403) diduplikasi manual di 15+ handler, sementara helper `handleAuthError`/`serverErrorResponse` di `lib/api-errors.ts` tidak dipakai satu pun route (dead abstraction). | Seluruh `app/api/**` | **FIXED** — helper baru `handleRouteError(context, error)` dan adopsi di route |
| 3 | **HIGH** | `lib/exportAbsensi.ts` mencatat `console.log("DEBUG ...")` **di dalam loop per record** — leftover debug produksi yang menulis data absensi semua siswa ke log server. | `lib/exportAbsensi.ts` (prosesData) | **FIXED** — seluruh DEBUG log dihapus |
| 4 | **HIGH** | Halaman client mencatat objek session lengkap (nama, role, id) ke console browser. | `app/admin/panitia/page.tsx`, `app/rohis/home/page.tsx`, `app/user/home/page.tsx` | **FIXED** |
| 5 | **MEDIUM** | Audit log: `.catch(() => {})` (catch kosong) di route classes — kegagalan penulisan audit tanpa jejak. | `app/api/classes/route.ts` | **FIXED** — diganti `.catch` dengan `console.error` berkonteks |
| 6 | **MEDIUM** | `getGlobalConfig` menelan error parse/DB senyap → fallback default tanpa log. | `lib/server-config.ts:50` | **FIXED** — `console.warn` berkonteks, fallback tetap (fail-safe) |
| 7 | **MEDIUM** | Dual data-access abstraction: `lib/db.ts` (mysql2 langsung) vs `lib/supabaseServer.ts` (QueryBuilder PostgREST-style) — dua dialek query untuk satu DB. | seluruh backend | **DITERIMA (documented trade-off)** — unifikasi = refactor besar tanpa dampak perilaku; dicatat di dokumentasi arsitektur sebagai keputusan sadar |
| 8 | **MEDIUM** | `QueryBuilder` tidak generic terhadap tipe row → ~30 titik `as unknown as X` di route. | `lib/supabaseServer.ts` + route | **NOT FIXED (ditunda)** — perubahan berantai luas tanpa perbaikan perilaku; risiko regresi > manfaat pada siklus ini. Tidak ada `any` eksplisit / `@ts-ignore` |
| 9 | **MEDIUM** | Body request di-cast langsung ke tipe DB tanpa validasi runtime (tidak ada schema validator). | `app/api/users`, `panitia`, `admin` (POST/PUT) | **DITERIMA dengan catatan** — kolom di-allowlist saat select (P2), MySQL menolak kolom invalid; validasi tipe longgar. Kandidat penyempurnaan berikutnya (zod), bukan blocker |
| 10 | **LOW** | Business logic QR scan (~420 baris: klaim atomik, idempotency, 3 cabang otorisasi) inline di route handler, tanpa service layer dan tanpa unit test langsung. Invariant diuji tidak langsung lewat e2e/integrasi P1. | `app/api/qr/scan/route.ts` | **NOT FIXED (ditunda ke P6/backlog)** — ekstraksi = refactor besar; perilaku saat ini sudah teruji P1. Risiko dikontrol oleh typecheck + e2e |
| 11 | **LOW** | Tipe session didefinisikan di modul client (`lib/auth-client.ts`) dan dipakai server. | `lib/auth-server.ts` → `auth-client` | **DITERIMA** — kontrak shared, tanpa siklus |
| 12 | **INFO** | Circular dependency: **tidak ada**. Graf import lib/ adalah DAG bersih. | — | — |

---

## 3. Bukti kondisi awal

- `grep -rn "error.message" app/api/` → 30+ match; 20+ di antaranya mengirim `error.message`/`details` ke `NextResponse.json`.
- `lib/api-errors.ts` menyediakan `handleAuthError` + `serverErrorResponse` namun `grep handleAuthError app/` → 0 penggunaan.
- `lib/exportAbsensi.ts` memuat 5 statement `console.log("DEBUG ...")`, dua di antaranya dieksekusi **per record absensi**.
- Typecheck/lint sebelum perubahan: lulus (baseline sehat, tidak ada `any` eksplisit).

---

## 4. Perubahan

Semua perubahan mempertahankan perilaku bisnis dan kontrak field `error` pada respons (field tambahan `success: false` bersifat aditif).

| File | Perubahan | Alasan |
|------|-----------|--------|
| `lib/api-errors.ts` | + `handleRouteError(context, error)` (gabungan auth-error mapping + 500 generik) | Satu titik masuk standar untuk catch-block, menghapus duplikasi |
| `app/api/users/route.ts` | GET/POST catch → `handleRouteError`; leak insert → pesan generik | Temuan #1, #2 |
| `app/api/users/[id]/route.ts` | 3 leak DB → generik; 3 catch → helper (PUT tetap 400 utk invalid body) | #1, #2 |
| `app/api/panitia/route.ts` | sama seperti users | #1, #2 |
| `app/api/panitia/[id]/route.ts` | sama | #1, #2 |
| `app/api/classes/route.ts` | leak `+ error.message` dihapus; `.catch(() => {})` ×2 → `.catch(console.error)`; 3 catch → helper | #1, #2, #5 |
| `app/api/admin/route.ts`, `admin/[id]/route.ts` | leak → generik; catch → helper | #1, #2 |
| `app/api/absensi/route.ts`, `absensi/[id]/route.ts` | leak → generik; catch → helper | #1, #2 |
| `app/api/absensi/export/route.ts` | `details: error.message` dihapus | #1 |
| `app/api/qr/generate/route.ts` | `details` dihapus | #1 |
| `app/api/qr/scan/route.ts` | catch akhir: `err.message` → pesan generik | #1 |
| `app/api/config/route.ts` | throw internal tidak lagi membawa kode+pesan DB; respons 500 tanpa `details` | #1 (terburuk) |
| `app/api/cron/system-monitoring-cleanup/route.ts` | `details` dihapus | #1 |
| `app/api/admin/{activity-monitor,audit-logs,system-monitoring/*}` (8 file) | `details`/`detail: error.message` dihapus | #1 |
| `lib/exportAbsensi.ts` | 5 DEBUG console.log dihapus | #3 |
| `app/admin/panitia/page.tsx`, `app/rohis/home/page.tsx`, `app/user/home/page.tsx` | log objek session dihapus | #4 |
| `lib/server-config.ts` | catch senyap → `console.warn` (fallback tetap) | #6 |
| `docs/ARCHITECTURE.md` | baru — dokumentasi teknis sesuai implementasi aktual | Tahap 4.3 |

---

## 5. Pengujian

| Pengujian | Hasil | Bukti |
|-----------|-------|-------|
| `npx tsc --noEmit` | **PASS** | exit 0 |
| `npm run lint` (eslint) | **PASS** | exit 0, tanpa warning |
| `npm test` (vitest, 14 file) | **PASS** | 124/124 tests lulus, termasuk `api-authorization`, `csrf-and-session`, `security-p2`, `rate-limit` |
| `npm run build` | **PASS** | exit 0, seluruh route ter-compile |
| Grep verifikasi pasca-perbaikan | **PASS** | tidak ada lagi `error.message`/`details` yang dikirim ke respons client di `app/api/**` |
| E2E staging Playwright (auth 4 + ops 12, termasuk alur QR scan/retry/absensi/export dengan toggle `ENABLE_TIME_RESTRICTION`) | **PASS** | 16/16 lulus pada 2026-12-01 (`e2e/staging-auth.spec.ts` + `e2e/staging-ops.spec.ts`); config dipulihkan ke `true` dan diverifikasi di DB |

---

## 6. Perbandingan sebelum dan sesudah

(Bukan metrik performa — P4 adalah kualitas; metrik yang relevan:)

| Metrik | Sebelum | Sesudah |
|--------|---------|---------|
| Titik bocor `error.message` ke client | 28 | **0** |
| Catch-block auth duplikat manual | 15+ | 0 (semua via `handleRouteError`/`handleAuthError`) |
| `console.log` DEBUG/data-sensitif di jalur server/client | 8 | 0 |
| `any` eksplisit / `@ts-ignore` | 0 | 0 (tetap) |
| Circular dependency | 0 | 0 (tetap) |
| Test suite | 124/124 | 124/124 |

---

## 7. Database safety

- Tidak ada perubahan schema, tidak ada migration baru, tidak ada query destruktif.
- Semua perubahan pada lapisan respons error dan logging saja.
- Database lokal `absensi_db` (MySQL 8, Laragon) hanya dipakai untuk menyalakan aplikasi; tidak ada data yang dihapus/diubah.

---

## 8. Regression

- P0 (security): tidak ada perubahan pada hashing, session, CSRF, security headers. Test `security-p2`, `csrf-and-session`, `password`, `auth-server` lulus.
- P1 (reliability): transaksi/UPSERT/klaim QR tidak tersentuh. Tidak ada perubahan di jalur transaksi.
- P3 (performance): tidak ada perubahan query; benchmark P3 tetap valid.
- Typecheck, lint, unit test, build: semua lulus (bukti §5).

---

## 9. Risiko tersisa

1. **QueryBuilder non-generic** (temuan #8): `as unknown as` tetap ada. Risiko: type-safety lemah pada hasil query. Mitigasi: kolom select di-allowlist, MySQL menolak kolom tak dikenal. Ditunda dengan sengaja.
2. **Service layer untuk QR scan** (temuan #10): logika kritis tetap di route. Mitigasi: teruji e2e P1, typecheck, dan review manual. Backlog.
3. **Validasi runtime body** (temuan #9): tidak ada schema validator. Backlog penyempurnaan.
4. ~~E2E Playwright belum dijalankan ulang pada sesi ini~~ — **selesai**: 16/16 staging e2e lulus (termasuk 12 test operasional baru); lihat §5.

---

## 10. Keputusan

**P4 layak ditutup sebagai VERIFIED.** Seluruh temuan HIGH/CRITICAL terselesaikan; temuan yang ditunda bersifat MEDIUM/LOW dengan mitigasi eksplisit dan tidak menimbulkan risiko keamanan/integritas data. Lanjut ke P5.
