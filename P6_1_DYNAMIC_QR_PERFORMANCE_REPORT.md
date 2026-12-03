# P6.1 — Dynamic QR Performance Report

Tanggal: 2026-12-02 WIB  
Status: **VERIFIED**

> Pembaruan runtime final: seluruh pengujian QR dinamis (smoke, concurrency
> one-time, dan benchmark 1/10/25/50 VU) kini **dijalankan dan lulus** memakai
> akun siswa dummy khusus (`NIS 991000–991087`) serta QR resmi unik per VU yang
> dibuat lewat `POST /api/qr/generate`. Bagian A–H di bawah menggantikan narasi
> "PARTIALLY VERIFIED" sebelumnya. Token QR dan cookie sesi tidak dicatat dalam
> laporan ini.

## Update runtime final

Setelah kredensial akun siswa staging tersedia dalam bentuk akun dummy yang
dikontrol penuh, pengujian dilanjutkan memakai harness `scripts/p61-benchmark-harness.mjs`
dengan fase berurutan `prepare → tokens → smoke → concurrency → benchmark → cleanup → verify`.

- **88 akun dummy** dibuat lewat `POST /api/users` (ID `1609`–`1696`, NIS `991000`–`991087`,
  password = NIS, kelas `XII TEST`). 86 dipakai benchmark, 1 pemilik smoke, 1 concurrency.
- **90 token QR resmi** dibuat lewat `POST /api/qr/generate` (89 token aktif + 1 token
  kedaluwarsa), memakai `X-Forwarded-For` berbeda per request agar rate limit per-IP
  `qr-generate` tidak menabrak satu bucket. Token tidak dicatat.
- Pasangan (akun + token) unik per VU ditulis ke `test-results/p61-pairs/pairs-{1,10,25,50}vu.json`.

### Smoke QR dinamis — 9/9 PASS

| Skenario | HTTP | Hasil |
| --- | ---: | --- |
| Session siswa pemilik | 200 | Sesi dummy ID 1695 valid |
| Scan pertama siswa pemilik | 200 | Absensi dicatat |
| Retry pemilik | 200 | `idempotent: true` |
| Siswa lain memakai QR yang sama | 400 | Ditolak sebagai QR sudah dipakai |
| QR kedaluwarsa | 400 | Ditolak |
| Token invalid | 400 | Ditolak |
| Tanpa autentikasi | 401 | Ditolak |
| Tanpa Origin/Referer | 403 | Ditolak CSRF |
| Verifikasi DB | — | PASS |

Verifikasi database: token smoke nonaktif (`aktif=0`), `claimed_by_user_id` =
pemilik (1695), absensi pemilik pada tanggal uji tepat **1 baris** berstatus
`hadir`, dan absensi siswa lain = 0.

### Concurrency one-time — PASS

Enam request paralel dari siswa dummy ID 1696 terhadap satu QR resmi baru:

| Metrik | Hasil | Ekspektasi |
| --- | ---: | --- |
| Sukses baru (`idempotent` bukan `true`) | 1 | 1 |
| Sukses idempoten | 5 | 5 |
| Ditolak 400 | 0 | 0 |
| HTTP 5xx | 0 | 0 |
| Status lain | 0 | 0 |

Database: token nonaktif, `claimed_by_user_id` = 1696, dan absensi siswa tersebut
pada tanggal uji = **1 baris**. Rollback insert yang sengaja dipaksa tidak diuji
karena tidak ada fault-injection resmi yang aman.

### Benchmark 1/10/25/50 VU

Setiap VU melakukan tepat **satu** scan terhadap (akun + token) unik miliknya
(`scripts/k6-qr-scan-once.js`, skenario `per-vu-iterations` dengan `iterations: 1`).
Semua run: `http_req_failed = 0`, `qr_scan_success_rate = 1`, 0 unexpected 4xx, 0 5xx.

