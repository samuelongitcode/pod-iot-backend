# Live demo: click-by-click

Two ways to show the core features on a fresh install. Ports are the defaults (8780 API, 8781 simulator);
the setup script prints yours. Logins: `.setup-credentials`.

Prepare (fresh data, every status present):

```
bash scripts/setup.sh --reset --demo-data        (Windows: scripts\setup.cmd -Reset -DemoData)
```

## A. In Swagger (http://localhost:8780/docs)

```text
Open: http://localhost:8780/docs
Before the demo: bash scripts/setup.sh --reset --demo-data   (Windows: scripts\setup.cmd -Reset -DemoData)
TIME = current UTC hour:minute minus 1 minute (UTC = Lagos - 1 hour), e.g. 09:14
-> In Notepad: Edit > Replace "TIME" with your time (e.g. 09:14) before you start.

Every endpoint: click the bar > Try it out > type/paste > Execute


1. USER AUTH
------------
a) dashboard > GET /api/v1/dashboard/summary > Try it out > Execute
   SEE: 401 Unauthorized

b) auth > POST /api/v1/auth/login > Try it out > paste body > Execute
{
  "email": "YOUR-EMAIL",
  "password": "YOUR-PASSWORD"
}
   SEE: 200, accessToken + refreshToken
   COPY: accessToken (without quotes)

c) Authorize (top right) > box "bearer" > paste accessToken > Authorize > Close


2. REGISTRATION
---------------
devices > POST /api/v1/devices > Try it out > paste body > Execute
{
  "deviceId": "POD-VIDEO-001",
  "name": "Video demo loop",
  "site": "Lagos Plant A",
  "location": "Line 3",
  "metadata": { "model": "PX-200", "firmware": "1.4.2" },
  "reportingIntervalSec": 30
}
   SEE: 201 + apiKey (shown once)
   COPY: apiKey (without quotes) into Notepad
Execute again (same body)
   SEE: 409 Conflict "already registered"


3. DEVICE KEYS (show only, do NOT execute)
------------------------------------------
devices > click POST /api/v1/devices/{deviceId}/keys/rotate (open it, explain)
point at DELETE /api/v1/devices/{deviceId}/keys/{keyId}
click the bar again to close


4. TELEMETRY
------------
a) Authorize (top) > box "device-key" > paste apiKey > Authorize > Close

b) telemetry > POST /api/v1/devices/{deviceId}/telemetry > Try it out
   deviceId: POD-VIDEO-001
   paste body > Execute
{ "parameter": "temperature", "value": 27.5, "unit": "°C", "recordedAt": "2026-12-24TTIME:00Z" }
   SEE: 200, accepted 1

c) same endpoint > replace body > Execute
{
  "deviceId": "POD-VIDEO-001",
  "readings": [
    { "parameter": "ph", "value": 9.1, "unit": "pH", "recordedAt": "2026-12-24TTIME:10Z" },
    { "parameter": "temperature", "value": 82, "unit": "°F", "recordedAt": "2026-12-24TTIME:20Z" },
    { "parameter": "radiation", "value": 1, "unit": "Sv", "recordedAt": "2026-12-24TTIME:30Z" },
    { "parameter": "ph", "value": "seven", "unit": "pH", "recordedAt": "2026-12-24TTIME:40Z" },
    { "parameter": "humidity", "value": 50, "unit": "%", "recordedAt": "2030-01-01T00:00:00Z" },
    { "parameter": "temperature", "value": 27.5, "unit": "°C", "recordedAt": "2026-12-24TTIME:00Z" }
  ]
}
   SEE: accepted 2, duplicates 1, quarantined 3 + "rejected" reasons
   (82 °F is stored as 27.8 °C)


5. STATUS
---------
devices > GET /api/v1/devices/{deviceId} > Try it out
   deviceId: POD-VIDEO-001
   Execute
   SEE: "status": "ONLINE" (STALE after 60 s without readings = the rule working)


6. READINGS
-----------
a) readings > GET /api/v1/devices/{deviceId}/readings > Try it out
   deviceId:  POD-LOOP-001
   parameter: ph
   limit:     5
   (from, to, cursor EMPTY)
   Execute
   SEE: 5 readings newest first, "nextCursor" at the bottom
   COPY: nextCursor (without quotes)

b) cursor: paste nextCursor > Execute
   SEE: the next 5 (older) readings

c) cursor: EMPTY
   order: asc
   from:  2026-12-24T06:00:00Z     <- an hour 3 h ago (UTC)
   to:    2026-12-24T07:00:00Z     <- an hour 2 h ago (UTC)
   Execute
   SEE: only readings in that hour, oldest first


7. ALERTS
---------
a) alerts > GET /api/v1/alerts > Try it out
   deviceId: POD-VIDEO-001
   Execute
   SEE: 1 alert OPEN WARNING "pH too high: ph = 9.1 (> 8.5)", triggerCount 1

b) telemetry > POST /api/v1/devices/{deviceId}/telemetry (deviceId POD-VIDEO-001)
   replace body > Execute
{ "parameter": "ph", "value": 9.4, "unit": "pH", "recordedAt": "2026-12-24TTIME:50Z" }
   WAIT 10 seconds

c) alerts > GET /api/v1/alerts > Execute (deviceId still POD-VIDEO-001)
   SEE: still 1 alert, triggerCount 2, triggerValue 9.4

d) deviceId: EMPTY
   type: OFFLINE
   Execute
   SEE: POD-LOOP-006 CRITICAL OPEN "has not reported since ..."


8. SUMMARY
----------
a) dashboard > GET /api/v1/dashboard/summary > Execute
   SEE: total, online, stale, offline, neverSeen, disabled, alerting + statusRule

b) open http://localhost:8780/admin > email + password > Sign in
   Overview  -> same counts
   Devices   -> every status
   Alerts    -> Status: ACKNOWLEDGED > Filter   (POD-TANK-004)
                Status: RESOLVED > Filter       (POD-LOOP-001)


IF SOMETHING GOES WRONG
-----------------------
401 on telemetry       -> device-key box is empty or wrong: Authorize again
401 on other endpoints -> token expired (15 min): do 1b + 1c again
409 in step 2 first    -> run setup with --reset --demo-data again, or use POD-VIDEO-002
"in the future"        -> TIME is ahead: use UTC (Lagos - 1 hour)
no alert after 10 s    -> wait 5 s more, Execute again
from/to already filled -> delete them, or Ctrl+F5
```

