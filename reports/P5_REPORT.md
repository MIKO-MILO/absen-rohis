# LAPORAN P5 — PRODUCTION READINESS & OPERATIONAL RELIABILITY

Proyek: `absen-rohis`
Lingkungan: staging lokal (`absen_rohis_staging`, MySQL 8 Laragon), Next.js 16.2.4, build produksi `next start` (port 3002 untuk uji)
Tanggal: 2026-12-01
Prasyarat: P0–P4 VERIFIED (P4 ditutup setelah E2E staging operasional lulus — lihat pembaruan di `P4_MAINTAINABILITY_REPORT.md`).

---

## 1. Status

**VERIFIED**

- Konfigurasi production tervalidasi tanpa menampilkan secret.
- Backup dan restore **terbukti** dengan verifikasi konsistensi data.
- Monitoring dan logging memadai (latency, status, error, audit, health, slow query).
- Prosedur deployment & rollback terdokumentasi (`docs/DEPLOYMENT.md`, `docs/OPERATIONS.md`).
- Migration aman (additive) dan terdokumentasi.
- Seluruh 16 jalur operasional utama lulus di staging (e2e).
- Tidak ada risiko operasional CRITICAL/HIGH yang belum terselesaikan.

---

## 2. Audit findings

| # | Tingkat | Temuan | Status |
|---|---------|--------|--------|
| 1 | **HIGH** | `scripts/backup-mysql.ps1` memakai `mysqldump --databases` sehingga file backup berisi `CREATE DATABASE` + `USE <db_asal>`: restore ke database terpisah **masuk kembali ke DB asal** (terbukti saat uji: DB restore tetap kosong), dan `Out-File -Encoding utf8` menulis BOM. | **FIXED** — dump tanpa `--databases`, output langsung via `--result-file`; restore teruji ulang sukses |
| 2 | **HIGH** | `npm run build` produksi menghasilkan `.next` tanpa `prerender-manifest.json` (server `next start` gagal ENOENT) — akibat artefak `next dev` di `.next` yang sama. `next start` kemudian error `prerender-manifest.json` missing. | **FIXED (prosedur)** — build wajib dijalankan dengan `.next` bersih (tanpa dev server berjalan); build bersih menghasilkan manifest lengkap dan `next start` berjalan normal. Catatan: `Remove-Item -Recurse .next` sebelum build bila sebelumnya dev server pernah jalan |
| 3 | **MEDIUM** | `package.json` tidak memiliki script `start` untuk menjalankan build produksi. | **FIXED** — `"start": "next start"` ditambahkan |
| 4 | **MEDIUM** | Belum ada script restore untuk operator; restore sebelumnya manual. | **FIXED** — `scripts/restore-mysql.ps1` (dengan konfirmasi untuk target non-staging/non-test) |
| 5 | **LOW** | Login gagal tidak menulis audit log khusus (hanya terlihat di request_metrics sebagai 401). | **DITERIMA** — distribusi status 401 per endpoint sudah terekam request_metrics; penambahan audit log gagal login = penyempurnaan backlog |
| 6 | **INFO** | Tidak ada secret di repo: `.env.local`/`.env.staging` ter-gitignore dan tidak terlacak; `SESSION_SECRET` kosong di `.env.example`; tidak ada kredensial hardcoded di kode. | — |
| 7 | **INFO** | Production fail-safe: `SESSION_SECRET` < 32 karakter atau `MYSQL_DATABASE`/`MYSQL_USER` kosong → startup **gagal dengan error jelas** (bukan jalan dengan fallback). | sudah ada (P2) |

---

## 3. Bukti kondisi awal / pengujian

### 3.1 Environment (P5.1)
- `git ls-files` → hanya `.env.example` yang terlacak; `git check-ignore -v` → `.env.local`, `.env.staging` terabaikan.
- Grep `SUPABASE_URL|service_role` di source → 0 kecocokan (layer Supabase kini mysql bridge, tanpa kredensial).
- `.env.local` berisi 33 variabel tanpa nilai secret di kode; nama variabel konsisten dengan `.env.example`.

