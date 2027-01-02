#!/usr/bin/env bash
# One-command installation of the POD IoT platform with Docker (Linux, macOS, Windows WSL2 / Git Bash).
# Windows without bash: double-click scripts\setup.cmd, or run scripts\setup.ps1 in PowerShell.
#
#   bash scripts/setup.sh                 create .env with random secrets (first run), build, start, print logins
#   bash scripts/setup.sh --check         only check this computer (Docker, ports, disk); changes nothing
#   bash scripts/setup.sh --demo-data     ... then load demo data: 8 devices, 24 h of readings, alerts (replaces devices!)
#   bash scripts/setup.sh --test          ... then run the automated test suite (separate test database)
#   bash scripts/setup.sh --demo          ... then run the API walkthrough (scripts/demo.sh)
#   bash scripts/setup.sh --reset         delete this installation (containers, data, .env) and install again
#   ADMIN_EMAIL=you@company.com bash scripts/setup.sh    choose the admin login (first run only)
#   API_PORT=9000 SIMULATOR_PORT=9001 bash scripts/setup.sh   other host ports (first run only)
#
# Safe to run again: an existing .env is kept (secrets and passwords never change), the database
# volume is kept, migrations apply only what is new, and the seed never overwrites existing data.
# Requirements: Docker with the Compose v2 plugin (Docker Desktop includes it), curl, ~4 GB free disk.
# Troubleshooting for every known error: docs/INSTALL.md
# Windows line endings (CRLF) break bash before anything else runs: detect them first. The trailing "#"
# on these lines keeps them working even when the file itself has CRLF endings.
if grep -q $'\r' "$0" 2>/dev/null; then printf 'ERROR: this file has Windows line endings (CRLF).\nFix:   run once:  sed -i "s/\\r$//" scripts/*.sh   then run again (on Windows you can use scripts\\setup.cmd instead)\n' >&2; exit 1; fi #
set -euo pipefail

cd "$(dirname "$0")/.."
RUN_TESTS=0; RUN_DEMO=0; RUN_DEMO_DATA=0; CHECK_ONLY=0; RESET=0; ASSUME_YES=0
for arg in "$@"; do
  case "$arg" in
    --test) RUN_TESTS=1 ;;
    --demo) RUN_DEMO=1 ;;
    --demo-data) RUN_DEMO_DATA=1 ;;
    --check) CHECK_ONLY=1 ;;
    --reset) RESET=1 ;;
    --yes|-y) ASSUME_YES=1 ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown option: $arg (use --help)" >&2; exit 2 ;;
  esac
done

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '  \033[1;32mOK\033[0m   %s\n' "$*"; }
warn() { printf '  \033[1;33mWARN\033[0m %s\n' "$*"; }
die()  {
  printf '\n\033[1;31mERROR:\033[0m %s\n' "$1" >&2
  if [[ -n "${2:-}" ]]; then printf '\033[1mFix:\033[0m   %s\n' "$2" >&2; fi
  printf 'More help: docs/INSTALL.md\n' >&2
  exit 1
}

LOG=.setup.log
: > "$LOG"

