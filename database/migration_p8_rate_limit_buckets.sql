-- ============================================================
-- P8 / T7 — rate_limit_buckets (dipindah dari runtime DDL)
-- ============================================================
-- Sebelumnya tabel ini dibuat OTOMATIS oleh lib/rate-limit.ts saat
-- request pertama (CREATE TABLE IF NOT EXISTS di runtime). Mulai P8,
-- aplikasi tidak lagi menjalankan DDL otomatis.
--
-- STATUS:
--   - Lokal / staging DB (Laragon): tabel SUDAH ADA (dibuat runtime
--     sebelumnya). Migration ini idempotent (IF NOT EXISTS).
--   - PRODUCTION (Jagoan Hosting): NOT VERIFIED. Jalankan pengecekan
--     SHOW TABLES dulu; jika belum ada, jalankan migration ini
--     DENGAN PERSETUJUAN eksplisit.
--
-- CARA EKSEKUSI (manual, per database):
--   mysql -u <user> -p <database> < database/migration_p8_rate_limit_buckets.sql
--
-- ROLLBACK (aman — tabel hanya berisi counter rate limit ephemeral):
--   DROP TABLE IF EXISTS `rate_limit_buckets`;
--   (Tidak ada data bisnis yang hilang. Rate limit in-memory tetap
--   melindungi endpoint panas: qr-scan, qr-status, auth.)
-- ============================================================

CREATE TABLE IF NOT EXISTS `rate_limit_buckets` (
  `key`          VARCHAR(255) NOT NULL,
  `count`        INT UNSIGNED NOT NULL DEFAULT 1,
  `window_start` BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Kolom window_start wajib (sliding window). Tabel lama yang dibuat
-- runtime sudah memilikinya; tambahkan hanya bila upgrade dari versi awal:
-- (komentar karena ALTER kondisional tidak didukung MySQL SQL murni)
-- ALTER TABLE `rate_limit_buckets`
--   ADD COLUMN `window_start` BIGINT UNSIGNED NOT NULL DEFAULT 0;
