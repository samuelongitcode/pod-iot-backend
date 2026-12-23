# Device simulator

A small **Python (FastAPI)** web app that plays the role of IoT devices so the API can be demonstrated and
tested by hand. It is a *client* of the API, kept in its own folder and container: it uses only the public
API, exactly like a real device or dashboard would.

- **Generate** a device: random ID (`POD-SIM-XXXX`), name, site, location, metadata, reporting interval.
- **Register** it through `POST /api/v1/devices` with the logged-in admin's token. The one-time API key is
  kept in the simulator's SQLite file (`/data/simulator.db`), like a key flashed onto a device.
- **Connect** a device registered elsewhere (Swagger/Postman) by entering its ID and key.
- **Start / Stop**: send a batch every interval with realistic random-walk values (per profile:
  treatment loop, storage tank, room sensor). Stop = the device goes silent → STALE → OFFLINE alert.
- **One-off buttons**: breach (opens alerts), retry last batch with the same `Idempotency-Key`
  (shows `Idempotent-Replayed`), invalid readings (quarantine), wrong key (401).
- Live tiles from `GET /dashboard/summary`, latest alerts with acknowledge/resolve, request log per device.

Users: the simulator has none of its own. You log in with an API user; every simulator request is checked
against `GET /api/v1/auth/me`. ADMIN is needed to register devices; any role can run them.

## Run

With the main stack (`docker compose up -d --build` in the repository root) it starts as the `simulator`
service on `http://127.0.0.1:8781`.

Standalone:

```bash
cd device-simulator
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
API_URL=http://localhost:8780 uvicorn app:app --port 8781
pytest -q        # generator tests
```

| Variable | Default | |
|---|---|---|
| `API_URL` | `http://localhost:8780` | base URL of the IoT API (`http://api:3000` inside compose) |
| `SIM_DB` | `./simulator.db` | where simulated devices and their keys are stored |

Note: the simulator stores device keys in plain text in its own database because it *is* the device.
It is a test tool; do not expose it without login in front (it requires API login).
