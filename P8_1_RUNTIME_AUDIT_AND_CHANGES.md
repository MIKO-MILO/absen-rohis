# P8.1 — Audit Runtime, Perubahan Disetujui, dan Hasil Regression

Tanggal: 2026-12-03 · Cabang: `mysql-migration` · Lingkungan pengujian: LOKAL (Laragon, Windows dev machine) — **LOCAL ONLY**

---

## 1. Git Checkpoint

- Audit sebelum commit: `.env.local` / `.env.staging` sudah ter-`gitignore` (hanya `.env.example` yang tracked, tanpa secret).
- `backups/*.sql` (dump DB staging — berisi hash password user) dan log server **DIEKSKLUSI**: `.gitignore` ditambah `/backups/`, `test-results/*.log`.
- Verifikasi: `git diff --cached` tidak mengandung nilai `SESSION_SECRET`, password, atau kredensial.
- Commit:
  - `d804364` — checkpoint seluruh pekerjaan P0–P7 (105 file, tanpa file sensitif).
  - `564952e` — P8/T3 + P8/T7.

## 2. Perubahan yang Diimplementasikan

### T3 — Acquisition timeout transaksi (`lib/db.ts`)
- Baru: `PoolAcquireTimeoutError`, `resolveAcquireTimeoutMs()` (env `MYSQL_ACQUIRE_TIMEOUT_MS`, default 10000), `acquireConnectionWithTimeout()`, `runTransactionOnPool()`.
- `withTransaction()` kini memakai jalur ber-timeout. Anti-bocor: bila timeout menang, koneksi yang datang terlambat **di-destroy** (dibuang dari pool, tidak pernah di-release dua kali), pool membuat koneksi baru.
- Unit test baru: `lib/db.transaction.test.ts` — sukses/commit/release, rollback+release, rollback-gagal (error asli tetap diteruskan), acquire-timeout (fn tidak jalan, koneksi telat di-destroy), pemulihan setelah DB mati (`ECONNREFUSED` → transaksi berikutnya normal).

### T7 — `rate_limit_buckets` keluar dari runtime DDL
- `lib/rate-limit.ts`: `CREATE TABLE IF NOT EXISTS` + `information_schema` check **dihapus** dari runtime; import `mysql2/promise` yang tidak terpakai dibersihkan.
- Migration terpisah: `database/migration_p8_rate_limit_buckets.sql` (idempotent, dengan rollback `DROP TABLE` — aman karena hanya counter ephemeral).
- Status tabel: **ADA** di `absen_rohis`, `absen_rohis_staging`, `absensi_db` (lokal, dibuat runtime sebelumnya). **PRODUCTION: NOT VERIFIED** — jalankan `SHOW TABLES` dulu di Jagoan Hosting.
- Kebijakan bila tabel tidak ada di production: scope `login`/`sensitive`/`qr-generate` = **fail-closed** (request ditolak, tidak dibuka), scope `auth`/`public` = fail-open (aplikasi tetap hidup; endpoint panas tetap terlindungi rate limit in-memory per-user). → Memenuhi arahan: endpoint yang butuh perlindungan tidak menjadi fail-open.

### Catatan environment (dokumentasi saja, belum diterapkan)
- `.env.example`: ditambah `MYSQL_ACQUIRE_TIMEOUT_MS` + blok catatan **RENCANA** production Jagoan (`MYSQL_CONNECTION_LIMIT=10`, `MYSQL_MAX_IDLE=5`, `MYSQL_QUEUE_LIMIT=100`). Nilai 10 dicatat sebagai **RENCANA, NOT VERIFIED** belum diterapkan di hosting.

## 3. Yang TIDAK diubah (sesuai keputusan Anda)

- **T4** buffer `request_metrics`: belum diimplementasikan — audit manfaat/risiko di bagian 5.
- **T6** polling QR 3 detik: interval dipertahankan; rencana pengukuran di bagian 6.
- **T8** `--max-old-space-size`: belum diset; rekomendasi berbasis RAM di bagian 7.

## 4. Hasil Regression (dijalankan nyata)

| Perintah | Exit code | Hasil |
|---|---|---|
| `npm run typecheck` | 0 | PASS (0 error; 1 iterasi perbaikan tipe di test baru) |
| `npm run lint` | 0 | PASS — 0 error, 2 warning pre-existing (`_` unused di 2 skrip k6) |
| `npm run test` | 0 | **17 file / 149 test PASS, 0 fail** (termasuk 9 test baru T3) |
| `npm run build` | 0 | PASS — production build Next 16.4.6, semua route ter-compile |
| Smoke: `npx next start -p 3210` + `GET /api/health` | 200 | `{"status":"ok","database":"up","latencyMs":0}` — server production boot dengan kode baru |