### 3.2 Backup & restore (P5.2)
1. `backup-mysql.ps1 -Database absen_rohis_staging` → `backups\absen_rohis_staging-20261201-155221.sql` (3.571,7 KB), tanpa `CREATE DATABASE`/`USE`.
2. Restore: `mysql absen_rohis_restore_test < backup.sql` → exit 0.
3. Verifikasi: 12/12 tabel; COUNT `users`=2, `absensi`=1, `admin`=1, `qr_token`=2 (identik sumber); checksum `BIT_XOR(CRC32(...))` `absensi`: 3569938582 (src) = 3569938582 (dst); `users`: 660812954 = 660812954; config `ENABLE_TIME_RESTRICTION`=true ikut terestore.
4. Database uji dihapus setelah verifikasi. Production tidak tersentuh.
5. **Insiden saat uji**: percobaan restore pertama (file lama berformat `--databases`) mengarah ke DB asal — data staging diverifikasi utuh setelahnya (users 2, absensi 1, qr 2, config true). Ini yang mendasari temuan #1 dan perbaikan script.

### 3.3 Graceful failure DB (P5.5)
`next start -p 3002` dengan `MYSQL_PORT=3399` (tidak ada listener):
- `GET /api/health` → **503** `{"status":"degraded","database":"down"}`.
- `POST /api/auth/login` → 500 (tidak crash).
- `GET /` → **200** (proses tetap hidup).
Dengan DB benar: `GET /api/health` → 200 `{"status":"ok","database":"up","latencyMs":8}`.

### 3.4 Uji operasional final (P5.5) — e2e staging `e2e/staging-ops.spec.ts`
Skenario `ENABLE_TIME_RESTRICTION` dimatikan via API config (admin) selama uji, lalu dikembalikan `true` di `afterAll` dan diverifikasi di DB (nilai akhir: **true**).

| # | Jalur | Hasil |
|---|-------|-------|
| 1 | Health check (proses + DB) | **PASS** |
| 2 | QR generate (panitia) | **PASS** |
| 3 | QR scan siswa → absensi hadir (diverifikasi langsung di DB) | **PASS** |
| 4 | Retry QR pemilik sama → idempotent, data tidak berubah (verifikasi DB sebelum/sesudah identik) | **PASS** |
| 5 | QR diklaim ditolak untuk siswa lain (one-time) | **PASS** |
| 6 | Token QR invalid → 400 | **PASS** |
| 7 | today: sudahAbsen=true | **PASS** |
| 8 | Rekap admin filter tanggal (data hari ini terlihat) | **PASS** |
| 9 | Export Excel (content-type xlsx, >1KB) | **PASS** |
| 10 | Siswa ditolak export (authorization) | **PASS** |
| 11 | Logout memutus akses API | **PASS** |
| 12 | Dashboard admin termuat | **PASS** |
| — | Startup produksi (`next start`) | **PASS** (Ready 101ms) |
| — | Backup + restore + verifikasi | **PASS** (§3.2) |
| — | Graceful failure DB | **PASS** (§3.3) |
| — | Session expiration (TTL tanda tangan) | **PASS** (unit test `csrf-and-session`, tidak diulang di sini) |

### 3.5 Monitoring (P5.3)
Sudah tersedia dan diverifikasi berjalan: `request_metrics` (latency + status per endpoint, diisi `withRequestMetrics`), slow-query sampling, dashboard `/admin/system-monitoring/*`, `/api/health` (uptime/LB), `audit_logs`, cron cleanup dengan `cron_lock`. Redaksi log dipatuhi (tidak ada password/cookie/token QR penuh di log; QR generate hanya 20 karakter pertama token).

---

## 4. Perubahan

