# P7.1 — Production Hosting Resource Audit

Proyek: Absen Rohis (Next.js 16 App Router + MySQL)
Tanggal: 2026-12-02 WIB
Status: **PARTIALLY VERIFIED**

> Metode: audit **read-only** pada source code (baca file, tanpa eksekusi berat,
> tanpa perubahan kode/DB/konfigurasi). Tahap runtime produksi tidak dapat
> dieksekusi karena tidak tersedia akses deployment agent, SSH, cPanel, maupun URL
> produksi (lihat bagian 2 dan 9). Seluruh temuan runtime yang tidak teramati
> ditandai eksplisit sebagai **tidak dapat diperoleh**, bukan disimpulkan.
>
> Peringatan: laporan ini **tidak** mengklaim aplikasi mampu melayani 2.500 siswa
> bersamaan. Benchmark staging P6.1 bersifat one-shot dan tidak relevan untuk
> kapasitas konkuren hosting 1 core / 1 GB.

---

## 1. Kondisi hosting

| Item       | Nilai                       | Sumber                          |
| ---------- | --------------------------- | ------------------------------- |
| CPU        | 1 core                      | Diberikan user (Tahap A)        |
| RAM        | 1 GB                        | Diberikan user                  |
| Storage    | SSD 5 GB                    | Diberikan user                  |
| Jenis      | Shared hosting              | Diberikan user                  |
| Aplikasi   | Next.js 16 App Router       | `package.json` (`next ^16.2.4`) |
| Database   | MySQL (mysql2/promise)      | `lib/db.ts`                     |
| Deployment | Berjalan di domain produksi | Diberikan user                  |

**Temuan INFORMATIONAL — mismatch dokumentasi vs jenis hosting.**
`docs/DEPLOYMENT.md` mendeskripsikan target deploy sebagai **Windows + MySQL lokal
(Laragon) + `next start` pada port sendiri**, bukan shared hosting. Shared hosting
umumnya tidak mengizinkan proses Node.js persisten + MySQL lokal. Ini perlu
diklarifikasi ke penyedia: apakah paket sebenarnya adalah VPS/container, atau
hosting khusus Node.js. Dampaknya besar terhadap seluruh analisis resource.

---

## 2. Kondisi runtime yang berhasil diamati

**Tidak ada data runtime produksi yang berhasil diperoleh.**

- Tidak tersedia akses SSH/cPanel/deployment agent dari lingkungan ini.
- Tidak ada URL produksi yang terdokumentasi di repo (hanya `localhost`/`127.0.0.1`
  pada dokumentasi staging; tidak ada domain produksi pada `*.md`).
- Sesuai aturan keselamatan #10, tidak diasumsikan ada akses server.

Karena itu **tidak dapat** dilaporkan: status proses Node.js, versi Node.js aktif,
uptime, heap/RSS, jumlah restart, error log, DB connection error, HTTP 5xx, dan
response time produksi. Bagian 9 memuat daftar data yang harus diminta ke teknisi;
bagian 10 memuat pertanyannya.

Status proses lokal (staging 3001) juga tidak dijadikan bukti produksi.

---

## 3. Temuan source code

### 3.1 Arsitektur akses data (INFORMATIONAL)

- Semua query melewati adapter berbentuk Supabase di `lib/supabaseServer.ts` yang
  menerjemahkan query-builder ke SQL mentah + `mysql2` pool (`lib/db.ts`).
- Pool: `connectionLimit` **default 50** (`MYSQL_CONNECTION_LIMIT`), `maxIdle`
  min(limit,50), `idleTimeout` 60s, `queueLimit` 5000, `enableKeepAlive` +
  `keepAliveInitialDelay` 10s, `connectTimeout` 10s (`lib/db.ts:42-69`).
- `query()` memakai `pool.execute` (auto-release). `withTransaction()` memakai
  `getConnection()` + `release()` di `finally` (`lib/db.ts:115-134`) — **tidak ada
  kebocoran koneksi yang terdeteksi** pada pola ini.
- Hardening produksi: `lib/db.ts` melempar error bila `MYSQL_DATABASE`/`MYSQL_USER`
  kosong di `NODE_ENV=production`; `lib/auth-server.ts` melempar error bila
  `SESSION_SECRET` < 32 karakter. Ini baik (gagal aman saat misconfig).

### 3.2 Polling frontend (temuan utama)

