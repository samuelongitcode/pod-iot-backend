# POD IoT PHP device (for cPanel shared hosting)

A device written in PHP that links to the POD IoT API and reports telemetry exactly like real field
hardware would: its own device key, a local queue, retries with the same `Idempotency-Key`,
UTC timestamps, and it keeps working when the API is down. It runs on any cPanel shared host
(PHP 7.4 or newer, no database needed).

## Install on cPanel (5 minutes)

1. **Upload**: cPanel → **File Manager** → `public_html` → **Upload** `pod-device-php.zip` →
   right-click it → **Extract**. You now have `public_html/pod-device/`.
2. **Password**: open `pod-device/config.php` (right-click → **Edit**), set
   `const PANEL_PASSWORD = 'at-least-10-characters';` and save.
3. **Open the panel**: `https://YOUR-DOMAIN/pod-device/` → sign in with that password.
4. **Link it to the API** (in the panel, *Link to the API*), one of:
   - **A. Register from here**: API address `https://iot-api.samoney.online`, an admin email and
     password, a device ID (e.g. `POD-PHP-001`), name, site → **Register and link**.
     The admin login is used once and is **not stored**; only the device key is kept.
   - **B. Paste a key**: register the device in the dashboard (Devices → Register device), copy
     the one-time key, paste it here with the same device ID → **Save key**. The panel asks the API
     first (an empty test batch, nothing is stored) and refuses a key that is wrong, revoked, or
     belongs to another device ID. **Test connection** checks the stored key the same way.
5. **Cron job** (sends automatically): cPanel → **Cron Jobs** → *Once per minute* → paste the
   command the panel shows, e.g.
   `/usr/local/bin/ea-php83 -q /home/USER/public_html/pod-device/cron.php >/dev/null 2>&1`
   (cPanel: use its `ea-phpXY` for the command line, matching the site's PHP version; the panel detects it.
   Plain `php -q ...` may be a different PHP or not run at all from cron. Keep only one cron job per device.)
   (no command-line PHP on your host? use the `curl ... cron.php?token=...` line the panel shows.)

Open the dashboard (`/admin`): the device turns **ONLINE** and its readings appear every minute.

## What to try

| In the panel | What you see in the dashboard |
|---|---|
| **Send a reading now** | a new row in the device's readings, status ONLINE |
| **Breach** → Send | alerts open: pH too high, temperature high, low dissolved oxygen |
| **Normal** (a few readings) | the alerts resolve by themselves |
| **Faulty** → Send | readings quarantined with the reason (pH 19.5 impossible, unknown unit) |
| **Offline** (cron running) | after 2× the interval STALE, after 5× OFFLINE and an offline alert; **Normal** resolves it |
| **Simulate a network outage**, wait, **End the outage** | the queued readings arrive with their original times (late ones are flagged) |
| Temperature unit **°F** | the API stores °C (converted) |
| Rotate the key in the dashboard, wait 24 h (or revoke it) | the panel shows **KEY REFUSED**, readings stay queued; paste the new key and they are delivered |

## How it behaves (like real firmware)

- Every sample goes into the **queue first**, then the queue is sent, oldest first.
- Each batch has its own **Idempotency-Key**, kept on every retry: a retry after a lost response is
  answered with the original result (`Idempotent-Replayed`), never stored twice.
- **Network error / HTTP 5xx**: kept, retried after 30 s, 1 min, 2 min … up to 1 h.
  **429**: waits for `Retry-After`. **401/403** (key revoked/wrong): stops sending and keeps the
  data until a new key is set. **400/409/422**: the API refused the batch itself: dropped and logged.
- Timestamps are UTC with milliseconds, set when the sample is taken (not when it is sent).
- Up to 2000 batches are kept while the API is away.

## Files

| File | |
|---|---|
| `config.php` | the panel password (the only file you edit) |
| `index.php` | control panel |
| `cron.php` | run every minute: sample when due, send the queue |
| `lib/device.php` | the device logic (sensors, queue, HTTP, retries) |
| `data/` | settings, key, queue and log. Each file starts with `<?php exit; ?>`, so it cannot be downloaded even where `.htaccess` is ignored |
| `tests/` | automated tests against a fake API (in the GitHub repo, not in the zip): `php tests/run.php` |

## Troubleshooting

| Panel shows | Fix |
|---|---|
| *One step first* | set `PANEL_PASSWORD` in `config.php` (10+ characters) |
| *API not reachable … no connection* | check the address; some hosts block outgoing HTTPS: ask the host to allow it |
| *Login failed: HTTP 401* | wrong admin email or password |
| *already registered* | use **B**: Rotate key on the device's dashboard page and paste the new key |
| *KEY REFUSED* | the key was revoked or rotated: paste the new key |
| *Key not saved: this key belongs to ANOTHER device* | the Device ID must be the one the key was made for (the dashboard shows the key prefix under API keys on each device page) |
| *Cron job NEVER RAN / LATE* | add or fix the cron job; try the `curl` form if `php` is not found |
| *Cannot write … data* | give the `data` folder write permission (755) in File Manager |
