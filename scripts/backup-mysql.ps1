# Backup MySQL untuk absen-rohis
# Penggunaan:
#   .\scripts\backup-mysql.ps1 -Database absen_rohis          # backup produksi
#   .\scripts\backup-mysql.ps1 -Database absen_rohis_staging   # backup staging
#   .\scripts\backup-mysql.ps1 -Database absen_rohis -RetainDays 14
#
# Output: backups\<database>-YYYYMMDD-HHmmss.sql.gz (gzip bila tersedia)
# Jadwalkan via Task Scheduler untuk RPO 24 jam (harian pukul 02:00).

param(
  [Parameter(Mandatory = $true)][string]$Database,
  [string]$BackupDir = "backups",
  [int]$RetainDays = 14,
  [string]$MySqlDump = "C:\laragon\bin\mysql\mysql-8.0.30-winx64\bin\mysqldump.exe"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $MySqlDump)) {
  throw "mysqldump tidak ditemukan di: $MySqlDump. Sesuaikan -MySqlDump."
}

if (-not (Test-Path $BackupDir)) {
  New-Item -ItemType Directory -Path $BackupDir | Out-Null
}

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$base = Join-Path $BackupDir "$Database-$stamp"

# Dump lengkap: schema + data + routines, single-transaction (non-blocking).
# CATATAN: tanpa --databases agar file TIDAK berisi CREATE DATABASE/USE,
# sehingga bisa direstore ke database target mana pun:
#   mysql --host=.. --user=.. absen_rohis_restore_test < backup.sql
& $MySqlDump `
  --host=$env:MYSQL_HOST `
  --port=$(if ($env:MYSQL_PORT) { $env:MYSQL_PORT } else { 3306 }) `
  --user=$(if ($env:MYSQL_USER) { $env:MYSQL_USER } else { "root" }) `
  $(if ($env:MYSQL_PASSWORD) { "--password=$env:MYSQL_PASSWORD" }) `
  --single-transaction --routines --triggers --events `
  --result-file="$base.sql" `
  $Database

if ($LASTEXITCODE -ne 0 -or (Get-Item "$base.sql").Length -eq 0) {
  throw "Backup GAGAL untuk database $Database (exit=$LASTEXITCODE)."
}

# Kompres bila gzip tersedia
$gzip = Get-Command gzip -ErrorAction SilentlyContinue
if ($gzip) {
  gzip -9 "$base.sql"
  $file = "$base.sql.gz"
} else {
  $file = "$base.sql"
}

$size = [math]::Round((Get-Item $file).Length / 1KB, 1)
Write-Output "OK: $file ($size KB)"

# Retensi: hapus backup lama
Get-ChildItem $BackupDir -Filter "$Database-*.sql*" |
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$RetainDays) } |
  ForEach-Object {
    Write-Output "Retensi: hapus $($_.Name)"
    Remove-Item $_.FullName
  }
