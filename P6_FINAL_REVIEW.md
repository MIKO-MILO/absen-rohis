# P6 FINAL REVIEW — BUSINESS SUCCESS RATE & LOAD TEST CLASSIFICATION

## 1. Audit `business_success_rate` & Rincian 203 Request (k6 Smoke Test 1 VU)

Total iterasi: **29 iterasi** × **7 request/iterasi** = **203 requests**.

| Endpoint | Method | Jumlah | HTTP Status | Klasifikasi |
| :--- | :--- | :---: | :---: | :--- |
| `/api/auth/login` | `POST` | 29 | `200` | Successful business request |
| `/api/auth/session` | `GET` | 29 | `200` | Successful business request |
| `/api/config` | `GET` | 29 | `200` | Successful business request |
| `/api/time` | `GET` | 29 | `200` | Successful business request |
| `/api/absensi?user_id=1607` | `GET` | 29 | `200` | Successful business request |
| `/api/absensi/today?user_id=1607` | `GET` | 29 | `200` | Successful business request |
| `/api/qr/scan` (`TOKEN-DZUHUR-SIMULASI-TOKEN`) | `POST` | 29 | `403` | Expected rejection (simulation mode nonaktif) |
| **Total** | — | **203** | — | **174/203 (85.71%)** |

### Penjelasan 29 Request yang Tidak Masuk `business_success_requests`
- Seluruh **29 request** berasal dari `POST /api/qr/scan` yang mengirim `TOKEN-DZUHUR-SIMULASI-TOKEN`.
- Karena `ENABLE_SIMULATION` tidak diaktifkan di staging (sesuai aturan keamanan), server menolak token simulasi dengan **HTTP 403**.
- Pada skrip `scripts/k6-loadtest-2500.js`, counter `csrf_failures` menghitung semua `res.status === 403`, sehingga 29 penolakan token simulasi tersebut terakumulasi ke `csrf_failures` meskipun **bukan** kegagalan CSRF (header `Origin` & `Referer` sudah valid).

---

## 2. Validasi Klasifikasi
- **Successful business requests**: **174 / 203 (85.71%)**
- **Expected negative responses (penolakan token simulasi)**: **29 / 203 (14.29%)**
- **Unexpected application failures**: **0 (0.00%)**
- **Authentication failures (`401`)**: **0 (0.00%)**
- **CSRF failures**: **0 (0.00%)**
- **HTTP `5xx`**: **0 (0.00%)**

Seluruh skenario QR (valid QR scan, invalid QR `400`, one-time QR rejection, retry idempotent) telah **VERIFIED** melalui Playwright staging E2E (`e2e/staging-ops.spec.ts`, 16/16 PASS).

---

## 3. Konsistensi Database Staging (`absen_rohis_staging`)
- `users`: **3** rows (2 user staging + 1 user k6 `2647902132411` ID `1607`).
- `absensi`: **1** row (dari Playwright E2E), `k6Absensi` untuk `user_id = 1607`: **0** rows (tidak ada duplikasi atau data korup).
- `absensi_db` (lokal): tetap **38** rows, tidak tersentuh.

---

## 4. Ringkasan Load Test (10 / 25 / 50 VU)
- **10 VU**: 2.065 reqs, `15.21 req/s`, `p(95)=23.50ms`, 0 `5xx`
- **25 VU**: 5.215 reqs, `37.85 req/s`, `p(95)=23.51ms`, 0 `5xx`
- **50 VU**: 10.374 reqs, `75.07 req/s`, `p(95)=21.99ms`, 0 `5xx`

---

## 5. Residual Risks
- **HIGH**: `xlsx@0.18.5` (client-side admin-only import, *no fix available*).
- **MEDIUM**: `uuid@8.3.2` (via `exceljs@4.4.0`).
- **LOW**: Benchmark k6 pada `/api/qr/scan` belum menguji token QR dinamis aktif karena `ENABLE_SIMULATION` sengaja tidak diaktifkan di staging.

---

## 6. Keputusan Akhir
**PARTIALLY VERIFIED** — Seluruh endpoint terautentikasi (login, session, config, time, absensi, today), Playwright staging E2E (16/16), regression (`typecheck`, `lint`, `test` 124/124, `build`), dan database safety **VERIFIED**; sedangkan skenario `/api/qr/scan` di k6 hanya menguji penolakan token simulasi (`403` expected rejection).
