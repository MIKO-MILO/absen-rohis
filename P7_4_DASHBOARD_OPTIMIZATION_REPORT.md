# P7.4 — DASHBOARD & FRONTEND DATA OPTIMIZATION

**Proyek:** Absen Rohis (Next.js 16 App Router · React 19 · TypeScript · MySQL)
**Target beban:** 500 siswa bersamaan + 10 panitia
**Hosting:** 1 Core CPU · 1 GB RAM · 5 GB SSD
**Tanggal:** 2026-12-02
**Status keseluruhan:** **PARTIALLY VERIFIED**
(Perubahan kode + regression test lokal **VERIFIED**; pengukuran runtime/staging **BLOCKED / NOT TESTED**.)

Prioritas: **STABILITAS > KEAMANAN > KONSISTENSI DATA > EFISIENSI RESOURCE > KECEPATAN**

---

## 1. Tujuan

Mengurangi penggunaan RAM, CPU, dan transfer data saat dashboard admin/panitia dibuka — khususnya menghindari pola "memuat ribuan baris hanya untuk menghitung statistik".

---

## 2. Kondisi Awal

`app/admin/dashboard/page.tsx` menjalankan **5 request paralel** saat mount:

| # | Endpoint | Dipakai untuk | Masalah |
|---|---|---|---|
| 1 | `GET /api/absensi` | chart tren + statistik per kelas + panel "Absen Terbaru" | Menarik **seluruh riwayat absensi** (tanpa filter), server menyiapkan hingga `HARD_LIST_LIMIT=5000`, lalu dipotong `capResponseItems` → **2000 baris**, **plus JOIN `users` per baris**. Lalu dihitung di browser. |
| 2 | `GET /api/users` | total siswa + total per kelas | Wajar (dibutuhkan). |
| 3 | `GET /api/classes` | daftar kelas | Wajar. |
| 4 | `GET /api/admin` | — | **Hasil tidak dipakai di UI** (hasil hanya masuk ke state yang nilainya dibuang). |
| 5 | `GET /api/panitia` | — | **Hasil tidak dipakai di UI.** |

Perhitungan statistik dilakukan di sisi klien:
- `chartData` → `data.filter((r) => r.tanggal === dateStr && r.status === ...)` untuk **setiap tanggal** → O(n × hari).
- `classStats` → untuk **setiap kelas**, `data.filter(...)` atas seluruh data → O(n × kelas).

Artinya: biaya CPU/RAM/JS + bandwidth tumbuh linear terhadap seluruh riwayat absensi, padahal dashboard hanya menampilkan **hari ini + minggu/bulan berjalan**.

---

## 3. File yang Diperiksa

**Diperiksa & diubah:**
- `app/admin/dashboard/page.tsx`

**File baru:**
- `app/api/absensi/summary/route.ts` (endpoint agregasi baru)

**Diperiksa (tidak diubah):**
- `app/api/absensi/route.ts` (sudah punya param `from`/`to` dari P7.3)
- `app/user/home/page.tsx`, `app/rohis/home/page.tsx`, `app/admin/absen/page.tsx`, `app/admin/monitoring/page.tsx`
- `app/admin/generate-qr/page.tsx`, `app/rohis/pageqr/page.tsx`, `app/user/scan/page.tsx`, `app/admin/tambahsiswa/page.tsx`, `app/admin/tambahpanitia/page.tsx`
- `lib/db.ts`, `lib/cost-guard.ts`, `lib/rate-limit.ts`, `lib/auth-server.ts`, `lib/exportAbsensi.ts`
- `package.json`, `database/migration.sql`

---

## 4. Temuan

1. **2 fetch sia-sia.** `/api/admin` dan `/api/panitia` diambil tiap load dashboard tetapi hasilnya **tidak pernah dirender** (state-nya dibuang). Sudah dihapus.
2. **Dashboard menarik daftar penuh untuk statistik.** Statistik hanya butuh **agregat ringkas** (per tanggal & per kelas), bukan baris mentah.
3. **Hard cap 2000 baris membuat statistik berpotensi tidak akurat pada skala target.** Karena `/api/absensi` non-paginated dipotong `MAX_RESPONSE_ITEMS=2000`, bila baris absensi satu bulan > 2000 (mis. 500 siswa × 20 hari = 10.000), chart/statistik **sebelumnya sudah menghitung dari data terpotong**. Ini diperbaiki dengan agregasi SQL (tidak ada cap baris).
4. **Agregasi di klien O(n × kelas) / O(n × hari)** = pemborosan CPU browser + memori, terutama saat riwayat besar.
5. **Dependency berat** (audit §7).

