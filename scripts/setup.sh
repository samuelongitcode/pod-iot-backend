#!/usr/bin/env bash
# One-command installation of the POD IoT platform with Docker.
#
#   ./scripts/setup.sh                  create .env with random secrets (first run), build, start, print logins
#   ./scripts/setup.sh --test           ... then run the automated test suite (separate test database)
#   ./scripts/setup.sh --demo           ... then run the API walkthrough (scripts/demo.sh)
#   ./scripts/setup.sh --demo-data      ... then load demo data: 8 devices, 24 h of readings, alerts (replaces devices!)
#   ADMIN_EMAIL=you@company.com ./scripts/setup.sh    choose the admin login (first run only)
#   API_PORT=9000 SIMULATOR_PORT=9001 ./scripts/setup.sh   other host ports (first run only)
#
# Safe to run again: an existing .env is kept (secrets and passwords never change), the database
# volume is kept, migrations apply only what is new, and the seed never overwrites existing data.
# Requirements: Docker with the Compose v2 plugin, openssl or /dev/urandom, curl.
set -euo pipefail

cd "$(dirname "$0")/.."
RUN_TESTS=0
RUN_DEMO=0
RUN_DEMO_DATA=0
for arg in "$@"; do
  case "$arg" in
    --test) RUN_TESTS=1 ;;
    --demo) RUN_DEMO=1 ;;
    --demo-data) RUN_DEMO_DATA=1 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "unknown option: $arg (use --help)" >&2; exit 2 ;;
  esac
done

say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- requirements
command -v docker >/dev/null || die "Docker is not installed: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing (package docker-compose-plugin or docker-compose-v2)"
docker info >/dev/null 2>&1 || die "Docker is not running, or this user may not use it (try sudo, or add the user to the docker group)"
command -v curl >/dev/null || die "curl is required"

rand() { # URL-safe random hex string of $1 bytes
  if command -v openssl >/dev/null; then openssl rand -hex "$1"; else head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; fi
}
set_env() { # set_env KEY VALUE (replaces the line KEY=... in .env)
  local key="$1" value="$2"
  if grep -q "^${key}=" .env; then
    sed -i.bak "s|^${key}=.*|${key}=${value}|" .env && rm -f .env.bak
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}
get_env() { grep "^$1=" .env | head -1 | cut -d= -f2-; }

# ---------------------------------------------------------------- .env (first run only)
CREDS=.setup-credentials
if [[ ! -f .env ]]; then
  say "Creating .env with random secrets"
  umask 077
  cp .env.example .env
  db_password=$(rand 24)
  set_env POSTGRES_PASSWORD "$db_password"
  set_env DATABASE_URL "postgresql://pod_iot:${db_password}@localhost:5432/pod_iot?schema=public"
  set_env JWT_ACCESS_SECRET "$(rand 48)"
  set_env DEVICE_KEY_PEPPER "$(rand 48)"
  set_env NOTIFY_SIGNING_KEY "$(rand 48)"
  set_env API_PORT "${API_PORT:-8780}"
  set_env SIMULATOR_PORT "${SIMULATOR_PORT:-8781}"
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
  # settings added in later versions: append them so an older .env keeps working
  grep -q '^NOTIFY_SIGNING_KEY=' .env || { say "Adding NOTIFY_SIGNING_KEY to .env"; set_env NOTIFY_SIGNING_KEY "$(rand 48)"; }
  if grep -Eq '^(JWT_ACCESS_SECRET|DEVICE_KEY_PEPPER|NOTIFY_SIGNING_KEY|POSTGRES_PASSWORD)=(replace-with|change-me)' .env; then
    die ".env still contains placeholders: edit it, or delete it to let this script generate one"
  fi
fi

API_PORT=$(get_env API_PORT); API_PORT=${API_PORT:-8780}
SIM_PORT=$(get_env SIMULATOR_PORT); SIM_PORT=${SIM_PORT:-8781}

# ---------------------------------------------------------------- build + start
say "Building images and starting database, migrations, API, worker and simulator (first build takes a few minutes)"
docker compose up -d --build

say "Waiting for the API to be ready"
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${API_PORT}/health/ready" >/dev/null 2>&1; then break; fi
  [[ $i -eq 60 ]] && { docker compose ps; docker compose logs --tail 50 migrate api; die "API did not become ready in 3 minutes (logs above)"; }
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
  [[ -f $CREDS ]] || die "--demo needs the admin password: run with ADMIN_EMAIL=... ADMIN_PASSWORD=... ./scripts/demo.sh"
  read -r _ demo_email demo_password < <(grep '^ADMIN' "$CREDS")
  ADMIN_EMAIL="$demo_email" ADMIN_PASSWORD="$demo_password" BASE_URL="http://127.0.0.1:${API_PORT}" ./scripts/demo.sh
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
echo "Demo device keys are printed once:   docker compose logs migrate | grep 'key (shown once)'"
echo "Stop: docker compose down   ·   Logs: docker compose logs -f api worker   ·   Tests: ./scripts/setup.sh --test"
