# P7.5 — MYSQL CONNECTION POOL OPTIMIZATION

**Proyek:** Absen Rohis (Next.js 16 App Router · React 19 · TypeScript · MySQL 8)
**Target beban:** 500 siswa bersamaan + 10 panitia
**Hosting:** 1 Core CPU · 1 GB RAM · 5 GB SSD (shared hosting, tanpa SSH/cPanel)
**Tanggal:** 2026-12-02
**Status keseluruhan:** **PARTIALLY VERIFIED**
(Perubahan kode + unit test pool config **VERIFIED**; pengukuran runtime/produksi **BLOCKED / NOT TESTED**.)

Prioritas: **STABILITAS > KEAMANAN > KONSISTENSI DATA > EFISIENSI RESOURCE > KECEPATAN**

---

## 1. Tujuan

Mencegah koneksi database berlebihan pada hosting dengan batas resource rendah, memastikan koneksi selalu dilepas, transaksi selalu COMMIT/ROLLBACK, dan error koneksi tidak menjatuhkan aplikasi — **tanpa** menurunkan `connectionLimit` secara membabi buta.

---

## 2. Kondisi Awal

`lib/db.ts` sudah env-driven untuk `connectionLimit` (default 50) & `queueLimit` (default 5000):

```ts
connectionLimit,
maxIdle: Math.min(connectionLimit, 50), // ← dengan limit 50 → maxIdle = 50
idleTimeout: 60000,
queueLimit,
enableKeepAlive: true,
keepAliveInitialDelay: 10000,
connectTimeout: 10000,
```

Temuan P7.1: `connectionLimit` default 50 berpotensi melampaui `max_connections` akun shared hosting (sering 10–25).

---

## 3. File yang Diperiksa

**Diperiksa & diubah:**
- `lib/db.ts`
- `.env.example`
- `docs/DEPLOYMENT.md`

**File baru:**
- `lib/db.pool-config.test.ts` (9 unit test)

**Diperiksa (tidak diubah):**
- `lib/supabaseServer.ts` (adapter query — memakai `getPool()` yang sama)
- `lib/cost-guard.ts` (cron lock via `query()`, bukan koneksi yang ditahan)
- `app/api/**` (pemakaian `query()` / `withTransaction`)
- `node_modules/mysql2/lib/base/pool.js`, `lib/pool_config.js` (perilaku pool)
- `node_modules/mysql2/typings/mysql/lib/Pool.d.ts` (opsi yang didukung)

---

## 4. Temuan

### 4.1 TIDAK ada pool ganda (baik)

- Hanya **satu** `mysql.createPool` di seluruh source: `lib/db.ts`.
- `lib/supabaseServer.ts` memakai `getPool()` yang sama (bukan pool terpisah) → **tidak ada penggandaan koneksi**.
- `scripts/p61-benchmark-harness.mjs` memakai `createConnection` (script benchmark, bukan runtime aplikasi).

### 4.2 Tidak ada kebocoran koneksi eksplisit (baik)

- `getConnection()` hanya dipanggil di `withTransaction`, dan selalu `conn.release()` di `finally` (termasuk jalur ROLLBACK).
- Cron lock (`cost-guard.ts`) memakai `query()` (bukan koneksi yang ditahan) → tidak menyimpan koneksi.

### 4.3 **BUG RESOURCE: reaper koneksi idle MATI (temuan utama)**

Di mysql2, reaper koneksi idle **hanya dibuat jika `maxIdle < connectionLimit`**:

```js
// node_modules/mysql2/lib/base/pool.js:49
if (this.config.maxIdle < this.config.connectionLimit) {
  this._removeIdleTimeoutConnections()   // timer pembersih idle
}
```

Karena konfigurasi lama menetapkan `maxIdle = connectionLimit` (50), kondisi tersebut **false** → timer pembersih **tidak pernah aktif**. Akibatnya:

- Setelah burst, sampai **50 koneksi idle** tetap terbuka **selamanya** (tidak pernah ditutup).
- Di shared hosting, ini memboroskan alokasi koneksi/thread MySQL dan menghambat aplikasi lain / melampaui batas akun.

### 4.4 `acquireTimeout` tidak didukung native

