#!/usr/bin/env bash
# =============================================================================
# Flow Comm — PostgreSQL Restore & Verification Script
# =============================================================================
# Usage:
#   TARGET_DATABASE_URL="postgres://..." ./infra/postgres/restore.sh ./backups/flowcomm_20261209T000000Z.dump
# Encrypted backup:
#   BACKUP_PASSPHRASE="..." TARGET_DATABASE_URL="postgres://..." ./infra/postgres/restore.sh ./backups/flowcomm_20261209T000000Z.dump.enc
set -euo pipefail

BACKUP_FILE="${1:?Pass path to .dump or .dump.enc backup file}"
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL environment variable is required}"

if [[ ! -f "${BACKUP_FILE}" ]]; then
  echo "Backup file not found: ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ -f "${BACKUP_FILE}.sha256" ]]; then
  sha256sum -c "${BACKUP_FILE}.sha256"
fi

RESTORE_SOURCE="${BACKUP_FILE}"
TMP_DEC=""
cleanup() {
  if [[ -n "${TMP_DEC}" && -f "${TMP_DEC}" ]]; then
    rm -f "${TMP_DEC}"
  fi
}
trap cleanup EXIT

if [[ "${BACKUP_FILE}" == *.enc ]]; then
  : "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required for encrypted backup}"
  TMP_DEC="$(mktemp /tmp/flowcomm_restore_XXXXXX.dump)"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
    -in "${BACKUP_FILE}" -out "${TMP_DEC}" -pass env:BACKUP_PASSPHRASE
  RESTORE_SOURCE="${TMP_DEC}"
fi

pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-acl \
  --exit-on-error \
  --dbname="${TARGET_DATABASE_URL}" \
  "${RESTORE_SOURCE}"

echo "Restore completed. Re-verify RLS policies via infra/postgres/rls-and-partitions.sql."
