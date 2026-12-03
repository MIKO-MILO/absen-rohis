# absen-rohis — Prosedur Deployment & Rollback

> Platform aktual: Windows + MySQL 8 lokal (Laragon) + Node.js. Aplikasi berjalan
> sebagai `next start` (production build) pada port tertentu (default 3000).
> Platform cloud (Vercel dkk.) TIDAK kompatibel dengan MySQL lokal — diperlukan
> server/VM dengan akses ke MySQL.

## 1. Prasyarat

- Node.js (versi yang dipakai development), npm.
- MySQL 8 berjalan; database produksi `absen_rohis` (atau nama sesuai `MYSQL_DATABASE`).
- Environment production disiapkan **di luar repo** (variabel lingkungan OS atau file `.env` yang tidak di-commit):

| Variabel | Wajib | Catatan |
|---|---|---|
| `MYSQL_HOST/PORT/USER/PASSWORD` | ya | kredensial DB produksi |
| `MYSQL_DATABASE` | ya | gagal startup di production bila kosong (`lib/db.ts`) |
| `SESSION_SECRET` | ya | ≥ 32 karakter; gagal startup bila kurang (`lib/auth-server.ts`) |
| `MYSQL_CONNECTION_LIMIT` | disarankan | default 50 (kapasitas burst). Selaraskan dengan `max_connections` akun MySQL provider — jangan diturunkan tanpa data tsb |
| `MYSQL_MAX_IDLE` | opsional | default 10; **harus < `MYSQL_CONNECTION_LIMIT`** agar reaper idle mysql2 aktif |
| `MYSQL_IDLE_TIMEOUT_MS` | opsional | default 60000 |
| `MYSQL_QUEUE_LIMIT` | opsional | default 5000 |
| `MYSQL_CONNECT_TIMEOUT_MS` | opsional | default 10000 |
| Lainnya (rate limit, cost guard) | opsional | default aman, lihat `.env.example` |

**Validasi startup**: production secara eksplisit melempar error saat `SESSION_SECRET`
atau `MYSQL_DATABASE` tidak valid — salah konfigurasi = startup gagal aman, bukan jalan dengan default berbahaya.

## 2. Prosedur deploy (update versi)

```powershell
# 0. Backup sebelum semuanya (WAJIB)
$env:MYSQL_HOST="127.0.0.1"; $env:MYSQL_USER="root"   # + MYSQL_PASSWORD bila ada
powershell -File scripts\backup-mysql.ps1 -Database absen_rohis

# 1. Ambil kode
git pull origin master        # atau branch rilis

# 2. Dependensi
npm ci

# 3. Migration database (idempotent, periksa dulu isinya)
#    Jalankan SATU-SATU setelah membaca file:
mysql --host=.. --user=.. absen_rohis < database/migration_p2_integrity.sql
#    (ulangi untuk migration lain yang belum diterapkan; cek dengan membandingkan
#     SHOW CREATE TABLE di staging vs production)

# 4. Build
npm run build

# 5. Ganti proses lama dengan yang baru (zero-downtime manual):
#    - jalankan server baru di port sementara, smoke test, lalu alihkan
#    - atau: hentikan server lama (pm2/nssm/Task Scheduler), start baru
npm run start -- -p 3000

# 6. Smoke test pasca-deploy
curl http://127.0.0.1:3000/api/health     # {"status":"ok","database":"up"}
```

### Smoke test minimal
1. `GET /api/health` → 200 `ok`.
2. Login admin satu kali → 200.
3. Buka `/admin/dashboard` → 200.
4. `GET /api/qr/status` (sebagai panitia) → 200.

## 3. Rollback aplikasi

```powershell
git log --oneline -5              # temukan commit sebelum deploy
git checkout <commit-sebelumnya>
npm ci
npm run build
npm run start -- -p 3000
```

Skema DB tidak di-rollback otomatis. Migration P1/P2 bersifat **additive**
(kolom/index/FK baru) sehingga versi aplikasi lama tetap kompatibel dengan schema baru.
Bila perlu rollback schema, lakukan manual dengan tinjauan kolom yang ditambahkan
(baca ulang file migration, balikan satu per satu, **hanya** setelah backup).

## 4. Rollback database (restore)

```powershell
# Buat database target kosong / cadangan, jangan langsung timpa produksi aktif
powershell -File scripts\restore-mysql.ps1 -BackupFile "backups\absen_rohis-<stamp>.sql" -TargetDatabase absen_rohis
```
`restore-mysql.ps1` meminta konfirmasi eksplisit untuk target non-staging/non-test.
Lakukan restore database HANYA dengan aplikasi dihentikan, setelah backup kondisi
saat ini dibuat.

## 5. Kompatibilitas versi & schema

- Sebelum deploy, jalankan staging dengan schema yang sama dengan production
  (`mysqldump` schema production → restore ke DB staging → `npm test` + e2e staging).
- Drift index staging vs production tercatat di laporan P3 (temuan #3) — selaraskan
  `SHOW INDEX FROM absensi` bila berbeda.

## 6. Health check & monitoring pasca-deploy

- `/api/health`: 200 = ok, 503 = database down (graceful, proses tetap hidup).
- Dashboard internal: `/admin/system-monitoring/*` (latency, status, error, request).
- Backup harian 02:00 via Task Scheduler: `scripts\backup-mysql.ps1` (RPO 24 jam).
