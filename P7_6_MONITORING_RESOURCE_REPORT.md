# P7.6 — MONITORING, LOGGING & RESOURCE MANAGEMENT

**Proyek:** Absen Rohis (Next.js 16 App Router · React 19 · TypeScript · MySQL 8)
**Target beban:** 500 siswa bersamaan + 10 panitia
**Hosting:** 1 Core CPU · 1 GB RAM · 5 GB SSD (shared hosting, tanpa SSH/cPanel)
**Tanggal:** 2026-12-02
**Status keseluruhan:** **PARTIALLY VERIFIED**
(Perubahan kode + unit test + typecheck + lint **VERIFIED**; pengukuran runtime/staging **BLOCKED / NOT TESTED**.)

Prioritas: **STABILITAS > KEAMANAN > KONSISTENSI DATA > EFISIENSI RESOURCE > KECEPATAN**

---

## 1. Tujuan

Mengurangi beban CPU/RAM monitoring pada hosting 1 core / 1 GB dengan:

1. Memindahkan agregasi `request_metrics` dari **memori Node** ke **MySQL** (`GROUP BY`/`SUM`) — menindaklanjuti temuan **C3** audit P7.1.
2. Menyediakan **emergency gate** yang konsisten di seluruh endpoint monitoring/berat agar dapat dimatikan cepat saat resource kritis, tanpa mengganggu fitur kritis (login, absensi, QR scan).
3. Menyediakan **metrik resource runtime** (memori, event loop lag, connection pool) untuk superadmin sebagai dasar keputusan operasional.
4. Menjaga **logging tetap proporsional** (tanpa log per-request berfrekuensi tinggi di jalur monitoring).

---

## 2. Kondisi Awal

- `app/api/admin/system-monitoring/{requests,errors,overview}/route.ts` menarik **seluruh baris** `request_metrics` pada rentang (kombinasi **jam × endpoint × method**) lewat adapter, lalu melakukan `SUM`/grouping **di memori Node**. Untuk rentang `30d` jumlah baris bisa besar dan memakan CPU/GC pada 1 core.
- Endpoint `logs`, `alerts`, `overview`, `requests`, `errors` **belum** memanggil `emergencyModeResponseIfActive` — meskipun `cost-guard.ts` sudah mengenali path `/api/admin/system-monitoring/*`.
- Belum ada observability resource proses (heap/event-loop/pool) dari sisi aplikasi.

Temuan audit P7.1 yang relevan: **C3** (agregasi monitoring in-memory), beban tulis metrics, dan kebutuhan mekanisme `DISABLE_REQUEST_METRICS`.

---

## 3. File yang Diperiksa / Diubah

**File baru (P7.6):**
- `lib/request-metrics-query.ts` — agregasi SQL murni (`buildMetricsWhere`, `aggregateByEndpoint`, `aggregateByTimeBucket`).
- `lib/request-metrics-query.test.ts` — 7 unit test untuk `buildMetricsWhere`.
- `lib/resource-metrics.ts` — metrik resource proses (`getResourceMetrics`).

**Diubah (P7.6):**
- `app/api/admin/system-monitoring/requests/route.ts` (agregasi SQL + emergency gate)
- `app/api/admin/system-monitoring/errors/route.ts` (agregasi SQL + emergency gate + hapus log per-request)
- `app/api/admin/system-monitoring/overview/route.ts` (agregasi SQL + emergency gate + `resources`)
- `app/api/admin/system-monitoring/logs/route.ts` (emergency gate)
- `app/api/admin/system-monitoring/alerts/route.ts` (emergency gate)
- `app/api/admin/system-monitoring/cleanup/route.ts` (emergency gate)
- `app/admin/system-monitoring/errors/page.tsx` (meta `raw_rows_count` → `grouped_rows_count`)
- `app/admin/system-monitoring/page.tsx` (kartu **System Resources**)

**Diperiksa (tidak diubah):**
- `lib/request-metrics.ts`, `lib/cost-safety.ts`, `lib/cost-guard.ts`, `lib/rate-limit.ts`, `lib/db.ts`
- `app/api/health/route.ts`, `proxy.ts`
- `database/migration.sql` (skema `request_metrics`)

---

## 4. Temuan

### 4.1 Agregasi in-memory pada jalur monitoring (temuan utama)

Pola lama menarik **seluruh baris** pada rentang lalu menjumlahkan di Node. Biaya tumbuh sebagai:

```
baris_dikirim_ke_node ≈ jumlah_jam × jumlah_endpoint × jumlah_method
```

Untuk 30 hari × puluhan endpoint × beberapa method, ini bisa ribuan baris per panggilan — tidak efisien pada RAM 1 GB (alokasi array besar + tekanan GC).

### 4.2 Emergency gate tidak konsisten diterapkan

`cost-guard.ts` sudah klasifikasi path monitoring sebagai "heavy", tetapi `logs`/`alerts`/`cleanup`/`requests`/`errors`/`overview` **tidak memanggil** gate tersebut pada kondisinya saat itu.

### 4.3 Tidak ada observability resource proses

Tidak ada cara melihat heap, event-loop lag, atau status pool sebagai bagian dari pemantauan.

---

## 5. Perubahan yang Dilakukan

### 5.1 `lib/request-metrics-query.ts` — agregasi di MySQL

- **`buildMetricsWhere(input)`** (fungsi murni, dapat diuji tanpa MySQL) mereproduksi persis semantik filter jam lama:
  - `rolling=true` → batas bawah `(bucket_date > ? OR bucket_hour >= ?)`, batas atas `(bucket_date < ? OR bucket_hour <= ?)` bila `endHour != null` (presisi boundary hari, dipakai `requests` & `overview`).
  - `rolling=false` → `bucket_hour BETWEEN ? AND ?` (dipakai `errors` saat rentang pada hari yang sama; default `endHour` 23).
  - Semua nilai lewat **parameter binding `?`** — tidak ada interpolasi string.
- **`aggregateByEndpoint`** → `SELECT endpoint, method, SUM(...) ... GROUP BY endpoint, method`.
- **`aggregateByTimeBucket`** → mode `hour`: `GROUP BY bucket_date, bucket_hour`; mode `day`: `GROUP BY bucket_date`.

Baris yang dikirim ke Node turun dari **(jam × endpoint × method)** menjadi **(endpoint × method)** atau **(jam/hari)**.

### 5.2 Agregasi SQL pada route monitoring

- `requests/route.ts`: `aggregateByEndpoint({..., hourWindow: {rolling:true}})`; filter pencarian substring dilakukan pada **hasil grup** (kecil), bukan seluruh baris mentah.
- `errors/route.ts`: `aggregateByEndpoint({..., hourWindow: isSameDay ? {rolling:false} : null})`; **log per-request dihapus**; `meta.raw_rows_count` → `meta.grouped_rows_count`.
- `overview/route.ts`: `aggregateByTimeBucket` (trend + total) + `aggregateByEndpoint` (top endpoints); totals dijumlahkan dari bucket kecil. Menambah field respons `resources: getResourceMetrics()`.

### 5.3 Emergency gate konsisten

`emergencyModeResponseIfActive(req)` dipanggil di awal `requests`, `errors`, `overview`, `logs`, `alerts`, dan `cleanup`. Gate berbasis path (`/api/admin/system-monitoring/*`, `activity-monitor`, `audit-logs/export`) sudah ada di `cost-guard.ts`; route tinggal memanggilnya. Saat `COST_GUARD_EMERGENCY_MODE=1`, endpoint monitoring mengembalikan **503** sementara; fitur kritis (login/absensi/QR) tetap jalan.

### 5.4 `lib/resource-metrics.ts` — metrik resource proses

- `getResourceMetrics()` mengumpulkan: `uptime`, memori (RSS/heap/external, MB), CPU (user/system ms), `loadAverage`, **event-loop lag** (mean/max via `monitorEventLoopDelay`, dalam ms), dan status **pool MySQL** (total/idle/active/queue/limit dibaca dari internal mysql2).
- **Defensif:** setiap bagian dibungkus try/catch dan mengembalikan `null` bila tidak tersedia → **tidak pernah** menggagalkan endpoint pemanggil. Histogram disimpan di `global` agar tahan HMR dan di-`reset` tiap baca (mengukur jendela sejak pembacaan terakhir).
- Ditampilkan sebagai kartu **System Resources** di `app/admin/system-monitoring/page.tsx` (superadmin-only).

### 5.5 Logging proporsional

- Log per-request berfrekuensi tinggi pada jalur monitoring dihapus; route hanya menulis `console.error` saat terjadi error.
- Log startup pool (`lib/db.ts`) tetap (sekali per pembuatan pool, tanpa kredensial).

---

## 6. Alasan Teknis

