# Operations: test, debug, fix and back up production

Everything here is on the dashboard's **System** page (admins only), with the API call behind each button
and the server commands for when the dashboard itself is down.

## 1. Test the live system at any time: "Run self-test"

**System → Run self-test** (`POST /api/v1/admin/self-test`) runs the core flow against the running server
over real HTTP: the same guards, validation, rate limits and database as a real device and user.

| Step | What it proves |
|---|---|
| API and database are up | `/health/ready` answers |
| Register a test device | registration works and issues a one-time key |
| Duplicate device id is refused | 409, unique index |
| Wrong device key is refused | 401, nothing stored |
| Telemetry: single reading | 200, accepted 1 |
| Telemetry: batch with bad readings | good readings stored (°F converted to °C), bad ones quarantined with a reason |
| Retry with the same Idempotency-Key | original response replayed, nothing stored twice |
| Device shows ONLINE with latest values | status rule and latest values |
| Readings history with cursor paging | pagination and the quarantine list |
| Threshold breach opens an alert | the **worker** evaluates readings (skipped, with the reason, if the worker is not running) |
| Test device is left out of the summary | summary counts stay real |
| No notification for a test device | the on-call team is never paged by a test |
| Clean up | the test device and its data are deleted |

Tick **keep the test device** to leave it in place and look at it on the Devices page.

The full suite (unit tests plus end-to-end tests against a real PostgreSQL) runs in CI on every push and
**before every deploy**; nothing reaches the server unless it passes. Locally: `npm test`, or
`bash scripts/setup.sh --test`.

**Why not SQLite for tests?** The behaviour under test is PostgreSQL behaviour: the partial unique index that
allows one unresolved alert per problem, `FOR UPDATE SKIP LOCKED` for parallel workers, `ON CONFLICT`,
`jsonb`, ordered enum comparison for severities. SQLite has none of these, so tests on SQLite would pass
while production fails. Tests use a separate database (`<POSTGRES_DB>_test`) on the same PostgreSQL version
as production, recreated on every run, so they never touch real data.

## 2. Test data: how to recognise it and remove it

- A **test device** has `isTest: true` and a purple **TEST** label in the dashboard.
- Made by the self-test, or by ticking **Test device** when registering (`"isTest": true` in `POST /devices`).
- Test devices never send notifications and are not counted on the overview (`testDevices` in the summary
  says how many exist).
- **System → Delete test data** (`DELETE /api/v1/admin/test-data`) deletes every test device with its keys,
  readings, rules and alerts. Real devices are not touched. No command line needed.

## 3. Find and fix an error in production

1. **See it.** System → *Health* lists problems in plain words (worker stopped, failed notifications, readings
   waiting, slow database, recent errors). *Server errors* lists every HTTP 5xx and every failed worker job of
   the last 30 days with time, path, request id, message and stack (button *Details*).
   API: `GET /api/v1/admin/diagnostics`, `GET /api/v1/admin/errors`.
2. **Find the full log.** Every error response carries a `requestId` (also in the list):
   ```bash
   cd /opt/pod-iot
   docker compose logs api | grep <requestId>
   docker compose logs --since 1h worker
   docker compose ps                        # is every container up?
   ```
3. **Reproduce.** Run the self-test, or repeat the failing request in Swagger (`/docs`).
4. **Fix.** Change the code, add a test that fails without the fix, `npm test`, push to `main`.
5. **Deploy.** CI runs all tests; only a green commit is deployed. The server backs up the database, deploys,
   checks `/health/ready` and **rolls back automatically** if the new version is not healthy
   (`journalctl -u pod-iot-deploy` shows each step).
6. **Confirm.** Run the self-test again, then **Clear list** under Server errors.

Worker not running? `docker compose up -d worker`, then `docker compose logs --tail 50 worker`.

## 4. Backups: data loss, a wipe, or a new server

There are two kinds, for two situations.

### a) Device data file, from the dashboard (no server access needed)

**System → Download backup** (`GET /api/v1/admin/backup?days=30`) gives one JSON file: devices, their key
hashes, alert rules, alerts and readings of the chosen period (test devices are left out).

**System → Restore** (`POST /api/v1/admin/restore`) uploads that file to the same or another server:

- it only **adds what is missing** and keeps what exists, so running it twice changes nothing
- restored readings count as already evaluated: old history does not re-open alerts or send messages
- device keys keep working only on a server with the same `DEVICE_KEY_PEPPER` (keep a copy of `.env`);
  otherwise rotate the keys (device page → *Rotate key*)
- users and notification channels are not in this file (passwords, provider secrets): use b)

### b) Full server backup (database + simulator), on the server

```bash
cd /opt/pod-iot
bash scripts/backup.sh                              # backups/pod-iot-<time>-manual/ (db.dump, simulator.tgz, INFO)
bash scripts/backup.sh --copy-to user@other-host:/srv/pod-iot-backups   # also copy OFF the server
bash scripts/backup.sh --with-env                   # also .env (secrets) - needed to restore on a NEW server
bash scripts/restore.sh backups/pod-iot-<time>-manual   # replaces the database; takes a safety backup first
```

- The server makes a database backup **before every deploy** (`pre-deploy`, newest 3 kept).
- Nightly backups, newest 14 kept (add with `crontab -e`):
  `17 2 * * * cd /opt/pod-iot && bash scripts/backup.sh --tag nightly --keep 14 --copy-to user@other-host:/srv/pod-iot-backups >> backups/backup.log 2>&1`
- A backup that stays on the same disk does not survive the loss of the server: use `--copy-to`, or download
  the file from the dashboard regularly.

### New server after a loss

1. Install as usual (`bash scripts/setup.sh`), but first put the old `.env` in the project folder
   (same secrets: device keys and logins keep working).
2. `bash scripts/restore.sh <backup folder> --yes`
3. Dashboard → System → Run self-test.