`node_modules/mysql2/typings/mysql/lib/Pool.d.ts` (`PoolOptions`) **tidak** memiliki `acquireTimeout`. Penantian koneksi dikendalikan oleh `waitForConnections` + `queueLimit` + `connectTimeout`. (dilihat di §7)

---

## 5. Perubahan yang Dilakukan

### 5.1 `lib/db.ts` — fungsi murni `resolvePoolConfig()` + reaper idle

- Logika resolusi konfigurasi diekstrak menjadi **fungsi murni** `resolvePoolConfig(env)` (agar dapat diuji tanpa MySQL).
- **`maxIdle` dipisah dari `connectionLimit`**:
  - Default: `Math.min(10, connectionLimit - 1)`.
  - **Wajib `< connectionLimit`** agar reaper idle aktif: `maxIdle = Math.min(desired, connectionLimit - 1)`.
  - `connectionLimit` **TIDAK diturunkan** (default tetap 50) sesuai instruksi; hanya steady-state idle yang dikecilkan.
- Env baru (semua opsional, di-clamp aman):
  - `MYSQL_MAX_IDLE` (default 10, di-clamp `< connectionLimit`)
  - `MYSQL_IDLE_TIMEOUT_MS` (default 60000, minimal 1000)
  - `MYSQL_CONNECT_TIMEOUT_MS` (default 10000)
- Log pool menampilkan konfigurasi terpakai (tanpa kredensial) untuk operasional.

```ts
const { connectionLimit, maxIdle, idleTimeout, queueLimit, connectTimeout } =
  resolvePoolConfig()

const newPool = mysql.createPool({
  // ...
  connectionLimit, // kapasitas burst (TIDAK diturunkan)
  maxIdle,         // < connectionLimit → reaper idle AKTIF
  idleTimeout,
  queueLimit,
  connectTimeout,
  // ... (waitForConnections, keepAlive, timezone, dateStrings, dll tidak berubah)
})
```

### 5.2 `.env.example` & `docs/DEPLOYMENT.md`

Menambah/mendokumentasikan `MYSQL_CONNECTION_LIMIT`, `MYSQL_MAX_IDLE`, `MYSQL_IDLE_TIMEOUT_MS`, `MYSQL_QUEUE_LIMIT`, `MYSQL_CONNECT_TIMEOUT_MS` beserta catatan bahwa `MYSQL_MAX_IDLE` harus `<` `MYSQL_CONNECTION_LIMIT`.

---

## 6. Alasan Teknis

- **Sejalan dengan instruksi pengguna:** `connectionLimit` **tidak** diturunkan dari 50 → 10/15. Kita hanya mengaktifkan pembersihan koneksi idle, sehingga **kapasitas burst tetap sama** (dapat naik sampai 50) tetapi **steady-state** turun ke ≤10.
- **Perbaikan nyata pada bug**: mengaktifkan reaper idle yang sebelumnya mati (bukti kode mysql2 §4.3).
- **Env-driven + clamp aman**: nilai produksi bisa diselaraskan teknisi hosting tanpa mengubah kode; clamp mencegah konfigurasi yang mematikan reaper atau nilai negatif.
- **Tidak mengubah** `waitForConnections`, keep-alive, timezone, `dateStrings`, transaksi, atau jalur query — meminimalkan risiko.

---

## 7. Evaluasi Opsi Pool (P7.5 §3)

| Opsi | Keputusan | Alasan |
|---|---|---|
| `connectionLimit` | **Tidak diubah** (default 50, env-driven) | Butuh `max_connections` provider (§9). Jangan diturunkan tanpa data. |
| `maxIdle` | **Diubah** → default 10 (< limit) | Mengaktifkan reaper idle yang tadinya mati. |
| `idleTimeout` | 60000 (env-driven) | Wajar; koneksi idle ditutup setelah 60s. |
| `queueLimit` | 5000 (env-driven) | Kendali antrean; nilai final ditentukan saat staging. |
| `connectTimeout` | 10000 (env-driven) | Gagal cepat bila DB tidak terjangkau. |
| Acquire timeout | **Tidak diimplementasi** | mysql2 tidak mendukung native; menambah `Promise.race` berisiko (koneksi bisa tetap diambil setelah timeout). Diukur dulu di staging (§11.2). |
| Query timeout | **Tidak diimplementasi** | Belum ada bukti kebutuhan; hindari kompleksitas tanpa pengukuran. |
| `resetOnRelease` | **Tidak diaktifkan** | Butuh MySQL 5.7.3+ (versi provider belum diverifikasi) + overhead per-release. |
| Pool besar sebagai solusi concurrency | **Ditolak** | Tidak menyelesaikan bottleneck; menambah beban DB. |

