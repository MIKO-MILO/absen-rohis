# P7.3 — ABSENSI API OPTIMIZATION

**Proyek:** Absen Rohis (Next.js 16 App Router · React 19 · TypeScript · MySQL)
**Target beban:** 500 siswa bersamaan + 10 panitia
**Hosting:** 1 Core CPU · 1 GB RAM · 5 GB SSD
**Tanggal:** 2026-12-02
**Status keseluruhan:** **PARTIALLY VERIFIED**
(Perubahan kode + regression test lokal **VERIFIED**; benchmark staging & EXPLAIN index **BLOCKED / NOT TESTED**.)

Prioritas: **STABILITAS > KEAMANAN > KONSISTENSI DATA > EFISIENSI RESOURCE > KECEPATAN**

---

## 1. Tujuan

Mengurangi pengambilan data absensi yang terlalu besar — terutama jalur **monitoring/polling panitia** — tanpa menghilangkan kemampuan melihat riwayat yang memang dibutuhkan.

---

## 2. Kondisi Awal

| Endpoint / Pemakai | Pola pemanggilan | Masalah |
|---|---|---|
| `GET /api/absensi?panitia_id=N` (halaman QR panitia, `app/rohis/pageqr/page.tsx`) | polling tiap 5 detik | Tanpa filter tanggal, tanpa limit → server menyiapkan hingga batas `HARD_LIST_LIMIT=5000` (lalu dipotong `capResponseItems` → 2000) baris **plus JOIN `users`**, padahal UI hanya memakai **5 baris terbaru**. |
| `GET /api/absensi` (`app/admin/absen/page.tsx`) | 1× saat load | Butuh daftar penuh (client-side filter/pagination). |
| `GET /api/absensi?tanggal=` (`app/admin/monitoring/page.tsx`) | polling tiap 30 detik | Sudah terfilter 1 hari. |
| `GET /api/absensi?panitia_id=N` (`app/rohis/home/page.tsx`) | 1× saat load | Riwayat panitia (butuh history). |
| `GET /api/absensi/today?user_id=` | sesuai kebutuhan | Sudah efisien (1 query terindeks). |
| `GET /api/absensi/export` | manual | Sudah dibungkus Cost Guard (cap baris/tanggal). |
| `GET /api/absensi/auto-mark-tidak-hadir` | manual/cron | Sudah dibungkus Cost Guard + circuit breaker. |

Index `absensi` yang sudah ada (dari `database/migration.sql` + `backups/*`):
`uq_user_tanggal (user_id, tanggal)`, `idx_tanggal (tanggal)`, `idx_tanggal_status (tanggal, status)`, `idx_panitia_id (panitia_id)`, `idx_panitia_created (panitia_id, created_at)`, `fk_absensi_admin (admin_id)`.

---

## 3. File yang Diperiksa

**Diperiksa & diubah:**
- `app/api/absensi/route.ts`
- `app/rohis/pageqr/page.tsx`

**Diperiksa (tidak diubah):**
- `app/api/absensi/today/route.ts`
- `app/api/absensi/export/route.ts`
- `app/api/absensi/auto-mark-tidak-hadir/route.ts`
- `app/api/absensi/[id]/route.ts`
- `app/admin/absen/page.tsx`, `app/admin/monitoring/page.tsx`, `app/rohis/home/page.tsx`, `app/user/home/page.tsx`, `app/admin/dashboard/page.tsx`
- `lib/cost-safety.ts`, `lib/cost-guard.ts`, `lib/supabaseServer.ts`
- `database/migration.sql`, `database/migration_p2_integrity.sql`, `migrations/011-mysql-performance-indexes.sql`

**File baru:**
- `database/migration_p7_absensi_indexes.sql` (migration index — **belum dijalankan**).

---

## 4. Temuan

1. **Query live-feed tidak terfilter tanggal/limit.** `/api/absensi?panitia_id=` pada halaman QR menarik riwayat penuh (dipotong 2000) tiap 5 detik, sementara UI hanya menampilkan 5 terbaru. Ini pemborosan byte + JOIN + sorting.
2. **Param `tanggal` sudah didukung server** (`eq("tanggal", ...)`) dan **pagination sudah ada** (`page`/`limit`) — jadi optimasi tidak perlu menambah endpoint baru.
3. **Urutan kurang deterministik.** Order hanya `tanggal DESC, waktu DESC`; bila `(tanggal, waktu)` kembar, pagination berpotensi tidak stabil (baris bisa terlewat/duplikat antar halaman).
4. **Index sudah memadai** untuk kebanyakan query: `absensi(tanggal)` dan `absensi(user_id, tanggal)` sudah ada. Namun belum ada composite **`(panitia_id, tanggal)`** yang ideal untuk query live-feed di atas.
5. **Endpoint lain sudah efisien**: `today` (1 query terindeks), `export` & `auto-mark` (dibungkus Cost Guard).

