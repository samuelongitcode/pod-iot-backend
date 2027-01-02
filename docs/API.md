# API contract — v1

Base URL: `http://localhost:8780/api/v1` (health endpoints at the root). Interactive OpenAPI: `/docs`.
All bodies are JSON. Timestamps are ISO 8601 UTC. Responses below were captured from a running instance.

## Conventions

**Authentication**

| Caller | Header | Obtained from |
|---|---|---|
| Dashboard user | `Authorization: Bearer <accessToken>` | `POST /auth/login`, `POST /auth/refresh` |
| Device | `X-Device-Key: pod_dk_<prefix>_<secret>` | `POST /devices` (once), `POST /devices/{id}/keys/rotate` |

Roles: `ADMIN` > `OPERATOR` > `VIEWER`. Every user can read; writes are listed per endpoint.

**Errors** — RFC 9457 problem details, `Content-Type: application/problem+json`:

```json
{
  "type": "https://httpstatuses.io/409",
  "title": "Conflict",
  "status": 409,
  "detail": "Device POD-DEMO-175013 is already registered",
  "instance": "/api/v1/devices",
  "requestId": "fb536122-5113-4c4d-98d9-149f9d987f72"
}
```

Validation errors (422) add `errors: [{ "field": "deviceId", "messages": ["..."] }]`.

| Status | When |
|---|---|
| 400 | malformed JSON, bad query combination (from ≥ to, range > 31 days, bad cursor), bad Idempotency-Key |
| 401 | missing/invalid/expired token or device key |
| 403 | role not allowed; device key used for another device |
| 404 | unknown device / alert |
| 409 | duplicate device id or email; Idempotency-Key reused with a different body; invalid alert state change |
| 413 | body larger than 256 KB |
| 422 | validation failed (unknown fields are rejected, not ignored) |
| 429 | rate limit (login 5/min/IP, telemetry 60/min/key, others 120/min) |

Every response carries `X-Request-Id` (sent value is reused if it looks valid).

---

## Health

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | — | liveness `{"status":"ok"}` |
| GET | `/health/ready` | — | readiness incl. database `{"status":"ok","database":"up"}`, 503 if down |

## Auth

### POST /auth/login

```http
POST /api/v1/auth/login
{ "email": "admin@example.com", "password": "..." }
```

```json
200
{
  "accessToken": "eyJhbGciOiJIUzI1NiIs...",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "refreshToken": "q9bW...",
  "refreshExpiresAt": "2026-12-30T16:50:14.912Z"
}
```

401 `Invalid email or password` (same message for unknown email and wrong password).

### POST /auth/refresh

`{ "refreshToken": "..." }` → 200 with a new token pair. The old refresh token is now invalid; using it again
revokes all tokens of that login (401).

### POST /auth/logout

`{ "refreshToken": "..." }` → 204. Revokes the refresh-token family.

### GET /auth/me

→ `{ "id": "...", "email": "admin@example.com", "role": "ADMIN" }`

## Users (ADMIN)

| Method | Path | Body |
|---|---|---|
| POST | `/users` | `{ "email", "password" (≥12), "role": "ADMIN|OPERATOR|VIEWER" }` → 201, 409 on duplicate |
| GET | `/users` | list (no hashes) |

## Devices

### POST /devices (ADMIN) — register

```http
POST /api/v1/devices
Authorization: Bearer <token>
{
  "deviceId": "POD-DEMO-175013",
  "name": "Demo loop",
  "site": "Lagos Plant A",
  "location": "Line 9",
  "metadata": { "model": "PX-200" },
  "reportingIntervalSec": 30
}
```

```json
201
{
  "device": {
    "deviceId": "POD-DEMO-175013",
    "name": "Demo loop",
    "site": "Lagos Plant A",
    "location": "Line 9",
    "metadata": { "model": "PX-200" },
    "reportingIntervalSec": 30,
    "isActive": true,
    "lastSeenAt": null,
    "createdAt": "2026-12-23T16:50:15.364Z"
  },
  "apiKey": "pod_dk_fd1c61c9deca_<43 chars>",
  "apiKeyNote": "Store this key on the device now. It is not shown again; rotate it if lost."
}
```