---

## 5. Perubahan yang Dilakukan

### 5.1 Endpoint agregasi baru — `app/api/absensi/summary/route.ts`

`GET /api/absensi/summary?from=YYYY-MM-DD&to=YYYY-MM-DD&today=YYYY-MM-DD`

- **Otorisasi:** `requireAdminOrPanitiaSession()` (admin/superadmin/panitia — **sama persis** dengan yang boleh membuka dashboard). Siswa tetap 403.
- **Rate limit:** `checkMemoryRateLimitPreset({ scope: "auth", suffix: session.id })` (konsisten dengan `/api/absensi`).
- **Cost Guard:** `costGuardObserveRequest` + `emergencyModeResponseIfActive` + `withRequestDeduplication` + `withSlowQuerySampling`.
- **Validasi:** `from`/`to` wajib format `YYYY-MM-DD`, `from <= to` (else 400).
- **Query 1 — agregasi harian (GROUP BY di DB):**

```sql
SELECT `tanggal`,
       SUM(CASE WHEN `status` = 'hadir'        THEN 1 ELSE 0 END) AS hadir,
       SUM(CASE WHEN `status` = 'berhalangan'  THEN 1 ELSE 0 END) AS berhalangan
FROM `absensi`
WHERE `tanggal` >= ? AND `tanggal` <= ?
GROUP BY `tanggal`
```

- **Query 2 — agregasi per kelas hari ini (GROUP BY + JOIN):**

```sql
SELECT u.`kelas`,
       SUM(CASE WHEN a.`status` IN ('hadir','berhalangan') THEN 1 ELSE 0 END) AS hadir
FROM `absensi` a
JOIN `users` u ON u.`id` = a.`user_id`
WHERE a.`tanggal` = ?
GROUP BY u.`kelas`
```

- **Respons:** `{ daily: [{ tanggal, hadir, berhalangan }], perKelasToday: [{ kelas, hadir }] }`.

Route statis `summary` menang atas dynamic `[id]`, jadi **tidak menabrak** `app/api/absensi/[id]/route.ts`.

### 5.2 `app/admin/dashboard/page.tsx`

- **Hapus 2 fetch sia-sia** (`/api/admin`, `/api/panitia`) dan baris `setAllAdmins` / `setAllPanitia`.
- **State diganti** dari `data: SiswaRecord[]` (seluruh baris) menjadi:
  - `dailyStats` — agregat harian dari summary,
  - `perKelasToday` — agregat per kelas hari ini dari summary,
  - `recent` — **hanya 10 baris terbaru** untuk panel "Absen Terbaru".
- **`fetchData` baru (4 request):**

```ts
const [summaryJson, usersJson, classesJson, recentJson] = await Promise.all([
  fetchJsonSafe(`/api/absensi/summary?from=${dstr(rangeStart)}&to=${dstr(rangeEnd)}&today=${todayStr}`),
  fetchJsonSafe("/api/users"),
  fetchJsonSafe("/api/classes"),
  fetchJsonSafe("/api/absensi?page=1&limit=10"), // 10 baris terbaru
])
```

- **`chartData`** kini membaca `dailyStats` (Map tanggal→{hadir,berhalangan}) — hasil hitung **identik** (hari tanpa baris = 0; `tidak = allUsers.length − (hadir+berhalangan)`).
- **`classStats`** kini memakai `perKelasToday` (Map kelas→hadir) + `allUsers` untuk `total` — hasil **identik**.
- **"Absen Terbaru"** memakai `recent` (≤10 baris).
- Rentang tanggal (`from`/`to`) dihitung di klien (WIB-lokal) mencakup **bulan berjalan ∪ minggu berjalan**, agar mode "Jumat (bulan ini)" dan "Minggu Ini" (yang bisa melintasi batas bulan) tetap akurat.

---

## 6. Alasan Teknis

- **Agregasi di DB, bukan di Node/browser.** `GROUP BY` + `CASE` mengembalikan ≤ (jumlah hari + jumlah kelas) baris, bukan ribuan. Ini menghilangkan biaya transfer + JOIN per baris + filter O(n×kelas/hari) di klien.
- **Menghapus cap 2000 baris sebagai sumber ketidakakuratan.** SQL `SUM` menghitung **semua** baris pada rentang, tidak terpengaruh `MAX_RESPONSE_ITEMS`.
- **Hasil statistik tidak berubah** pada data kecil (baris terbanyak dihitung sama). Pada data besar hasilnya justru **lebih benar** (tidak terpotong).
- **Hapus request tak terpakai** murni mengurangi beban tanpa mengubah UI.
- **`today` dikirim dari klien (WIB)**, konsisten dengan definisi tanggal yang dipakai UI, menghindari pergeseran timezone server.