---

## 5. Perubahan yang Dilakukan

### 5.1 `app/api/absensi/route.ts`
Menambah **tie-breaker `id`** agar urutan deterministik untuk pagination:

```ts
// Urutan deterministik: tambah `id` sebagai tie-breaker agar pagination
// tidak menghasilkan baris hilang/duplikat saat (tanggal, waktu) kembar.
listQuery = listQuery
  .order("tanggal", { ascending: false })
  .order("waktu", { ascending: false })
  .order("id", { ascending: false })
```

### 5.2 `app/rohis/pageqr/page.tsx`
Live-feed QR kini memakai **filter tanggal hari ini (WIB) + pagination limit 5**, dan menangani bentuk respons paginasi:

```ts
const today = toWIBLocalDateString(new Date())
const res = await fetch(
  `/api/absensi?panitia_id=${session.id}&tanggal=${today}&page=1&limit=5`,
  { credentials: "include" }
)
if (!res.ok) return

const payload = await res.json()
const rows: AbsensiResponse[] = Array.isArray(payload)
  ? (payload as AbsensiResponse[])
  : Array.isArray(payload?.data)
    ? (payload.data as AbsensiResponse[])
    : []
const latest = rows.sort(/* terbaru dulu */).slice(0, 5).map(/* ... */)
```

Import: `import { toWIBLocalDateString } from "@/lib/qr-time"`.

### 5.3 `database/migration_p7_absensi_indexes.sql` (BARU — belum dijalankan)
Migration idempotent untuk composite index `idx_absensi_panitia_tanggal (panitia_id, tanggal)` yang dibutuhkan query live-feed. **Tidak dijalankan** (produksi tidak diubah).

---

## 6. Alasan Teknis

- **Filter tanggal hari ini** memangkas baris dari seluruh riwayat → hanya baris hari ini untuk panitia tsb. Untuk live feed ini semantiknya benar (QR aktif untuk hari ini).
- **Pagination `limit=5`** memangkas payload hingga ~5 baris (dari sampai ~2000), sekaligus membuat MySQL berhenti lebih awal (`LIMIT` + `ORDER BY`).
- **Respons tetap kompatibel** karena frontend menerima array **maupun** objek paginasi (`payload.data`) — jadi tidak memutus pemakai lain bila ada yang memakai `limit`.
- **Tie-breaker `id`** menjamin determinisme pagination tanpa mengubah kueri non-paginated (order mengikat ke prefix `tanggal, waktu`, jadi hasil daftar tetap sama).
- **Index dievaluasi, bukan ditambah membabi buta.** `absensi(tanggal)` & `absensi(user_id, tanggal)` sudah ada; yang benar-benar kurang adalah `(panitia_id, tanggal)` untuk query live-feed → dibuat sebagai migration yang harus diverifikasi via EXPLAIN dulu.

**Trade-off jujur:** paginasi menambah **1 query COUNT** (`head:true`, terindeks `panitia_id`) per request. Biaya ini kecil dibanding penghematan payload+JOIN (menyusut dari ~2000 baris ke ≤5 baris).

---

## 7. Risiko Perubahan

| Risiko | Mitigasi |
|---|---|
| Live feed kehilangan riwayat hari sebelumnya | Disengaja — feed hanya untuk sesi QR hari ini; riwayat penuh tetap di `rohis/home`. |
| Frontend tidak mengenali bentuk paginasi | Sudah menangani `Array` dan `payload.data`. |
| Extra COUNT query | Terindeks `idx_panitia_id`; jauh lebih murah dari JOIN 2000 baris. |
| Tie-breaker `id` mengubah urutan | Hanya mengikat kasus `(tanggal, waktu)` kembar; hasil fungsional sama. |

---

## 8. Test yang Dijalankan

| Test | Perintah | Exit | Hasil |
|---|---|---|---|
| TypeScript typecheck | `npm run typecheck` | 0 | PASS |
| ESLint (2 file diubah) | `npx eslint app/api/absensi/route.ts app/rohis/pageqr/page.tsx` | 0 | PASS |
| Vitest | `npm run test` | 0 | **14 file / 124 test PASS** |

Termasuk `lib/api-authorization.test.ts` (9 test) yang menguji otorisasi `GET /api/absensi` (siswa/panitia vs data orang lain, 403).

