#!/usr/bin/env bash
# Nightly backup of the two things that are NOT in git: the database and the uploaded files.
# Writes to /opt/fikra-data/backups and keeps the last 14 days: a database dump and a pictures folder per night.
# The server's own daily backup (Hetzner Backups) copies these files off the server; also download them to your computer from time to time (docs/deploy.md).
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

# 2. Uploaded files (X-rays, cheque photos, logos): a folder per night, uploads_<date>/ = the uploads folder as it was.
# A picture never changes after upload, so a file already in the night before's folder is not copied again: it is a
# hard link to the same bytes (--link-dest). Every folder looks complete, but each picture takes its space only once.
# Restore = copy one folder back. Deleting an old folder only frees the pictures no newer folder still has.
PREV=$(find "$DEST" -maxdepth 1 -type d -name 'uploads_????-??-??_????' | sort | tail -n 1)
rm -rf "$DEST/uploads_$STAMP.tmp"
rsync -a --delete ${PREV:+--link-dest="$PREV"} "$DATA/uploads/" "$DEST/uploads_$STAMP.tmp/"
rm -rf "$DEST/uploads_$STAMP" # run twice in the same minute: the newer copy wins
mv -T "$DEST/uploads_$STAMP.tmp" "$DEST/uploads_$STAMP"

# 3. Old backups out. Folders go by the date in their name (rsync gives a folder the date of its source).
find "$DEST" -maxdepth 1 -type f \( -name 'db_*.dump' -o -name 'uploads_*.tar.gz' \) -mtime +"$KEEP_DAYS" -delete
CUTOFF="uploads_$(date -u -d "-$KEEP_DAYS days" +%Y-%m-%d)"
find "$DEST" -maxdepth 1 -type d -name 'uploads_????-??-??_????' | while read -r dir; do
  if [[ "$(basename "$dir")" < "$CUTOFF" ]]; then rm -rf "$dir"; fi
done

echo "$(date -u +%FT%TZ) backup ok: db_$STAMP.dump uploads_$STAMP/"
