-- ============================================================
-- Migration 011 (MySQL): Index performa untuk 2.500+ concurrent users
-- Jalankan pada MySQL database absen_rohis yang sudah berjalan:
--   mysql -u root -p absen_rohis < migrations/011-mysql-performance-indexes.sql
-- ============================================================

-- 1. Index pada users.nis (mempercepat login siswa via NIS tanpa full table scan)
CREATE INDEX idx_nis ON `users` (`nis`);

-- 2. Composite index pada absensi untuk polling status QR & rekap harian
CREATE INDEX idx_tanggal_status ON `absensi` (`tanggal`, `status`);
CREATE INDEX idx_panitia_created ON `absensi` (`panitia_id`, `created_at`);

-- 3. Index expired_at pada qr_token untuk pembersihan token kadaluarsa
CREATE INDEX idx_qr_expired_at ON `qr_token` (`expired_at`);
