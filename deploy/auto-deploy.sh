#!/usr/bin/env bash
# Pull-based continuous deployment (run every 2 minutes by deploy/systemd/pod-iot-deploy.timer).
#
# 1. git fetch: is there a new commit on origin/main?
# 2. ask GitHub (public API, no token) whether the CI workflow SUCCEEDED for exactly that commit;
#    if CI is still running or failed, do nothing (try again next time)
# 3. back up the database (scripts/backup.sh --tag pre-deploy), check out the commit, rebuild and restart with docker compose (migrations run first, in the
#    one-shot "migrate" service; the API starts only if they succeeded)
# 4. wait for /health/ready; if the new version is not healthy, go back to the previous commit
# 5. prune build cache (small disk)
#
# The server only reads from GitHub: no SSH key or password of the server is stored in GitHub.
# Usage: deploy/auto-deploy.sh [--force-check]   (env: APP_DIR, BRANCH, WORKFLOW_NAME, API_PORT)
set -euo pipefail

APP_DIR=${APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
BRANCH=${BRANCH:-main}
WORKFLOW_NAME=${WORKFLOW_NAME:-CI}
cd "$APP_DIR"

log() { echo "$(date -u +%FT%TZ) $*"; }

exec 9>/tmp/pod-iot-deploy.lock
flock -n 9 || { log "another deploy is running"; exit 0; }

git fetch -q origin "$BRANCH"
current=$(git rev-parse HEAD)
target=$(git rev-parse "origin/$BRANCH")
[[ "$current" == "$target" ]] && exit 0
# a commit that failed its health check once is not retried (push a fix, or delete the marker)
[[ -f ".deploy-failed-${target:0:12}" ]] && exit 0

# owner/repo from the remote URL (https://github.com/o/r(.git) or git@github.com:o/r(.git))
repo=$(git remote get-url origin | sed -E 's#^(https://github.com/|git@[^:]+:)##; s#\.git$##')
runs=$(curl -fsS -H 'Accept: application/vnd.github+json' \
  "https://api.github.com/repos/${repo}/actions/runs?head_sha=${target}&event=push&per_page=20") || {
  log "GitHub API not reachable; will retry"; exit 0; }
read -r status conclusion < <(jq -r --arg wf "$WORKFLOW_NAME" \
  '[.workflow_runs[] | select(.name == $wf)] | sort_by(.created_at) | last | "\(.status // "none") \(.conclusion // "none")"' <<<"$runs")

if [[ "$conclusion" != "success" ]]; then
  marker=".deploy-skip-${target:0:12}-${status}-${conclusion}"
  if [[ ! -f "$marker" ]]; then
    log "not deploying ${target:0:12}: CI status=${status} conclusion=${conclusion}"
    rm -f .deploy-skip-*; touch "$marker"
  fi
  exit 0
fi
rm -f .deploy-skip-*

log "deploying ${target:0:12} (was ${current:0:12}): $(git log -1 --format=%s "$target")"
# database backup before every deploy (a migration may change data); keeps the newest 3
if [[ -f scripts/backup.sh ]]; then
  bash scripts/backup.sh --tag pre-deploy --keep 3 --no-sim >/dev/null 2>&1 && log "pre-deploy backup done" \
    || log "warning: pre-deploy backup failed (deploying anyway)"
fi
deploy() {
  git checkout -q --detach "$1"
  docker compose up -d --build --remove-orphans
}
healthy() {
  local port; port=$(grep '^API_PORT=' .env | cut -d= -f2); port=${port:-8780}
  for _ in $(seq 1 40); do
    curl -fsS "http://127.0.0.1:${port}/health/ready" >/dev/null 2>&1 && return 0
    sleep 3
  done
  return 1
}

if deploy "$target" && healthy; then
  log "deployed ${target:0:12}: healthy"
else
  log "deploy of ${target:0:12} FAILED: rolling back to ${current:0:12}"
  docker compose logs --tail 40 migrate api worker || true
  # a migration that already ran stays applied: migrations are written to be backward compatible
  deploy "$current" && healthy && log "rollback to ${current:0:12}: healthy" || log "rollback FAILED: manual action needed"
  touch ".deploy-failed-${target:0:12}"
fi

docker builder prune -af >/dev/null 2>&1 || true
docker image prune -f >/dev/null 2>&1 || true
