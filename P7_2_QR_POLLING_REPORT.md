# P7.2 — QR POLLING & API RESOURCE OPTIMIZATION

**Proyek:** Absen Rohis (Next.js 16 App Router · React 19 · TypeScript · MySQL)
**Target beban:** 500 siswa bersamaan + 10 panitia
**Hosting:** 1 Core CPU · 1 GB RAM · 5 GB SSD (shared hosting, tanpa akses SSH/cPanel)
**Tanggal:** 2026-12-02
**Status keseluruhan:** **PARTIALLY VERIFIED**
(Perubahan kode + regression test lokal **VERIFIED**; benchmark 1/5/10 panitia pada staging/produksi **BLOCKED / NOT TESTED** — staging tidak tersedia di lingkungan ini.)

Prioritas: **STABILITAS > KEAMANAN > KONSISTENSI DATA > EFISIENSI RESOURCE > KECEPATAN**

---

## 1. Tujuan

Mengurangi beban CPU dan database yang berasal dari halaman QR panitia, khususnya:

- Menurunkan frekuensi polling `/api/qr/status` tanpa merusak kecepatan deteksi "QR sudah dipakai".
- Mengurangi jumlah query database per request status QR.
- Menghentikan polling saat tab berada di background (tab tidak aktif).
- Menghilangkan log debug berulang pada jalur polling.
- Menambahkan proteksi ringan per-user yang tidak memblokir 10 panitia sah.

Jalur scan siswa (`/api/qr/scan`) **tidak disentuh** dalam tahap ini karena bukan sumber bottleneck utama (lihat P7.1).

---

## 2. Kondisi Awal (sebelum perubahan)

Berdasarkan audit P7.1 (`P7_1_PRODUCTION_RESOURCE_AUDIT.md`) dan verifikasi ulang source code:

| Komponen | Kondisi awal |
|---|---|
| `/api/qr/status` polling (`app/rohis/pageqr/page.tsx`) | interval **1000 ms** (1 detik) |
| `/api/qr/status` polling (`app/admin/generate-qr/page.tsx`) | interval **1000 ms**, dengan `console.log` tiap poll |
| `/api/absensi?panitia_id=` polling (`app/rohis/pageqr/page.tsx`) | interval 5000 ms, tanpa guard tab background |
| Query per request `/api/qr/status` | 1× SELECT `qr_token` + **2× COUNT** (`absensi_count_today` [debug] + `absensi_count_after_qr`) = **3 query** |
| Proteksi `/api/qr/status` | hanya `requireRole` (tidak ada rate limit / minimum interval) |
| Guard tab background | tidak ada (polling jalan terus saat tab hidden) |

Estimasi beban polling status QR (10 panitia, kondisi awal):

- Request: 10 panitia × 60 req/menit = **600 req/menit** (~10 req/detik)
- Query: 600 × 3 = **1.800 query/menit** (~30 query/detik) — hanya dari polling status QR, belum termasuk `/api/absensi` dan dashboard.

---

## 3. File yang Diperiksa

**Diperiksa dan diubah:**

- `app/rohis/pageqr/page.tsx` (halaman QR panitia)
- `app/admin/generate-qr/page.tsx` (halaman QR admin)
- `app/api/qr/status/route.ts` (endpoint status QR)
- `lib/rate-limit.ts` (in-memory rate limiter)
- `lib/cost-safety.ts` (konfigurasi batas resource)

**Diperiksa (tidak diubah):**

- `lib/cost-guard.ts` — `withRequestDeduplication` (dedup GET, cache 1 detik) tersedia namun belum dipakai di endpoint ini.
- `lib/qr-time.ts` — helper `toWIBLocalDateString` (dulu dipakai di qr/status, kini tidak lagi).
- `lib/supabaseServer.ts` — adapter query MySQL (`createServiceClient`, `pool.execute`).
- `app/api/qr/scan/route.ts`, `app/api/qr/generate/route.ts` — jalur scan/generate (tidak diubah).
- `app/api/absensi/route.ts` — endpoint live-absensi panitia (akan ditangani di P7.3).

---

## 4. Temuan

