-- ============================================================
-- P2 Database Integrity Migration (Additive, Idempotent)
-- Safe to re-run: checks information_schema before adding FKs.
-- DO NOT run directly on production without backing up and
-- verifying no orphan records exist.
-- ============================================================

USE `absen_rohis`;

-- Pre-check (run manually before applying):
-- SELECT COUNT(*) AS orphan_absensi_user FROM absensi a LEFT JOIN users u ON a.user_id = u.id WHERE a.user_id IS NOT NULL AND u.id IS NULL;
-- SELECT COUNT(*) AS orphan_absensi_panitia FROM absensi a LEFT JOIN panitia p ON a.panitia_id = p.id WHERE a.panitia_id IS NOT NULL AND p.id IS NULL;
-- SELECT COUNT(*) AS orphan_qr_panitia FROM qr_token q LEFT JOIN panitia p ON q.panitia_id = p.id WHERE q.panitia_id IS NOT NULL AND p.id IS NULL;

-- 1. fk_absensi_user (ON DELETE RESTRICT prevents accidental loss of attendance history)
SET @fk1 = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'absensi' AND CONSTRAINT_NAME = 'fk_absensi_user' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @sql1 = IF(@fk1 = 0, 'ALTER TABLE `absensi` ADD CONSTRAINT `fk_absensi_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE', 'SELECT "fk_absensi_user already exists"');
PREPARE stmt1 FROM @sql1; EXECUTE stmt1; DEALLOCATE PREPARE stmt1;

-- 2. fk_absensi_panitia
SET @fk2 = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'absensi' AND CONSTRAINT_NAME = 'fk_absensi_panitia' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @sql2 = IF(@fk2 = 0, 'ALTER TABLE `absensi` ADD CONSTRAINT `fk_absensi_panitia` FOREIGN KEY (`panitia_id`) REFERENCES `panitia`(`id`) ON DELETE SET NULL ON UPDATE CASCADE', 'SELECT "fk_absensi_panitia already exists"');
PREPARE stmt2 FROM @sql2; EXECUTE stmt2; DEALLOCATE PREPARE stmt2;

-- 3. fk_absensi_admin
SET @fk3 = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'absensi' AND CONSTRAINT_NAME = 'fk_absensi_admin' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @sql3 = IF(@fk3 = 0, 'ALTER TABLE `absensi` ADD CONSTRAINT `fk_absensi_admin` FOREIGN KEY (`admin_id`) REFERENCES `admin`(`id`) ON DELETE SET NULL ON UPDATE CASCADE', 'SELECT "fk_absensi_admin already exists"');
PREPARE stmt3 FROM @sql3; EXECUTE stmt3; DEALLOCATE PREPARE stmt3;

-- 4. fk_qr_token_panitia
SET @fk4 = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_token' AND CONSTRAINT_NAME = 'fk_qr_token_panitia' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
SET @sql4 = IF(@fk4 = 0, 'ALTER TABLE `qr_token` ADD CONSTRAINT `fk_qr_token_panitia` FOREIGN KEY (`panitia_id`) REFERENCES `panitia`(`id`) ON DELETE SET NULL ON UPDATE CASCADE', 'SELECT "fk_qr_token_panitia already exists"');
PREPARE stmt4 FROM @sql4; EXECUTE stmt4; DEALLOCATE PREPARE stmt4;

-- ============================================================
-- ROLLBACK PROCEDURE:
-- ALTER TABLE `absensi`
--   DROP FOREIGN KEY `fk_absensi_user`,
--   DROP FOREIGN KEY `fk_absensi_panitia`,
--   DROP FOREIGN KEY `fk_absensi_admin`;
-- ALTER TABLE `qr_token`
--   DROP FOREIGN KEY `fk_qr_token_panitia`;
-- ============================================================
