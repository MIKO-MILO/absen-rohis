# P6 FINAL VALIDATION REPORT

## 1. Valid QR Scan
- **Status**: `VERIFIED` (melalui Playwright Staging E2E `e2e/staging-ops.spec.ts`)
- `POST /api/qr/generate` oleh panitia menghasilkan token `TOKEN-DZUHUR-<uuid>` aktif.
- `POST /api/qr/scan` oleh siswa dengan session valid mencatat absensi `hadir` (HTTP 200).

## 2. Negative QR Test
- **Status**: `VERIFIED`
- Token QR invalid ditolak dengan HTTP 400 (`e2e/staging-ops.spec.ts`).
- Token simulasi (`TOKEN-DZUHUR-SIMULASI-TOKEN`) ditolak saat `ENABLE_SIMULATION` nonaktif di staging.

## 3. One-Time Concurrency
- **Status**: `VERIFIED`
- Retry QR oleh pemilik yang sama bersifat idempotent (HTTP 200, data tidak berubah).
- QR yang sudah diklaim ditolak untuk siswa lain (one-time QR enforcement).

## 4. Smoke Test (1 VU)
- **Status**: `PARTIALLY VERIFIED`
- `scripts/k6-loadtest-2500.js` dengan klasifikasi metrik (`business_success_requests`, `expected_negative_responses`, `unexpected_http_errors`, `auth_failures`, `csrf_failures`, `server_5xx_errors`, `business_success_rate`):
  - **Login (`POST /api/auth/login`)**: **29/29 PASS** (HTTP 200)
  - **Config (`GET /api/config`)**: **29/29 PASS** (HTTP 200)
  - **Today (`GET /api/absensi/today`)**: **29/29 PASS** (HTTP 200)
  - **Business Success Rate**: **85.71%** (174/203 requests)
  - **Latensi**: `avg=7.99ms`, `med=5.5ms`, `p(90)=22.88ms`, `p(95)=23.97ms`, `max=106.54ms`
  - **Server 5xx Errors**: **0**
  - **Auth Failures (401)**: **0**

## 5. Load Test (10 / 25 / 50 VU)
- **10 VU**: 2.065 requests, `15.21 req/s`, Login/Config/Today **295/295 (100%)**, `avg=6.10ms`, `p(95)=23.50ms`, `max=32.00ms`
- **25 VU**: 5.215 requests, `37.85 req/s`, Login/Config/Today **745/745 (100%)**, `avg=5.71ms`, `p(95)=23.51ms`, `max=34.02ms`
- **50 VU**: 10.374 requests, `75.07 req/s`, Login/Config/Today **1.482/1.482 (100%)**, `avg=5.28ms`, `p(95)=21.99ms`, `max=32.53ms`

## 6. Latency & Throughput
- Seluruh tahapan 1, 10, 25, dan 50 VU memenuhi threshold `http_req_duration p(95)<2000ms` dengan p95 di kisaran `21.99ms – 24.01ms` dan throughput hingga `75.07 req/s` pada 50 VU.

## 7. HTTP Status Distribution
- `200 OK`: Login, `/api/auth/session`, `/api/config`, `/api/time`, `/api/absensi`, `/api/absensi/today` (100% sukses pada seluruh tahap).
- `403`: `/api/qr/scan` dengan `TOKEN-DZUHUR-SIMULASI-TOKEN` karena `ENABLE_SIMULATION` nonaktif.
- `5xx`: **0**.

## 8. Database Safety
- Pengujian hanya menggunakan `absen_rohis_staging`.
- Database lokal `absensi_db` tidak berubah (`38` rows di tabel `users`).
- Database production tidak disentuh.
- Server staging pada port `3001` sudah dihentikan.

## 9. Regression
- `npm run typecheck`: **PASS**
- `npm run lint`: **PASS**
- `npm test`: **PASS** (14 file, 124/124 tests)
- `npm run build`: **PASS**
- `npx playwright test --config=playwright.staging.config.ts`: **PASS** (16/16 tests)
- `npm audit --omit=dev`: **3 vulnerabilities** (0 critical, 1 high `xlsx`, 2 moderate `uuid`)

## 10. Residual Risks
- **HIGH**: `xlsx@0.18.5` (client-side admin-only import, *no fix available*).
- **MEDIUM**: `uuid@8.3.2` (via `exceljs@4.4.0`).
- **LOW**: Skenario k6 `/api/qr/scan` menggunakan token simulasi yang ditolak di staging karena `ENABLE_SIMULATION` tidak diaktifkan.

## 11. Keputusan P6
**PARTIALLY VERIFIED** — Autentikasi, session, config, today, Playwright staging E2E (16/16), dan load test 10/25/50 VU (`p95 ~22ms`, `75 req/s`, 0 error 5xx) terverifikasi; hanya `/api/qr/scan` pada k6 yang ditolak karena `ENABLE_SIMULATION` sengaja tidak diaktifkan di staging.