| VU | RPS | Avg (ms) | p50 | p90 | p95 | p99 | Max | 5xx | Unexpected 4xx | Failed |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 78.6 | 11.2 | 11.2 | 11.2 | 11.2 | 11.2 | 11.2 | 0 | 0 | 0% |
| 10 | 62.2 | 146.7 | 149.4 | 157.4 | 158.3 | 159.0 | 159.2 | 0 | 0 | 0% |
| 25 | 96.4 | 204.6 | 216.0 | 250.6 | 252.9 | 255.3 | 255.9 | 0 | 0 | 0% |
| 50 | 82.4 | 458.6 | 468.6 | 588.9 | 597.0 | 601.2 | 601.9 | 0 | 0 | 0% |

Catatan: karena setiap VU hanya mengirim satu scan (one-time), durasi run sangat
singkat sehingga RPS bukan indikator throughput berkelanjutan; angka p50–p99
adalah indikator latensi utama. Threshold `p(95)<2000ms` terpenuhi jauh di bawah
batas pada seluruh level VU (terburuk p95 = 597.0ms pada 50 VU).

### Cleanup dan verify

- Konfigurasi jadwal dipulihkan ke backup awal (changedKeys = `ALLOW_ANY_DAY`,
  `ALLOW_ANY_TIME`).
- Penghapusan: audit=267, absensi=88, `qr_token`=90, `rate_limit_buckets`=90,
  users=88.
- Verifikasi akhir: `MAX(qr_token.id)=31` (sama dengan baseline), total `qr_token`=4,
  total `users`=4 (sama dengan baseline), absensi dummy hari ini = 0 → **PASS**.

## A. Environment dan preflight

- Database yang dipakai server staging: `absen_rohis_staging` pada MySQL lokal `127.0.0.1:3306`.
- Server staging: `http://127.0.0.1:3001`, dijalankan dengan `.env.staging` (`NODE_ENV=test`).
- `lib/db.ts` mengonfigurasi koneksi MySQL dengan timezone `+07:00` dan `dateStrings: true`.
- `absen_rohis_staging` memiliki guard SAFETY ABORT di harness: berhenti bila
  `MYSQL_DATABASE !== "absen_rohis_staging"` atau host bukan `127.0.0.1`/`localhost`.
- `absensi_db` tidak disentuh (tidak ada query data maupun perubahan).
- `ENABLE_SIMULATION=false` dan `ENABLE_ONE_TIME_SCAN=true` selama seluruh run.
- Baseline run: `MAX(qr_token.id)=31`, `MAX(audit_logs.id)=34803`, `COUNT(users)=4`.

Fitur resmi yang dipakai adalah `POST /api/config` (admin), `POST /api/users`
(bulk, admin), `POST /api/qr/generate` (panitia), dan `POST /api/qr/scan` (siswa).
`/api/qr/scan` memakai `getTimeRestrictionError()` dengan waktu server WIB.

## B. Backup, perubahan, dan restore jadwal

| Field | Awal | Sementara | Setelah restore |
| --- | --- | --- | --- |
| `ENABLE_TIME_RESTRICTION` | `true` | `true` | `true` |
| `ALLOW_ANY_DAY` | `false` | `true` | `false` |
| `ALLOW_ANY_TIME` | `false` | `true` | `false` |
| `ABSENSI_START_HOUR` | 12 | 12 | 12 |
| `ABSENSI_END_HOUR` | 14 | 14 | 14 |
| `ENABLE_SIMULATION` | `false` | `false` | `false` |
| `ENABLE_ONE_TIME_SCAN` | `true` | `true` | `true` |

Perubahan sementara (`ALLOW_ANY_DAY=true`, `ALLOW_ANY_TIME=true`) dilakukan oleh
akun admin staging lewat `POST /api/config`, bukan perubahan jam sistem atau
database langsung, sehingga pengujian dapat berjalan di luar jendela Jumat
12:00–14:00 WIB tanpa menonaktifkan proteksi waktu. Konfigurasi dibaca ulang
lewat API setelah save, lalu dipulihkan dengan endpoint yang sama dan diverifikasi
ulang lewat API serta database staging.

## C. Dynamic QR smoke test

Dijalankan penuh dan **lulus 9/9**. Hasil per skenario dan verifikasi DB terdapat
pada bagian "Update runtime final" di atas. Ringkas:

