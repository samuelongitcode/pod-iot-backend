# Walkthrough — security, data model, failure handling, production

## 1. Security choices

**Two separate authentication mechanisms**

| | Dashboard users | Devices |
|---|---|---|
| Credential | email + password | API key `pod_dk_<prefix>_<secret>` (256-bit random secret) |
| Stored as | argon2id hash (19 MiB, t=2) | `prefix` + HMAC-SHA256(secret, `DEVICE_KEY_PEPPER`) |
| Sent as | `Authorization: Bearer <JWT>` | `X-Device-Key` header |
| Lifetime | access JWT 15 min; refresh token 7 days, single use | until rotated/revoked |
| Revocation | refresh family revoked on logout or reuse; user deactivation applies at once (user re-read per request) | `DELETE /devices/{id}/keys/{keyId}` immediately; rotation keeps the old key 24 h |

- **Why HMAC and not argon2 for device keys:** device keys are long random values, so brute-forcing a leaked
  hash is impossible and a slow hash would only cost CPU on every telemetry request. The pepper (kept outside
  the database) means a database dump alone cannot be used to forge keys. Passwords are chosen by people, so
  they get a slow, memory-hard hash.
- **Key lifecycle:** created at registration (shown once in the response) → in use (`lastUsedAt` tracked) →
  rotation creates a new key and gives the old ones a 24 h grace period → revoke immediately if a device is
  lost or stolen. Lookup is by the public prefix (unique index), then a constant-time compare.
- **Refresh token lifecycle:** opaque random token, stored as SHA-256, rotated on every use within a *family*.
  If an already-rotated token is presented, it was stolen or replayed: the whole family is revoked and the
  user must log in again.
- **Least privilege:** roles `ADMIN` (devices, keys, users, rules), `OPERATOR` (acknowledge/resolve alerts),
  `VIEWER` (read only). A device key can only write telemetry for *its own* device (403 otherwise) and is not
  accepted anywhere else; user JWTs are not accepted on the telemetry route.
- **Rate limiting:** login/refresh 5/min per IP; telemetry 60/min per device key; 120/min default.
- **Input:** global validation pipe with `whitelist` + `forbidNonWhitelisted` (unknown fields → 422), 256 KB
  body limit, metadata size/depth limits, strict ISO 8601 timestamps with a timezone.
- **Login** returns the same error for an unknown email and a wrong password, and runs a dummy argon2
  verification for unknown emails, so timing does not reveal which emails exist.
- **Logging:** structured JSON (pino) with a request id; `Authorization`, `X-Device-Key` and cookies are
  redacted; request and response **bodies are never logged** (telemetry and credentials stay out of logs).
- **Errors:** 5xx responses never contain stack traces or SQL; details are logged with the request id.
- **Dashboard and docs:** `/admin` and `/docs` are public pages but hold no data; every action is an API call
  that needs a token, and the API (not the page) enforces roles. Tokens are kept in `sessionStorage`, all API data
  is HTML-escaped, and helmet's Content-Security-Policy only allows scripts from the same origin. In production,
  `/docs` would be disabled or put behind the company SSO (e.g. Cloudflare Access).
- **Secrets:** only in the environment; the app refuses placeholder or short secrets; `.env` is git-ignored;
  the container runs as a non-root user; PostgreSQL is not published; the API binds to 127.0.0.1 behind a
  reverse proxy / tunnel; `helmet` sets security headers.

## 2. Data model

```
users ─< refresh_tokens            (family_id groups rotated tokens)
devices ─< device_keys             (prefix unique, key_hash, expires_at, revoked_at)
devices ─< readings                UNIQUE (device_id, parameter, recorded_at)
devices ─< quarantined_readings    raw payload + reason
devices ─< ingest_requests         UNIQUE (device_id, idempotency_key) + request hash + stored response
parameters                         name, canonical unit, plausible min/max
alert_rules  (global or per device) parameter, operator, threshold, severity
devices ─< alerts >─ alert_rules   UNIQUE (device_id, dedup_key) WHERE status IN (OPEN, ACKNOWLEDGED)
```

Indexes follow the query patterns:

| Query | Index |
|---|---|
| readings by device + parameter + time | `UNIQUE (device_id, parameter, recorded_at)` (also the dedup key) |
| readings by device + time | `(device_id, recorded_at DESC)` |
| alert worker queue | partial `(id) WHERE evaluated = false` — stays tiny |
| one open alert per device/rule | partial unique `(device_id, dedup_key) WHERE status IN ('OPEN','ACKNOWLEDGED')` |
| alert list filters | `(status, severity, opened_at DESC)`, `(device_id, status)` |
| device key lookup | `UNIQUE (prefix)` |

CHECK constraints guard what the application also validates (defence in depth): device id format, reporting
interval range, finite reading values, lower-case emails, `min < max` for parameters.

Values are stored in the parameter's **canonical unit** (e.g. °F → °C) so queries and thresholds compare
like with like. Timestamps are `timestamptz` (UTC).

## 3. Failure handling

- **Telemetry request:** all writes (readings, quarantine, `last_seen_at`, idempotency record) in one
  transaction. Either everything is committed and the device gets 200, or nothing is and it gets 5xx and retries.
- **Retries:** safe by design — see section 5, question 1.
- **Alerting failure:** readings are written with `evaluated=false`. The worker marks them evaluated **in the
  same transaction** as the alert writes. If alert creation fails, that transaction rolls back, the readings
  stay unevaluated and the next tick (10 s) retries them. Telemetry is never lost because of alerting. There
  is an automated test for exactly this case.
