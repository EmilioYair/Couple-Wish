#!/usr/bin/env bash
# Wishlist En Pareja - Respaldo Supabase PostgreSQL (Linux/macOS/CI)
# Uso:
#   SUPABASE_DB_URL="postgresql://..." ./scripts/backup-supabase.sh

set -euo pipefail

BACKUP_ROOT="${1:-backups}"
DAILY_KEEP="${DAILY_KEEP:-7}"
WEEKLY_KEEP="${WEEKLY_KEEP:-4}"

if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "ERROR: Falta SUPABASE_DB_URL en el entorno (no la guardes en el repo)." >&2
  exit 1
fi

command -v pg_dump >/dev/null 2>&1 || { echo "ERROR: pg_dump no está instalado." >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "ERROR: pg_restore no está instalado." >&2; exit 1; }

DAILY_DIR="$BACKUP_ROOT/daily"
WEEKLY_DIR="$BACKUP_ROOT/weekly"
mkdir -p "$DAILY_DIR" "$WEEKLY_DIR"

TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
DAILY_FILE="$DAILY_DIR/wishlist-${TIMESTAMP}.dump"

echo "[1/3] Ejecutando pg_dump (--format=custom)..."
pg_dump --format=custom --no-owner --no-privileges --file="$DAILY_FILE" "$SUPABASE_DB_URL"

echo "[2/3] Verificando integridad con pg_restore --list..."
pg_restore --list "$DAILY_FILE" >/dev/null

# Copia semanal los domingos (UTC day-of-week = 7)
if [[ "$(date -u +%u)" == "7" ]]; then
  WEEK_STAMP="$(date -u +%G-W%V)"
  WEEKLY_FILE="$WEEKLY_DIR/wishlist-${WEEK_STAMP}.dump"
  cp -f "$DAILY_FILE" "$WEEKLY_FILE"
  echo "Copia semanal actualizada: $WEEKLY_FILE"
fi

echo "[3/3] Aplicando retención (${DAILY_KEEP} diarios / ${WEEKLY_KEEP} semanales)..."
ls -1t "$DAILY_DIR"/*.dump 2>/dev/null | tail -n +"$((DAILY_KEEP + 1))" | xargs -r rm -f
ls -1t "$WEEKLY_DIR"/*.dump 2>/dev/null | tail -n +"$((WEEKLY_KEEP + 1))" | xargs -r rm -f

echo "Respaldo verificado correctamente: $DAILY_FILE"
