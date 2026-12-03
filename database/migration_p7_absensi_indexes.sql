-- ─────────────────────────────────────────────────────────────────────────────
-- P7.3 — Absensi API Optimization
-- Composite index untuk live-feed QR panitia (polling /api/absensi).
-- ─────────────────────────────────────────────────────────────────────────────
-- Tujuan: mempercepat query polling QR panitia:
--   SELECT ... FROM `absensi`
--   WHERE `panitia_id` = ? AND `tanggal` = ?
--   ORDER BY `tanggal` DESC, `waktu` DESC, `id` DESC
--   LIMIT 5
--
-- Index yang sudah ada pada `absensi`:
--   uq_user_tanggal (user_id, tanggal)      -> absensi(user_id, tanggal) ✓
--   idx_tanggal (tanggal)                   -> absensi(tanggal) ✓
--   idx_tanggal_status (tanggal, status)
--   idx_panitia_id (panitia_id)
--   idx_panitia_created (panitia_id, created_at) -> dipakai query /api/qr/status
--   fk_absensi_admin (admin_id)
--
-- Belum ada composite (panitia_id, tanggal). Tanpa ini, query live-feed memakai
-- idx_panitia_id lalu memfilter `tanggal` + filesort, yang makin lambat seiring
-- bertambahnya riwayat per panitia.
--
-- STATUS: BELUM DIJALANKAN. Jangan jalankan di produksi sebelum:
--   1) Verifikasi EXPLAIN pada staging (target: type=ref/range, tanpa filesort besar).
--   2) Konfirmasi dampak terhadap INSERT/UPDATE absensi dapat diterima.
--
-- Idempotent: aman dijalankan berulang (dicek via information_schema).
--
-- ROLLBACK:
--   DROP INDEX `idx_absensi_panitia_tanggal` ON `absensi`;
-- ─────────────────────────────────────────────────────────────────────────────

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'absensi'
    AND INDEX_NAME = 'idx_absensi_panitia_tanggal'
);
SET @sql := IF(
  @idx = 0,
  'CREATE INDEX `idx_absensi_panitia_tanggal` ON `absensi` (`panitia_id`, `tanggal`)',
  'SELECT "idx_absensi_panitia_tanggal already exists"'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