---

## 8. Risiko Perubahan

| Risiko | Mitigasi |
|---|---|
| Koneksi sering dibuka ulang (churn) bila trafik sepi | Hanya koneksi idle > `idleTimeout`/di luar `maxIdle` yang ditutup; sisa ≤10 tetap hangat. Biaya reconnect kecil. |
| `maxIdle` di-set ≥ limit dari env | Di-clamp otomatis ke `connectionLimit - 1` (reaper tetap aktif). |
| `connectionLimit` tetap 50 masih > `max_connections` host | Ditandai NOT VERIFIED + daftar pertanyaan provider (§9). Env-tunable tanpa ubah kode. |
| Perubahan perilaku pool | Tidak mengubah `waitForConnections`, keep-alive, timezone, transaksi; hanya jumlah koneksi idle. |

---

## 9. Yang Perlu Ditanyakan ke Teknisi/Provider Hosting (WAJIB)

1. Berapa nilai `max_connections` MySQL untuk akun/database aplikasi ini?
2. Berapa batas koneksi simultan per user DB (bukan hanya per server)?
3. Apakah ada connection proxy/pooler (mis. ProxySQL) di depan MySQL?
4. Berapa jumlah proses/instance aplikasi yang berjalan (1 proses `next start`, atau lebih)?
5. Apakah ada aplikasi lain yang memakai database ini?
6. Berapa RAM/thread MySQL yang dialokasikan per koneksi?
7. Apakah ada batas `max_user_connections`?

Sampai jawaban diterima, **`MYSQL_CONNECTION_LIMIT` produksi = NOT VERIFIED**.

---

## 10. Test yang Dijalankan

| Test | Perintah | Exit | Hasil |
|---|---|---|---|
| TypeScript typecheck | `npm run typecheck` | 0 | PASS |
| ESLint (file berubah/baru) | `npx eslint lib/db.ts lib/db.pool-config.test.ts` | 0 | PASS (0 warning) |
| Vitest | `npm run test` | 0 | **15 file / 133 test PASS** (sebelumnya 124; +9 test baru) |

Unit test baru `lib/db.pool-config.test.ts` (9 test) memverifikasi:
- default `connectionLimit=50, maxIdle=10` (< limit → reaper aktif);
- invarian `maxIdle < connectionLimit` untuk limit 1/2/3/10/15/50/100;
- `connectionLimit=1` → `maxIdle=0` (tidak negatif);
- `MYSQL_MAX_IDLE` ≥ limit di-clamp ke `limit-1`;
- `MYSQL_MAX_IDLE` valid dipakai apa adanya;
- cap `connectionLimit` ≤ 500;
- input tidak valid → default aman;
- override `idleTimeout`/`queueLimit`/`connectTimeout` dipakai;
- `idleTimeout < 1000` → default.

Bukti runtime dari suite: `[DB] Pool MySQL dibuat: db=absen_rohis, connectionLimit=50, maxIdle=10, idleTimeout=60000ms, queueLimit=5000, connectTimeout=10000ms`.

**Belum dijalankan (BLOCKED / NOT TESTED — butuh MySQL/staging):**
- Koneksi normal/gagal, DB tidak tersedia, recovery setelah gagal.
- Banyak request bersamaan & transaksi bersamaan (rollback, pool penuh).
- Deteksi `Too many connections` / connection timeout / connection leak.
- Pengukuran jumlah koneksi MySQL nyata sebelum/sesudah.

---

## 11. Hasil Aktual