- `deviceId`: 3–64 chars `A-Z 0-9 _ -`, trimmed and upper-cased; unique → **409** if already registered.
- `reportingIntervalSec`: 5–86400, default 60 (drives the status rule).
- `metadata`: JSON object ≤ 4 KB, ≤ 4 levels.

### GET /devices — list

Query: `site`, `status` (`ONLINE|STALE|OFFLINE|NEVER_SEEN|DISABLED|ARCHIVED`), `q` (search id/name), `archived` (`true` = the archive instead of the fleet), `page` (1), `limit` (20, max 100).
Archived devices are never in the normal list. `meta.archiveRetentionDays` says after how many days the archive deletes a device by itself.

```json
200
{
  "data": [
    {
      "deviceId": "POD-LOOP-001",
      "name": "Treatment loop 1",
      "site": "Lagos Plant A",
      "location": "Line 1 outlet",
      "metadata": { "model": "PX-200", "firmware": "1.4.2" },
      "reportingIntervalSec": 60,
      "isActive": true,
      "lastSeenAt": "2026-12-23T16:50:16.939Z",
      "createdAt": "2026-12-23T16:39:00.103Z",
      "status": "ONLINE",
      "openAlerts": 0
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 4, "totalPages": 1 }
}
```

### GET /devices/{deviceId} — details and status

```json
200
{
  "deviceId": "POD-DEMO-175013",
  "name": "Demo loop",
  "site": "Lagos Plant A",
  "location": "Line 9",
  "metadata": { "model": "PX-200" },
  "reportingIntervalSec": 30,
  "isActive": true,
  "lastSeenAt": "2026-12-23T16:50:16.939Z",
  "createdAt": "2026-12-23T16:50:15.364Z",
  "status": "ONLINE",
  "statusRule": { "onlineWithinSec": 60, "offlineAfterSec": 150 },
  "openAlerts": 0,
  "latestReadings": [
    { "parameter": "ph", "value": 7, "unit": "pH", "recordedAt": "2026-12-23T16:50:13.000Z" },
    { "parameter": "temperature", "value": 37, "unit": "°C", "recordedAt": "2026-12-23T16:49:15.000Z" }
  ],
  "keys": [
    { "id": "…", "prefix": "fd1c61c9deca", "createdAt": "…", "expiresAt": null, "revokedAt": null, "lastUsedAt": "…", "active": true }
  ]
}
```

**Status rule** (`lastSeenAt` = server time of the last authenticated telemetry request):

| Status | Condition |
|---|---|
| `NEVER_SEEN` | no telemetry yet |
| `ONLINE` | now − lastSeenAt ≤ interval × 2 |
| `STALE` | ≤ interval × 5 |
| `OFFLINE` | > interval × 5 (worker opens an OFFLINE alert) |
| `DISABLED` | `isActive=false` |

### PATCH /devices/{deviceId} (ADMIN)

Any of `name, site, location, metadata, reportingIntervalSec, isActive`. The identifier cannot change.

### POST /devices/{deviceId}/keys/rotate (ADMIN)

```json
201
{ "apiKey": "pod_dk_…", "previousKeysValidUntil": "2026-12-24T16:55:00.000Z" }
```

### DELETE /devices/{deviceId}/keys/{keyId} (ADMIN)

204 — immediate revocation.

### POST /devices/{deviceId}/archive (ADMIN) — delete (soft)

The device leaves the device list and every count, its keys are refused at once (401, `isActive` becomes false)
and its open alerts are resolved with reason `device archived` (no notification). Readings and alerts stay readable.

```json
200
{ "deviceId": "POD-LOOP-004", "status": "ARCHIVED", "isActive": false, "archivedAt": "2027-01-02T06:30:02.118Z",
  "deleteAfter": "2027-02-01T06:30:02.118Z", "alertsResolved": 2, "...": "..." }
```

409 when already archived. Registering a new device with an archived id gives 409 *"is in the archive: restore it, or
delete it permanently to reuse the id"*.

### POST /devices/{deviceId}/restore (ADMIN)

Back from the archive as `DISABLED` (a retired device must not start sending by itself): `PATCH {"isActive": true}` to
accept telemetry again. 409 when not archived; enabling an archived device (`PATCH isActive=true`) is also 409.