**Trade-off jujur:** jumlah *query* per load sedikit berubah (agregasi 2 query + recent paginated 2 query vs 1 query absensi sebelumnya), tetapi **volume baris & CPU/RAM turun drastis**. Bottleneck dashboard adalah volume data + agregasi, bukan jumlah statement.

---

## 7. Audit Dependency (P7.4 §4)

| Dependency | Pemakaian (bukti grep) | Keterangan |
|---|---|---|
| `xlsx` | `app/admin/tambahsiswa/page.tsx`, `app/admin/tambahpanitia/page.tsx` (import statis) | Dipakai. Bundle berat ter-load di halaman admin impor (lalu lintas rendah). |
| `exceljs` | `lib/exportAbsensi.ts` (server) | Dipakai server-side. Tidak masuk bundle klien. |
| `qrcode` | `app/rohis/pageqr/page.tsx`, `app/admin/generate-qr/page.tsx` | Inti halaman QR. |
| `@zxing/library` | `app/user/scan/page.tsx` | Inti halaman scan siswa. |
| `sharp` | `app/api/absensi/export/route.ts` (server) | Dipakai server-side (resize logo XLSX). Tidak masuk bundle klien. |
| `jszip` | **Tidak ada import langsung** di source | Hanya deklarasi + transitive (mis. via `exceljs`). |
| `xlsx-js-style` | **Tidak ada import** di source | Terindikasi **tidak terpakai**. |

**Keputusan:** tidak ada dependency yang dihapus/diganti pada tahap ini (sesuai aturan: jangan hapus yang masih dipakai / ganti tanpa uji). `jszip` & `xlsx-js-style` dicatat sebagai **kandidat pembersihan** (lihat Rekomendasi). `output: "standalone"` **tidak** dievaluasi/diubah karena format deployment hosting belum terverifikasi.

---

## 8. Risiko Perubahan

| Risiko | Mitigasi |
|---|---|
| Angka statistik berubah | Rumus dipertahankan identik (`tidak = total − (hadir+berhalangan)`); hanya sumber data yang berubah (agregat SQL). |
| Waktu hari tanpa baris absensi | Map `dailyByDate.get()` → default 0, sama seperti `filter().length`. |
| Frontend salah membaca bentuk paginasi recent | Kode menangani **array** maupun `{ data: [...] }`. |
| `today` tidak sinkron timezone | Dikirim dari klien memakai tanggal lokal WIB (sama seperti `todayStr` lama). |
| Efek berjalan ulang | Dep `[todayStr]` stabil dalam satu hari (string, `Object.is`) → tidak re-fetch selama hari sama. |
| Panitia kehilangan akses | Endpoint memakai `requireAdminOrPanitiaSession()` — peran yang sama seperti sebelum optimasi. |

---

## 9. Test yang Dijalankan

| Test | Perintah | Exit | Hasil |
|---|---|---|---|
| TypeScript typecheck | `npm run typecheck` | 0 | PASS |
| ESLint (file diubah + file baru) | `npx eslint app/admin/dashboard/page.tsx app/api/absensi/summary/route.ts` | 0 | PASS (0 warning, tanpa `eslint-disable`) |
| Vitest | `npm run test` | 0 | **14 file / 124 test PASS** |

Termasuk `lib/api-authorization.test.ts` (9 test: otorisasi HTTP route handler, 403).

**Belum dijalankan (BLOCKED / NOT TESTED):**
- Verifikasi runtime dashboard (login admin/panitia, angka chart & "Per Kelas", panel "Absen Terbaru", loading/error state, tampilan mobile) — butuh app + DB aktif.
- Pengukuran payload/latency/memory nyata sebelum-sesudah.
- Uji hasil `/api/absensi/summary` terhadap data produksi (butuh DB).
- Playwright E2E.

---

## 10. Hasil Aktual

- 1 file diubah (`app/admin/dashboard/page.tsx`), 1 file baru (`app/api/absensi/summary/route.ts`).
- Typecheck ✅, ESLint ✅ (0 warning), 124 unit test ✅.
- Tidak menyentuh otorisasi dashboard, transaksi absensi, unique constraint, atau validasi keamanan.
- Tidak ada DDL/DML dijalankan.

