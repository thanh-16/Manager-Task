#!/usr/bin/env bash
# TeamDesk PostgreSQL Verified Restore Script
# Usage:
#   ./scripts/restore_db.sh backups/teamdesk_teamdesk_20260101T000000Z.dump
#   ./scripts/restore_db.sh backups/teamdesk_teamdesk_20260101T000000Z.dump --yes

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENV_FILE="${ENV_FILE:-${ROOT_DIR}/.env}"

usage() {
  cat <<'EOF'
Usage:
  ./scripts/restore_db.sh <backup_file.dump|backup_file.sql.gz> [--yes]

Environment overrides:
  COMPOSE_FILE    Path to compose file (default: ./docker-compose.prod.yml)
  PG_SERVICE      Postgres service name (default: postgres)
  POSTGRES_USER   PostgreSQL user (default: from .env or 'teamdesk')
  POSTGRES_DB     Target PostgreSQL database (default: from .env or 'teamdesk')
EOF
}

BACKUP_FILE=""
AUTO_CONFIRM="false"

for arg in "$@"; do
  case "${arg}" in
    -h|--help)
      usage
      exit 0
      ;;
    --yes|-y)
      AUTO_CONFIRM="true"
      ;;
    -*)
      echo "[restore_db] ERROR: Unknown flag '${arg}'." >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -n "${BACKUP_FILE}" ]]; then
        echo "[restore_db] ERROR: Unexpected extra argument '${arg}'." >&2
        usage >&2
        exit 1
      fi
      BACKUP_FILE="${arg}"
      ;;
  esac
done

if [[ -z "${BACKUP_FILE}" ]]; then
  echo "[restore_db] ERROR: Backup file path is required." >&2
  usage >&2
  exit 1
fi

if [[ ! -f "${BACKUP_FILE}" || ! -s "${BACKUP_FILE}" ]]; then
  echo "[restore_db] ERROR: Backup file not found or empty: ${BACKUP_FILE}" >&2
  exit 1
fi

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

# Pre-flight archive verification BEFORE touching the target database
case "${BACKUP_FILE}" in
  *.dump)
    echo "[restore_db] Verifying PostgreSQL custom archive integrity..."
    if ! docker compose -f "${COMPOSE_FILE}" exec -T "${PG_SERVICE}" pg_restore --list < "${BACKUP_FILE}" > /dev/null; then
      echo "[restore_db] ERROR: Backup archive failed pg_restore --list validation. Aborting." >&2
      exit 1
    fi
    ARCHIVE_KIND="dump"
    ;;
  *.sql.gz)
    echo "[restore_db] Verifying gzip SQL archive integrity..."
    if ! gzip -t "${BACKUP_FILE}"; then
      echo "[restore_db] ERROR: gzip archive failed integrity check. Aborting." >&2
      exit 1
    fi
    ARCHIVE_KIND="sql_gz"
    ;;
  *)
    echo "[restore_db] ERROR: Unsupported backup extension (expected .dump or .sql.gz): ${BACKUP_FILE}" >&2
    exit 1
    ;;
esac

echo "[restore_db] Target Compose : ${COMPOSE_FILE}"
echo "[restore_db] Target Service : ${PG_SERVICE}"
echo "[restore_db] Target Database: ${POSTGRES_DB} (user: ${POSTGRES_USER})"
echo "[restore_db] Source Backup  : ${BACKUP_FILE}"

if [[ "${AUTO_CONFIRM}" != "true" ]]; then
  echo ""
  echo "WARNING: This operation will overwrite tables in database '${POSTGRES_DB}'."
  printf "Type the target database name ('%s') to continue: " "${POSTGRES_DB}"
  read -r CONFIRM_INPUT
  if [[ "${CONFIRM_INPUT}" != "${POSTGRES_DB}" ]]; then
    echo "[restore_db] Aborted by user."
    exit 1
  fi
fi

echo "[restore_db] Restoring '${BACKUP_FILE}' into '${POSTGRES_DB}'..."
if [[ "${ARCHIVE_KIND}" == "dump" ]]; then
  docker compose -f "${COMPOSE_FILE}" exec -T "${PG_SERVICE}" \
    pg_restore -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
      --clean --if-exists --no-owner --no-privileges --single-transaction \
    < "${BACKUP_FILE}"
else
  gunzip -c "${BACKUP_FILE}" | docker compose -f "${COMPOSE_FILE}" exec -T "${PG_SERVICE}" \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" > /dev/null
fi

MIGRATION_COUNT="$(docker compose -f "${COMPOSE_FILE}" exec -T "${PG_SERVICE}" \
  psql -tAc "SELECT count(*) FROM _schema_migrations;" -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" | tr -d '[:space:]')"

echo "[restore_db] Restore completed successfully. Verified _schema_migrations rows: ${MIGRATION_COUNT}."
