#!/usr/bin/env bash # (if you see "$'\r': command not found", the file has Windows line ends: run  sed -i 's/\r$//' scripts/*.sh) #
# Full backup of the POD IoT server: the whole PostgreSQL database (pg_dump, compressed) and the
# device simulator's data volume. Restore with scripts/restore.sh.
#
#   bash scripts/backup.sh                      # into ./backups, keep the newest 14
#   bash scripts/backup.sh --keep 30 --tag before-upgrade
#   bash scripts/backup.sh --copy-to backup@other-host:/srv/pod-iot   # also copy off this server (rsync/ssh)
#   bash scripts/backup.sh --with-env           # also keep .env (secrets!) - needed for device keys on a NEW server
#
# Nightly at 02:17 (crontab -e):
#   17 2 * * * cd /opt/pod-iot && bash scripts/backup.sh --tag nightly --keep 14 >> backups/backup.log 2>&1
set -euo pipefail

cd "$(dirname "$0")/.."
DIR=backups KEEP=14 TAG=manual COPY_TO="" WITH_ENV=0 SIM=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) DIR=$2; shift 2 ;;
    --keep) KEEP=$2; shift 2 ;;
    --tag) TAG=$2; shift 2 ;;
    --copy-to) COPY_TO=$2; shift 2 ;;
    --with-env) WITH_ENV=1; shift ;;
    --no-sim) SIM=0; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "Unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
done
[[ "$KEEP" =~ ^[0-9]+$ && "$KEEP" -ge 1 ]] || { echo "--keep must be a number >= 1" >&2; exit 2; }
[[ "$TAG" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "--tag: letters, digits . _ - only" >&2; exit 2; }

log() { echo "$(date -u +%FT%TZ) $*"; }
die() { log "BACKUP FAILED: $*"; exit 1; }

[[ -f .env ]] || die ".env not found: run this in the project folder on the server"
set -a; # shellcheck disable=SC1091
source <(sed 's/\r$//' .env | grep -E '^(POSTGRES_USER|POSTGRES_DB)='); set +a
: "${POSTGRES_USER:?POSTGRES_USER missing in .env}" "${POSTGRES_DB:?POSTGRES_DB missing in .env}"
docker compose ps --status running --services 2>/dev/null | grep -qx db || die "the database container is not running (docker compose up -d db)"

free_mb=$(df -Pm . | awk 'NR==2 {print $4}')
[[ "${free_mb:-0}" -ge 200 ]] || die "only ${free_mb} MB free on this disk; delete old backups or images first (docker image prune -f)"

mkdir -p "$DIR"; chmod 700 "$DIR"
stamp=$(date -u +%Y%m%d-%H%M%S)
set_dir="$DIR/pod-iot-$stamp-$TAG"
mkdir "$set_dir"

log "database $POSTGRES_DB -> $set_dir/db.dump"
docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner > "$set_dir/db.dump" \
  || { rm -rf "$set_dir"; die "pg_dump failed"; }
# a dump that pg_restore cannot list is not a backup
docker compose exec -T db pg_restore -l < "$set_dir/db.dump" > /dev/null || { rm -rf "$set_dir"; die "the dump is not readable"; }

if [[ $SIM -eq 1 ]] && docker compose ps --status running --services 2>/dev/null | grep -qx simulator; then
  log "simulator data -> $set_dir/simulator.tgz"
  docker compose exec -T simulator tar -C /data -czf - . > "$set_dir/simulator.tgz" || log "warning: simulator data not saved"
fi
if [[ $WITH_ENV -eq 1 ]]; then
  install -m 600 .env "$set_dir/env"
  log "warning: $set_dir/env contains the server's secrets - keep this backup private"
fi
counts=$(docker compose exec -T db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
  "SELECT 'devices=' || (SELECT count(*) FROM devices) || ' readings=' || (SELECT count(*) FROM readings) || ' alerts=' || (SELECT count(*) FROM alerts)" 2>/dev/null || echo "?")
{ echo "created=$(date -u +%FT%TZ)"; echo "commit=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"; echo "$counts"; } > "$set_dir/INFO"
log "done: $set_dir ($(du -sh "$set_dir" | cut -f1); $counts)"

# keep the newest $KEEP sets with this tag (nightly, pre-deploy and manual backups are counted separately)
mapfile -t sets < <(ls -1d "$DIR"/pod-iot-*-"$TAG"/ 2>/dev/null | sort -r)
for old in "${sets[@]:$KEEP}"; do rm -rf "$old"; log "removed old backup $old"; done

if [[ -n "$COPY_TO" ]]; then
  log "copying to $COPY_TO"
  rsync -a "$set_dir" "$COPY_TO/" || die "copy to $COPY_TO failed (the local backup is kept)"
fi