- **Worker crashes / several workers:** jobs are idempotent; the evaluator holds a PostgreSQL advisory lock
  (one evaluator at a time) and selects with `FOR UPDATE SKIP LOCKED`; the offline sweep is one
  `INSERT ... ON CONFLICT DO NOTHING`, so concurrent sweeps cannot create duplicates.
- **Overlapping ticks:** each job skips a tick if its previous run is still going.
- **Database down:** `/health/ready` returns 503 (orchestrator stops routing traffic); requests return 500
  problem details; devices retry.
- **Bad configuration:** the process does not start (fail fast) instead of running with weak secrets.
- **Graceful shutdown:** shutdown hooks close the HTTP server and database pool; `tini` forwards signals.

## 4. First changes for production

1. **Secrets** from a secret manager (Vault / AWS Secrets Manager), with rotation; separate DB users for
   migrations (DDL) and the app (DML only).
2. **Rate limiting** in Redis (the in-memory limiter is per process) and at the edge (WAF / Cloudflare).
3. **Readings at scale:** monthly partitions (or TimescaleDB hypertables + compression), retention and
   continuous aggregates for dashboard charts; replace the `evaluated` flag queue with a stream
   (Kafka / Redpanda / SQS) once ingestion is millions per day.
4. **Observability:** metrics (ingestion rate, quarantine rate, evaluator lag = oldest unevaluated reading,
   alert counts), tracing (OpenTelemetry), log shipping; alert on evaluator lag.
5. **Notifications** for alerts (email/SMS/webhook) via an outbox table, so a failed notification is retried
   and never blocks alert creation.
6. **Device identity:** mutual TLS or per-device certificates for high-value devices; key rotation pushed
   over the device management channel.
7. **Multi-tenancy** (organisation id on every table + row-level security) if several customers share the platform.
8. **CI/CD:** lint, tests, `npm audit`, image scanning, migrations as a separate deploy step; at least two
   API replicas behind a load balancer and a managed PostgreSQL with backups and PITR.
9. **Audit log** of admin actions (device registration, key rotation, rule changes).

## 5. Follow-up questions

**1. A device retries the same batch five times after a timeout. How do you prevent duplicate records while
acknowledging successful delivery?**
Two layers. (a) The device sends an `Idempotency-Key` per batch. The first request stores the key, the hash of
the body and the response in the same transaction as the readings. Each retry gets the *same* response
(`Idempotent-Replayed: true`) — delivery is acknowledged and nothing is written again. A concurrent retry blocks
on the unique key until the first transaction finishes, then gets the stored response; the same key with a
different body is a 409. (b) Without a key, the unique `(device_id, parameter, recorded_at)` constraint with
`ON CONFLICT DO NOTHING` skips every reading already stored, and the response still says 200 with
`duplicates: N`, so the device stops retrying. Both are covered by tests (5 sequential retries, 5 concurrent).

**2. A device sends readings with timestamps several hours in the future or arrives days late. How should the
service handle them?**
Future: a small skew (5 min) is accepted; anything further is quarantined with the reason, because it is
almost always a wrong device clock and would poison "latest value" queries and alerts. Late: stored normally
(the data is real and useful for history) but flagged `isLate` and **not** used to open or resolve alerts,
since it does not describe the current state. Beyond 7 days it is quarantined for review. `last_seen_at`
always uses server time, so neither case can make a device look online or offline. A quarantined reading can
be re-processed after a fix (e.g. clock offset correction) because the raw payload is kept.

**3. How would you partition or archive telemetry at millions of readings per day?**
Range-partition `readings` by `recorded_at` (monthly, or daily at higher volume) with `pg_partman`; the
current partitions stay hot and indexed, old ones are detached and exported to Parquet in object storage
(S3) for analytics, then dropped — no expensive `DELETE`. Alternatively TimescaleDB: hypertables, native
compression (10–20×) and continuous aggregates (hourly/daily min/max/avg) so dashboards never scan raw data.
Ingestion moves to a queue/stream with batched inserts (`COPY`), and the alert evaluator consumes the stream
instead of polling the table. Separate read replicas for dashboard queries.

**4. How would you process offline-device alerts reliably without duplicates or false positives?**
A periodic sweep (absence of data can only be detected by time). Duplicates: the partial unique index allows
one unresolved OFFLINE alert per device; the sweep is a single `INSERT ... ON CONFLICT DO NOTHING`, safe with
several workers. False positives: the threshold is 5 missed reporting intervals (per device), resolution needs
the device back within 2 intervals (hysteresis), never-reported and disabled devices are excluded, and
`last_seen_at` is the server receive time. Next step for production: a platform-wide guard — if *all*
devices go silent at once, it is an ingestion/network outage, so raise one platform incident instead of
hundreds of device alerts, and give devices a grace period after a platform outage.

**5. What happens if the database commits telemetry but alert creation fails? How do you recover?**
By design they are not in the same step: ingestion commits readings with `evaluated=false` and answers 200.
The worker reads unevaluated readings, writes alerts and sets `evaluated=true` in one transaction. If alert
creation fails, the transaction rolls back, the readings remain in the queue and are retried on the next tick
(at-least-once). Retries cannot create duplicate alerts because of the partial unique index and the
increment-on-repeat logic. Evaluator lag (age of the oldest unevaluated reading) is the metric to alert on.
The same pattern (outbox) would be used for notifications.