**Belum dijalankan (BLOCKED):**
- Verifikasi runtime filter tanggal + pagination di staging.
- `EXPLAIN` untuk membuktikan kebutuhan `idx_absensi_panitia_tanggal`.
- Uji data hari ini, tanggal lain, limit maksimum, parameter invalid, dan tidak ada baris hilang/duplikat (butuh DB aktif).

---

## 9. Hasil Aktual

- 2 file diubah, lolos typecheck, ESLint, dan 124 unit test.
- Tidak ada perubahan pada authorization, transaksi absensi, unique constraint, atau validasi.
- 1 migration index dibuat (**belum dijalankan**).

---

## 10. Benchmark Sebelum dan Sesudah

### 10.1 Analisis statis (10 panitia, tab aktif)

| Metrik | Sebelum | Sesudah | Perubahan |
|---|---|---|---|
| Query filter | `panitia_id` saja | `panitia_id + tanggal` | lebih selektif |
| Batas baris per respons | sampai 2000 (setelah cap) | ≤5 | **≈ −99,75%** |
| Bentuk query | 1 kueri (scan + JOIN + sort) | 2 kueri (count + list limit 5) | +1 count terindeks |
| Request per menit (10 panitia) | 120 | 120 | sama |
| Estimasi byte payload (kasar) | besar (JOIN ×~2000 baris) | sangat kecil (JOIN ×≤5 baris) | turun drastis |

**Catatan:** angka berbasis analisis kode, bukan pengukuran runtime.

### 10.2 Pengukuran runtime

**BLOCKED / NOT TESTED** — tanpa staging/DB aktif; dilarang uji beban di produksi.

---

## 11. Database yang Berubah

**Tidak ada.** Tidak ada DDL/DML dijalankan ke database mana pun.

---

## 12. Migration yang Dibuat

`database/migration_p7_absensi_indexes.sql` — menambah `idx_absensi_panitia_tanggal (panitia_id, tanggal)` secara idempotent (guard `information_schema`), lengkap dengan komentar rollback.

**Status: BELUM DIJALANKAN.** Harus diverifikasi via `EXPLAIN` di staging lebih dulu (target: `type=ref`, tanpa filesort besar), dan dampak index terhadap INSERT/UPDATE absensi dikonfirmasi.

---

## 13. Hal yang Belum Diverifikasi

- Perilaku nyata filter `tanggal` + pagination pada live feed di staging.
- Efektivitas `idx_absensi_panitia_tanggal` melalui `EXPLAIN`.
- Tidak ada baris hilang/duplikat pada pagination (integritas).
- Dampak terhadap `/api/absensi` non-paginated (admin absen) — masih dibatasi cap 2000 baris (perilaku lama, tidak diubah).

---

## 14. Residual Risk

1. **`/api/absensi` tanpa pagination masih dibatasi cap 2000 baris** (`capResponseItems`). Untuk data absensi lintas-hari yang besar, halaman admin absen berpotensi hanya menampilkan 2000 baris terbaru. Ini perilaku lama — perlu keputusan terpisah untuk adopsi pagination di halaman admin absen.
2. **Index baru belum diverifikasi** — bisa jadi tidak efisien bila `panitia_id` ber-cardinality rendah; harus dikonfirmasi via EXPLAIN.
3. **`app/rohis/home`** tetap menarik riwayat panitia tanpa batas tanggal (satu kali load). Bila riwayat tumbuh besar, pertimbangkan paginasi (belum diubah agar history tidak hilang).

---

## 15. Rekomendasi Tahap Selanjutnya

1. Jalankan `EXPLAIN` dan benchmark staging; bila cocok, terapkan migration index pada staging → produksi (dengan persetujuan eksplisit).
2. **Lanjut ke P7.4 — Dashboard & Frontend Data Optimization:** `app/admin/dashboard/page.tsx` mengambil beberapa daftar besar (termasuk `/api/absensi` penuh) hanya untuk statistik → beralih ke agregasi SQL (`COUNT`/`GROUP BY`).
3. Pertimbangkan paginasi server untuk halaman admin absen (`/api/absensi` non-paginated) agar tidak ada data terpotong.
4. Pertahankan pemantauan fokus ke polling panitia; jalur scan siswa tidak berubah.

---

## 16. Git Diff

```
app/api/absensi/route.ts              (order tie-breaker `id`)
app/rohis/pageqr/page.tsx             (filter tanggal + pagination limit 5)
database/migration_p7_absensi_indexes.sql   (BARU, belum dijalankan)
```

Tidak ada pekerjaan pengguna yang belum di-commit yang tertimpa/dihapus.

---

**Status: PARTIALLY VERIFIED**
Kode + regression test lokal: **VERIFIED**. Uji runtime/staging + EXPLAIN index: **BLOCKED / NOT TESTED**.
