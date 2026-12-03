-- ============================================================
-- P1 QR Idempotency Migration (Additive, Idempotent)
-- Tujuan: menyimpan identitas pengklaim QR one-time agar retry
--         oleh pemilik yang sama dapat direspons idempotent,
--         sementara pengguna lain tetap ditolak.
--
-- CATATAN KEAMANAN:
--   - TIDAK ada `USE <db>` / nama database hardcode. Jalankan
--     migration ini pada database yang sudah terpilih (staging).
--   - Aman dijalankan berulang (memeriksa information_schema).
--   - JANGAN dijalankan pada database production tanpa backup.
--
-- Cara pakai (STAGING saja):
--   mysql -u root absen_rohis_staging < database/migration_p1_qr_idempotency.sql
-- ============================================================

-- ── PRE-CHECK data existing (jalankan manual bila ingin verifikasi) ──
-- SELECT COUNT(*) AS total_qr_token FROM `qr_token`;
-- SELECT COUNT(*) AS qr_aktif FROM `qr_token` WHERE `aktif` = 1;
-- Kedua kolom baru bernilai NULL untuk seluruh baris lama → aman.

-- 1. Kolom claimed_by_user_id
SET @c1 = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_token'
    AND COLUMN_NAME = 'claimed_by_user_id');
SET @s1 = IF(@c1 = 0,
  'ALTER TABLE `qr_token` ADD COLUMN `claimed_by_user_id` INT UNSIGNED NULL DEFAULT NULL AFTER `aktif`',
  'SELECT "claimed_by_user_id already exists"');
PREPARE st1 FROM @s1; EXECUTE st1; DEALLOCATE PREPARE st1;

-- 2. Kolom claimed_at
SET @c2 = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_token'
    AND COLUMN_NAME = 'claimed_at');
SET @s2 = IF(@c2 = 0,
  'ALTER TABLE `qr_token` ADD COLUMN `claimed_at` DATETIME NULL DEFAULT NULL AFTER `claimed_by_user_id`',
  'SELECT "claimed_at already exists"');
PREPARE st2 FROM @s2; EXECUTE st2; DEALLOCATE PREPARE st2;

-- 3. FK ke users(id): ON DELETE SET NULL (konsisten dengan fk_qr_token_panitia).
--    INDEX (fk_qr_token_claimed_user) dibuat otomatis oleh MySQL.
SET @c3 = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_token'
    AND CONSTRAINT_NAME = 'fk_qr_token_claimed_user'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @s3 = IF(@c3 = 0,
  'ALTER TABLE `qr_token` ADD CONSTRAINT `fk_qr_token_claimed_user` FOREIGN KEY (`claimed_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE',
  'SELECT "fk_qr_token_claimed_user already exists"');
PREPARE st3 FROM @s3; EXECUTE st3; DEALLOCATE PREPARE st3;

-- ── POST-CHECK ──
-- SELECT COUNT(*) AS qr_dengan_claim FROM `qr_token` WHERE `claimed_by_user_id` IS NOT NULL;

-- ============================================================
-- ROLLBACK PROCEDURE:
-- ALTER TABLE `qr_token` DROP FOREIGN KEY `fk_qr_token_claimed_user`;
-- ALTER TABLE `qr_token`
--   DROP COLUMN `claimed_at`,
--   DROP COLUMN `claimed_by_user_id`;
-- ============================================================
