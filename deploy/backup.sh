#!/usr/bin/env bash
# Nightly backup of the two things that are NOT in git: the database and the uploaded files.
# Writes to /opt/fikra-data/backups and keeps the last 14 days. The server's own daily backup (Hetzner Backups)
# copies these files off the server; also download them to your computer from time to time (docs/deploy.md).
# Run by cron as the fikra user:  0 3 * * * /opt/fikra/deploy/backup.sh >> /opt/fikra-data/backups/backup.log 2>&1
set -euo pipefail

REPO=/opt/fikra
DATA=/opt/fikra-data
DEST="$DATA/backups"
KEEP_DAYS=14
STAMP=$(date -u +%Y-%m-%d_%H%M)

# POSTGRES_USER / POSTGRES_DB come from the root .env (the one docker compose reads).
set -a; source "$REPO/.env"; set +a
mkdir -p "$DEST"

# 1. Database: custom format (compressed, restore with pg_restore).
docker exec fikra-db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$DEST/db_$STAMP.dump.tmp"
mv "$DEST/db_$STAMP.dump.tmp" "$DEST/db_$STAMP.dump"

# 2. Uploaded files (X-rays, cheque photos, logos).
tar -czf "$DEST/uploads_$STAMP.tar.gz.tmp" -C "$DATA" uploads
mv "$DEST/uploads_$STAMP.tar.gz.tmp" "$DEST/uploads_$STAMP.tar.gz"

# 3. Old backups out.
find "$DEST" -maxdepth 1 -type f \( -name 'db_*.dump' -o -name 'uploads_*.tar.gz' \) -mtime +"$KEEP_DAYS" -delete

echo "$(date -u +%FT%TZ) backup ok: db_$STAMP.dump uploads_$STAMP.tar.gz"
