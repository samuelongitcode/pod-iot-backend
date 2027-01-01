#!/usr/bin/env bash # (if you see "$'\r': command not found", the file has Windows line ends: run  sed -i 's/\r$//' scripts/*.sh) #
# Restores a full backup made by scripts/backup.sh. REPLACES the current database.
#
#   bash scripts/restore.sh backups/pod-iot-20270101-021700-manual            # asks before it starts
#   bash scripts/restore.sh backups/pod-iot-20270101-021700-manual --yes
#
# 1. takes a safety backup of the current data first (tag before-restore)
# 2. stops api, worker and simulator
# 3. pg_restore --clean into the database, simulator data back into its volume
# 4. starts everything again (pending migrations run first) and waits for /health/ready
# Device keys work after a restore on a NEW server only with the old DEVICE_KEY_PEPPER in .env
# (backup.sh --with-env keeps it).
set -euo pipefail

cd "$(dirname "$0")/.."
SRC="" YES=0
for a in "$@"; do
  case "$a" in
    --yes|-y) YES=1 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) SRC=$a ;;
  esac
done
log() { echo "$(date -u +%FT%TZ) $*"; }
die() { log "RESTORE FAILED: $*"; exit 1; }

[[ -n "$SRC" ]] || { echo "Usage: bash scripts/restore.sh <backup folder or db.dump> [--yes]"; ls -1d backups/pod-iot-*/ 2>/dev/null | tail -5; exit 2; }
[[ -d "$SRC" ]] && DUMP="$SRC/db.dump" || DUMP="$SRC"
[[ -f "$DUMP" ]] || die "$DUMP not found"
SIMTGZ="$(dirname "$DUMP")/simulator.tgz"
[[ -f .env ]] || die ".env not found: run this in the project folder on the server"
set -a; # shellcheck disable=SC1091
source <(sed 's/\r$//' .env | grep -E '^(POSTGRES_USER|POSTGRES_DB|API_PORT)='); set +a

[[ -f "$(dirname "$DUMP")/INFO" ]] && { echo "Backup:"; sed 's/^/  /' "$(dirname "$DUMP")/INFO"; }
if [[ $YES -ne 1 ]]; then
  read -r -p "This REPLACES all data in database $POSTGRES_DB. Type yes to continue: " answer
  [[ "$answer" == "yes" ]] || { echo "Cancelled."; exit 1; }
fi

docker compose up -d db >/dev/null
for _ in $(seq 1 30); do docker compose exec -T db pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1 && break; sleep 2; done
docker compose exec -T db pg_restore -l < "$DUMP" > /dev/null || die "$DUMP is not a readable pg_dump file"

log "safety backup of the current data"
bash scripts/backup.sh --tag before-restore --keep 1000 || die "could not take the safety backup; nothing was changed"

log "stopping api, worker, simulator"
docker compose stop api worker simulator >/dev/null 2>&1 || true

log "restoring database from $DUMP"
docker compose exec -T db pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --single-transaction < "$DUMP" \
  || die "pg_restore failed (the transaction was rolled back; the old data is still there). Start again: docker compose up -d"

if [[ -f "$SIMTGZ" ]]; then
  log "restoring simulator data"
  docker compose run --rm --no-deps -T --entrypoint sh simulator -c 'rm -rf /data/* && tar -C /data -xzf -' < "$SIMTGZ" || log "warning: simulator data not restored"
fi

log "starting the application"
docker compose up -d >/dev/null
port=${API_PORT:-8780}
for _ in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:${port}/health/ready" >/dev/null 2>&1; then
    log "restore finished: API healthy on port $port"; exit 0
  fi
  sleep 3
done
die "the API did not become healthy: docker compose logs --tail 50 migrate api"