1. **Interval 1 detik berlebihan.** Kebutuhan operasional sekolah tidak memerlukan deteksi sub-detik. Deteksi dalam ≤3 detik sudah memadai dan tetap responsif bagi panitia.
2. **Query COUNT ganda.** `absensi_count_today` dihitung setiap request **hanya** untuk `console.log` debug dan tidak pernah menjadi trigger redirect/UI. Ini query terbuang pada endpoint hot path.
3. **Polling tetap jalan saat tab background.** Kedua halaman terus menembak server meskipun tab sekolah tidak dilihat (panel terpisah/HP dikantongi).
4. **Log debug per-poll.** `app/admin/generate-qr/page.tsx` menulis `console.log` setiap siklus polling → noise log pada SSD 5 GB + sedikit overhead.
5. **Tidak ada proteksi endpoint.** `/api/qr/status` hanya bergantung pada authorization; satu klien yang salah (runaway loop) bisa membebani DB tanpa rem.
6. **Guard anti tumpang-tindih sudah ada sebagian.** `isFetchingLiveAbsen` / `isFetchingQRStatusRef` / `isFetchingRef` sudah mencegah request duplikat bertumpuk — dipertahankan.

---

## 5. Perubahan yang Dilakukan

### 5.1 `lib/cost-safety.ts`
Menambah satu batas konfigurasi (env-driven, default aman):

```ts
qrStatusPerMin: envInt("RATE_LIMIT_QR_STATUS", 60),
```

### 5.2 `lib/rate-limit.ts`
Menambah scope `"qr-status"` pada `checkMemoryRateLimitPreset` dengan pemilihan limit:

```ts
export function checkMemoryRateLimitPreset(input: {
  req: Request
  scope: "public" | "auth" | "login" | "qr-scan" | "qr-status"
  suffix?: string
}): RateLimitResult {
  const cfg = COST_SAFETY.rateLimit
  const limit =
    input.scope === "qr-scan"
      ? cfg.qrScanPerMin
      : input.scope === "qr-status"
        ? cfg.qrStatusPerMin
        : input.scope === "login"
          ? cfg.loginPerMin
          : input.scope === "public"
            ? cfg.publicPerMin
            : cfg.authPerMin

  // Jika suffix (misal user_id) diberikan, key memakai user_id agar WiFi sekolah (NAT) tidak saling blokir.
  const identity = input.suffix ? `u:${input.suffix}` : `ip:${getClientIp(input.req)}`
  return checkMemoryRateLimit({
    key: `mem:${input.scope}:${identity}`,
    limit,
    windowSeconds: 60,
  })
}
```

### 5.3 `app/api/qr/status/route.ts`
- Proteksi ringan **per-user, in-memory, 0 query DB** setelah `requireRole`/`getSession`:

```ts
const rl = checkMemoryRateLimitPreset({
  req,
  scope: "qr-status",
  suffix: session?.id ? String(session.id) : undefined,
})
if (!rl.allowed) return rateLimitErrorResponse(rl.resetAt)
```

- Menghapus query COUNT kedua (`absensi_count_today`) yang hanya untuk debug. Kini **hanya 1 query COUNT**:

```ts
const { count, error: cntErr } = await serviceSupabase
  .from("absensi")
  .select("*", { count: "exact", head: true })
  .eq("panitia_id", Number(qrData.panitia_id))
  .gte("created_at", new Date(qrCreatedAt.getTime() - 1000).toISOString())
```

- Menghapus field `absensi_count_today` dari response. Response kini: `id, aktif, db_aktif, used_by_absensi, absensi_count_after_qr, expired_at, created_at`.
- `console.warn` pada jalur polling dihilangkan; hanya menyisakan `console.error` pada kegagalan nyata (catch).

### 5.4 `app/rohis/pageqr/page.tsx`
- `const QR_STATUS_POLL_MS = 3000` (naik dari 1000).
- Polling `/api/absensi` (5s) dibungkus `tick()` yang **skip saat `document.hidden`**:

```ts
const tick = () => {
  if (typeof document !== "undefined" && document.hidden) return
  fetchLiveAbsen()
}
const interval = setInterval(tick, 5000)
```

- Polling fallback `/api/qr/status`: guard `document.hidden` + interval `QR_STATUS_POLL_MS` (3s).

### 5.5 `app/admin/generate-qr/page.tsx`
- `const QR_STATUS_POLL_MS = 3000`.
- Polling `/api/qr/status`: hapus seluruh `console.log` per-poll, tambah guard `document.hidden`, interval 1000 → 3000.
- Logika trigger `used` disederhanakan dari 4 → 3 lapis (buang `absensi_count_today` yang memang sudah dihapus di backend); 3 lapis lain (`aktif===false`, `used_by_absensi===true`, `absensi_count_after_qr>0`) **dipertahankan penuh**.

