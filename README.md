# POD IoT Operations Platform — Backend API

Backend service for an IoT operations dashboard: it authenticates **users** and **devices**, ingests telemetry
(single readings or batches), validates and stores it, derives device online/offline status, raises
**threshold** and **offline** alerts without duplicates, sends **alert notifications** (webhook, e-mail, SMS,
WhatsApp) through a transactional outbox, and serves readings, alerts and summary metrics.

**Stack:** Node.js 22 · TypeScript · NestJS 11 · PostgreSQL 16 · Prisma 5 · Jest + Supertest · Docker Compose · GitHub Actions

[![CI](https://github.com/samuelongitcode/pod-iot-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/samuelongitcode/pod-iot-backend/actions/workflows/ci.yml)

| Document | Content |
|---|---|
| [docs/INSTALL.md](docs/INSTALL.md) | Install on Windows, Mac or Linux in one command, and the fix for every known install error |
| [docs/DEMO.md](docs/DEMO.md) | Live demo click by click: Swagger, dashboard and simulator, with every value to paste |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Self-test button, test data, finding and fixing production errors, backups and restore |
| [device-php/README.md](device-php/README.md) | A device in PHP for cPanel shared hosting: links with a device key, queues, retries, sends on a cron job |
| [docs/API.md](docs/API.md) | API contract with example requests and real responses |
| [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) | Security choices, data model, failure handling, first production changes, follow-up questions |
| [docs/diagrams/](docs/diagrams/README.md) | Architecture, flows, data model, CI/CD, production options (PNG + SVG) |
| [docs/postman_collection.json](docs/postman_collection.json) | Postman collection (login stores the token automatically) |
| `/docs` on a running server | Swagger UI / OpenAPI generated from the code |
| `/admin` on a running server | Operations dashboard: sign in, devices, keys, readings, alerts, rules, notifications, users |
| [scripts/install-prereqs.sh](scripts/install-prereqs.sh) | Fresh machine: installs Docker + Compose v2, git, curl, zip (Ubuntu/Debian/WSL, Mac) |
| [scripts/setup.sh](scripts/setup.sh) | One-command installation (random secrets, build, start, print logins) |
| [.github/workflows/ci.yml](.github/workflows/ci.yml) | CI: format, lint, type check, audit, tests, image build + vulnerability scan |
| [deploy/](deploy/auto-deploy.sh) | Pull-based CD: the server deploys `main` only after CI passed, with rollback |
| [scripts/demo.sh](scripts/demo.sh) | curl walkthrough of every feature |
| [device-simulator/](device-simulator/README.md) | Python web app that plays the devices (separate client of the API) |

---

## Installation (one command)

Requirements: **Docker** (Docker Desktop on Windows/Mac, Docker Engine + Compose v2 on Linux). Nothing else:
no Node.js, PostgreSQL or Python on the machine. Step-by-step for every computer and a fix for every known error:
**[docs/INSTALL.md](docs/INSTALL.md)**.

```bash
git clone https://github.com/samuelongitcode/pod-iot-backend.git
cd pod-iot-backend
bash scripts/setup.sh --check     # optional: checks Docker, ports and disk, changes nothing
bash scripts/setup.sh             # add --demo-data for a demo fleet, --test for the 113 automated tests
```

**Windows:** double-click `scripts\setup.cmd` (or run `scripts\setup.cmd -DemoData` in PowerShell): same steps,
no bash needed. `--reset` / `-Reset` deletes the installation and starts clean.

The script:

1. checks Docker is installed and running;
2. on the first run creates `.env` from `.env.example` with **random secrets and passwords** (mode 600);
3. builds the images and starts PostgreSQL, the migrations + seed, the API, the worker and the device simulator;
4. waits until `/health/ready` answers and prints the URLs and the three logins (also saved in
   `.setup-credentials`, readable only by you).

```
POD IoT is running.
  Dashboard        http://localhost:8780/admin
  API (Swagger)    http://localhost:8780/docs
  API base URL     http://localhost:8780/api/v1
  Device simulator http://localhost:8781
Logins: ADMIN admin@example.com <random> · OPERATOR … · VIEWER …
```

**Demo data** (for exploring the dashboard): `bash scripts/setup.sh --demo-data`, or on a running system
`docker compose exec api node dist/database/demo-data.js --reset`. It creates 8 devices on 3 sites in every status
(online, stale, offline, never seen, disabled) with 24 hours of readings, late and quarantined readings, and then lets
the **real** alert evaluator and offline sweep produce the alerts (one open, one acknowledged, one auto-resolved,
one offline). `--print-keys` prints the device keys, e.g. to connect the devices in the simulator.

Options: `ADMIN_EMAIL=you@company.com bash scripts/setup.sh` chooses the admin login; `API_PORT=9000 SIMULATOR_PORT=9001`
other host ports (first run; busy ports are skipped automatically). Running it again is safe: `.env`, passwords and data are kept, only new migrations run.
Stop with `docker compose down` (data stays in the `pgdata` volume); remove everything with `docker compose down -v`.

Next steps: open the dashboard → **Devices → Register device** (the device key is shown once), or open the simulator
to create virtual devices that send telemetry. Ports are bound to `127.0.0.1`; put a reverse proxy / tunnel with
TLS in front to expose them.

### Manual installation (Docker, without the script)

```bash
cp .env.example .env
# replace every placeholder: secrets with `openssl rand -hex 48`, passwords with something long.
# POSTGRES_PASSWORD must be URL-safe (hex is fine) because it is placed in DATABASE_URL.
docker compose up -d --build
```

This starts five services:

| Service | Role |
|---|---|
| `db` | PostgreSQL 16 (not published on the host) |
| `migrate` | one-shot: `prisma migrate deploy` + idempotent seed, then exits |
| `api` | HTTP API on `127.0.0.1:${API_PORT}` (default 8780) |
| `worker` | alert evaluator, offline sweeper, notification dispatcher, housekeeping |
| `simulator` | device simulator page on `127.0.0.1:${SIMULATOR_PORT}` (default 8781) |

- API: `http://localhost:8780/api/v1` · Swagger: `http://localhost:8780/docs` · dashboard: `http://localhost:8780/admin` · health: `/health`, `/health/ready`
- The seed creates one user per role from `SEED_*` variables, 8 parameters, 5 alert rules (INFO, WARNING and CRITICAL) and three demo devices.
  A demo device's key is printed **once** in `docker compose logs migrate` the first time it is created.

Try it:

```bash
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD='...' BASE_URL=http://localhost:8780 ./scripts/demo.sh
```

## Running the tests

The tests run against a real PostgreSQL database (`<POSTGRES_DB>_test`, recreated on every run), because
constraints, `ON CONFLICT` and partial indexes are part of the behaviour under test.

```bash
docker compose up -d db
docker compose --profile test run --rm test      # 113 tests: unit + end-to-end
```

Without Docker (Node 22 and a reachable PostgreSQL):

```bash
npm ci
export DATABASE_URL=postgresql://user:pass@localhost:5432/pod_iot_test
npx prisma migrate reset --force --skip-seed
npm test                 # or: npm run test:unit (no database needed)
```

What is covered: login and refresh-token rotation with reuse detection, 401/403 paths, role checks, rate limiting,
device registration and duplicates, input validation (422), telemetry quarantine, unit conversion, late
readings, batch limits, malformed JSON, **duplicate telemetry** (natural key, in-batch, `Idempotency-Key` replay
×5, concurrent retries, key reuse with a different body), cursor pagination, alert de-duplication,
hysteresis, recovery after an alert-processing failure, offline alerts and the summary counts, and the
**notification outbox** (one message per alert/channel/event, rollback together with the alert, HMAC signature,
retry with backoff, permanent failures, maximum attempts, expired-lease takeover, two dispatchers in parallel).

**In production, from the dashboard:** System → *Run self-test* runs the core flow against the live server with a
throw-away TEST device (see [docs/OPERATIONS.md](docs/OPERATIONS.md)). SQLite is not used for tests on purpose: the
partial unique index, `SKIP LOCKED`, `ON CONFLICT` and `jsonb` behaviour under test exists only in PostgreSQL.

Code quality: `npm run lint` (ESLint, type-aware) · `npm run format:check` (Prettier) · `npm run typecheck`.

## CI/CD

**CI** ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on every push and pull request:

| Job | Steps |
|---|---|
| API | `npm ci` → Prettier check → ESLint → type check → `npm audit --omit=dev --audit-level=high` → migrations on a PostgreSQL 16 service → unit + e2e tests → build |
| Simulator | `pytest` for the device simulator |
| Images | builds the API and simulator Docker images and scans them with Trivy (pinned by digest): HIGH + CRITICAL reported, fails on a fixable CRITICAL |

**CD is pull-based** ([deploy/auto-deploy.sh](deploy/auto-deploy.sh), systemd timer every 2 minutes on the server):
the server fetches `main`; for a new commit it asks the GitHub API whether **CI succeeded for exactly that commit**,
then checks it out and runs `docker compose up -d --build` (the one-shot `migrate` service applies migrations
before the API and worker start). If `/health/ready` does not come up, it rolls back to the previous commit and
does not retry that commit. The server only *reads* from GitHub, so no server SSH key or password is stored in
GitHub. Install on a server once: `sudo deploy/install-auto-deploy.sh`; log: `journalctl -u pod-iot-deploy`.

## Local development without Docker

```bash
npm ci
cp .env.example .env            # set DATABASE_URL to your PostgreSQL, fill secrets
npx prisma migrate deploy
npm run db:seed:dev
npm run start:dev               # API with reload
npm run build && npm run start:worker   # worker in a second terminal
```

## Environment variables

All variables are documented in [.env.example](.env.example) (placeholders only, no real credentials).
The app **refuses to start** if `JWT_ACCESS_SECRET`, `DEVICE_KEY_PEPPER` or `NOTIFY_SIGNING_KEY` is missing, shorter than 32
characters or still a placeholder.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | — | PostgreSQL connection (compose builds it from `POSTGRES_*`) |
| `JWT_ACCESS_SECRET` | — | HS256 signing key for user access tokens |
| `DEVICE_KEY_PEPPER` | — | server-side key of the HMAC used to hash device keys |
| `JWT_ACCESS_TTL_SECONDS` / `REFRESH_TOKEN_TTL_DAYS` | 900 / 7 | token lifetimes |
| `DEVICE_KEY_ROTATION_GRACE_HOURS` | 24 | old key validity after a rotation |
| `TELEMETRY_MAX_BATCH` | 500 | readings per request |
| `TELEMETRY_MAX_FUTURE_SKEW_SECONDS` | 300 | future timestamps beyond this are quarantined |
| `TELEMETRY_LATE_AFTER_SECONDS` | 3600 | older readings are stored with `isLate=true` |
| `TELEMETRY_MAX_AGE_DAYS` | 7 | older readings are quarantined |
| `IDEMPOTENCY_TTL_HOURS` | 24 | how long `Idempotency-Key` responses are kept |
| `STATUS_ONLINE_FACTOR` / `STATUS_OFFLINE_FACTOR` | 2 / 5 | last-seen rule (× reporting interval) |
| `ALERT_EVAL_INTERVAL_MS` / `OFFLINE_SWEEP_INTERVAL_MS` | 10000 / 30000 | worker schedule |
| `ALERT_RESOLVE_AFTER_OK_READINGS` | 2 | hysteresis for threshold alerts |
| `ARCHIVE_RETENTION_DAYS` | 30 | archived (deleted) devices are removed for good this many days later; `0` = only by hand |
| `RATE_LIMIT_DEFAULT_PER_MIN` / `_LOGIN_` / `_TELEMETRY_` | 120 / 5 / 60 | rate limits |
| `NOTIFY_SIGNING_KEY` | — | key from which each webhook channel's signing secret is derived |
| `NOTIFY_DISPATCH_INTERVAL_MS` / `NOTIFY_MAX_ATTEMPTS` | 5000 / 8 | notification delivery schedule and attempts |
| `NOTIFY_ALLOW_INSECURE_WEBHOOKS` | false | allow `http://` and private-network webhook URLs (development only) |
| `SMTP_URL` / `SMTP_FROM` | empty | e-mail channels (disabled when empty) |
| `TWILIO_ACCOUNT_SID` / `_AUTH_TOKEN` / `_SMS_FROM` / `_WHATSAPP_FROM` | empty | SMS / WhatsApp channels (disabled when empty) |
| `TRUST_PROXY` | 1 | proxy hops in front of the API (client IP for rate limits) |
| `CORS_ORIGINS` | empty | allowed dashboard origins |
| `SEED_*` | — | seed users (seed script only) |
| `SEED_DEMO_DEVICES` | true | `false` = the seed does not create the 3 demo devices |

## Architecture

![Current architecture](docs/diagrams/01-architecture.png)

More diagrams: [telemetry flow](docs/diagrams/03-telemetry-flow.png) · [alert lifecycle](docs/diagrams/05-alert-lifecycle.png) · [notification outbox](docs/diagrams/06-notification-outbox.png) · [CI/CD](docs/diagrams/08-ci-cd.png) · [production](docs/diagrams/10-production-architecture.png) · [options](docs/diagrams/11-architecture-options.png)

```
            dashboard users (JWT)                 devices (X-Device-Key)
                     │                                     │
               ┌─────▼─────────────────────────────────────▼─────┐
               │  API (NestJS)                                    │
               │  helmet · rate limit · auth guards · validation  │
               │  controllers → services → Prisma / SQL           │
               └───────────────────────┬──────────────────────────┘
                                       │ one transaction per telemetry request
                               ┌───────▼────────┐
                               │  PostgreSQL    │  readings.evaluated = false  ← work queue
                               └───────▲────────┘
                                       │ batches, FOR UPDATE SKIP LOCKED, advisory lock
               ┌───────────────────────┴──────────────────────────┐
               │  Worker (same codebase, no HTTP)                 │
               │  threshold evaluator · offline sweeper · cleanup │
               │  notification dispatcher (outbox)  ──────────────┼──► webhook · e-mail · SMS · WhatsApp
               └──────────────────────────────────────────────────┘
```

```
src/
  main.ts / worker.ts       entry points (API, background worker)
  app.module.ts, app.setup.ts  wiring; HTTP pipeline shared with the tests
  config/                   typed, validated configuration
  common/                   decorators, guards, problem-details filter, validation pipe, logging, crypto
  prisma/                   PrismaService (connection pool)
  auth/  users/             login, refresh rotation, JWT guard, roles guard, user admin
  devices/                  registration, keys, status rule (TS + SQL), repository with raw SQL
  telemetry/                device-key guard, envelope parsing, pure reading validator, ingestion service
  readings/                 readings query with keyset pagination, quarantine listing
  alerts/                   alerts API, threshold evaluator, offline monitor
  notifications/            channels API, outbox writer, dispatcher, senders (webhook, SMTP, Twilio)
  dashboard/                summary aggregates
  worker/                   scheduler for the worker process
  database/seed.ts          repeatable seed
public/admin/               operations dashboard (static HTML/JS client of the API, served at /admin)
prisma/schema.prisma + migrations/   data model; hand-written partial indexes and CHECKs in the migration
test/unit, test/e2e         Jest tests
```

Layers: **controllers** only parse HTTP (DTOs, params, status codes) → **services** hold business rules
→ **Prisma / repositories** hold persistence (raw SQL only where Prisma cannot express it: status per row,
`DISTINCT ON`, `ON CONFLICT` on a partial index). Pure logic (reading validation, status rule, rule comparison,
key format) has no I/O and is unit-tested directly.

## Key design decisions

| Topic | Decision |
|---|---|
| Database | **PostgreSQL**: relational integrity (FKs, unique keys, CHECKs), partial indexes, `ON CONFLICT`, `SKIP LOCKED`, native partitioning / TimescaleDB as the growth path. |
| Ingestion | **Synchronous**, one transaction per request. A 200 means the data is committed. Alerting is asynchronous (worker), so it never slows down or fails ingestion. |
| Single or batch | `{"readings":[...]}` (1–500) or one reading object. |
| Invalid data | Envelope errors → 422 for the whole request. Per-reading errors → stored in `quarantined_readings` with a reason; valid readings of the same batch are kept. |
| Duplicates | `Idempotency-Key` header replays the stored response; natural key `(device, parameter, recorded_at)` + `ON CONFLICT DO NOTHING` catches resends without a key. First value wins. |
| Late / future data | Up to 5 min in the future accepted (clock skew), beyond → quarantine. Older than 1 h → stored, `isLate=true`, no alerts. Older than 7 days → quarantine. |
| Last seen | Server receive time of the last authenticated telemetry request, never the device clock. |
| Status rule | ONLINE ≤ 2× reporting interval < STALE ≤ 5× < OFFLINE; NEVER_SEEN; DISABLED. |
| Alerts | One unresolved alert per device + rule (partial unique index). Repeats increment `triggerCount`. Resolve after 2 in-range readings; offline opens at 5×, resolves at 2×. |
| Notifications | **Transactional outbox**: rows in `notification_outbox` are written in the same transaction as the alert open/resolve, one per (alert, channel, event). The worker delivers them outside any transaction with a 60 s lease, exponential backoff (30 s … 1 h) and 8 attempts, then FAILED (admin can retry). Webhooks are HMAC-signed. |
| Errors | RFC 9457 problem details (`application/problem+json`) with `requestId` everywhere. |

Assumptions: one tenant/organisation; devices send UTC or offset timestamps; parameters have one canonical
unit; thresholds are compared in the canonical unit; a reading resent with a different value for the same
timestamp is a duplicate (first value wins) rather than a correction.

More detail, including answers to the follow-up questions, in [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md).
