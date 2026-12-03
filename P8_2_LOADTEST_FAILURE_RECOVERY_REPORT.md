# P8.2 — Load Test & Failure Recovery Report

Tanggal: 2026-12-03 · Cabang: `mysql-migration` · Commit: setelah `564952e`

**SEMUA HASIL = LOCAL ONLY.**
Dijalankan pada: Windows dev machine **32 core / 16 GB RAM**, MySQL 8.0.30 lokal (Laragon), server `next start` (production build Next 16.4.6) di 127.0.0.1:3001, database `absen_rohis_staging`, pool dikonfigurasi mensimulasikan rencana hosting: **connectionLimit=10, maxIdle=5, queueLimit=100**.
Beban 10/25/50 VU pada mesin 32-core **TIDAK membuktikan** kemampuan hosting Jagoan Hosting (1 CPU, 1 GB RAM). Tidak ada pengujian pada production.

---

## 1. Metodologi

- **Level bertahap**: 10 → 25 → 50 VU. Setiap level dievaluasi penuh sebelum lanjut; ketiganya PASS.
- **Fase 1 (students)**: N VU siswa dummy; iterasi pertama = POST `/api/qr/scan` (token one-time unik per siswa), iterasi berikut = GET `/api/auth/session` + GET `/api/absensi/today` tiap 3 dtk, durasi 60 dtk.
- **Fase 2 (poll-login)**: 2 VU panitia polling GET `/api/qr/status` tiap 3 dtk (40 req/VU-phase) + 1 VU login siswa (XFF unik, ≤4 login/menit), durasi 60 dtk.
- Token & sesi segar per level (fase `tokens` harness; artefak run sebelumnya direset).
- Rate limiting, CSRF, one-time-scan, dan seluruh proteksi **tetap aktif** (tidak dilonggarkan).
- Sampling resource: 2 dtk interval (`Get-Process` CPU kumulatif + RSS) + snapshot `/api/admin/system-monitoring/overview` (RSS, heap, pool, event loop) sebelum/sesudah.
- Akun/cookie/token dummy staging; tidak ada data siswa asli.

Skrip: `scripts/k6-p82-students.js`, `scripts/k6-p82-poll-login.js`, orchestrator `scripts/p82-loadtest.mjs` (fase: prepare/level/verify/cleanup). Artefak: `test-results/p82/<level>vu/`.

**Insiden alat (dilaporkan apa adanya):** tiga kegagalan infrastruktur pengujian sebelum hasil valid — (1) prefix cookie ganda pada poller, (2) pemetaan `__VU` global lintas skenario k6 menyebabkan 2–3 VU crash-loop (5,4 juta iterasi kosong), (3) kebocoran `NODE_ENV=production` dari shell ke proses vitest (14 test gagal semu) — dibersihkan, test 149/149 hijau. Semua angka pada laporan ini berasal dari run SETELAH perbaikan tersebut.

## 2. Hasil per Level (LOCAL ONLY)

| Metrik | 10 VU | 25 VU | 50 VU |
|---|---|---|---|
| Status | PASS | PASS | PASS |
| Total request (2 fase) | 434 | 1.019 | 1.994 |
| RPS gabungan | 3,62 | 8,49 | 16,62 |
| RPS fase siswa | 6,48 | 16,16 | 32,25 |
| Latensi siswa p50 | 2,04 ms | 2,50 ms | 2,31 ms |
| Latensi siswa p90 | 5,13 ms | 14,98 ms | 23,00 ms |
| Latensi siswa p95 | 9,16 ms | 25,13 ms | 39,48 ms |
| Latensi siswa p99 | 28,67 ms | 42,16 ms | 86,10 ms |
| Latensi poll+login p95 | 21,55 ms | 22,45 ms | 24,05 ms |
| Latensi poll+login p99 | 24,35 ms | 25,66 ms | 32,97 ms |
| Scan latency p95 | — (10 sukses) | — | 96,80 ms |
| Scan sukses / gagal | 10 / 0 | 25 / 0 | 50 / 0 |
| today terkonfirmasi (sudahAbsen=true) | 190 | 475 | 950 |
| Poll QR status OK / gagal | 40 / 0 | 40 / 0 | 40 / 0 |
| Login sukses / 429 | 4 / 0 | 4 / 0 | 4 / 0 |
| HTTP failed % | 0,00 | 0,00 | 0,00 |

Catatan: p50/p95/p99 "siswa" mencakup scan + read; angka today terkonfirmasi (setiap iterasi read menegaskan absensi tersimpan) adalah bukti bisnis, bukan sekadar HTTP 200.

## 3. CPU & RAM (mesin lokal 32 core — bukan hosting)