# ---------------------------------------------------------------- explain known errors
# Reads Docker output and prints the fix for errors people actually hit.
diagnose() {
  local f="$1"
  if grep -qiE "port is already allocated|address already in use|bind: .*only one usage" "$f"; then
    echo "Fix: a port is used by another program. Install on other ports:"
    echo "     bash scripts/setup.sh --reset   then   API_PORT=9780 SIMULATOR_PORT=9781 bash scripts/setup.sh"
  fi
  if grep -qiE "password authentication failed" "$f"; then
    echo "Fix: the database was created by an earlier install with another password (old volume, new .env)."
    echo "     Start clean: bash scripts/setup.sh --reset"
  fi
  if grep -qiE "no space left on device" "$f"; then
    echo "Fix: the disk is full. Free space (docker system prune -a) or give Docker Desktop more disk, then run again."
  fi
  if grep -qiE 'image ".*": already exists' "$f"; then
    echo "Fix: an older copy of this project built one image three times at once (Docker 29). Update the code:"
    echo "     git pull   then run again (the image is now built once)."
  fi
  if grep -qiE "pull access denied|repository does not exist" "$f"; then
    echo "Fix: Docker tried to download an image that is built locally. Update Docker Desktop / the compose plugin"
    echo "     (docker compose version should be 2.20 or newer), then run again."
  fi
  if grep -qiE "TLS handshake timeout|i/o timeout|failed to resolve source metadata|temporary failure in name resolution|ENOTFOUND|EAI_AGAIN" "$f"; then
    echo "Fix: no internet access while downloading images or packages. Check the network / proxy / VPN and run again."
  fi
  if grep -qiE "Cannot connect to the Docker daemon|error during connect|docker daemon is not running|pipe/docker_engine" "$f"; then
    echo "Fix: Docker is not running. Start Docker Desktop (or: sudo systemctl start docker), wait until it says running, run again."
  fi
  if grep -qiE "permission denied.*docker.sock" "$f"; then
    echo "Fix: this user may not use Docker. Run with sudo, or: sudo usermod -aG docker \$USER  then log out and in."
  fi
  if grep -qiE "exit code: 137|out of memory|JavaScript heap out of memory" "$f"; then
    echo "Fix: not enough memory for the build. Give Docker at least 2 GB RAM (Docker Desktop > Settings > Resources)."
  fi
  if grep -qiE "exec format error" "$f"; then
    echo "Fix: an image for another CPU type was cached. Run: docker compose build --no-cache  then run again."
  fi
  return 0
}

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
free_port() { local p="$1"; while port_busy "$p"; do p=$((p + 1)); done; echo "$p"; }

# ---------------------------------------------------------------- requirements
say "Checking this computer"
command -v docker >/dev/null 2>&1 || die "Docker is not installed" \
  "install Docker Desktop (Windows/Mac) or Docker Engine (Linux): https://docs.docker.com/get-docker/  then run again"
ok "docker found: $(docker --version 2>/dev/null | head -1)"
if ! docker compose version >/dev/null 2>&1; then
  if command -v docker-compose >/dev/null 2>&1; then
    die "only the old 'docker-compose' (v1) is installed; this project needs Docker Compose v2 ('docker compose')" \
        "Linux: sudo apt-get install docker-compose-plugin (or docker-compose-v2) · Windows/Mac: update Docker Desktop"
  fi
  die "Docker Compose v2 is missing" "Linux: sudo apt-get install docker-compose-plugin · Windows/Mac: update Docker Desktop"
fi
ok "compose: $(docker compose version 2>/dev/null | head -1)"
if ! docker info >"$LOG" 2>&1; then
  if grep -qi "permission denied" "$LOG"; then
    die "this user may not use Docker" "run with sudo, or: sudo usermod -aG docker \$USER  then log out and log in again"
  fi
  die "Docker is installed but not running" "start Docker Desktop (or: sudo systemctl start docker), wait until it is running, then run again"
fi
ok "Docker is running"
command -v curl >/dev/null 2>&1 || die "curl is required" "Linux: sudo apt-get install curl (Mac and Git Bash include it)"
ok "curl found"
free_kb=$(df -Pk . | awk 'NR==2 {print $4}')
if [[ -n "$free_kb" && "$free_kb" -lt 3000000 ]]; then
  warn "only $((free_kb / 1024)) MB free disk here; the first build needs about 3-4 GB (Docker Desktop has its own disk limit)"
else
  ok "disk space: $((free_kb / 1024 / 1024)) GB free"
fi

existing_stack=$(docker compose ps -q 2>/dev/null | head -1 || true)
existing_volume=$(docker volume ls -q 2>/dev/null | grep -x "pod-iot_pgdata" || true)

