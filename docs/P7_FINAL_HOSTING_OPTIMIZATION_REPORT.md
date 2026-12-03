# P7 — FINAL HOSTING OPTIMIZATION & INTEGRATED VALIDATION REPORT

**Proyek:** Absen Rohis (Next.js 16 App Router · React 19 · TypeScript · MySQL 8)
**Target beban:** 500 siswa bersamaan + 10 panitia
**Hosting target:** Shared hosting — 1 Core CPU · 1 GB RAM · 5 GB SSD (tanpa SSH/cPanel/root)
**Tanggal:** 2026-12-02
**Rentang tahap:** P7.1 (audit) → P7.2 (QR polling) → P7.3 (Absensi API) → P7.4 (Dashboard) → P7.5 (MySQL pool) → P7.6 (Monitoring/resource) → **P7.7 (validasi akhir, dokumen ini)**
**Prioritas:** **STABILITAS > KEAMANAN > KONSISTENSI DATA > EFISIENSI RESOURCE > KECEPATAN**

> **PERNYATAAN KAPASITAS (baca dulu).**
> Seluruh pengujian runtime pada P7.7 dijalankan pada **lingkungan staging lokal** (MySQL Laragon 8.0.30 + `next dev` pada mesin dev 32-core). Lingkungan ini **BUKAN** representasi shared hosting 1 Core/1 GB.
> Karena itu **kapasitas "500 siswa + 10 panitia" dinyatakan NOT VERIFIED** — bukan PASS, bukan VERIFIED. Angka performa di bawah hanya sah sebagai *indikasi perilaku/saturasi relatif*, bukan bukti kapasitas produksi (sesuai aturan B.10 & E).

---

## 1. Ringkasan P7.2 – P7.7

| Tahap | Fokus | Perubahan utama | Status tahap |
|---|---|---|---|
| P7.1 | Audit sumber daya produksi | Laporan read-only; tidak ada perubahan kode | PARTIALLY VERIFIED (akses server terbatas) |
| P7.2 | QR polling & `/api/qr/status` | Interval 1s → **3s**; guard tab hidden; in-flight guard; hapus log debug; rate limit | PARTIALLY VERIFIED |
| P7.3 | Absensi API live-feed | Filter tanggal + `page=1&limit=5`; tie-breaker `ORDER BY id`; migration index komposit (belum dijalankan) | PARTIALLY VERIFIED |
| P7.4 | Dashboard agregasi | Endpoint **`/api/absensi/summary`** (agregasi `GROUP BY` server-side) menggantikan tarik 2000 baris | VERIFIED (lokal) |
| P7.5 | MySQL connection pool | `resolvePoolConfig()` + `maxIdle < connectionLimit` (reaper idle aktif); env baru | PARTIALLY VERIFIED |
| P7.6 | Monitoring & resource | Agregasi SQL (requests/errors/overview); resource metrics; emergency gate | PARTIALLY VERIFIED |
| P7.7 | Validasi akhir gabungan | Audit kode, uji runtime staging, failure/recovery, k6 bertahap, regression | **Dokumen ini** |

**Perbaikan bug nyata yang ditemukan pada P7:** koneksi idle MySQL sebelumnya **tidak pernah ditutup** (`maxIdle = connectionLimit` mematikan reaper idle mysql2) — lihat §3 P7.5.

---

## 2. Temuan Audit (Tahap 1 — verifikasi implementasi aktual)

### 2.1 P7.2 — QR Polling

