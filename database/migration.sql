-- ============================================================
-- Migration: Buat semua tabel yang dibutuhkan absen-rohis
-- Jalankan sekali di MySQL: mysql -u root -p absen_rohis < migration.sql
-- ============================================================

CREATE DATABASE IF NOT EXISTS `absen_rohis`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `absen_rohis`;

-- ── admin ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `admin` (
  `id`         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `username`   VARCHAR(100) NOT NULL UNIQUE,
  `password`   VARCHAR(255) NOT NULL,
  `nama`       VARCHAR(200) NOT NULL,
  `role`       ENUM('superadmin','admin') NOT NULL DEFAULT 'admin',
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── users (siswa) ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `users` (
  `id`            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `nis`           VARCHAR(50),
  `nama`          VARCHAR(200) NOT NULL,
  `kelas`         VARCHAR(100),
  `jenis_kelamin` VARCHAR(20),
  `email`         VARCHAR(200),
  `password`      VARCHAR(255),
  `avatar`        VARCHAR(500),
  `created_at`    DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_nis (`nis`),
  INDEX idx_kelas (`kelas`),
  INDEX idx_email (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── panitia ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `panitia` (
  `id`            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `nama`          VARCHAR(200) NOT NULL,
  `divisi`        VARCHAR(100),
  `jenis_kelamin` VARCHAR(20),
  `email`         VARCHAR(200),
  `password`      VARCHAR(255),
  `avatar`        VARCHAR(500),
  `created_at`    DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_email (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── absensi ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `absensi` (
  `id`         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `user_id`    INT UNSIGNED,
  `panitia_id` INT UNSIGNED,
  `admin_id`   INT UNSIGNED,
  `tanggal`    DATE NOT NULL,
  `waktu`      TIME,
  `status`     VARCHAR(50) NOT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user_tanggal (`user_id`, `tanggal`),
  INDEX idx_user_id (`user_id`),
  INDEX idx_tanggal (`tanggal`),
  INDEX idx_tanggal_status (`tanggal`, `status`),
  INDEX idx_panitia_id (`panitia_id`),
  INDEX idx_panitia_created (`panitia_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── qr_token ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `qr_token` (
  `id`            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `token`         VARCHAR(500) NOT NULL UNIQUE,
  `aktif`         TINYINT(1) NOT NULL DEFAULT 1,
  `panitia_id`    INT UNSIGNED,
  `expired_at`    DATETIME,
  `is_simulation` TINYINT(1) DEFAULT 0,
  `created_at`    DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_token (`token`(100))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── classes ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `classes` (
  `id`         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `nama`       VARCHAR(200) NOT NULL UNIQUE,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── system_settings ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `system_settings` (
  `id`         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `config`     JSON NOT NULL,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Default config row
INSERT IGNORE INTO `system_settings` (`id`, `config`) VALUES (1, '{}');

-- ── audit_logs ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id`             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `admin_id`       INT UNSIGNED NOT NULL,
  `action`         VARCHAR(100) NOT NULL,
  `target_type`    VARCHAR(50),
  `target_user_id` INT UNSIGNED,
  `target_panitia_id` INT UNSIGNED,
  `description`    TEXT,
  `created_at`     DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_admin_id (`admin_id`),
  INDEX idx_created_at (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── request_metrics ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `request_metrics` (
  `id`                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `bucket_date`         DATE NOT NULL,
  `bucket_hour`         TINYINT UNSIGNED NOT NULL,
  `endpoint`            VARCHAR(255) NOT NULL,
  `method`              VARCHAR(10) NOT NULL,
  `total_requests`      INT UNSIGNED NOT NULL DEFAULT 0,
  `success_count`       INT UNSIGNED NOT NULL DEFAULT 0,
  `error_count`         INT UNSIGNED NOT NULL DEFAULT 0,
  `total_response_time` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at`          DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at`          DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_bucket (`bucket_date`, `bucket_hour`, `endpoint`(200), `method`),
  INDEX idx_bucket_date (`bucket_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── impersonation_sessions ─────────────────────────────────
CREATE TABLE IF NOT EXISTS `impersonation_sessions` (
  `id`             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `admin_id`       INT UNSIGNED NOT NULL,
  `target_user_id` INT UNSIGNED NOT NULL,
  `target_role`    VARCHAR(50) NOT NULL,
  `active`         TINYINT(1) NOT NULL DEFAULT 1,
  `ended_at`       DATETIME,
  `created_at`     DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_admin_active (`admin_id`, `active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── cron_lock ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `cron_lock` (
  `key`             VARCHAR(255) NOT NULL PRIMARY KEY,
  `locked_at`       DATETIME NOT NULL,
  `lock_expires_at` DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── rate_limit_buckets ─────────────────────────────────────
-- Sliding window rate limiter. Expired rows dibersihkan otomatis via EVENT
-- atau bisa dihapus periodik. Di skala kecil tidak kritis.
CREATE TABLE IF NOT EXISTS `rate_limit_buckets` (
  `key`          VARCHAR(255) NOT NULL PRIMARY KEY,
  `count`        INT UNSIGNED NOT NULL DEFAULT 1,
  `window_start` BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
