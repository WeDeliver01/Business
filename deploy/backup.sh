#!/usr/bin/env bash
# Backs up everything needed to restore Mind your Business: the database, uploaded documents and .env
# (which holds APP_ENCRYPTION_KEY). Run on the server from the release directory. Keeps the last
# KEEP backups (default 14) in BACKUP_DIR (default ~/business-os-backups).
#
#   deploy/backup.sh
#   crontab -e  ->  17 2 * * * cd ~/business-os && deploy/backup.sh >> ~/business-os-backups/backup.log 2>&1
#
# Copy the backup directory off the server too: a backup on the same disk does not survive the disk.
set -euo pipefail
cd "$(dirname "$0")/.."

DEST="${BACKUP_DIR:-$HOME/business-os-backups}"
KEEP="${KEEP:-14}"
DOCKER=(docker)
docker info >/dev/null 2>&1 || DOCKER=(sudo docker)

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$DEST/$stamp"
umask 077
mkdir -p "$out"

"${DOCKER[@]}" compose exec -T postgres pg_dump -U postgres -Fc business_os > "$out/business_os.dump"
"${DOCKER[@]}" compose exec -T storage tar -C /data -cf - . > "$out/documents.tar"
cp -p .env "$out/env"
( cd "$out" && sha256sum business_os.dump documents.tar env > SHA256SUMS )
echo "Backed up to $out ($(du -sh "$out" | cut -f1))"

# Prune the oldest beyond KEEP.
mapfile -t old < <(find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort | head -n -"$KEEP")
for d in "${old[@]}"; do rm -rf "${d:?}"; done