| Level | CPU proses (≈ % 1 core) | RSS maks | Heap setelah | Event loop mean |
|---|---|---|---|---|
| 10 VU | 0,7 % | 154,5 MB | 48,8 MB | 20,1 ms |
| 25 VU | 1,6 % | 211,5 MB | 70,9 MB | 20,1 ms |
| 50 VU | 2,2 % | 226,2 MB | 93,5 MB | 20,1 ms |

Catatan jujur: CPU 2,2 % dari satu core pada mesin 32 core ≈ 0,07 % total. **Angka ini tidak bisa diekstrapolasi ke hosting 1 CPU.** RSS naik linear-ish 154→226 MB dan turun kembali antar level (GC bekerja, tidak ada indikasi memory leak dalam jendela 2 menit/level). Event loop mean konstan (histogram resolusi 20 ms; nilai 20,1 ms didominasi spike awal, bukan beban steady).

## 4. Database Pool Utilization (LOCAL ONLY)

- Konfigurasi: connectionLimit=10, maxIdle=5, queueLimit=100, idleTimeout 60 dtk, connectTimeout 10 dtk.
- Snapshot sebelum/sesudah tiap level: totalConnections maksimum 3, idle 1–3, **active 0–1, queuedRequests 0**. Pool tidak pernah mendekati batas; tidak ada antrean.
- Idle reaper bekerja (idle turun 3 → 1–2 antar level).
- Koneksi live ke MySQL (processlist): 2 idle pada kondisi diam.
- **TEMUAN BARU (P1)**: log startup menunjukkan **"Pool MySQL dibuat" 2× dalam satu proses** — dua instance modul `lib/db.ts` (bundle proxy vs bundle route) masing-masing membuat pool. Dengan connectionLimit=10, worst case koneksi = **2 × 10 = 20 per proses** (< 75, masih aman, tetapi harus dihitung dalam total akun; dengan limit lama 50 → 100 > 75 = lockout). Usulan perbaikan (menunggu persetujuan): simpan pool di `globalThis` juga untuk production.

## 5. QR Scan & Verifikasi Database

| Pemeriksaan | 10 VU | 25 VU | 50 VU |
|---|---|---|---|
| Absensi tersimpan (harus = VU) | 10/10 | 25/25 | 50/50 |
| User dengan absensi | 10 | 25 | 50 |
| Duplikat baris (user+tanggal) | 0 | 0 | 0 |
| Token dikonsumsi (aktif=0 + claimed) | 10 | 25 | 50 |
| Token poll tetap aktif | ya | ya | ya |
| Breakdown status | hadir×10 | hadir×25 | hadir×50 |

**Uji race konkurensi (10 request paralel, 1 token, 1 user):** 10/10 HTTP 200 (1 insert nyata + 9 idempotent retry). DB: tepat **1** baris absensi, token `aktif=0`, `claimed_by_user_id` terisi benar. Idempotency & atomic claim bekerja di bawah kode transaksi T3 yang baru.

## 6. Failure & Recovery (LOCAL ONLY, staging)

| Skenario | Hasil |
|---|---|
| MySQL dimatikan (`mysqladmin shutdown`) | `/api/health` → **503** (cepat, benar); login → **500** (pesan generik, tanpa bocor detail); `/api/auth/session` → **200** (stateless, tetap hidup); server **tidak crash**; error `ECONNREFUSED` tertangani di log. |
| MySQL dinyalakan kembali | health → `{"database":"up"}`; login 200; **transaksi scan baru sukses 200 dan absensi terverifikasi tersimpan** — pool pulih sendiri tanpa restart aplikasi. |
| Restart server (proses dimatung & start ulang) | health OK; sesi panitia (HMAC stateless) tetap valid 200. Tidak ada status hilang. |
| Pool penuh / queue penuh | **TIDAK TERDAMPING** pada 50 VU (aktif maks 1, queue 0). Diperlukan beban lebih tinggi atau limit lebih kecil untuk memicu; dicatat sebagai not-yet-tested. |
| Transaksi menggantung | Dilindungi T3 (acquire timeout 10 dtk, unit test); tidak muncul pada pengujian ini. |

## 7. Regression Setelah Pengujian

| Perintah | Exit | Hasil |
|---|---|---|
| `npm run typecheck` | 0 | PASS |
| `npm run lint` | 0 | PASS (2 warning pre-existing skrip k6 lama) |
| `npm run test` | 0 | **17 file / 149 test PASS, 0 fail** (setelah env `NODE_ENV` bocor dibersihkan — kegagalan 14 test tadi terbukti artefak lingkungan, bukan kode) |
| `npm run build` | 0 | PASS |
| Cleanup staging | — | audit 182, absensi 2, qr_token 90, rate_bucket 90, users 88 dihapus; config staging dipulihkan persis |
| Verify staging | PASS | MAX(qr_token.id)=307 (=baseline), users=4 (=baseline), absensi dummy hari ini=0 |