| Lokasi                                        |    Interval | Endpoint                          | Beban per panggilan                                                       |
| --------------------------------------------- | ----------: | --------------------------------- | ------------------------------------------------------------------------- |
| `app/rohis/pageqr/page.tsx:364-397`           | **1 detik** | `GET /api/qr/status?id=`          | 1 query `qr_token` + s/d 2 query `COUNT` `absensi`                        |
| `app/admin/generate-qr/page.tsx:89-143`       | **1 detik** | `GET /api/qr/status?id=`          | idem                                                                      |
| `app/rohis/pageqr/page.tsx:348-351`           |     5 detik | `GET /api/absensi?panitia_id=`    | list tanpa paginasi + `LEFT JOIN users`                                   |
| `app/admin/activity-monitor/page.tsx:41,463`  |     3 detik | `GET /api/admin/activity-monitor` | query `audit_logs` + `COUNT(exact)` + query `admin`                       |
| `app/admin/monitoring/page.tsx:222-225`       |    30 detik | data absensi                      | list + join                                                               |
| `app/admin/system-monitoring/page.tsx:76,160` |    45 detik | overview/requests/errors          | fetch seluruh baris `request_metrics` rentang lalu agregasi **in-memory** |
| `app/user/home`, `app/rohis/home`             |    60 detik | `GET /api/config`                 | config cache 15s (aman)                                                   |
| `app/user/home`, `app/user/scan`              |     5 menit | sinkron waktu                     | ringan                                                                    |

**Risiko agregat**: bila N perangkat panitia/admin membuka halaman QR, beban
`/api/qr/status` ≈ N request/detik. Tiap request menjalankan hingga 3 query DB,
dan endpoint ini **tidak memiliki rate limit maupun deduplikasi server** (lihat
`app/api/qr/status/route.ts` — tidak memanggil `checkRateLimitPreset`/memory
limiter). Ini beban berulang dominan bagi CPU 1 core.

### 3.3 Logging verbose pada jalur panas (MEDIUM)

`/api/qr/status` melakukan `console.log` di hampir setiap pemanggilan
(`app/api/qr/status/route.ts:78-108`) dan `app/admin/generate-qr/page.tsx`
melakukan `console.log` setiap polling 1 detik (`:93-133`). Pada shared hosting,
stdout sinkron ke file log yang berjalan pada frekuensi 1 Hz dapat menambah
beban I/O dan mengisi disk 5 GB lebih cepat.

### 3.4 Dashboard memuat daftar besar tanpa filter (HIGH)

`app/admin/dashboard/page.tsx:405-409` memanggil 5 endpoint sekaligus:
`/api/absensi`, `/api/users`, `/api/classes`, `/api/admin`, `/api/panitia`.
`/api/absensi` (tanpa filter) dan `/api/users` mengembalikan daftar **tanpa
paginasi** (`app/api/absensi/route.ts:117` limit 5000 lalu dipotong 2000 lewat
`capResponseItems`; `app/api/users/route.ts:80` limit 2000), dengan
`/api/absensi` melakukan `LEFT JOIN users`. Payload JSON besar + serialisasi +
memori server (1 GB) bisa membebani saat data absensi menumpuk.

### 3.5 Dependency & aset (INFORMATIONAL/LOW)

- Dependency berat ikut ter-bundle: `exceljs`, `xlsx`, `xlsx-js-style`, `jszip`,
  `sharp`, `qrcode` (`package.json`). Menaikkan baseline memori proses Node.
- `next.config.mjs` tidak menetapkan `output: "standalone"`. Untuk shared hosting
  berbasis Node, `standalone` dapat menurunkan footprint, tapi ini keputusan
  deployment (butuh vendor).
- Aset statis minim: hanya 2 logo di `public/images/` + favicon. Aman.
- CSP mengizinkan `script-src 'unsafe-inline' 'unsafe-eval'` (`next.config.mjs:41`).
  Ini catatan keamanan, bukan resource. LOW.

---

## 4. Temuan MySQL