- **Beban agregasi dipindah ke MySQL:** MySQL dirancang untuk `SUM`/`GROUP BY` dan dikerjakan tanpa memuat seluruh baris ke Node → memori Node dan GC turun drastis pada rentang panjang (`30d`). Ini perbaikan langsung temuan C3.
- **Semantik filter dipertahankan:** `buildMetricsWhere` mereplikasi logika batas jam lama (termasuk `isSameDay` untuk `errors`) agar angka yang tampil identik; diverifikasi 7 unit test.
- **Emergency gate = kill-switch resource:** saat resource kritis, endpoint non-kritis bisa dimatikan dalam satu env tanpa deploy ulang logika, tanpa menyentuh fitur kritis.
- **Observability murah:** metrik resource memakai Node built-in (`process`, `os`, `perf_hooks`) dan pembacaan internal pool — tanpa query DB tambahan, tanpa biaya tulis.

---

## 7. Keputusan Desain (dan yang Ditolak)

| Item | Keputusan | Alasan |
|---|---|---|
| Agregasi monitoring | **SQL GROUP BY** | Efisiensi memori/CPU pada 1 core. |
| Filter jam | **Pertahankan via `buildMetricsWhere`** | Kompatibilitas angka dengan UI lama. |
| Metrik resource | **Ditambahkan ke `/overview`** | Observability dasar tanpa endpoint/query baru. |
| Persist metrik resource ke DB | **Ditolak** | Menambah biaya tulis; cukup untuk tampilan real-time. |
| Log per-request monitoring | **Dihapus** | Mengurangi I/O disk pada shared hosting. |
| Cache hasil agregasi | **Belum** | Butuh bukti kebutuhan dari staging; hindari kompleksitas dini. |

---

## 8. Risiko Perubahan

| Risiko | Mitigasi |
|---|---|
| Perbedaan angka vs perhitungan lama | `buildMetricsWhere` mereplikasi semantik lama + 7 unit test. |
| `GROUP BY` lebih lambat bila tanpa index | `request_metrics` memiliki `UNIQUE KEY uq_bucket (bucket_date, bucket_hour, endpoint(200), method)` → mendukung agregasi per endpoint/waktu. |
| Event-loop histogram menambah overhead | `resolution: 20ms`, dibaca hanya saat `/overview` dipanggil (superadmin), di-reset tiap baca. |
| Pembacaan internal pool mysql2 bisa berubah antar versi | Dibungkus try/catch → `null` bila field internal tidak ada; tidak menggagalkan respons. |

---

## 9. Database yang Berubah / Migration

**Tidak ada.** P7.6 tidak melakukan DDL/DML; tidak ada migration baru. Query hanya membaca (`SELECT ... GROUP BY`).

---

## 10. Test yang Dijalankan

| Test | Perintah | Exit | Hasil |
|---|---|---|---|
| TypeScript typecheck | `npm run typecheck` | 0 | PASS |
| ESLint (file berubah/baru) | `npx eslint <files>` | 0 | PASS (0 warning) |
| Vitest | `npm run test` | 0 | **16 file / 140 test PASS** |

Unit test baru `lib/request-metrics-query.test.ts` (7 test) memverifikasi `buildMetricsWhere`:
- tanpa `hourWindow` → hanya rentang tanggal;
- `rolling` same-day → klausa gabungan `(bucket_date > ? OR bucket_hour >= ?)` + batas atas;
- `rolling` tanpa `endHour` (null) → hanya batas bawah;
- non-rolling → `bucket_hour >= ? AND bucket_hour <= ?`;
- non-rolling default `endHour` 23;
- filter `method`;
- urutan klausa & jumlah parameter konsisten.

**Belum dijalankan (BLOCKED / NOT TESTED — butuh MySQL/staging):**
- Eksekusi `aggregateByEndpoint`/`aggregateByTimeBucket` pada data nyata (kebenaran angka vs UI lama).
- Pengukuran memori/CPU Node sebelum vs sesudah pada rentang `30d`.
- Verifikasi `getResourceMetrics()` pada runtime (nilai pool, event-loop lag).
- Respons 503 saat `COST_GUARD_EMERGENCY_MODE=1` end-to-end.

---

## 11. Hasil Aktual