- `lib/db.ts`: +fungsi murni `resolvePoolConfig()`; `maxIdle` dipisah dari `connectionLimit` (default 10) → reaper idle aktif; 3 env knob baru.
- `.env.example` & `docs/DEPLOYMENT.md`: dokumentasi env.
- `lib/db.pool-config.test.ts`: 9 test baru.
- Typecheck ✅, ESLint ✅, **133 test ✅**.
- Tidak menyentuh transaksi, otorisasi, atau integritas data.

---

## 12. Benchmark Sebelum dan Sesudah

### 12.1 Analisis statis

| Metrik | Sebelum | Sesudah | Catatan |
|---|---|---|---|
| `connectionLimit` (peak) | 50 | 50 | **tidak diubah** (instruksi) |
| `maxIdle` | 50 (= limit) | 10 (< limit) | mengaktifkan reaper |
| Reaper idle aktif? | **TIDAK** | **YA** | bukti `mysql2/lib/base/pool.js:49` |
| Koneksi idle steady-state | sampai 50, permanen | ≤10 (sisanya ditutup setelah 60s) | resource MySQL turun |
| `idleTimeout` | 60000 | 60000 (env) | — |
| `queueLimit` / `connectTimeout` | 5000 / 10000 | 5000 / 10000 (env) | — |

**Perkiraan:** pada kondisi sepi, koneksi MySQL idle turun dari ~50 → ≤10 (≈ **−80%**). Berbasis analisis kode, bukan pengukuran runtime.

### 12.2 Pengukuran runtime

**BLOCKED / NOT TESTED** — tanpa MySQL/staging; dilarang uji beban di produksi.

---

## 13. Database yang Berubah

**Tidak ada.** Tidak ada DDL/DML.

---

## 14. Migration yang Dibuat

**Tidak ada** (P7.5 hanya menyentuh konfigurasi pool aplikasi).

---

## 15. Hal yang Belum Diverifikasi

- `max_connections` aktual provider & kecocokan `MYSQL_CONNECTION_LIMIT` produksi.
- Jumlah proses aplikasi (asumsi 1 proses = 1 pool → **belum diverifikasi**).
- Perilaku nyata saat pool penuh / DB down / recovery.
- Efektivitas reaper idle pada trafik nyata (jumlah koneksi MySQL sebelum/sesudah).

---

## 16. Residual Risk

1. **`connectionLimit` default 50** masih berpotensi > batas host → **NOT VERIFIED** sampai jawaban provider (§9).
2. **Reconnect churn** setelah idle tapering (dampak kecil, perlu diukur di staging).
3. **`acquireTimeout` belum ada** → bila DB lambat & pool penuh, request bisa menunggu lama (dibatasi `queueLimit`). Diukur dulu di staging.
4. **`queueLimit` 5000** belum dikalibrasi terhadap RAM 1 GB pada burst nyata.

---

## 17. Rekomendasi Tahap Selanjutnya

1. Kirim daftar pertanyaan §9 ke teknisi hosting; set `MYSQL_CONNECTION_LIMIT` sesuai `max_connections` (mis. di bawah batas akun).
2. Uji di staging: pool penuh, DB down, recovery, dan ukur jumlah koneksi MySQL saat idle vs burst.
3. Pertimbangkan acquire timeout bila staging menunjukkan penantian panjang.
4. **Lanjut ke P7.6 — Monitoring, Logging & Resource Management** (`lib/request-metrics.ts`, agregasi `GROUP BY`, emergency `DISABLE_REQUEST_METRICS=1`).
5. Setelah P7.6, lakukan **satu putaran pengujian gabungan di staging** untuk memastikan seluruh optimasi bekerja bersama (P7.7).

---

## 18. Git Diff

```
lib/db.ts                       (M)  resolvePoolConfig() + maxIdle<connectionLimit (reaper idle)
lib/db.pool-config.test.ts      (A)  9 unit test konfigurasi pool
.env.example                    (M)  dokumentasi env pool baru
docs/DEPLOYMENT.md              (M)  dokumentasi env pool baru
```

Tidak ada pekerjaan pengguna yang belum di-commit yang tertimpa/dihapus.

---

**Status: PARTIALLY VERIFIED**
Kode + unit test konfigurasi pool: **VERIFIED**. Verifikasi runtime/staging & nilai produksi (`max_connections`): **BLOCKED / NOT VERIFIED**.
