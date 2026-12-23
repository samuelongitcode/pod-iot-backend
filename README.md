# POD IoT Operations Platform — Backend API

Backend service for an IoT operations dashboard: it authenticates **users** and **devices**, ingests telemetry
(single readings or batches), validates and stores it, derives device online/offline status, raises
**threshold** and **offline** alerts without duplicates, and serves readings, alerts and summary metrics.

**Stack:** Node.js 20 · TypeScript · NestJS 10 · PostgreSQL 16 · Prisma 5 · Jest + Supertest · Docker Compose

| Document | Content |
|---|---|
| [docs/API.md](docs/API.md) | API contract with example requests and real responses |
| [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md) | Security choices, data model, failure handling, first production changes, follow-up questions |
| [docs/postman_collection.json](docs/postman_collection.json) | Postman collection (login stores the token automatically) |
| `/docs` on a running server | Swagger UI / OpenAPI generated from the code |
| `/admin` on a running server | Operations dashboard: sign in, devices, keys, readings, alerts, rules, users |
| [scripts/demo.sh](scripts/demo.sh) | curl walkthrough of every feature |
| [device-simulator/](device-simulator/README.md) | Python web app that plays the devices (separate client of the API) |

---

## Quick start (Docker)

Requirements: Docker with Compose v2.

```bash
cp .env.example .env
# replace every placeholder: secrets with `openssl rand -hex 48`, passwords with something long.
# POSTGRES_PASSWORD must be URL-safe (hex is fine) because it is placed in DATABASE_URL.
docker compose up -d --build
```

This starts four services:

| Service | Role |
|---|---|
| `db` | PostgreSQL 16 (not published on the host) |
| `migrate` | one-shot: `prisma migrate deploy` + idempotent seed, then exits |
| `api` | HTTP API on `127.0.0.1:${API_PORT}` (default 8780) |
| `worker` | alert evaluator, offline sweeper, housekeeping |
| `simulator` | device simulator page on `127.0.0.1:${SIMULATOR_PORT}` (default 8781) |

- API: `http://localhost:8780/api/v1` · Swagger: `http://localhost:8780/docs` · dashboard: `http://localhost:8780/admin` · health: `/health`, `/health/ready`
- The seed creates one user per role from `SEED_*` variables, 8 parameters, 4 alert rules and three demo devices.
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
docker compose --profile test run --rm test      # 82 tests: unit + end-to-end
```

Without Docker (Node 20 and a reachable PostgreSQL):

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
hysteresis, recovery after an alert-processing failure, offline alerts and the summary counts.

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
The app **refuses to start** if `JWT_ACCESS_SECRET` or `DEVICE_KEY_PEPPER` is missing, shorter than 32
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
| `RATE_LIMIT_DEFAULT_PER_MIN` / `_LOGIN_` / `_TELEMETRY_` | 120 / 5 / 60 | rate limits |
| `TRUST_PROXY` | 1 | proxy hops in front of the API (client IP for rate limits) |
| `CORS_ORIGINS` | empty | allowed dashboard origins |
| `SEED_*` | — | seed users (seed script only) |

## Architecture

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
| Errors | RFC 9457 problem details (`application/problem+json`) with `requestId` everywhere. |

Assumptions: one tenant/organisation; devices send UTC or offset timestamps; parameters have one canonical
unit; thresholds are compared in the canonical unit; a reading resent with a different value for the same
timestamp is a duplicate (first value wins) rather than a correction.

More detail, including answers to the follow-up questions, in [docs/WALKTHROUGH.md](docs/WALKTHROUGH.md).