if [[ $CHECK_ONLY -eq 1 ]]; then
  for pair in "API_PORT:${API_PORT:-8780}" "SIMULATOR_PORT:${SIMULATOR_PORT:-8781}"; do
    name=${pair%%:*}; port=${pair##*:}
    if [[ -f .env ]]; then v=$(grep "^${name}=" .env | cut -d= -f2- | tr -d '\r' || true); port=${v:-$port}; fi
    if port_busy "$port"; then
      if [[ -n "$existing_stack" ]]; then ok "port $port is used by this installation"; else warn "port $port is used by another program (the install picks the next free one)"; fi
    else ok "port $port is free"; fi
  done
  if [[ -n "$existing_volume" && ! -f .env ]]; then warn "an old database exists without .env: install with --reset"; fi
  echo; say "Check finished. Install with: bash scripts/setup.sh"
  exit 0
fi

# ---------------------------------------------------------------- reset
if [[ $RESET -eq 1 ]]; then
  if [[ $ASSUME_YES -ne 1 ]]; then
    printf 'This deletes the POD IoT containers, its database (all devices and readings) and .env. Type yes: '
    read -r answer
    [[ "$answer" == "yes" ]] || die "reset cancelled"
  fi
  say "Removing the old installation"
  docker compose --profile test down -v --remove-orphans >"$LOG" 2>&1 || true
  rm -f .env .setup-credentials
  existing_stack=""; existing_volume=""
fi

# ---------------------------------------------------------------- .env (first run only)
rand() { # random hex string of $1 bytes
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex "$1"; else head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; fi
}
set_env() { # set_env KEY VALUE (replaces the line KEY=... in .env)
  local key="$1" value="$2"
  if grep -q "^${key}=" .env; then
    sed -i.bak "s|^${key}=.*|${key}=${value}|" .env && rm -f .env.bak
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}
get_env() { grep "^$1=" .env | head -1 | cut -d= -f2- | tr -d '\r'; }

CREDS=.setup-credentials
if [[ ! -f .env ]]; then
  if [[ -n "$existing_volume" ]]; then
    die "an earlier installation's database still exists, but .env (its passwords) is gone" \
        "start clean with: bash scripts/setup.sh --reset   (or restore the old .env)"
  fi
  say "Creating .env with random secrets"
  umask 077
  tr -d '\r' < .env.example > .env
  db_password=$(rand 24)
  set_env POSTGRES_PASSWORD "$db_password"
  set_env DATABASE_URL "postgresql://pod_iot:${db_password}@localhost:5432/pod_iot?schema=public"
  set_env JWT_ACCESS_SECRET "$(rand 48)"
  set_env DEVICE_KEY_PEPPER "$(rand 48)"
  set_env NOTIFY_SIGNING_KEY "$(rand 48)"
  want_api=${API_PORT:-8780}; want_sim=${SIMULATOR_PORT:-8781}
  api_port=$(free_port "$want_api")
  sim_port=$want_sim; [[ "$sim_port" == "$api_port" ]] && sim_port=$((api_port + 1))
  sim_port=$(free_port "$sim_port"); [[ "$sim_port" == "$api_port" ]] && sim_port=$(free_port $((api_port + 1)))
  if [[ "$api_port" != "$want_api" ]]; then warn "port $want_api is busy: the API will use $api_port"; fi
  if [[ "$sim_port" != "$want_sim" ]]; then warn "port $want_sim is busy: the simulator will use $sim_port"; fi
  set_env API_PORT "$api_port"
  set_env SIMULATOR_PORT "$sim_port"
  admin_email="${ADMIN_EMAIL:-admin@example.com}"
  admin_password=$(rand 12); operator_password=$(rand 12); viewer_password=$(rand 12)
  set_env SEED_ADMIN_EMAIL "$admin_email"
  set_env SEED_ADMIN_PASSWORD "$admin_password"
  set_env SEED_OPERATOR_EMAIL "operator@example.com"
  set_env SEED_OPERATOR_PASSWORD "$operator_password"
  set_env SEED_VIEWER_EMAIL "viewer@example.com"
  set_env SEED_VIEWER_PASSWORD "$viewer_password"
  chmod 600 .env
  {
    echo "# POD IoT logins created by scripts/setup.sh on $(date -u +%FT%TZ). Keep private; delete after saving them elsewhere."
    echo "ADMIN     $admin_email  $admin_password"
    echo "OPERATOR  operator@example.com  $operator_password"
    echo "VIEWER    viewer@example.com  $viewer_password"
  } > "$CREDS"
  chmod 600 "$CREDS"
else
  say "Keeping the existing .env"
  if grep -q $'\r' .env; then tr -d '\r' < .env > .env.tmp && mv .env.tmp .env && chmod 600 .env; fi
  # settings added in later versions: append them so an older .env keeps working
  grep -q '^NOTIFY_SIGNING_KEY=' .env || { say "Adding NOTIFY_SIGNING_KEY to .env"; set_env NOTIFY_SIGNING_KEY "$(rand 48)"; }
  if grep -Eq '^(JWT_ACCESS_SECRET|DEVICE_KEY_PEPPER|NOTIFY_SIGNING_KEY|POSTGRES_PASSWORD)=(replace-with|change-me)' .env; then
    die ".env still contains placeholders" "edit .env, or run: bash scripts/setup.sh --reset   to let this script generate one"
  fi
fi

API_PORT=$(get_env API_PORT); API_PORT=${API_PORT:-8780}
SIM_PORT=$(get_env SIMULATOR_PORT); SIM_PORT=${SIM_PORT:-8781}

# ---------------------------------------------------------------- build + start
say "Building images and starting database, migrations, API, worker and simulator"
echo "    (the first build downloads about 1 GB and takes 3-10 minutes; output goes to $LOG)"
if ! docker compose up -d --build >"$LOG" 2>&1; then
  echo; tail -25 "$LOG"; echo
  diagnose "$LOG"
  die "starting the containers failed (output above, full log in $LOG)"
fi

say "Waiting for the API to be ready on port $API_PORT"
for i in $(seq 1 100); do
  if curl -fsS "http://127.0.0.1:${API_PORT}/health/ready" >/dev/null 2>&1; then break; fi
  migrate_state=$(docker compose ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' 2>/dev/null | awk '$1=="migrate" {print $2" "$3}' || true)
  if { [[ "$migrate_state" == exited* && "$migrate_state" != "exited 0" ]]; } || [[ $i -eq 100 ]]; then
    docker compose ps -a || true
    docker compose logs --tail 40 migrate api >"$LOG.services" 2>&1 || true
    tail -40 "$LOG.services"; echo
    diagnose "$LOG.services"
    die "the API did not start (logs above, also in $LOG.services)"
  fi
  sleep 3
done
say "API is ready"

if [[ $RUN_TESTS -eq 1 ]]; then
  say "Running the automated tests (they use a separate <db>_test database, never your data)"
  docker compose --profile test run --rm --build test
fi

if [[ $RUN_DEMO_DATA -eq 1 ]]; then
  say "Loading demo data (replaces all devices, readings and alerts)"
  docker compose exec -T api node dist/database/demo-data.js --reset
fi

if [[ $RUN_DEMO -eq 1 ]]; then
  [[ -f $CREDS ]] || die "--demo needs the admin password" "run: ADMIN_EMAIL=... ADMIN_PASSWORD=... bash scripts/demo.sh"
  read -r _ demo_email demo_password < <(grep '^ADMIN' "$CREDS")
  ADMIN_EMAIL="$demo_email" ADMIN_PASSWORD="$demo_password" BASE_URL="http://127.0.0.1:${API_PORT}" bash scripts/demo.sh
fi

# ---------------------------------------------------------------- summary
cat <<EOF

POD IoT is running.
  Dashboard        http://localhost:${API_PORT}/admin
  API (Swagger)    http://localhost:${API_PORT}/docs
  API base URL     http://localhost:${API_PORT}/api/v1
  Health           http://localhost:${API_PORT}/health/ready
  Device simulator http://localhost:${SIM_PORT}

EOF
if [[ -f $CREDS ]]; then
  echo "Logins (also saved in $CREDS, readable only by you):"
  grep -v '^#' "$CREDS" | sed 's/^/  /'
fi
echo
echo "Demo data:  bash scripts/setup.sh --demo-data     Stop: docker compose down     Start again: docker compose up -d"
echo "Logs: docker compose logs -f api worker           Tests: bash scripts/setup.sh --test"