Playwright E2E staging & API authorization test lintas-DB tidak dijalankan ulang pada fase ini (test authorization tercakup di suite unit yang PASS; E2E menunggu tahap berikutnya).

## 8. Analisis T4 / T6 / T8

**T4 (buffer request_metrics) — rekomendasi: JANGAN diimplementasikan sekarang.**
Data nyata: pengujian hari ini menghasilkan ±1.214 upsert metric (sampling 20%) tersebar ke **11 baris bucket**; pada fase terberat (50 VU) ≈ 200 upsert/menit ≈ 3,3/dtk di atas ±5 baris panas — beban row-lock & I/O dapat diabaikan (latensi p95 endpoint tetap < 40 ms). Manfaat buffer (3,3 → 0,2 dtk) kecil; risiko (kehilangan data saat crash, flush saat shutdown yang tidak pasti di shared hosting, buffer per-proses bila multi-instance/multi-pool — lihat temuan pool ganda) lebih besar dari manfaat. **Re-evaluasi bila write-rate > 50/dtk atau muncul row-lock wait pada hosting.**

**T6 (polling QR 3 dtk) — rekomendasi: PERTAHANKAN 3 dtk.**
2 panitia × 20 req/mnt = 40 poll/phase, p95 21–24 ms, 0 gagal, 0×429 (limit 60/mnt/user). Ekstrapolasi 10 panitia ≈ 200 req/mnt (±3,3 rps) dan 50 panitia ≈ 1.000 req/mnt (±17 rps) — pada profil latensi ini tampak jauh di bawah kapasitas lokal, namun **validitas di hosting 1 CPU belum terukur** (NOT MEASURED). Deteksi "QR sudah dipakai" ≤3 dtk dipertahankan.

**T8 (heap cap) — rekomendasi berbasis data: `--max-old-space-size=512`.**
RSS maks 226 MB pada 50 VU; heap 46–94 MB. Node + native (sharp, buffer MySQL, stack) realistis ±300–450 MB pada beban puncak. Cap 512 MB heap menyisakan ±450 MB untuk native + OS pada limit 1 GB, dan mencegah heap tumbuh sampai host melakukan OOM kill. **Belum diterapkan** — menunggu persetujuan dan konfirmasi cara menyuntik NODE_OPTIONS di panel Jagoan.

## 9. Risiko yang Masih Tersisa

1. **Pool ganda per proses** (temuan baru, P1): 2 instance modul `lib/db.ts` → worst case 2 × connectionLimit. Perlu perbaikan singleton globalThis (menunggu persetujuan) dan konfirmasi jumlah proses Node di hosting.
2. **Kapasitas hosting 1 CPU/1 GB TIDAK TERUKUR** — semua angka dari mesin 32 core. Kapasitas 510 user: **NOT VERIFIED**.
3. Pool penuh/queue penuh belum terdampung (butuh > 50 VU efektif atau limit lebih kecil).
4. `startServer` & jumlah proses hosting: NOT VERIFIED.
5. `MYSQL_CONNECTION_LIMIT=10` di hosting: masih RENCANA, belum terkonfirmasi diterapkan.
6. Tabel `rate_limit_buckets` di production: NOT VERIFIED (migration P8 siap, belum boleh dijalankan).
7. Beban 100–510 VU belum diuji (sesuai kesepakatan: berhenti di 50).
8. Rate limit in-memory per-proses: bila hosting menjalankan >1 proses, presisi pembatasan per-IP menurun.

## 10. Status Verifikasi

| Item | Status |
|---|---|
| Konsistensi data absensi (50 VU + race 10×1 token) | VERIFIED (LOCAL ONLY) |
| Validitas QR one-time & idempotent retry | VERIFIED (LOCAL ONLY) |
| Stabilitas koneksi DB & pemulihan pasca-mati | VERIFIED (LOCAL ONLY) |
| Recovery restart server & sesi | VERIFIED (LOCAL ONLY) |
| Load 10/25/50 VU, RPS, p50/p95/p99 | VERIFIED (LOCAL ONLY) |
| CPU/RAM hosting production | NOT MEASURED |
| Pool penuh / queue penuh | NOT VERIFIED (belum terdampang) |
| Load 100–510 VU | NOT RUN (sesuai persetujuan berhenti di 50) |
| Kapasitas 510 user di Jagoan Hosting | NOT VERIFIED |
| Regression typecheck/lint/test/build | VERIFIED (LOKAL) |
| Data siswa asli / production | TIDAK DISENTUH |