| Aspek                  | Temuan                                                                                                                                                                                 | Kategori                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Pool                   | `mysql2` pool dipakai; limit default 50 (cap 500), `queueLimit` 5000                                                                                                                   | INFORMATIONAL             |
| Pelepasan koneksi      | `query()` auto-release; `withTransaction()` release di finally                                                                                                                         | INFORMATIONAL (baik)      |
| Parameter binding      | Ya — seluruh query memakai placeholder `?` (`lib/db.ts`, `lib/supabaseServer.ts`)                                                                                                      | INFORMATIONAL (baik)      |
| Transaksi satu koneksi | Ya — `withTransaction` memakai satu `PoolConnection`                                                                                                                                   | INFORMATIONAL (baik)      |
| Query dashboard        | `/api/absensi`, `/api/users`, `/api/admin`, `/api/panitia` mengembalikan list besar (s/d 2000-5000 baris)                                                                              | HIGH                      |
| Agregasi monitoring    | `request_metrics` di-`SELECT` penuh untuk rentang lalu diagregasi di memori Node (bukan `GROUP BY` SQL), termasuk rentang 30d (`requests/route.ts:89-148`, `overview/route.ts:74-205`) | MEDIUM                    |
| Index                  | Migration 011 menambah `idx_nis`, `idx_tanggal_status`, `idx_panitia_created`, `idx_qr_expired_at`. **Status aktual di produksi belum diverifikasi** (tidak boleh DDL)                 | MEDIUM (perlu verifikasi) |
| N+1                    | Tidak ditemukan bentuk N+1 klasik; pengambilan nama admin memakai satu query `IN (...)`                                                                                                | INFORMATIONAL             |
| Rate limit DB          | `rate_limit_buckets` memakai `INSERT ... ON DUPLICATE KEY UPDATE` (write + row-lock) untuk scope login/sensitive/system-monitoring                                                     | LOW/MEDIUM                |

Potensi index yang **belum terlihat** dibuat dan patut diverifikasi di produksi
(tidak dijalankan di sini karena larangan DDL):
`absensi(user_id, tanggal)` untuk `/api/absensi/today`,
`audit_logs(created_at)` & `audit_logs(id)` untuk activity/logs,
serta unique key `request_metrics(endpoint, method, bucket_date, bucket_hour)`
(kritis untuk `ON DUPLICATE KEY UPDATE` di `lib/request-metrics.ts:112-122`).

---

## 5. Temuan API

Endpoint teridentifikasi dan karakteristiknya:

| Endpoint                             | Auth          | Rate limit              | Cache                    | Beban                                        |
| ------------------------------------ | ------------- | ----------------------- | ------------------------ | -------------------------------------------- |
| `POST /api/auth/login`               | publik        | DB (login, fail-closed) | no-store                 | hash scrypt; aman                            |
| `GET /api/auth/session`              | cookie        | memory                  | —                        | ringan                                       |
| `GET /api/config`                    | publik        | —                       | cache 15s server         | ringan                                       |
| `POST /api/qr/generate`              | admin/panitia | DB (sensitive)          | —                        | 1 insert; ringan                             |
| `POST /api/qr/scan`                  | siswa         | memory (qr-scan)        | —                        | transaksi klaim atomik; benar                |
| `GET /api/qr/status`                 | admin/panitia | **tidak ada**           | no-store (force-dynamic) | **1-3 query/panggilan, di-poll 1s**          |
| `GET /api/absensi/today`             | user          | memory                  | —                        | 1 query; ringan                              |
| `GET /api/absensi`                   | user          | memory                  | —                        | list besar + JOIN (s/d 2000)                 |
| `GET /api/absensi/export`            | admin         | —                       | —                        | ExcelJS in-memory (guard 5000 baris/90 hari) |
| `GET /api/users`                     | admin/panitia | **DB (auth)**           | —                        | list s/d 2000 + hitung count                 |
| `GET /api/admin/activity-monitor`    | superadmin    | —                       | —                        | audit_logs + count + admin map (poll 3s)     |
| `GET /api/admin/system-monitoring/*` | superadmin    | DB (system-monitoring)  | —                        | fetch metrik besar + agregasi in-memory      |
| `GET /api/health`                    | publik        | —                       | no-store                 | `SELECT 1`; ringan                           |

Catatan kategori:

- **Rate limit tidak konsisten**: `/api/absensi` memakai limiter **in-memory**
  (`absensi/route.ts:35`), sedangkan `/api/users` memakai limiter **DB**
  (`users/route.ts:24`). Yang berbasis DB menambah 2 query per request.
- **`/api/qr/status` tanpa proteksi** + polling 1s = temuan HIGH (bagian 3.2).
- `/api/absensi/export` membangun seluruh workbook ExcelJS di memori
  (`lib/exportAbsensi.ts:914-951`); dibatasi `COST_GUARD_EXPORT_MAX_ROWS=5000`
  dan rentang 90 hari, tetapi 1 GB RAM tetap perlu diwaspadai untuk export besar.
- Metrics write: ~20% request API yang dibungkus `withRequestMetrics` melakukan
  `INSERT ... ON DUPLICATE KEY UPDATE` ke `request_metrics`
  (`lib/request-metrics.ts:59-67,111-122`). Pada 1 core, write tambahan ini
  menambah kontensi; bisa dimatikan via `DISABLE_REQUEST_METRICS=1` atau mode
  emergency.