---

## 11. Benchmark Sebelum dan Sesudah

### 11.1 Analisis statis (per 1× buka dashboard)

| Metrik | Sebelum | Sesudah | Perubahan |
|---|---|---|---|
| Jumlah request paralel | 5 | 4 | **−1** (2 fetch sia-sia dihapus, 1 summary + 1 recent ditambah) |
| Baris absensi di respons | sampai **2000** (JOIN `users`/baris) | ≤ (jumlah hari + jumlah kelas) ≈ **≤ ~40** + 10 recent | **≈ −97% baris absensi** |
| Estimasi payload absensi | ~300–400 KB (2000 baris + JOIN) | ~3–5 KB | **≈ −98%** |
| Agregasi di klien | O(n × hari) + O(n × kelas) | O(hari) + O(kelas) | dari ribuan operasi → puluhan |
| Akurasi statistik pada data besar | berpotensi terpotong cap 2000 | akurat (SQL `SUM`) | **membaik** |
| Fetch `/api/admin`, `/api/panitia` | 2 request | 0 | dihapus |

**Catatan:** berbasis analisis kode, bukan pengukuran runtime.

### 11.2 Pengukuran runtime

**BLOCKED / NOT TESTED** — tanpa staging/DB aktif; dilarang uji beban di produksi.

---

## 12. Database yang Berubah

**Tidak ada.** Tidak ada DDL/DML dijalankan.

---

## 13. Migration yang Dibuat

**Tidak ada** pada P7.4. Query agregasi baru memanfaatkan index yang sudah ada (`idx_tanggal (tanggal)`, `idx_tanggal_status (tanggal, status)`). Bila EXPLAIN staging menunjukkan kebutuhan lain, akan dibuat migration terpisah.

---

## 14. Hal yang Belum Diverifikasi

- Angka dashboard aktual (chart & "Per Kelas") terhadap data nyata — harus dibandingkan sebelum/sesudah pada staging.
- Efek `LIMIT`/`GROUP BY` terhadap waktu eksekusi nyata (EXPLAIN).
- Perilaku dashboard bagi peran **panitia** (akses `summary`) di runtime.
- Pengukuran memory Node.js & payload HTTP nyata.

---

## 15. Residual Risk

1. **Jumlah statement naik tipis** (agregasi + recent paginated) walaupun baris turun drastis. Bila terbukti signifikan di staging, `recent` bisa digabung ke endpoint summary.
2. **Mode "Minggu Ini" lintas bulan** menambah beberapa hari ke rentang fetch (tetap sangat kecil).
3. **`/api/users` (~500 baris)** masih diambil penuh untuk `total` per kelas & total siswa. Bila perlu, `total` per kelas bisa dipindah ke agregasi SQL pada iterasi berikutnya.
4. **`jszip` / `xlsx-js-style`** masih terdeklarasi walau (terindikasi) tak terpakai — belum dihapus demi kehati-hatian.
5. Semua klaim runtime masih **NOT TESTED**.

---

## 16. Rekomendasi Tahap Selanjutnya

1. Verifikasi dashboard di staging: bandingkan angka chart & "Per Kelas" sebelum/sesudah dengan data nyata.
2. (Opsional) Pindahkan `total` per kelas ke SQL (`GROUP BY users.kelas`) untuk menghapus fetch `/api/users` penuh.
3. (Opsional) Lazy-load `xlsx` (dynamic import) di halaman impor admin bila pengukuran bundle menunjukkannya bermanfaat.
4. (Opsional, perlu persetujuan) Bersihkan `jszip` & `xlsx-js-style` dari `package.json` setelah konfirmasi tak ada pemakaian transitif yang bergantung padanya.
5. **Lanjut ke P7.5 — MySQL Connection Pool Optimization** (`lib/db.ts`, default `connectionLimit`).

---

## 17. Git Diff

```
app/admin/dashboard/page.tsx        (M)  hapus 2 fetch sia-sia; agregasi SQL; recent 10 baris
app/api/absensi/summary/route.ts    (A)  endpoint agregasi baru (GROUP BY)
```

Tidak ada pekerjaan pengguna yang belum di-commit yang tertimpa/dihapus.

---

**Status: PARTIALLY VERIFIED**
Kode + regression test lokal: **VERIFIED**. Verifikasi runtime/staging & benchmark: **BLOCKED / NOT TESTED**.