---

## 6. Alasan Teknis

- **Interval 3 detik** adalah kompromi aman: menurunkan request 3× (600→200 req/menit untuk 10 panitia) sementara latensi deteksi tetap ≤3 detik — jauh di bawah ambang persepsi masalah bagi panitia.
- **Menghapus COUNT debug** memangkas 1 query penuh dari setiap request hot path tanpa mengubah perilaku (field tersebut tidak dikonsumsi UI/redirect).
- **Guard `document.hidden`** memberi penghematan nyata di praktik lapangan (panel di tab tidak aktif saat tidak ditatap), tanpa efek samping fungsional.
- **Rate limit in-memory per-user** (bukan per-IP, bukan global) mencegah SATU klien runaway tanpa memblokir 10 panitia sah dan tanpa menambah beban DB (0 query) — kunci agar tidak memicu kontensi row-lock di MySQL.
- **Tidak menyentuh CSRF/authorization/one-time QR.** `requireRole` + validasi `panitia_id` tetap utuh; QR tetap one-time & expiry tetap divalidasi di jalur scan.

---

## 7. Risiko Perubahan

| Risiko | Mitigasi |
|---|---|
| Deteksi "QR dipakai" lebih lambat (sampai 3s vs <1s) | Dapat diterima operasional; masih ada 3 lapis trigger + polling `/api/absensi` 5s sebagai jalur paralel. |
| Rate limit 60/menit membatasi panitia sah | 3s polling = 20 req/menit/user (60/menit alot jauh). Key per-**user_id**, jadi NAT WiFi sekolah tidak saling blokir. |
| Rate limit in-memory per-proses (bukan lintas instance) | Hanya berfungsi sebagai rem runaway, bukan satu-satunya proteksi. Jika multi-instance, tiap instance punya bucket sendiri — tetap membatasi runaway lokal. |
| `document` undefined (SSR) | Guard `typeof document !== "undefined"`; kode hanya berjalan di client component. |
| Perubahan field response | Sudah diverifikasi tidak ada konsumen `absensi_count_today` di frontend (grep). |

---

## 8. Test yang Dijalankan

Perintah dijalankan di root proyek (`c:\PROJECT ROHIS\absen-rohis`) pada 2026-12-02:

| Test | Perintah | Exit code | Hasil |
|---|---|---|---|
| TypeScript typecheck | `npm run typecheck` | 0 | PASS (tanpa error) |
| ESLint (5 file diubah) | `npx eslint app/api/qr/status/route.ts lib/rate-limit.ts lib/cost-safety.ts app/rohis/pageqr/page.tsx app/admin/generate-qr/page.tsx` | 0 | PASS (tanpa output) |
| Vitest (unit + integrasi) | `npm run test` | 0 | **14 file / 124 test PASS** |

Catatan: `SESSION_SECRET` tidak diset di lingkungan test → memakai fallback deterministik dev/test (diharapkan, bukan kegagalan).

### Yang belum dijalankan (BLOCKED)

- Uji fungsional end-to-end QR (generate → aktif → scan → used → expired → inactive) pada staging nyata.
- Benchmark 1 / 5 / 10 panitia (request/menit, query/menit, p50/p95, CPU/RAM, jumlah log).
- Uji pergantian tab & unmount pada browser nyata (hanya diverifikasi statis via kode).

---

## 9. Hasil Aktual

- Perubahan kode **terpasang** di 5 file, lolos typecheck, ESLint, dan seluruh 124 unit test.
- Tidak ada perubahan pada jalur scan siswa, transaksi absensi, unique constraint, atau validasi QR.
- Tidak ada query/DB/migration yang diubah.

---

## 10. Benchmark Sebelum dan Sesudah

### 10.1 Analisis statis (dihitung dari kode)

Asumsi 10 panitia membuka halaman QR, tab aktif:

| Metrik | Sebelum | Sesudah | Perubahan |
|---|---|---|---|
| Interval polling status | 1000 ms | 3000 ms | 3× lebih jarang |
| Request `/api/qr/status` per menit (10 panitia) | 600 | 200 | **−67%** |
| Query DB per request status | 3 | 2 | −1 query |
| Query DB per menit (status saja) | 1.800 | 400 | **−78%** |
| Log per poll (generate-qr) | ada | tidak ada | noise log hilang |
| Polling saat tab hidden | jalan | berhenti | hemat tambahan (tidak terukur) |

**Catatan penting:** angka di atas adalah **estimasi berbasis kode**, bukan hasil pengukuran beban nyata. Angka tidak sama dengan bukti kapasitas produksi.

### 10.2 Pengukuran runtime (1 / 5 / 10 panitia)

**BLOCKED / NOT TESTED** — tidak ada staging atau akses runtime pada lingkungan ini. Perintah benchmark berat **dilarang** dijalankan pada produksi (aturan B.11). Harus dijalankan pada staging sebelum klaim apa pun.

---

## 11. Database yang Berubah

**Tidak ada.** Tidak ada query DDL/DML ke database produksi, tidak ada data yang dimodifikasi/dihapus.

---

## 12. Migration yang Dibuat

**Tidak ada.** Tahap ini murni perubahan aplikasi (kode).

---

## 13. Hal yang Belum Diverifikasi

- Fungsional QR end-to-end di staging (generate, aktif, scan, used, expired, inactive, dua panitia satu token, dua request bersamaan).
- Benchmark 1/5/10 panitia (request/menit, query/menit, p50/p95, CPU/RAM, jumlah log).
- Perilaku `document.hidden` pada browser/perangkat nyata (termasuk saat kembali aktif).
- Tidak ada timer leak / polling ganda pada React Strict Mode (verifikasi runtime).
- Efektivitas rate limit di lingkungan multi-instance.
- Dampak pada akurasi "jumlah scan" yang ditampilkan panitia (secara logika tidak berubah karena hanya interval deteksi yang berubah).

---

## 14. Residual Risk

1. **Multi-instance rate limit.** Bucket in-memory bersifat per-proses; pada deployment multi-instance, efektivitas sebagai rem runaway berkurang (tetap aman karena per-user, bukan proteksi tunggal).
2. **Deteksi ≤3 detik.** Dalam skenario ekstrem (scan tepat saat polling baru selesai), deteksi bisa memakan mendekati 3 detik. Tidak menghambat fungsi.
3. **Polling `/api/absensi?panitia_id=` belum dioptimasi.** Endpoint ini masih tanpa filter tanggal/pagination — ditangani di **P7.3**. Menghentikan polling saat tab hidden mengurangi dampak, tetapi query beratnya masih ada.
4. **Belum ada bukti pengukuran beban nyata.** Semua klaim reduksi berbasis analisis kode, bukan runtime.

---

## 15. Rekomendasi Tahap Selanjutnya

1. Jalankan benchmark staging 1/5/10 panitia untuk mengubah status benchmark menjadi VERIFIED, dan ukur CPU/RAM bila tersedia.
2. **Lanjut ke P7.3 — Absensi API Optimization:** filter tanggal + pagination + pemilihan kolom eksplisit pada `/api/absensi` (terutama `?panitia_id=`), evaluasi index `absensi(tanggal)` / `absensi(user_id, tanggal)` via EXPLAIN di staging.
3. Pertimbangkan pengaktifan `withRequestDeduplication` (GET-only) untuk `/api/qr/status` **hanya setelah** benchmark membuktikan manfaat (jangan menambah kompleksitas tanpa pengukuran).
4. Sesuaikan `RATE_LIMIT_QR_STATUS` via environment variable jika profil panitia berubah (tanpa mengubah kode).

---

## 16. Git Diff

File yang berubah (dapat ditelusuri via `git diff`):

```
app/api/qr/status/route.ts
lib/rate-limit.ts
lib/cost-safety.ts
app/rohis/pageqr/page.tsx
app/admin/generate-qr/page.tsx
```

Tidak ada file pekerjaan pengguna yang belum di-commit yang tertimpa atau dihapus. Tidak ada perubahan tidak sengaja ditemukan pada `git status` di luar 5 file di atas (modifikasi lokal lain berasal dari fase P1–P6 sebelumnya dan tidak disentuh).

---

**Status: PARTIALLY VERIFIED**
Kode + regression test lokal: **VERIFIED**. Benchmark beban & uji fungsional staging: **BLOCKED / NOT TESTED**.