---

## 6. Risiko RAM (1 GB)

| #   | Risiko                                                                                                                                                                                                     | Kategori      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| R1  | Payload besar `/api/absensi` & `/api/users` (s/d 2000 baris + JOIN) diserialisasi ke JSON di memori, dan dashboard memanggil keduanya saat load                                                            | HIGH          |
| R2  | Pool `connectionLimit` 50 + `queueLimit` 5000: bila host membatasi koneksi MySQL lebih rendah, request menumpuk di queue memori proses                                                                     | MEDIUM        |
| R3  | Export ExcelJS membangun workbook penuh di memori (semua siswa/kelas)                                                                                                                                      | MEDIUM        |
| R4  | Dependency berat (exceljs, xlsx, sharp, qrcode) menaikkan baseline RSS `next start`                                                                                                                        | LOW           |
| R5  | Struktur in-memory (dedupCache, bucket memory rate limit, cost-guard stats) — **tidak** terindikasi bocor: dedup dihapus via `setTimeout` 1s, bucket disapu saat >5000 entri (`lib/rate-limit.ts:227-236`) | INFORMATIONAL |

Tidak ada klaim memory leak pasti; hanya potensi risiko dari besaran data.

---

## 7. Risiko CPU (1 core)

| #   | Risiko                                                                                                | Kategori |
| --- | ----------------------------------------------------------------------------------------------------- | -------- |
| C1  | Polling 1 detik `/api/qr/status` dari tiap panitia/admin → N req/detik × (1-3 query). Inti beban CPU  | HIGH     |
| C2  | Polling 5 detik `/api/absensi?panitia_id=` (tanpa filter tanggal) → JOIN + sort + JSON besar berulang | HIGH     |
| C3  | Agregasi `request_metrics` di memori untuk rentang 30d (banyak baris) saat halaman monitoring dibuka  | MEDIUM   |
| C4  | Logging `console.log` 1 Hz pada jalur QR (I/O + string)                                               | MEDIUM   |
| C5  | Metrics write ~20% request ke `request_metrics`                                                       | MEDIUM   |
| C6  | `ORDER BY nama` pada list user tanpa index → filesort (trivial bila user sedikit)                     | LOW      |

---

## 8. Risiko koneksi database

| #   | Risiko                                                                                                                                                                | Kategori                     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| D1  | `MYSQL_CONNECTION_LIMIT` default 50 vs `max_connections` shared hosting (sering 10-25). Jumlah koneksi per akun bisa terlampaui → error konek. **Wajib diselaraskan** | HIGH (perlu verifikasi host) |
| D2  | `queueLimit` 5000 → saat kolam penuh, request menunggu di memori; bila host lambat, latency melonjak                                                                  | MEDIUM                       |
| D3  | Rate limit DB (`rate_limit_buckets`) memakai write + row-lock; aman pada frekuensi rendah (login/qr-generate)                                                         | LOW                          |
| D4  | Tidak ada indikasi kebocoran koneksi (release selalu di `finally`)                                                                                                    | INFORMATIONAL (baik)         |
| D5  | `ON DUPLICATE KEY UPDATE` pada `request_metrics` bergantung pada unique key yang benar-benar ada di produksi                                                          | MEDIUM (perlu verifikasi)    |

---

## 9. Data yang belum bisa diperoleh

1. Versi Node.js & Next.js yang benar-benar berjalan di produksi.
2. Status proses, uptime, jumlah restart (process manager).
3. Penggunaan heap/RSS aktual, batas RAM efektif proses Node.
4. CPU limit & pemakaian CPU aktual per akun.
5. Batas `max_connections` MySQL dan jumlah koneksi terpakai.
6. Access log & error log (5xx, DB timeout).
7. Response time endpoint penting di produksi.
8. Konfigurasi env produksi untuk `MYSQL_CONNECTION_LIMIT` dan `DISABLE_REQUEST_METRICS`.
9. Status index aktual di skema produksi (`SHOW INDEX`).
10. Mekanisme & jadwal backup serta kemampuan restore mandiri.
11. Adanya rate limit/proteksi dari provider (WAF/limit request per detik).
12. Apakah paket benar-benar menjalankan Node.js persisten + MySQL (lihat bagian 1).

---

## 10. Daftar pertanyaan untuk teknisi hosting

