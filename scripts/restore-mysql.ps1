# Restore MySQL untuk absen-rohis
# Penggunaan:
#   .\scripts\restore-mysql.ps1 -BackupFile "backups\absen_rohis-20261201-020000.sql" -TargetDatabase absen_rohis
#   .\scripts\restore-mysql.ps1 -BackupFile "backups\absen_rohis_staging-....sql" -TargetDatabase absen_rohis_restore_test
#
# File backup dibuat scripts\backup-mysql.ps1 (tanpa CREATE DATABASE/USE),
# sehingga bisa direstore ke database target mana pun.
# SAFETY: script MENIMPA seluruh isi TargetDatabase. Konfirmasi eksplisit diwajibkan
#         untuk nama database yang bukan pola '*restore_test*' / '*staging*'.

param(
  [Parameter(Mandatory = $true)][string]$BackupFile,
  [Parameter(Mandatory = $true)][string]$TargetDatabase,
  [string]$MySql = "C:\laragon\bin\mysql\mysql-8.0.30-winx64\bin\mysql.exe"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $MySql)) { throw "mysql.exe tidak ditemukan: $MySql" }
if (-not (Test-Path $BackupFile)) { throw "File backup tidak ditemukan: $BackupFile" }

# Decompress .gz bila perlu
if ($BackupFile -like "*.gz") {
  $gzip = Get-Command gzip -ErrorAction SilentlyContinue
  if (-not $gzip) { throw "gzip tidak tersedia untuk dekompresi $BackupFile" }
  $decompressed = $BackupFile -replace '\.gz$'
  gzip -dk $BackupFile
  $BackupFile = $decompressed
}

$isSafeTarget = $TargetDatabase -like "*restore_test*" -or $TargetDatabase -like "*staging*"
if (-not $isSafeTarget) {
  $answer = Read-Host "PERINGATAN: '$TargetDatabase' akan DITIMPA penuh dari '$BackupFile'. Ketik YES untuk lanjut"
  if ($answer -ne "YES") { Write-Output "Dibatalkan."; exit 1 }
}

$envHost = if ($env:MYSQL_HOST) { $env:MYSQL_HOST } else { "127.0.0.1" }
$envPort = if ($env:MYSQL_PORT) { $env:MYSQL_PORT } else { "3306" }
$envUser = if ($env:MYSQL_USER) { $env:MYSQL_USER } else { "root" }

# Buat database target bila belum ada, lalu import
& $MySql --host=$envHost --port=$envPort --user=$envUser `
  -e "CREATE DATABASE IF NOT EXISTS \`"$TargetDatabase\`" CHARACTER SET utf8mb4;"
if ($LASTEXITCODE -ne 0) { throw "Gagal membuat database target." }

cmd /c "`"$MySql`" --host=$envHost --port=$envPort --user=$envUser $TargetDatabase < `"$BackupFile`""
if ($LASTEXITCODE -ne 0) { throw "Restore GAGAL (exit=$LASTEXITCODE)." }

Write-Output "OK: restore selesai ke database '$TargetDatabase' dari '$BackupFile'."
Write-Output "Verifikasi disarankan: bandingkan COUNT(*) tabel utama dengan sumber."