Durasi vitest: 22,3 detik. Tidak ada test disembunyikan; tidak ada fail.

## 5. T4 (request_metrics buffer) — Audit Manfaat vs Risiko (belum dieksekusi)

**Manfaat (teoretis, perlu diukur):** mengurangi `INSERT ... ON DUPLICATE KEY` dari per-request (sampled) menjadi ±6 write/menit; mengurangi I/O dan row contention pada bucket yang sama.

**Risiko:**
1. **Kehilangan data saat crash/restart** — buffer in-memory hilang; saat ini data langsung persist (worst-case hilang 1 request).
2. **Shutdown** — perlu flush di `SIGTERM`/`SIGINT`; di shared hosting sinyal tidak selalu diteruskan ke proses Node.
3. **Multi-instance** — buffer per-proses; saat ini 1 instance (asumsi kerja), tapi jika hosting menjalankan >1 proses, agregasi tidak lagi konsisten (toleransi: metrik hanya observabilitas).
4. **Kompleksitas** — timer global + pengujian race flush.

**Penilaian:** request_metrics adalah data observabilitas, bukan bisnis. Kehilangan ≤10 detik data metrik dapat diterima. **Namun** beban aktual belum terukur — P7.6 belum mencatat write-rate `request_metrics` pada beban nyata. **Rekomendasi:** ukur dulu (query per menit ke tabel saat 10 panitia polling) pada load test lokal; hanya implementasikan buffer bila write-rate > ±100/menit atau terlihat contention (row lock wait). Keputusan tetap menunggu persetujuan Anda.

## 6. T6 (polling QR 3 detik) — Rencana Pengukuran

Dipertahankan 3 detik. Yang akan diukur pada load test lokal (k6, sebelum menyentuh interval):
- RPS aktual gabungan `/api/qr/status` + live-absen per panitia pada 10 dan 50 panitia virtual.
- p95/p99 latency endpoint, event loop lag (`lib/resource-metrics.ts`), dan pool queue.
- Dampak terhadap deteksi: waktu rata-rata redirect setelah QR dipakai (target operasional ≤5 detik, saat ini ≤3 detik).
- Baru setelah ada bukti, dievaluasi 3s → 5s dengan trade-off deteksi.

## 7. T8 — Rekomendasi Heap (RAM 1 GB, belum diset)

Fakta dari kode: baseline RSS Next.js + dependency berat (exceljs/xlsx/sharp/jszip) diperkirakan 300–450 MB (P7.1). Batas akun 1 GB mencakup Node + native memory (sharp, buffer mysql2).
- Default heap Node (~4 GB di mesin besar) berisiko proses tumbuh melewati 1 GB → OOM kill oleh host, restart berulang, sesi/pool hilang.
- **Rekomendasi (menunggu pengukuran):** ukur RSS + heap pada build lokal dan load test lokal; bila RSS stabil < 550 MB, set `--max-old-space-size=512` (menyisakan ±350–450 MB untuk native + stack + OS page cache). Jangan set sebelum angka ada. Nilai pasti akan dicantumkan di laporan load test.

## 8. Status Verifikasi

| Item | Status |
|---|---|
| Git checkpoint tanpa file sensitif | VERIFIED |
| T3 acquisition timeout (kode + unit test) | VERIFIED (LOKAL) |
| T7 no-runtime-DDL + migration (kode) | VERIFIED (LOKAL) |
| Tabel `rate_limit_buckets` di production Jagoan | NOT VERIFIED |
| `MYSQL_CONNECTION_LIMIT=10` diterapkan di hosting | NOT VERIFIED (RENCANA) |
| Jumlah instance Node.js = 1 | NOT VERIFIED (asumsi kerja) |
| Command `startServer` | NOT VERIFIED (tidak diketahui, tidak ditebak) |
| Staging Jagoan | TIDAK TERSEDIA (belum diketahui) — load test akan LOCAL ONLY |
| Regression typecheck/lint/test/build | VERIFIED (LOKAL) |
| Load test | BELUM DIJALANKAN (menunggu persetujuan setelah tahap ini) |

## 9. Langkah Berikutnya (menunggu persetujuan)

1. Load test bertahap **LOCAL ONLY**: 10 → 25 → 50 VU (skenario login/dashboard/QR status/scan), disertai pengukuran T4 (write-rate metrics) dan T6 (RPS polling).
2. Analisis hasil; baru kandidat perubahan T4/T6/T8 dievaluaskan dengan angka.
3. Tahap 8 failure/recovery test lokal (DB mati-hidup, pool penuh, restart server).
