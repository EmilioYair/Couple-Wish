# Wishlist En Pareja - Respaldo Supabase PostgreSQL (Windows PowerShell 5.1)
# Uso:
#   $env:SUPABASE_DB_URL = "postgresql://..."
#   .\scripts\backup-supabase.ps1
# Requiere pg_dump y pg_restore en PATH (PostgreSQL Client Tools).

param(
  [string]$BackupRoot = "backups",
  [int]$DailyKeep = 7,
  [int]$WeeklyKeep = 4
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($env:SUPABASE_DB_URL)) {
  Write-Error "Falta la variable de entorno SUPABASE_DB_URL. No la guardes en el repositorio."
  exit 1
}

if (-not (Get-Command pg_dump -ErrorAction SilentlyContinue)) {
  Write-Error "No se encontró pg_dump en PATH."
  exit 1
}

if (-not (Get-Command pg_restore -ErrorAction SilentlyContinue)) {
  Write-Error "No se encontró pg_restore en PATH."
  exit 1
}

$dailyDir = Join-Path $BackupRoot "daily"
$weeklyDir = Join-Path $BackupRoot "weekly"
New-Item -ItemType Directory -Force -Path $dailyDir | Out-Null
New-Item -ItemType Directory -Force -Path $weeklyDir | Out-Null

$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dailyFile = Join-Path $dailyDir "wishlist-$timestamp.dump"

Write-Host "[1/3] Ejecutando pg_dump (--format=custom)..."
pg_dump --format=custom --no-owner --no-privileges --file="$dailyFile" "$env:SUPABASE_DB_URL"
if ($LASTEXITCODE -ne 0) {
  Write-Error "pg_dump falló (exit $LASTEXITCODE)."
  exit $LASTEXITCODE
}

Write-Host "[2/3] Verificando integridad del archivo con pg_restore --list..."
$toc = pg_restore --list "$dailyFile"
if ($LASTEXITCODE -ne 0 -or -not $toc) {
  Write-Error "Verificación pg_restore --list falló para $dailyFile."
  exit 1
}

# Copia semanal (domingos)
if ((Get-Date).DayOfWeek -eq [System.DayOfWeek]::Sunday) {
  $weekStamp = Get-Date -Format "yyyy-'W'ww"
  $weeklyFile = Join-Path $weeklyDir "wishlist-$weekStamp.dump"
  Copy-Item -Path "$dailyFile" -Destination "$weeklyFile" -Force
  Write-Host "Copia semanal actualizada: $weeklyFile"
}

Write-Host "[3/3] Aplicando retención ($DailyKeep diarios / $WeeklyKeep semanales)..."
Get-ChildItem -Path $dailyDir -Filter "*.dump" |
  Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $DailyKeep |
  Remove-Item -Force

Get-ChildItem -Path $weeklyDir -Filter "*.dump" |
  Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $WeeklyKeep |
  Remove-Item -Force

Write-Host "Respaldo verificado correctamente: $dailyFile"