- 3 route monitoring (`requests`/`errors`/`overview`) kini beragregasi di MySQL; `logs`/`alerts`/`cleanup` + ketiganya memanggil emergency gate.
- `lib/request-metrics-query.ts` (+7 test) & `lib/resource-metrics.ts` baru.
- Kartu **System Resources** tampil di overview (superadmin).
- Typecheck ✅, ESLint ✅, **140 test ✅**.
- Tidak menyentuh transaksi, otorisasi, skema DB, atau integritas data.

---

## 12. Benchmark Sebelum & Sesudah

### 12.1 Analisis statis

| Metrik | Sebelum | Sesudah | Catatan |
|---|---|---|---|
| Lokasi agregasi | Node (in-memory) | MySQL `GROUP BY`/`SUM` | temuan C3 ditindaklanjuti |
| Baris dikirim ke Node (rentang) | jam × endpoint × method | endpoint × method **atau** jam/hari | turun signifikan pada rentang panjang |
| Emergency gate monitoring | tidak dipanggil | dipanggil (503) | konsisten di 6 endpoint |
| Log per-request monitoring | ada (errors) | dihapus | I/O turun |
| Observability resource | tidak ada | memori/CPU/event-loop/pool | ditampilkan ke superadmin |

**Perkiraan:** untuk rentang `7d`/`30d` dengan puluhan endpoint, jumlah baris yang diproses Node turun dari ~(hari×24×endpoint) menjadi ~(endpoint) / (hari). Berbasis analisis kode, **bukan** pengukuran runtime.

### 12.2 Pengukuran runtime

**BLOCKED / NOT TESTED** — tanpa MySQL/staging; dilarang uji beban di produksi.

---

## 13. Hal yang Belum Diverifikasi

- Kesetaraan angka monitoring lama vs baru pada data produksi/staging nyata.
- Dampak nyata pada heap/GC Node pada rentang `30d`.
- Akurasi metrik pool (`_allConnections`/`_freeConnections`/`_connectionQueue`) pada versi mysql2 terpasang.
- Efektivitas emergency gate terhadap perilaku frontend (apakah polling berhenti saat 503).

---

## 14. Residual Risk

1. **Nilai runtime `request_metrics`** belum diukur → efisiensi nyata **NOT VERIFIED** sampai diuji staging.
2. **Internal mysql2** untuk metrik pool bersifat non-publik → dilindungi try/catch, tetapi bisa `null` di versi lain.
3. **Event-loop histogram** berjalan kontinu (resolusi 20ms) — overhead kecil namun belum diukur.
4. **Belum ada cache** agregasi → setiap buka halaman memicu query agregasi (dapat dipertimbangkan setelah pengukuran staging).

---

## 15. Rekomendasi Tahap Selanjutnya

1. **Satu putaran pengujian gabungan di staging** (permintaan pengguna) setelah P7.5 & P7.6: verifikasi angka monitoring = UI lama, ukur heap/event-loop pada rentang `30d`, dan uji respons 503 emergency mode end-to-end.
2. Lanjut ke **P7.7 — Final Production Readiness & Capacity Validation** (regression test lengkap, load test bertahap, deployment checklist).
3. Susun **`P7_FINAL_HOSTING_OPTIMIZATION_REPORT.md`** sebagai laporan penutup.

---

## 16. Git Diff (relevan P7.6)

```
lib/request-metrics-query.ts                       (A)  agregasi SQL + buildMetricsWhere
lib/request-metrics-query.test.ts                  (A)  7 unit test
lib/resource-metrics.ts                            (A)  metrik resource proses
app/api/admin/system-monitoring/requests/route.ts  (M)  agregasi SQL + emergency gate
app/api/admin/system-monitoring/errors/route.ts    (M)  agregasi SQL + emergency gate + hapus log
app/api/admin/system-monitoring/overview/route.ts  (M)  agregasi SQL + emergency gate + resources
app/api/admin/system-monitoring/logs/route.ts      (M)  emergency gate
app/api/admin/system-monitoring/alerts/route.ts    (M)  emergency gate
app/api/admin/system-monitoring/cleanup/route.ts   (M)  emergency gate
app/admin/system-monitoring/errors/page.tsx        (M)  meta raw_rows_count → grouped_rows_count
app/admin/system-monitoring/page.tsx               (M)  kartu System Resources
```

Tidak ada pekerjaan pengguna yang belum di-commit yang tertimpa/dihapus.

---

**Status: PARTIALLY VERIFIED**
Kode + unit test + typecheck + lint: **VERIFIED**. Verifikasi runtime/staging & kesetaraan angka pada data nyata: **BLOCKED / NOT TESTED**.