1. Berapa batas RAM efektif aplikasi Node.js?
2. Apakah RAM 1 GB merupakan batas akun atau batas keseluruhan server?
3. Berapa CPU limit dan CPU usage yang tersedia?
4. Berapa batas concurrent process?
5. Berapa batas koneksi MySQL (nilai `max_connections`)?
6. Apakah terdapat batas I/O dan entry processes?
7. Apakah aplikasi Node.js menggunakan process manager (pm2/nssm/systemd)?
8. Bagaimana mekanisme restart otomatis jika proses crash?
9. Apakah tersedia access log dan error log?
10. Apakah backup harian dapat dipulihkan secara mandiri?
11. Apakah ada batas request per detik atau proteksi rate limit dari provider?
12. Apakah tersedia monitoring penggunaan RAM dan CPU per aplikasi?
13. (Tambahan) Apakah paket berupa shared hosting murni atau VPS/container, dan
    apakah proses Node.js + MySQL lokal diizinkan berjalan persisten?

---

## 11. Rekomendasi optimisasi berdasarkan prioritas

> Rekomendasi ini untuk **P7.2** dan seterusnya. **Tidak ada perubahan yang
> diterapkan pada P7.1.**

**Prioritas P0 (dampak terbesar ke CPU/DB):**

1. Kurangi frekuensi polling `/api/qr/status`: naikkan interval (mis. 3-5s) atau
   ganti ke mekanisme push/SSE; tambahkan **batas tunggal** (min-interval) di server
   dan rate limit ringan pada endpoint status.
2. Filter `/api/absensi` yang dipoll panitia agar hanya mengambil **hari ini**
   (mis. `tanggal=today`) dan selalu pakai paginasi; kurangi payload 5 detik.
3. Tambahkan `limit`/paginasi pada pemanggilan dashboard untuk `/api/absensi` dan
   `/api/users` (mis. cukup ringkasan agregat, bukan daftar penuh).

**Prioritas P1:** 4. Selaraskan `MYSQL_CONNECTION_LIMIT` dengan `max_connections` host (mis. 5-15)
dan turunkan `queueLimit` agar tidak menumpuk di memori. 5. Pindahkan agregasi `request_metrics` ke `GROUP BY` SQL (bukan in-memory),
batasi rentang default, dan pertahankan unique key yang benar. 6. Kurangi verbositas `console.log` pada jalur QR (ganti ke log bergaya sampling
atau level debug yang bisa dimatikan).

**Prioritas P2:** 7. Verifikasi index produksi (bagian 4) tanpa mengubah data: `SHOW INDEX` dan
`EXPLAIN` query panas. 8. Pastikan `DISABLE_REQUEST_METRICS` dapat diaktifkan saat beban tinggi; siapkan
mode emergency. 9. Pertimbangkan `output: "standalone"` dan peninjauan dependency berat bila
vendor mengizinkan.

**Perlu verifikasi teknis (bukan optimisasi kode):** 10. Konfirmasi arsitektur hosting (shared vs VPS) dan batas sumber daya riil
sebelum menyimpulkan kapasitas.

---

## Ringkasan kategori temuan

- **CRITICAL:** tidak ada temuan statis yang terbukti (tidak ada data loss/crash).
- **HIGH:** polling 1s `/api/qr/status` tanpa proteksi (C1/3.2); polling 5s
  `/api/absensi` unbounded (C2/3.2); dashboard memuat list besar (R1/3.4);
  `MYSQL_CONNECTION_LIMIT` 50 vs batas host (D1).
- **MEDIUM:** agregasi monitoring in-memory; metrics write 20%; logging 1Hz;
  export ExcelJS; index produksi belum terverifikasi; rate limit `/api/users`
  berbasis DB.
- **LOW:** dependency berat; `standalone` belum diset; CSP unsafe-eval; filesort
  `ORDER BY nama`; `queueLimit` besar.
- **INFORMATIONAL:** pool & transaksi benar (release di finally); parameter
  binding menyeluruh; session cookie HMAC (tanpa query auth per request); config
  cache 15s single-flight; aset statis minimal; mismatch dokumentasi deploy.

## Kriteria status

**PARTIALLY VERIFIED** — audit source code selesai dengan bukti (rujukan file),
tetapi **sebagian informasi hosting tidak tersedia**: tidak ada akses runtime
produksi (CPU/RAM/log/5xx/response time) maupun konfirmasi batas sumber daya dan
skema index produksi. Runtime tidak diklaim, dan benchmark staging P6.1 tidak
dipakai untuk menyimpulkan kapasitas 2.500 siswa.
