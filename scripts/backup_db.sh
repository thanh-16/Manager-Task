#!/usr/bin/env bash
# TeamDesk PostgreSQL Automated Backup Script (Compressed Custom Archive + Retention)
# Usage:
#   ./scripts/backup_db.sh
#   COMPOSE_FILE=docker-compose.yml BACKUP_RETENTION_DAYS=30 ./scripts/backup_db.sh

set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENV_FILE="${ENV_FILE:-${ROOT_DIR}/.env}"

# Load .env cleanly without overwriting already-exported environment variables
load_env_defaults() {
  local file="$1"
  [[ -f "${file}" ]] || return 0
  while IFS= read -r raw_line || [[ -n "${raw_line}" ]]; do
    local line="${raw_line%$'\r'}"
    line="${line#$'\xEF\xBB\xBF'}"
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "${line}" || "${line}" == \#* ]] && continue
    if [[ "${line}" == export[[:space:]]* ]]; then
      line="${line#export}"
      line="${line#"${line%%[![:space:]]*}"}"
    fi
    [[ "${line}" == *=* ]] || continue
    local key="${line%%=*}"
    local val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "${key}" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [[ -n "${!key+x}" ]]; then
      continue
    fi
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"
    if [[ "${val}" == \"*\" && "${#val}" -ge 2 ]]; then
      val="${val:1:${#val}-2}"
    elif [[ "${val}" == \'*\' && "${#val}" -ge 2 ]]; then
      val="${val:1:${#val}-2}"
    fi
    export "${key}=${val}"
  done < "${file}"
}

load_env_defaults "${ENV_FILE}"

COMPOSE_FILE="${COMPOSE_FILE:-${ROOT_DIR}/docker-compose.prod.yml}"
PG_SERVICE="${PG_SERVICE:-postgres}"
POSTGRES_USER="${POSTGRES_USER:-teamdesk}"
POSTGRES_DB="${POSTGRES_DB:-teamdesk}"
BACKUP_DIR="${BACKUP_DIR:-${ROOT_DIR}/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"

if ! [[ "${RETENTION_DAYS}" =~ ^[0-9]+$ ]]; then
  echo "[backup_db] ERROR: BACKUP_RETENTION_DAYS must be a non-negative integer (got '${RETENTION_DAYS}')." >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/teamdesk_${POSTGRES_DB}_${TIMESTAMP}.dump"
TMP_FILE="${OUT_FILE}.tmp"

cleanup_tmp() {
  rm -f "${TMP_FILE}"
}
trap cleanup_tmp EXIT

echo "[backup_db] Dumping database '${POSTGRES_DB}' from service '${PG_SERVICE}' (${COMPOSE_FILE})..."
docker compose -f "${COMPOSE_FILE}" exec -T "${PG_SERVICE}" \
  pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
    -Fc -Z 6 --no-owner --no-privileges \
  > "${TMP_FILE}"

if [[ ! -s "${TMP_FILE}" ]]; then
  echo "[backup_db] ERROR: Backup file is empty." >&2
  exit 1
fi

# Verify custom archive integrity via pg_restore --list inside the container
if ! docker compose -f "${COMPOSE_FILE}" exec -T "${PG_SERVICE}" pg_restore --list < "${TMP_FILE}" > /dev/null; then
  echo "[backup_db] ERROR: Archive verification (pg_restore --list) failed!" >&2
  exit 1
fi

mv -f "${TMP_FILE}" "${OUT_FILE}"
trap - EXIT

FILE_SIZE="$(wc -c < "${OUT_FILE}" | tr -d '[:space:]')"
echo "[backup_db] Verified backup written to ${OUT_FILE} (${FILE_SIZE} bytes)."

# Retention cleanup
DELETED_COUNT="$(find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name "teamdesk_*.dump" -o -name "teamdesk_*.sql.gz" \) -mtime "+${RETENTION_DAYS}" -print -delete | wc -l | tr -d '[:space:]')"
echo "[backup_db] Retention policy: ${RETENTION_DAYS} days (removed ${DELETED_COUNT} expired backup(s))."