| Cek | Bukti | Hasil |
|---|---|---|
| Interval polling 3 detik | `QR_STATUS_POLL_MS = 3000` di [page.tsx](file:///c:/PROJECT%20ROHIS/absen-rohis/app/rohis/pageqr/page.tsx#L69) & [generate-qr/page.tsx](file:///c:/PROJECT%20ROHIS/absen-rohis/app/admin/generate-qr/page.tsx#L36) | PASS |
| Polling berhenti saat tab tidak aktif | `if (document.hidden) return` sebelum `fetch` (pageqr L388, generate-qr L94) | PASS (request ditekan; timer tetap tick tanpa fetch) |
| Tidak ada request ganda/menumpuk | in-flight guard `isFetchingQRStatusRef` / `isFetchingRef` (pageqr L387, generate-qr L92) | PASS |
| Cleanup saat komponen dilepas | `return () => clearInterval(...)` (pageqr L421-423, generate-qr L137-139) | PASS |
| Rate limit tidak menghalangi polling normal | `qrStatusPerMin = 60`; beban normal ≈ 20 req/menit/panitia | PASS |
| Status QR (aktif/kedaluwarsa/terpakai/tidak aktif) ditampilkan | API tidak memakai `expired_at`; trigger "terpakai" via `aktif===false` / `used_by_absensi` / `absensi_count_after_qr>0`; label eksplisit "digunakan"/"tidak aktif" tidak ada di klien | PARTIAL |

### 2.2 P7.3 — Absensi API

| Cek | Bukti | Hasil |
|---|---|---|
| Filter tanggal WIB | `tanggal` disimpan/dibandingkan sebagai string WIB (`dateStrings: true`, `timezone: +07:00`) | PASS |
| Live feed `page=1&limit=5` | Pagination via `safePagination()` + `.range()` di [route.ts](file:///c:/PROJECT%20ROHIS/absen-rohis/app/api/absensi/route.ts#L129-L152) | PASS |
| Urutan deterministik | `ORDER BY tanggal DESC, waktu DESC, id DESC` (route.ts L124-127) | PASS |
| Tidak ada data terlewat/duplikat | tie-breaker `id` mencegah baris hilang/duplikat saat `(tanggal, waktu)` kembar | PASS |
| Format respons kompatibel FE | `{ data, total, page, pageSize, maxPageSize }` | PASS |
| COUNT tambahan pada live feed | `countQuery` tetap dijalankan walau FE live-feed tidak memakai `total` | **Tidak perlu untuk live-feed** (kandidat optimisasi, belum diubah) |
| EXPLAIN query indeks baru | Lihat §5 | PARTIAL (dataset staging hanya 2 baris) |

### 2.3 P7.4 — Dashboard

| Cek | Bukti | Hasil |
|---|---|---|
| Ringkasan harian & per kelas | `/api/absensi/summary` → `daily[]` + `perKelasToday[]` ([route.ts](file:///c:/PROJECT%20ROHIS/absen-rohis/app/api/absensi/summary/route.ts#L106-L116)) | PASS |
| Total hadir/berhalangan/tidak hadir | hadir & berhalangan dari summary; **"tidak hadir" dihitung di klien** dari `/api/users` | PARTIAL |
| Rentang mingguan/bulanan | `from`/`to` (`gte`/`lte`) | PASS |
| Lintas pergantian bulan | `from > to` ditolak; rentang berbasis tanggal string → aman lintas bulan | PASS |
| Kesetaraan summary vs metode lama | summary pakai `JOIN` (INNER); metode lama `LEFT JOIN` + `HARD_LIST_LIMIT=5000` + `capResponseItems(2000)` | PARTIAL (lihat §2.5 & §5) |
| Hak akses admin/panitia/siswa | `requireAdminOrPanitiaSession()`; siswa → 403 | PASS |
| Tidak ada kebocoran data | respons hanya agregat angka, tanpa PII | PASS |

### 2.4 P7.5 — MySQL Connection Pool

| Cek | Bukti | Hasil |
|---|---|---|
| Hanya satu pool runtime | hanya `mysql.createPool` di [lib/db.ts](file:///c:/PROJECT%20ROHIS/absen-rohis/lib/db.ts#L111); adapter memakai `getPool()` yang sama | PASS |
| Semua transaksi melepas koneksi | `conn.release()` di `finally` pada `withTransaction()` (db.ts L196-198) | PASS |
| COMMIT/ROLLBACK benar | `beginTransaction → fn → commit`; error → `rollback` (db.ts L185-195) | PASS |
| `maxIdle < connectionLimit` (reaper aktif) | `maxIdle = min(desired, limit-1)` (db.ts L54-59); runtime: pasca 500 VU thread MySQL turun ke **10** | PASS |
| Tidak ada kebocoran koneksi | tidak ada `getConnection()` di luar `withTransaction` | PASS |
| Pool pulih setelah DB kembali | §6 skenario 3: health 200 tanpa restart app | PASS |
| Perilaku saat antrean penuh | `queueLimit` belum diuji sampai penuh | NOT TESTED |
| Ukur koneksi aktif/idle/antrean | local: limit=100, aktif 0, idle ≤10, antrean 0 | PASS (lokal) |
| Data `max_connections` provider | TIDAK tersedia (tanpa akses cPanel/SSH) | **NOT VERIFIED** |

### 2.5 P7.6 — Monitoring & Resource

| Cek | Bukti | Hasil |
|---|---|---|
| Agregasi SQL = metode lama | grand total 32846 == hasil `GROUP BY`; diuji pada 1/7/30 hari | PASS |
| Filter jam & batas tanggal | bucketing WIB (`Date.now()+7j`) pada `recordMetricsSafe` | PASS |
| `GROUP BY` tidak hilang/gandakan | `GROUP BY` per (bucket,endpoint,method) + `SUM`; dicocokkan total | PASS |
| Resource metrics tidak merusak endpoint | `resources` muncul di overview; endpoint 200 | PASS |
| Nilai pool sesuai runtime | `mysqlPool: {connectionLimit, total, idle, active, queued}` terisi | PASS |
| Event-loop lag terbaca | meanLagMs 20.23 / maxLagMs 22.17 | PASS |
| Emergency mode | 6 endpoint monitoring → 503; fitur kritis tetap jalan; pulih saat OFF | PASS |
| Logging per-request berlebihan | hanya error & sampled slow query yang dicatat | PASS |

---

## 3. Perubahan Kode (P7.2 – P7.6)

- **P7.2:** `app/rohis/pageqr/page.tsx`, `app/admin/generate-qr/page.tsx`, `app/api/qr/status/route.ts`, `lib/rate-limit.ts`, `lib/cost-safety.ts` — interval 3s, guard tab hidden, in-flight guard, rate limit, hapus log debug.
- **P7.3:** `app/api/absensi/route.ts` — tambah tie-breaker `id`; `app/rohis/pageqr/page.tsx` — live feed jadi `page=1&limit=5`; **baru:** `database/migration_p7_absensi_indexes.sql` (**belum dijalankan**).
- **P7.4:** **baru:** `app/api/absensi/summary/route.ts`; `app/admin/dashboard/page.tsx` memakai endpoint ringkas.
- **P7.5:** `lib/db.ts` — `resolvePoolConfig()` + `maxIdle < connectionLimit`; **baru:** `lib/db.pool-config.test.ts` (9 test); `.env.example`, `docs/DEPLOYMENT.md`.
- **P7.6:** **baru:** `lib/request-metrics-query.ts` (+ test), `lib/resource-metrics.ts`; `app/api/admin/system-monitoring/{requests,errors,overview}/route.ts` (agregasi SQL + emergency gate + `resources`); `app/admin/system-monitoring/page.tsx` (kartu System Resources); gate emergency di `logs`/`alerts`/`cleanup`.
- **P7.7:** tidak ada perubahan kode aplikasi. Hanya pengujian + dokumen ini. Semua file sementara & akun dummy dibersihkan.

---

## 4. Pengujian yang Berhasil

**Regression (Tahap 4) — dijalankan ulang pada 2026-12-02:**

| Perintah | Exit | Hasil |
|---|---|---|
| `npm run typecheck` (`tsc --noEmit`) | **0** | PASS |
| `npm run lint` (`eslint`) | **0** | 0 error, 2 warning (pre-existing: `_` unused di `scripts/k6-*.js`) |
| `npm run test` (`vitest run`) | **0** | **16 file / 140 test PASS** |
| `npm run build` | 0 | PASS (dijalankan pada validasi P7.7 sebelumnya) |
| Playwright staging E2E (`e2e/staging-auth.spec.ts` + `staging-ops.spec.ts`) | 0 | **16/16 PASS** (~1.3 menit) |

Playwright mencakup: wrong-password 401, login+logout admin, login panitia, login siswa + **IDOR** (`/api/absensi?user_id=<lain>` → 403), health, QR generate/scan/idempotent/one-time/invalid, today, rekap, export, otorisasi, dashboard.

**Uji runtime staging:**

- **Emergency mode (P7.6):** dengan `COST_GUARD_ENABLED=1 COST_GUARD_EMERGENCY_MODE=1` → 6 endpoint monitoring mengembalikan **503** (body sesuai desain); `/api/health` tetap 200; login/absensi/QR **tidak ter-gate**. Setelah `EMERGENCY_MODE=0` → monitoring **200** (pulih).
- **Kesetaraan agregasi (P7.6):** grand total `request_metrics` (32846) == `SUM` hasil `GROUP BY` untuk `total_requests/success/error/response_time`.
- **Resource metrics (P7.5/P7.6):** event-loop `meanLagMs 20.23` / `maxLagMs 22.17`; `mysqlPool connectionLimit 100, total 1, idle 1, active 0, queued 0`.
- **Reaper idle (P7.5):** setelah 500 VU, `SHOW PROCESSLIST` → **10 thread** (turun dari burst; `maxIdle` efektif = 10) → reaper idle bekerja.

---

## 5. Pengujian yang Gagal / Perlu Diperbaiki

Tidak ada kegagalan *error* pada aplikasi. Dua catatan metodologis penting:

1. **k6 smoke pertama (versi lama, sebelum perbaikan kredensial) GAGAL:** 113/113 request **401** karena `TEST_PASSWORD` tidak cocok dengan user staging. **Sudah diperbaiki** dengan menyelaraskan akun dummy staging dan mengulang uji (hasil di §7).
2. **k6 threshold `http_req_failed` "terlampaui" (exit 99):** ini **BUKAN kegagalan aplikasi**. Script k6 menghitung **403 QR token simulasi** sebagai `http_req_failed`, padahal token simulasi memang **sengaja ditolak** (`ENABLE_SIMULATION=false` → "Mode simulasi sedang dinonaktifkan"). Metrik yang sah adalah `business_success_rate` = **100%** di semua tingkat. (Catatan: sesuai instruksi, respons 403 token simulasi **tidak** dianggap keberhasilan QR scan.)

**EXPLAIN (P7.3)** — query live-feed pada staging:

```
type=ref  key=idx_tanggal  rows=1  Extra: Using where; Using filesort
```

Artinya dengan indeks **saat ini** masih terjadi **filesort** pada ORDER BY. Dataset staging hanya **2 baris** sehingga `rows=1` **tidak representatif** untuk membuktikan manfaat index komposit. Index `idx_absensi_panitia_tanggal (panitia_id, tanggal)` **belum diterapkan** (memang belum boleh sebelum EXPLAIN di dataset realistis membuktikan manfaatnya). Perlu diuji ulang pada dataset besar (mis. 2000+ baris) di staging.

---

## 6. Pengujian yang Belum Dapat Dilakukan (BLOCKED / NOT VERIFIED)

- **Kapasitas pada hosting nyata (1 core/1 GB)** — BLOCKED (tanpa akses server produksi).
- **Data provider MySQL** (`max_connections`, `max_user_connections`, batas akun, jumlah instance, DB dipakai aplikasi lain) — **NOT VERIFIED**.
- **Tahap 2 lengkap:** pool mencapai kapasitas penuh, antrean koneksi penuh, kegagalan query terisolasi, rollback runtime via API — **NOT TESTED** (lihat §6).
- **Ladder 500 VU pada lingkungan representatif** — BLOCKED. Yang dijalankan adalah 500 VU **di mesin dev lokal** (lihat §7), yang **tidak sah** sebagai bukti kapasitas.

---

## 7. Benchmark Sebelum vs Sesudah (P7.7, k6 bertahap)

### 7.1 Ladder VU (staging LOKAL `next dev`, mesin 32-core — **BUKAN bukti kapasitas**)

Skenario k6: login → batch (session/config/time/absensi/today) → QR scan. 50 akun dummy, password diselaraskan.

| VU | RPS (req/s) | avg | median | p90 | p95 | business_success_rate | error riil (auth/csrf/5xx) |
|---|---|---|---|---|---|---|---|
| 10 | 15.2 | 20.7 ms | 20.3 ms | 29.6 ms | 32.4 ms | **100%** | 0 |
| 25 | 37.4 | 23.9 ms | 22.0 ms | 35.5 ms | 42.0 ms | **100%** | 0 |
| 50 | 74.6 | 35.3 ms | 27.6 ms | 59.0 ms | 76.4 ms | **100%** | 0 |
| 100 | 138.5 | 123.9 ms | 82.9 ms | 257.0 ms | 358.5 ms | **100%** | 0 |
| 250 | 175.5 | 1 530 ms | 1 640 ms | 2 010 ms | 2 070 ms | **100%** | 0 |
| 500 | 172.1 | 4 710 ms | 5 120 ms | 5 600 ms | 5 720 ms | **100%** | 0 |

**Interpretasi:**
- **Tidak ada satu pun error autentikasi / CSRF / 5xx** di seluruh ladder, dan **tidak ada data duplikat/hilang** (konsistensi terjaga).
- **Throughput saturasi ≈ 175 req/s** (250 & 500 VU menghasilkan RPS hampir sama sementara latency meledak ×~30) → **bottleneck CPU Node, bukan MySQL** (thread MySQL aktif hanya 2–12).
- Angka ini dari **`next dev`** (Turbopack, jauh lebih berat dari `next start`). Pada produksi (`next start`) hasil akan berbeda, dan pada **1 core** akan jauh lebih rendah. **Karena itu tidak dapat dipakai mengklaim kapasitas 500 pengguna.**

### 7.2 Resource (sampling lokal, mesin 32 core — **BUKAN bukti**)

| Titik | Node CPU | Node WS | MySQL CPU | MySQL threads |
|---|---|---|---|---|
| 250 VU (peak) | ~6.5% × 32 ≈ **2.1 core** | ~1.2 GB | ~0.3% × 32 | run 2 / total 12 |
| Pasca 500 VU | — | — | — | **total 10** (idle reaper) |

> Node dev memakai ~1.2–1.9 GB RSS. Ini **memori mesin dev**, bukan RAM proses produksi; tidak dapat disimpulkan untuk hosting 1 GB.

### 7.3 Failure & Recovery (staging lokal) — Tahap 2 (parsial)

| # | Skenario | Kondisi awal | Tindakan | HTTP | DB | App hidup? | Pulih tanpa restart? |
|---|---|---|---|---|---|---|---|
| 1 | DB normal | MySQL up | GET health / login | **200** | up | Ya | — |
| 2 | DB tidak terjangkau | MySQL dimatikan (`mysqladmin shutdown`) | GET /api/health; POST /api/auth/login | health **503**, login **500** | down | **Ya** | — |
| 3 | DB kembali | start `mysqld` | GET /api/health; POST login | health **200**, login **200** | up | Ya | **Ya (tanpa restart app)** |
| 8 | Beberapa transaksi bersamaan | DB up | k6 500 VU (ribuan request paralel) | 100% business success | up | Ya | Ya |
| 10 | Monitoring emergency | `EMERGENCY_MODE=1` | GET 6 endpoint monitoring | **503** | up | Ya | Ya saat OFF |

**Skenario yang belum diuji (NOT TESTED):** pool mencapai `connectionLimit` penuh, `queueLimit` penuh (antrean), kegagalan query terisolasi (syntax/lock), rollback dipaksa via API, QR dipakai bersamaan antar-user secara paralel (idempotensi sudah diuji **sekuensial** via Playwright + concurrency P6.1).

---

## 8. Kondisi Database

- **Staging diperiksa:** MySQL **8.0.30** (Laragon), DB `absen_rohis_staging`.
- **Tabel `absensi` — indeks terpasang:** `PRIMARY(id)`, `uq_user_tanggal(user_id,tanggal)`, `idx_user_id(user_id)`, `idx_tanggal(tanggal)`, `idx_tanggal_status(tanggal,status)`, `idx_panitia_id(panitia_id)`, `idx_panitia_created(panitia_id,created_at)`, `fk_absensi_admin(admin_id)`.
- **Index baru P7.3 `idx_absensi_panitia_tanggal (panitia_id, tanggal)`:** **BELUM diterapkan** (sesuai desain — tunggu bukti EXPLAIN pada dataset realistis).
- **`request_metrics`:** 71 baris (staging); agregasi konsisten (§4).
- **Integritas:** uji QR one-time & idempotensi (Playwright) PASS; `uq_user_tanggal` mencegah duplikasi absensi per user/tanggal.
- **Tidak ada DDL/DML destruktif pada data asli.** Akun dummy load-test (nis 99201–99250) **dibuat lalu dihapus**; DB kembali ke 4 user asli.

---

## 9. Penggunaan CPU & RAM

- **Staging lokal (dev):** Node CPU ~2.1 core pada 250 VU (mesin 32-core); Node RSS ~1.2–1.9 GB (mode dev).
- **Produksi:** **NOT VERIFIED.** Tidak ada akses untuk mengukur CPU/RAM pada shared hosting. Mode `next dev` tidak boleh dijadikan dasar.

---

## 10. Batas Koneksi MySQL

- **Lokal (staging):** `max_connections = 151`, `max_user_connections = 0`. **Ini MySQL lokal — bukan milik provider.**
- **Provider produksi:** **NOT VERIFIED.** Nilai `MYSQL_CONNECTION_LIMIT` produksi **belum dikalibrasi** dan **tidak boleh diturunkan sembarangan** sebelum `max_connections`/`max_user_connections` akun diketahui.
- Aplikasi: `connectionLimit` default **50** (env-driven, tidak diubah), `maxIdle` default **10** (< limit, reaper aktif), `queueLimit` 5000, `connectTimeout` 10000.

**Daftar pertanyaan WAJIB ke teknisi hosting:**
1. Berapa `max_connections` MySQL untuk akun/database aplikasi ini?
2. Berapa `max_user_connections` (batas koneksi simultan per user DB)?
3. Apakah ada connection pooler/proxy (mis. ProxySQL) di depan MySQL?
4. Berapa jumlah proses aplikasi (`next start`) yang berjalan — 1 atau lebih?
5. Apakah database ini dipakai aplikasi lain?
6. Berapa RAM/thread MySQL yang dialokasikan per koneksi?
7. Apakah ada batas I/O / CPU throttling (LVE/CloudLinux) yang berlaku?

---

## 11. Risiko yang Tersisa

1. **Kapasitas 500 pengguna belum terbukti** — bottleneck CPU Node; pada 1 core risiko jauh lebih tinggi.
2. **`MYSQL_CONNECTION_LIMIT=50`** berpotensi > batas akun provider → **NOT VERIFIED**.
3. **`queueLimit=5000`** belum dikalibrasi terhadap RAM 1 GB pada burst nyata.
4. **Index live-feed belum ada** → berisiko filesort seiring riwayat panitia bertambah (belum terbukti merugikan pada dataset realistis).
5. **COUNT query pada live-feed** yang tak dipakai FE = beban minor yang bisa dihilangkan (belum diubah, sesuai "jangan optimasi tambahan").
6. **"tidak hadir" dihitung di klien** dari `/api/users` → payload tambahan; konsisten dengan desain lama.
7. **Polling panitia** (3s QR status + 5s live feed) tetap beban berulang saat kegiatan.

---

## 12. Rekomendasi Konfigurasi Hosting

- Set `MYSQL_CONNECTION_LIMIT` **≤** batas aman akun provider (mis. `max_connections` minus cadangan), **setelah** data provider didapat. **Jangan turunkan tanpa data.**
- Pastikan `MYSQL_MAX_IDLE < MYSQL_CONNECTION_LIMIT` (default 10 sudah aman).
- Jalankan **`next build` + `next start`** (bukan `next dev`) di produksi; aktifkan Node production mode.
- `SESSION_SECRET` ≥ 32 karakter di produksi (wajib).
- `NODE_ENV=production` agar `createPool` fail-fast pada env kredensial yang hilang.
- Pantau `/api/health` + `/admin/system-monitoring` (resource: RSS, event-loop lag, status pool).
- Siapkan `COST_GUARD_EMERGENCY_MODE=1` sebagai tuas darurat untuk mematikan endpoint monitoring non-kritis saat beban puncak.
- Pertimbangkan menurunkan beban polling panitia (mis. jeda lebih longgar saat kegiatan padat) bila monitoring menunjukkan saturasi.

---

## 13. Checklist Deployment

- [ ] `.env` produksi: `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE`, `SESSION_SECRET` (≥32), `NEXT_PUBLIC_APP_URL`.
- [ ] `MYSQL_CONNECTION_LIMIT` disetel sesuai batas provider (setelah §10 dijawab).
- [ ] `MYSQL_MAX_IDLE < MYSQL_CONNECTION_LIMIT`.
- [ ] `npm run build` sukses di lingkungan produksi.
- [ ] Nonaktifkan mode simulation kecuali untuk uji; pastikan QR riil dikonfigurasi.
- [ ] `/api/health` mengembalikan `{status:"ok", database:"up"}`.
- [ ] Uji smoke pasca-deploy: login, buka dashboard, halaman siswa, generate QR, scan QR riil, live feed panitia.
- [ ] Verifikasi rate limit tidak memblokir operasi normal.
- [ ] Backup DB sebelum go-live (`scripts/backup-mysql.ps1`).
- [ ] (Opsional) Jalankan `database/migration_p7_absensi_indexes.sql` **hanya setelah** EXPLAIN di dataset realistis membuktikan manfaat.

---

## 14. Keputusan Akhir — Kelayakan Sistem

| # | Area | Kategori | Dasar |
|---|---|---|---|
| 1 | Kesiapan kode | **VERIFIED** | typecheck 0 · lint 0 error · vitest 140 PASS · build PASS · e2e 16/16 PASS |
| 2 | Keamanan | **PARTIALLY VERIFIED** | CSRF, rate limit, otorisasi/IDOR, session PASS (test); konfigurasi keamanan hosting belum diverifikasi |
| 3 | Konsistensi database | **VERIFIED** | transaksi COMMIT/ROLLBACK, `uq_user_tanggal`, idempotensi QR, agregasi konsisten 100% |
| 4 | Stabilitas aplikasi | **PARTIALLY VERIFIED** | tahan DB down/up tanpa crash & pulih tanpa restart; diuji hanya di staging lokal |
| 5 | Efisiensi CPU & RAM | **NOT VERIFIED** | hanya angka mesin dev; `next dev` tidak representatif |
| 6 | Kesiapan deployment | **PARTIALLY VERIFIED** | build/docs/checklist siap; menunggu data & konfigurasi provider |
| 7 | **Kapasitas 500 siswa + 10 panitia** | **NOT VERIFIED** | lingkungan uji tidak representatif; throughput saturasi ~175 req/s (dev); wajib uji ulang di hosting nyata |

### Kesimpulan

Sistem **layak untuk kegiatan sekolah pada skala kecil–menengah** dengan syarat: dijalankan sebagai **`next build` + `next start`**, `MYSQL_CONNECTION_LIMIT` diselaraskan dengan batas provider, dan **monitoring pasca-deploy aktif**.

Namun **klaim kapasitas "500 siswa bersamaan + 10 panitia" TIDAK dapat diverifikasi** dari pengujian ini. Sesuai instruksi, status yang benar adalah **PARTIALLY VERIFIED** (kode, keamanan dasar, dan konsistensi data) dengan **kapasitas produksi NOT VERIFIED**.

**Rekomendasi go-live:** lakukan **uji beban bertahap di staging dengan spesifikasi mendekati hosting** (atau di produksi pada jam sepi dengan beban sintetis terbatas) sebelum kegiatan besar, lalu naikkan target secara bertahap (mis. mulai 100–150 pengguna) sambil memantau `/admin/system-monitoring`.

---

**Status akhir P7.7: PARTIALLY VERIFIED** — validasi menolak mengklaim kapasitas yang belum terbukti.

*Catatan: seluruh angka runtime berasal dari staging lokal (bukan hosting). Semua data sementara/skrip uji/akun dummy telah dibersihkan; tidak ada perubahan kode aplikasi pada P7.7.*
