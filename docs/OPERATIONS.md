# absen-rohis — Backup, Restore, Monitoring & DR

## 1. Backup

- Script: `scripts/backup-mysql.ps1`
- Perintah: `powershell -File scripts\backup-mysql.ps1 -Database absen_rohis`
- Karakteristik: `mysqldump --single-transaction` (non-blocking), routines+triggers+events,
  output `backups/<db>-<timestamp>.sql` (gzip bila tersedia), retensi `-RetainDays 14`.
- Jadwal harian 02:00 via Windows Task Scheduler.
- File **tidak** berisi `CREATE DATABASE`/`USE` → dapat direstore ke database mana pun.

## 2. Restore (teruji di staging)

- Script: `scripts/restore-mysql.ps1 -BackupFile <file> -TargetDatabase <db>`
- Prosedur teruji (bukti di `reports/P5_REPORT.md` §backup):
  1. backup staging dibuat (3,5 MB);
  2. restore ke DB terpisah `absen_rohis_restore_test`;
  3. 12/12 tabel, COUNT dan checksum `absensi`/`users` identik dengan sumber;
  4. DB uji dihapus setelah verifikasi.
- RPO: 24 jam (backup harian). RTO: < 15 menit (restore teruji menit-an untuk DB ukuran ini).

## 3. Monitoring & observability

| Aspek | Mekanisme |
|---|---|
| Request latency & status | `request_metrics` (via `withRequestMetrics`), dashboard `/admin/system-monitoring` |
| Distribusi HTTP status | sama (termasuk 401 login gagal → monitoring auth gagal) |
| DB health & latency | `GET /api/health` (200 ok / 503 degraded) — untuk load balancer/uptime check |
| Error server | `console.error` berkonteks `[api/...]`; halaman `/admin/system-monitoring/errors` |
| Slow query | `withSlowQuerySampling` (threshold `SLOW_QUERY_THRESHOLD_MS`) |
| Audit aksi sensitif | `audit_logs` (login, config, QR, absensi, CRUD) via `/admin/audit-log` |
| Activity user | `/admin/activity-monitor` |
| Cleanup metrik | cron `/api/cron/system-monitoring-cleanup` (retensi 90 hari, cron_lock anti-overlap) |

Aturan redaksi log (dipaksa oleh implementasi, jangan dilanggar saat menambah kode):
- Tidak ada password, session cookie, secret, token QR penuh, atau data pribadi tak perlu di log.
- QR generate hanya boleh mencatat 20 karakter pertama token.

## 4. Respon insiden

1. Cek `/api/health` → bila `degraded`: MySQL down. Aplikasi tetap hidup, perbaiki MySQL
   (service Windows / Laragon), health kembali `ok` otomatis (tanpa restart).
2. Bila halaman error massal: lihat `/admin/system-monitoring/errors` + log server.
3. Bila data rusak/perlu rollback: hentikan aplikasi → backup kondisi saat ini → `restore-mysql.ps1`.
4. Emergency mode (opsional): set `COST_GUARD_EMERGENCY_MODE=1` untuk membatasi endpoint berat.

## 5. Checklist harian operator

- [ ] `GET /api/health` = ok
- [ ] Backup terbaru ada di `backups/` (< 25 jam)
- [ ] `/admin/system-monitoring/overview`: error rate tidak menanjak
- [ ] Disk space cukup untuk retensi backup
