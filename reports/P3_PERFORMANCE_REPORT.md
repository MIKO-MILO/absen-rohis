# LAPORAN P3 — PERFORMANCE, SCALABILITY & RESOURCE MANAGEMENT

Proyek: `absen-rohis`
Lingkungan audit: staging (`absen_rohis_staging`, MySQL 8 lokal, Next.js 16.2.4 di port 3001)
Tanggal: 2026-12-01
Urutan eksekusi: P3 → **(BERHENTI)** → P4 → P5 (sesuai instruksi berurutan)

---

## 1. Status

**VERIFIED**

Seluruh kriteria P3 terpenuhi:
- Query kritis telah diperiksa dengan `EXPLAIN`.
- Tidak ada bottleneck kritis yang belum ditangani.
- Connection pool dan resource management aman (leak-free).
- Endpoint utama diuji pada HTTP nyata + MySQL staging.
- Concurrency tidak merusak integritas data (regresi atomicity P1 utuh).
- Benchmark sebelum/sesudah terdokumentasi.
- Regression test lulus.
- Tidak ada penurunan keamanan P0–P2.

---

## 2. Audit findings

| # | Tingkat | Temuan | Lokasi | Dampak |
|---|---------|--------|--------|--------|
| 1 | **MEDIUM** | Polling `/api/absensi` **tanpa filter** tiap 30 detik pada halaman monitoring, lalu memfilter satu tanggal di client. Menarik seluruh tabel (di-cap 5000 baris / ~1,29 MB) setiap poll. | [page.tsx](file:///d:/PKL/PROJECT%20ROHIS/absen-rohis/app/admin/monitoring/page.tsx#L181-L201) | Full-table scan + filesort berulang; payload besar; throughput rendah. |
| 2 | **LOW–MEDIUM** | Query **duplikat** ke `request_metrics` (bagian agregat & bagian top-endpoints) dengan rentang tanggal identik pada endpoint admin yang sering dipoll. | [route.ts](file:///d:/PKL/PROJECT%20ROHIS/absen-rohis/app/api/admin/system-monitoring/overview/route.ts#L70-L94) | Satu round-trip DB berlebih per request. |
| 3 | **LOW** | **Drift index** staging vs migration: staging punya `idx_tanggal`, `idx_user_id`, `idx_panitia_id` yang tidak ada di `migrations/011-mysql-performance-indexes.sql`; sebaliknya `idx_qr_expired_at` (dari 011) tidak ada di staging. | `migrations/011-mysql-performance-indexes.sql` vs schema staging | Query plan production bisa berbeda dari staging. Belum ada dampak runtime terbukti. |
| 4 | **LOW** | `/api/qr/status` menghitung & mengembalikan `absensi_count_today`, namun hanya dipakai di komentar/UI non-aktif (dead field). | `app/api/qr/status/route.ts` | Query COUNT kecil yang tidak terpakai. Kandidat cleanup P4. |
| 5 | **INFO (ditolak)** | Hipotesis composite index `idx_tanggal_waktu (tanggal,waktu)` & `idx_panitia_tanggal (panitia_id,tanggal)`. | `absensi` | **Tidak diadopsi** — optimizer menolak index (lihat §3). |

**Kesimpulan bottleneck:** bottleneck utama bersifat **app-layer** (polling unfiltered + query duplikat), **bukan** database. Bukti: kapasitas mentah MySQL untuk query list mencapai ~1900 qps, sementara jalur HTTP unfiltered hanya ~48 RPS (lihat §3 & §6).

---

## 3. Bukti kondisi awal

**EXPLAIN (staging, dataset 30.000 baris absensi / 1.000 user):**
- List absensi **tanpa filter**: `type=ALL, key=NULL, rows=30294, Using filesort` → full scan + filesort.
- `login`: `idx_nis` (const) — efisien.
- `today` / idempotency: `uq_user_tanggal` — efisien.
- `status` COUNT: `idx_panitia_id` — efisien.
- `overview` (request_metrics): `uq_bucket` (range) — efisien.

**Ukuran payload (single request, live):**
- Unfiltered `/api/absensi`: **1.288.036 byte / 5000 baris** (`time=63.7ms`).
- Filtered `/api/absensi?tanggal`: **257.608 byte / 1000 baris** (`time=16.8ms`).

**Eksperimen index (ditolak — bukti empiris):** benchmark terkontrol `p3-bench-sql.cjs` (plain = "after", `IGNORE INDEX` = "before"):
- Q1 unfiltered tetap `ALL/filesort` (1.12x ≈ noise).
- Q2 filtered malah **lebih lambat (0.69x)**.
- Q3 count 1.05x ≈ noise.
→ Optimizer tidak memakai index; sesuai aturan "jangan tambah index membabi buta", index di-drop & migration dihapus.

**Isolasi kapasitas DB (`db-conc.cjs`, pool 50, query list langsung):** c=10 → 1292 qps, c=50 → 1917 qps, c=100 → 1900 qps → **DB bukan bottleneck**.

**Baseline throughput (sebelum perubahan):**
| Endpoint | RPS |
|---|---|
| login | ~165 (CPU-bound scrypt, konstan semua concurrency) |
| today | ~1200 |
| status | ~1050 |
| list filtered | ~206 |
| **listall (unfiltered)** | **~48** |
| scan (c=100) | p95 367ms (row-lock contention) |
| overview | ~1160 |

---

## 4. Perubahan

| File | Perubahan | Alasan teknis |
|---|---|---|
| [app/admin/monitoring/page.tsx](file:///d:/PKL/PROJECT%20ROHIS/absen-rohis/app/admin/monitoring/page.tsx#L181-L201) | L185: `fetch("/api/absensi")` → `` fetch(`/api/absensi?tanggal=${selectedDate}`) `` | Menghilangkan full scan + payload ~1,23 MB pada setiap poll 30 detik. Filter server-side memakai jalur tanggal terindeks. Filter client-side (L199-201) tetap kompatibel (idempoten). |
| [app/api/admin/system-monitoring/overview/route.ts](file:///d:/PKL/PROJECT%20ROHIS/absen-rohis/app/api/admin/system-monitoring/overview/route.ts#L70-L94) | Bagian 1: satu fetch dengan kolom superset `endpoint, method, bucket_date, bucket_hour, total_requests, success_count, error_count, total_response_time`; `MetricBucket` ditambah `endpoint, method`. Bagian 4: query duplikat dihapus → `const epAgg = aggRows` (L211). | Menghapus satu round-trip DB berlebih pada endpoint admin yang sering dipoll. Kedua konsumen (agregat & top-endpoints) memakai satu fetch dengan rentang identik. |

Tidak ada perubahan lain. Migration/DDL P3 **tidak ada** yang dipertahankan (index kandidat ditolak).

---

## 5. Pengujian

**PASS — Verifikasi live endpoint yang diubah (staging, `admin_bench` = superadmin):**
- `GET /api/absensi?tanggal=2026-12-01` → **200**, rows=1000.
- `GET /api/absensi` → **200**, rows=5000.
- `GET /api/admin/system-monitoring/overview?range=today` → **200**, keys=`[range, stats, comparison, topEndpoints, mostErrorEndpoints, requestTrend, systemStatus, generatedAt]` (bagian top-endpoints terisi dari baris yang di-reuse).

**PASS — Regression:** typecheck PASS; lint bersih; Vitest 119/119 PASS; build sukses; Playwright staging 4/4 PASS.

---

## 6. Perbandingan sebelum & sesudah

**Payload (single request):**
| Kondisi | rows | bytes | waktu |
|---|---:|---:|---:|
| Sebelum (unfiltered — yang dipakai halaman monitoring) | 5000 | 1.288.036 | 63.7 ms |
| Sesudah (filtered — yang dipakai halaman monitoring) | 1000 | 257.608 | 16.8 ms |

→ **Payload 5,0× lebih kecil**, request tunggal **~3,8× lebih cepat**.

**Beban c=10 (8 detik):**
| Skenario | RPS | median | p95 |
|---|---:|---:|---:|
| `listall` (sebelum) | 48,6 | 200,8 ms | 243,8 ms |
| `list` (sesudah) | 198,3 | 49,2 ms | 59,0 ms |

→ **~4,1× throughput**, median **~4,1× lebih rendah**.

**Beban c=100 (8 detik):**
| Skenario | RPS | median | p95 | p99 |
|---|---:|---:|---:|---:|
| `listall` (sebelum) | 48,4 | 1971,3 ms | 2507,8 ms | 3023,7 ms |
| `list` (sesudah) | 199,7 | 492,0 ms | 517,3 ms | 680,3 ms |

→ **~4,1× throughput**, median **~4,0× lebih rendah**.

**Overview:** round-trip DB ke `request_metrics` turun dari **2 → 1** per request (perubahan struktural; tanpa penurunan throughput).

**Keterbatasan (NOT TESTED):** CPU/memory level-host tidak diukur (tidak ada profiler OS); skenario c=25/c=50 tidak dijalankan penuh pada sesi ini (c=10 & c=100 dijalankan); Core Web Vitals tidak diukur (tidak ada run Lighthouse). Jumlah virtual user ≠ pengguna nyata.

---

## 7. Database safety

- **Database:** hanya `absen_rohis_staging`. Production **tidak disentuh**. Semua uji destruktif di staging.
- **Data dummy:** 1.000 user (NIS 20001–21000), 1 panitia (`panitia_bench@test.local`), 1 admin (`admin_bench`, superadmin), 1 `qr_token` (`bench-qr-token`), 30.000 baris `absensi`.
- **Migration:** migration index kandidat dibuat → diterapkan → dibenchmark → **DITOLAK** (optimizer tidak memakainya) → file dihapus, index di-drop. **Tidak ada perubahan schema yang bertahan dari P3.**
- **Cleanup (terverifikasi):** bench users 1000→**0**, panitia 1→**0**, admin 1→**0**, qr 1→**0**, absensi 30000→**0**; `system_settings.config` dikembalikan ke `{}`; daftar index `absensi` mengonfirmasi kandidat index tidak tersisa; direktori `.p3tmp/` dihapus; server staging port 3001 dihentikan.

---

## 8. Regression

| Pemeriksaan | Hasil |
|---|---|
| `npm run typecheck` | **PASS** |
| `npm run lint` | **PASS** (bersih) |
| `npm test` (Vitest) | **PASS** 119/119 |
| `npm run build` | **PASS** (54 rute) |
| Playwright E2E staging | **PASS** 4/4 |

---

## 9. Risiko tersisa

| Tingkat | Risiko | Catatan |
|---|---|---|
| LOW | Drift index staging vs `migrations/011` | Jika production dibuat dari migration, himpunan index berbeda dari staging → query plan bisa berbeda. Rekomendasi: verifikasi schema production di audit environment P5. |
| LOW | `/api/absensi` unfiltered tetap mengembalikan hingga 5000 baris (~1,23 MB) untuk konsumen yang memang butuh seluruh data (`/admin/absen` filter multi-dimensi; dashboard saat mount). | Tidak diubah karena kebutuhan sah; kandidat pengenalan paginasi di P4. |
| LOW | `absensi_count_today` di `/api/qr/status` tampak tidak terpakai (dead field). | Kandidat cleanup P4. |
| — | NOT TESTED: resource host (CPU/memory), Core Web Vitals, c=25/50 penuh. | Keterbatasan lingkungan. |

Tidak ada risiko **CRITICAL** atau **HIGH** yang tersisa pada P3.

---

## 10. Keputusan

**P3 dinyatakan VERIFIED dan layak ditutup.**

- Bottleneck utama (polling unfiltered + query duplikat) teridentifikasi, diperbaiki, dan dibuktikan dengan benchmark sebelum/sesudah (~4× throughput, ~5× payload lebih kecil).
- Sesuai aturan "jika tidak ada bottleneck signifikan, jangan membuat optimasi tak perlu": optimasi index kandidat **ditolak** secara empiris, sehingga hanya 2 perubahan berdampak terukur yang diterapkan.
- Connection pool & resource management aman; atomicity QR (P1) utuh; tidak ada regresi keamanan P0–P2.

**BERHENTI di sini.** Menunggu persetujuan eksplisit sebelum memulai **P4 — Maintainability, Code Quality & Architecture**.