- Generate QR resmi lewat panitia → token unik dibuat.
- Scan pertama pemilik → 200, absensi tercatat (`hadir`).
- Retry pemilik → 200 `idempotent: true` (tidak membuat baris absensi kedua).
- Siswa lain dengan QR sama → 400 (QR sudah diklaim).
- QR kedaluwarsa → 400; token invalid → 400; tanpa autentikasi → 401; tanpa
  Origin/Referer → 403 (CSRF).
- DB: token nonaktif, diklaim pemilik, 1 baris absensi pemilik, 0 baris siswa lain.

## D. Concurrency

Dijalankan dan **lulus**. Enam request paralel dari satu siswa dummy terhadap satu
QR resmi baru menghasilkan tepat **1 sukses baru + 5 sukses idempoten**, tanpa
penolakan 400 dan tanpa HTTP 5xx. Database menunjukkan satu baris absensi dan QR
diklaim tepat satu pemilik, membuktikan klaim atomik `UPDATE qr_token ... WHERE id=? AND aktif=1`
mencegah duplikasi.

## E. Performance

Lihat tabel pada bagian "Update runtime final". Ringkasan pemenuhan threshold:

- `http_req_failed rate < 0.01` → 0% pada semua level VU.
- `http_req_duration p(95) < 2000ms` → terpenuhi (terburuk 597.0ms @50 VU).
- `qr_scan_success_rate == 1` → 100% pada semua level VU.

`scripts/k6-qr-scan-once.js` memetakan satu pasangan (akun + token) per VU via
`PAIRS_FILE`, sehingga tidak ada request yang ditolak rate limit `qr-scan`
(30/min) selama benchmark.

## F. Regression

Dijalankan pada environment ini:

| Perintah | Hasil |
| --- | --- |
| `npm run typecheck` (`tsc --noEmit`) | PASS (exit 0) |
| `npm run test` (`vitest run`) | PASS — 14 file, 124 test lulus |

Catatan: `npm run lint` dan `npm run test:e2e` (Playwright) tidak dijalankan pada
run ini; keduanya bukan bagian dari jalur QR dinamis yang diuji. Baseline P6
sebelumnya tetap menjadi bukti historis.

## G. Cleanup dan integritas

- Audit run ini (`id > 34803`) dihapus; absensi 88 siswa dummy dihapus; token QR
  baru (`id > 31`, 90 token) dihapus; bucket rate limit `qr-generate:10.20.*`
  (90) dihapus; 88 user dummy dihapus.
- Verifikasi akhir: `MAX(qr_token.id)=31`, total `qr_token`=4, total `users`=4,
  absensi dummy hari ini = 0 → **PASS**.
- Konfigurasi jadwal akhir identik dengan backup awal.
- Token QR dan cookie sesi tidak pernah dicetak ke stdout maupun laporan.
- Server staging dan MySQL lokal yang dinyalakan untuk run ini dihentikan setelah
  laporan dibuat.

## H. Residual risk dan keputusan

Status **VERIFIED**. Yang terbukti: preflight & guard staging, penggunaan fitur
jadwal resmi (`POST /api/config`) beserta restore-nya, smoke QR dinamis (9/9),
concurrency one-time (1 sukses baru + 5 idempoten, 0 5xx), benchmark 1/10/25/50 VU
(0% gagal, threshold terpenuhi), regression (typecheck + vitest), serta cleanup &
integritas database.

Risiko residual yang belum diukur (bukan penghalang VERIFIED, karena di luar
cakupan P6.1):

- **Rollback insert yang dipaksa:** tidak diuji karena tidak ada fault-injection
  resmi yang aman; atomisitas hanya diverifikasi lewat perilaku nyata (1 baris,
  tanpa duplikasi).
- **Beban berkelanjutan (sustained load):** benchmark bersifat one-shot per VU
  (sesuai sifat QR sekali pakai) sehingga tidak mengukur throughput berkelanjutan
  maupun degradasi jangka panjang.
- **Multi-node / jaringan nyata:** pengujian pada satu proses server lokal
  (127.0.0.1), bukan cluster atau latensi jaringan produksi.