| File | Perubahan | Alasan |
|------|-----------|--------|
| `scripts/backup-mysql.ps1` | hapus `--databases`; output via `--result-file` | Temuan #1 — file restore-able ke DB mana pun, tanpa BOM |
| `scripts/restore-mysql.ps1` | **baru** — restore + dekompresi + konfirmasi safety | Temuan #4 |
| `package.json` | + `"start": "next start"` | Temuan #3 |
| `e2e/staging-ops.spec.ts` | **baru** — 12 test operasional + toggle/restore `ENABLE_TIME_RESTRICTION` | P5.5 |
| `playwright.staging.config.ts` | testMatch mencakup `staging-ops`; `reuseExistingServer: true` | menjalankan suite gabungan |
| `docs/DEPLOYMENT.md` | **baru** — prosedur deploy, smoke test, rollback aplikasi & DB | P5.4 |
| `docs/OPERATIONS.md` | **baru** — backup/DR, monitoring, respon insiden, checklist harian | P5.3/P5.4 |
| `backups/absen_rohis_staging-20261201-155221.sql` | bukti backup teruji | P5.2 |

---

## 5. Pengujian (final)

| Pengujian | Hasil |
|-----------|-------|
| `npm run typecheck` | **PASS** (exit 0) |
| `npm run lint` | **PASS** (0 error, 0 warning) |
| `npm test` (NODE_ENV=test) | **PASS** 124/124 |
| `npm run build` (.next bersih) | **PASS** (54 route, manifest lengkap) |
| Playwright staging (auth 4 + ops 12) | **PASS** 16/16 |
| `next start` + health + graceful DB down | **PASS** |
| Backup → restore → checksum | **PASS** |

Catatan operasional: unit test **wajib** dijalankan tanpa `NODE_ENV=production` (React `act` hanya tersedia di build dev). Bila shell terkontaminasi, set `NODE_ENV=test` dulu.

---

## 6. Database safety

- Semua uji pada `absen_rohis_staging` + DB uji sementara `absen_rohis_restore_test` (dihapus setelah verifikasi).
- Cleanup dummy: absensi user 4/5 hari itu + token QR test dihapus sebelum run (data dummy staging saja).
- Production (`absen_rohis`) tidak tersentuh sepanjang audit.
- `ENABLE_TIME_RESTRICTION` staging dikembalikan **true** (diverifikasi di DB).

---

## 7. Regression P0–P4

- P0/P2 keamanan: tidak ada perubahan pada auth/CSRF/headers; test `security-p2`, `csrf-and-session`, `password`, `api-authorization` lulus (bagian dari 124/124).
- P1 reliabilitas: alur QR/absensi diuji ulang end-to-end di e2e ops (klaim atomik, idempotency, one-time) — lulus.
- P3 performa: tidak ada perubahan query; perubahan hanya script/tooling/dokumentasi + e2e.
- P4 maintainability: `handleRouteError` dsb. tetap; laporan P4 diperbarui (E2E kini PASS).

---

## 8. Risiko tersisa

1. **RTO restore belum diukur pada skala data production penuh** — DB staging kecil (3,5 MB). Estimasi RTO <15 menit berlaku untuk ukuran ini; ukur ulang bila data produksi >100 MB.
2. **Load testing production-sized concurrency pada build `next start`** belum diulang (benchmark P3 memakai dev server). Kapasitas dev (48–1200 RPS per endpoint) menjadi lower bound; disarankan benchmark ulang pasca-deploy.
3. **Audit log khusus login gagal** belum ada (backlog, LOW).
4. **Platform deployment belum final** (Windows/Laragon lokal diasumsikan sesuai konfigurasi aktual; bila pindah ke server lain, ikuti prasyarat `docs/DEPLOYMENT.md`).

---

## 9. Keputusan

**P5 layak ditutup sebagai VERIFIED.** Seluruh kriteria tahap terpenuhi dengan bukti aktual. Sistem memenuhi syarat **PRODUCTION READY** sepanjang prosedur `docs/DEPLOYMENT.md` diikuti (backup pra-deploy wajib).
