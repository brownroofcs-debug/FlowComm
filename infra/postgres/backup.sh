#!/usr/bin/env bash
# =============================================================================
# Flow Comm — Encrypted PostgreSQL Backup Script
# =============================================================================
# Usage:
#   DATABASE_URL="postgres://..." BACKUP_DIR="./backups" ./infra/postgres/backup.sh
# Optional encryption at rest:
#   BACKUP_PASSPHRASE="..." ./infra/postgres/backup.sh
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL environment variable is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

RAW_DUMP="${BACKUP_DIR}/flowcomm_${TIMESTAMP}.dump"
pg_dump --format=custom --compress=9 --no-owner --no-acl "${DATABASE_URL}" --file="${RAW_DUMP}"

if [[ -n "${BACKUP_PASSPHRASE:-}" ]]; then
  ENC_FILE="${RAW_DUMP}.enc"
  openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt \
    -in "${RAW_DUMP}" -out "${ENC_FILE}" -pass env:BACKUP_PASSPHRASE
  rm -f "${RAW_DUMP}"
  sha256sum "${ENC_FILE}" > "${ENC_FILE}.sha256"
  echo "Encrypted backup created: ${ENC_FILE}"
else
  sha256sum "${RAW_DUMP}" > "${RAW_DUMP}.sha256"
  echo "Compressed backup created: ${RAW_DUMP}"
fi

find "${BACKUP_DIR}" -type f \( -name "flowcomm_*.dump*" \) -mtime +"${RETENTION_DAYS}" -delete