## B. On the dashboard, with the simulator as the device (steps 4-8)

```text
Tab A  Dashboard:  http://localhost:8780/admin
Tab B  Simulator:  http://localhost:8781
Both: log in with your admin email + password.
You need: POD-VIDEO-001 registered + its apiKey (step 2).
The dashboard reads data; the simulator is the DEVICE that sends it.
No UTC needed here: dashboard times are your local time.


4. TELEMETRY  (Tab B, simulator)
------------
a) Connect an existing device:
   Device ID:  POD-VIDEO-001
   API key:    paste apiKey
   Profile:    Treatment loop
   > Connect
   SEE: POD-VIDEO-001 appears under "Simulated devices"

b) POD-VIDEO-001 > Send once > Show log
   SEE: 200, accepted 4 (pH, temperature, DO, turbidity)

c) POD-VIDEO-001 > Invalid
   SEE in log: 200, accepted 1, quarantined 4
        reasons: unsupported parameter "radiation", value must be a number,
                 unit "lightyears", recordedAt in the future

d) POD-VIDEO-001 > Retry last
   SEE in log: the same answer again (Idempotent-Replayed), nothing stored twice

e) Tab A > Devices > click POD-VIDEO-001
   SEE: "Latest values" + "Quarantined readings" with each reason


5. STATUS  (Tab A, dashboard)
---------
Devices
   SEE: Status column: ONLINE, STALE, OFFLINE, NEVER_SEEN, DISABLED
Click POD-VIDEO-001
   SEE: status badge, last seen, API keys (Rotate key / Revoke = step 3)


6. READINGS  (Tab A)
-----------
a) Devices > click POD-LOOP-001 > scroll to "Readings"
   Parameter: ph
   > Search
   SEE: pH readings newest first (25 per page)

b) > Next page
   SEE: the next (older) readings   > First page = back

c) From:  today, 3 hours ago (local time)
   To:    today, 2 hours ago
   Order: oldest first
   > Search
   SEE: only readings in that hour, oldest first


7. ALERTS
---------
a) Tab B > POD-VIDEO-001 > Breach
   (sends pH 9.3, temperature 38.5, oxygen 3.1)
   WAIT 10 seconds

b) Tab A > Alerts
   Device: POD-VIDEO-001   (Status: OPEN)
   > Filter
   SEE: 3 alerts: pH WARNING, temperature CRITICAL, oxygen CRITICAL, Count 1

c) Tab B > POD-VIDEO-001 > Breach   (again)
   WAIT 10 seconds
   Tab A > Filter
   SEE: still 3 alerts, Count 2   (no duplicates)

d) Device: EMPTY
   Type: OFFLINE
   > Filter
   SEE: POD-LOOP-006 CRITICAL "has not reported since ..."

   SHOW EACH SEVERITY ON ITS OWN (Tab B > POD-VIDEO-001 > "Sensor state" buttons; Start it first
   so it keeps sending; each state breaks ONE rule and stays on until you press Normal):
     Cloudy water  -> INFO      "Turbidity high: turbidity = 12 (> 10)"
     pH high       -> WARNING   "pH too high: ph = 9.3 (> 8.5)"      (pH low -> WARNING too)
     Hot           -> CRITICAL  "Water temperature high: temperature = 38.5 (> 35)"
     Low oxygen    -> CRITICAL  "Low dissolved oxygen ..."
     Normal        -> after 2 normal readings the alert turns RESOLVED by itself
     Stop          -> after 5 x the interval: OFFLINE alert (CRITICAL); Start -> RESOLVED
   Tab A > Alerts: new/changed rows light up green; filter Severity = INFO / WARNING / CRITICAL.
   On any alert > Readings: the device page opens on that parameter around the alert time;
   the values that broke the rule are red with the rule name; the chart shows the red/amber rule line.
   PHP device: its Breach mode breaks pH (WARNING), temperature + oxygen (CRITICAL) and turbidity (INFO).

e) optional: on a POD-VIDEO-001 alert > Acknowledge
   Status: ACKNOWLEDGED > Filter  -> it is there
   Status: RESOLVED > Filter      -> POD-LOOP-001 (closed automatically)

f) optional live: Tab B > POD-LOOP-006 > Start
   about 1 minute later: Tab A > Devices -> ONLINE, its offline alert RESOLVED


8. DELETE A DEVICE  (Tab A, admin)
------------------
Devices > click a device > Archive (delete) > Archive device
   SEE: gone from Devices and the Overview counts; its key now gets 401; its open alerts RESOLVED
Devices > 🗄 Archive (1)
   SEE: archived date + "Deleted for good" date (30 days later)
   Restore          -> back in Devices as DISABLED (Enable device to accept data again)
   Delete permanently -> type the device ID -> removed with all readings and alerts


9. SUMMARY  (Tab A)
----------
Overview
   SEE: Devices, Online, Stale, Offline, Never seen, Disabled,
        Alerting devices, Open alerts, Acknowledged
        + "Open alerts" table + the status rule at the bottom


IF SOMETHING GOES WRONG
-----------------------
Connect fails (401)       -> wrong apiKey: Devices > POD-VIDEO-001 > Rotate key > copy the new key
POD-VIDEO-001 not in list -> register it first (step 2), or Devices > Register device
No alert after Breach     -> wait 5 s more, Filter again
Dashboard asks to log in  -> sign in again (session ended)
```