### DELETE /devices/{deviceId}?confirm={deviceId} (ADMIN) — delete permanently

Only for an archived device (409 otherwise), and `confirm` must repeat the device id (400 if different, 422 if missing).
Removes the device with its keys, readings, quarantined readings, alerts, device rules and their notifications.

```json
200
{ "deviceId": "POD-LOOP-004", "deleted": { "readings": 1440, "quarantined": 3, "alerts": 2, "keys": 1 } }
```

The worker also deletes archived devices `ARCHIVE_RETENTION_DAYS` (default 30, `0` = never) after archiving.

## Telemetry

### POST /devices/{deviceId}/telemetry (device key)

Headers: `X-Device-Key` (required), `Idempotency-Key` (optional, `[A-Za-z0-9._:-]{1,100}`).

Batch (1–500 readings):

```json
{
  "deviceId": "POD-LOOP-001",
  "readings": [
    { "parameter": "ph", "value": 7.2, "unit": "pH", "recordedAt": "2026-12-23T06:30:00Z" },
    { "parameter": "temperature", "value": 28.4, "unit": "°C", "recordedAt": "2026-12-23T06:30:00Z" }
  ]
}
```

Single reading: `{ "parameter": "ph", "value": 7.2, "unit": "pH", "recordedAt": "2026-12-23T06:30:00Z" }`.
`deviceId` in the body is optional; if present it must match the URL.

```json
200
{
  "batchId": "477bbb63-0597-44b9-ac60-583e64f29509",
  "deviceId": "POD-DEMO-175013",
  "receivedAt": "2026-12-23T16:50:16.939Z",
  "received": 4,
  "accepted": 1,
  "duplicates": 0,
  "quarantined": 3,
  "late": 0,
  "rejected": [
    { "index": 1, "reason": "unsupported parameter \"radiation\"" },
    { "index": 2, "reason": "value must be a finite number" },
    { "index": 3, "reason": "recordedAt is more than 300s in the future (device clock?)" }
  ]
}
```

Processing:

- **Synchronous**: 200 = committed. Alerts are evaluated by the worker within ~10 s.
- **Envelope** errors (not an object, no readings, > 500, body deviceId ≠ URL) → 422, nothing stored.
- **Per reading** checks; failures are stored in quarantine with the reason, the rest is accepted:
  - `parameter` supported (`ph, temperature, humidity, dissolved_oxygen, turbidity, conductivity, pressure, battery_voltage`)
  - `value` finite number (strings rejected), within the parameter's plausible range
  - `unit` accepted for the parameter and converted to the canonical unit (`°F`/`K` → `°C`, `mS/cm` → `µS/cm`, `bar`/`psi`/`Pa` → `kPa`, `mV` → `V`)
  - `recordedAt` ISO 8601 **with timezone**, real calendar date, ≤ 5 min in the future, ≤ 7 days old; older than 1 h → `late`
  - no extra fields
- **Duplicates**: same `(parameter, recordedAt)` already stored (or twice in the batch) → skipped, counted in `duplicates`, first value wins.
- **Idempotency-Key**: same key + same body within 24 h → the original response, header `Idempotent-Replayed: true`; same key + different body → 409.

| Status | Meaning |
|---|---|
| 200 | processed (see counts) |
| 401 | missing / invalid / revoked / expired key |
| 403 | key belongs to another device |
| 409 | Idempotency-Key conflict |
| 422 | envelope invalid |
| 429 | over 60 requests/min for this key |

### GET /devices/{deviceId}/quarantine

Latest quarantined readings (`limit` ≤ 200): `{ "data": [{ "id", "batchId", "reason", "payload", "receivedAt" }] }`.

## Readings

### GET /devices/{deviceId}/readings

| Query | Default | Notes |
|---|---|---|
| `parameter` | all | e.g. `ph` |
| `from` | `to` − 24 h | inclusive, ISO 8601 |
| `to` | now | exclusive; max range 31 days |
| `order` | `desc` | by `recordedAt` (`asc` allowed) |
| `limit` | 100 | max 1000 |
| `cursor` | — | `page.nextCursor` of the previous page |

```json
200
{
  "data": [
    { "id": "9", "parameter": "ph", "value": 7, "unit": "pH", "recordedAt": "2026-12-23T16:50:13.000Z", "receivedAt": "2026-12-23T16:50:16.939Z", "isLate": false },
    { "id": "3", "parameter": "ph", "value": 9.1, "unit": "pH", "recordedAt": "2026-12-23T16:49:15.000Z", "receivedAt": "2026-12-23T16:50:16.124Z", "isLate": false }
  ],
  "page": { "limit": 2, "hasMore": true, "nextCursor": "eyJ0IjoxNzk4MDQ0NTU1MDAwLCJpZCI6IjMifQ" },
  "filters": { "deviceId": "POD-DEMO-175013", "parameter": "ph", "from": "2026-12-23T15:50:17.000Z", "to": "2026-12-23T16:50:18.019Z", "order": "desc" }
}
```

Keyset pagination on `(recordedAt, id)`: no gaps or repeats while new data arrives, constant cost per page.

## Alerts

### GET /devices/{deviceId}/readings/stats

Readings summarised per time bucket, for charts and analysis (used by the dashboard's device charts).
One aggregate query: at most `points` rows per parameter, however many readings exist.

Query: `parameter` (optional), `from` / `to` (ISO 8601, default last 24 h, at most 92 days), `points` (10-500, default 120).
The bucket size is chosen from 10 s, 30 s, 1 min … 1 day so the range gives about `points` buckets.

```json
{
  "deviceId": "POD-LOOP-001", "from": "…", "to": "…", "bucketSeconds": 300,
  "parameters": [{
    "parameter": "ph", "displayName": "pH", "unit": "pH",
    "stats": { "count": 288, "min": 6.95, "avg": 7.27, "max": 9.16, "last": 7.21, "firstAt": "…", "lastAt": "…" },
    "thresholds": [{ "name": "pH too high", "operator": "GT", "threshold": 8.5, "severity": "WARNING", "deviceOnly": false }],
    "series": [{ "t": "2027-01-01T10:00:00.000Z", "min": 7.1, "avg": 7.22, "max": 7.35, "count": 5 }]
  }]
}
```
Buckets without readings are absent (the device was silent): charts show a gap, not a line.

### GET /alerts

Query: `status` (`OPEN|ACKNOWLEDGED|RESOLVED`), `severity` (`INFO|WARNING|CRITICAL`), `type` (`THRESHOLD|OFFLINE`), `deviceId`, `page`, `limit` (≤100). Newest first.

```json
200
{
  "data": [
    {
      "id": "6c0d…",
      "type": "THRESHOLD",
      "parameter": "temperature",
      "severity": "CRITICAL",
      "status": "OPEN",
      "message": "Water temperature high: temperature = 37 (> 35)",
      "triggerValue": 37,
      "triggerCount": 1,
      "openedAt": "2026-12-23T16:49:15.000Z",
      "lastTriggeredAt": "2026-12-23T16:49:15.000Z",
      "acknowledgedAt": null,
      "resolvedAt": null,
      "resolvedReason": null,
      "ruleId": "…",
      "device": { "deviceUid": "POD-DEMO-175013", "name": "Demo loop", "site": "Lagos Plant A" }
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 2, "totalPages": 1 }
}
```

Alert behaviour:

- **Threshold**: rule (global or per device) `parameter operator threshold`. A breach opens one alert per
  device + rule; further breaches increment `triggerCount`. Resolves after 2 consecutive in-range readings.
  Late readings never open/resolve alerts.
- **Offline**: no telemetry for > 5 × reporting interval → one CRITICAL alert; resolves when the device is back
  within 2 × interval. Never-seen and disabled devices are excluded.

| Method | Path | Role | |
|---|---|---|---|
| GET | `/alerts/{id}` | any | one alert |
| POST | `/alerts/{id}/acknowledge` | ADMIN, OPERATOR | OPEN → ACKNOWLEDGED (409 otherwise) |
| POST | `/alerts/{id}/resolve` | ADMIN, OPERATOR | OPEN/ACKNOWLEDGED → RESOLVED |
| GET | `/alert-rules` | any | list rules |
| POST | `/alert-rules` | ADMIN | `{ "name", "parameter", "operator": "GT|GTE|LT|LTE", "threshold", "severity"?, "deviceId"? }` |

## Notifications (ADMIN)

When an alert **opens** or **resolves**, the worker writes one row per matching channel into `notification_outbox`
**in the same transaction** as the alert change, then delivers it (retries with exponential backoff, 8 attempts,
then `FAILED`). A channel receives alerts at or above its `minSeverity`; `notifyResolved: false` skips resolutions.

| Method | Path | |
|---|---|---|
| GET | `/notifications/channels` | channels with delivery counts, and which providers are configured |
| POST | `/notifications/channels` | `{ "name", "type": "WEBHOOK|EMAIL|SMS|WHATSAPP", "target", "minSeverity"?, "notifyResolved"? }` |
| PATCH | `/notifications/channels/{id}` | `{ "name"?, "target"?, "minSeverity"?, "notifyResolved"?, "isActive"? }` |
| DELETE | `/notifications/channels/{id}` | 204 |
| GET | `/notifications/channels/{id}/secret` | webhook signing secret |
| POST | `/notifications/channels/{id}/test` | 202, queues a test message |
| GET | `/notifications?status=&channelId=&alertId=&page=&limit=` | delivery log, newest first |
| POST | `/notifications/{id}/retry` | `FAILED` → `PENDING` (409 for other states) |

Targets: `WEBHOOK` an `https://` URL (no private/loopback hosts), `EMAIL` an address, `SMS`/`WHATSAPP` an E.164
number (`+2348012345678`). A type whose provider is not configured on the server (`SMTP_URL`, `TWILIO_*`) → 422.

```json
POST /notifications/channels   {"name":"Ops hook","type":"WEBHOOK","target":"https://hooks.example.com/pod","minSeverity":"WARNING"}
201
{ "id": "…", "name": "Ops hook", "type": "WEBHOOK", "target": "https://hooks.example.com/pod", "minSeverity": "WARNING",
  "notifyResolved": true, "isActive": true, "signingSecret": "whsec_3f…" }
```

Webhook request sent to the receiver:

```
POST https://hooks.example.com/pod
Content-Type: application/json
X-POD-Event: OPENED
X-POD-Delivery: 6f1c…            (outbox id: the same on a retry, use it to drop duplicates)
X-POD-Timestamp: 1798020000
X-POD-Signature: sha256=<hex HMAC-SHA256(signingSecret, "<timestamp>.<raw body>")>

{"id":"6f1c…","event":"OPENED",
 "alert":{"id":"…","type":"THRESHOLD","severity":"WARNING","status":"OPEN","message":"pH too high: ph = 9.2 (> 8.5)",
          "parameter":"ph","value":9.2,"triggerCount":1,"openedAt":"…","resolvedAt":null,"resolvedReason":null},
 "device":{"deviceId":"POD-LOOP-001","name":"Loop 1","site":"Lagos Plant A"},"occurredAt":"…"}
```

Any 2xx = delivered. 408, 429 and 5xx are retried; other 4xx fail at once.

Verifying a webhook on the receiver (Node.js example):

```js
const crypto = require('node:crypto');
function verify(rawBody, headers, secret) {
  const ts = headers['x-pod-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;          // reject old replays
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const given = String(headers['x-pod-signature'] ?? '');
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
// then drop duplicates by headers['x-pod-delivery'] (delivery is at-least-once)
```

## Dashboard

### GET /dashboard/summary

```json
200
{
  "generatedAt": "2026-12-23T16:50:30.120Z",
  "devices": { "total": 4, "online": 1, "stale": 0, "offline": 0, "neverSeen": 3, "disabled": 0, "alerting": 1 },
  "alerts": { "open": 2, "acknowledged": 0, "unresolvedBySeverity": { "INFO": 0, "WARNING": 1, "CRITICAL": 1 } },
  "statusRule": {
    "online": "last seen within 2x the device reporting interval",
    "stale": "last seen within 5x the reporting interval",
    "offline": "not seen for more than 5x the reporting interval"
  }
}
```

`alerting` = active devices with at least one OPEN or ACKNOWLEDGED alert.
