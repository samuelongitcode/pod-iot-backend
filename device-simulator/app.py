"""
POD device simulator - a CLIENT of the IoT API, used for demos and manual testing.

It behaves like real devices: each simulated device holds its own API key and sends telemetry with
the X-Device-Key header. Dashboard actions (register device, read status, alerts, summary) use the
logged-in user's access token, exactly as a dashboard would. The simulator has no users of its own:
every request must carry a valid API access token (checked against GET /auth/me).

Run:  API_URL=http://localhost:8780 uvicorn app:app --port 8781
"""

from __future__ import annotations

import asyncio
import logging
import os
import random
import sqlite3
import time
from collections import deque
from contextlib import asynccontextmanager, closing
from datetime import datetime, timezone
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from generator import PROFILES, SCENARIOS, SensorState, generate_device, invalid_readings

API_URL = os.environ.get("API_URL", "http://localhost:8780").rstrip("/")
DB_PATH = os.environ.get("SIM_DB", str(Path(__file__).parent / "simulator.db"))
VIEW_TTL = 12  # seconds a device's API view is reused by the device list
OVERVIEW_TTL = 8
MIN_INTERVAL = 5  # the API allows 60 requests/min per device key

logging.basicConfig(level=logging.INFO, format='{"level":"%(levelname)s","msg":"%(message)s"}')
log = logging.getLogger("simulator")


# ---------------------------------------------------------------- storage (the "device flash")

def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    with closing(db()) as conn, conn:
        conn.execute(
            """CREATE TABLE IF NOT EXISTS devices (
                 device_id TEXT PRIMARY KEY,
                 api_key   TEXT NOT NULL,
                 profile   TEXT NOT NULL,
                 interval  INTEGER NOT NULL,
                 created_at TEXT NOT NULL)"""
        )


def get_device(device_id: str) -> sqlite3.Row:
    with closing(db()) as conn:
        row = conn.execute("SELECT * FROM devices WHERE device_id = ?", (device_id.upper(),)).fetchone()
    if not row:
        raise HTTPException(404, f"{device_id} is not in the simulator")
    return row


# ---------------------------------------------------------------- runtime state

class Runtime:
    def __init__(self) -> None:
        self.tasks: dict[str, asyncio.Task] = {}
        self.views: dict[str, tuple[float, dict]] = {}  # deviceId -> (monotonic time, API device view)
        self.overview: tuple[float, dict] | None = None
        self.sensors: dict[str, SensorState] = {}
        self.logs: dict[str, deque] = {}
        self.last_sent: dict[str, tuple[str, dict]] = {}  # device -> (idempotency key, body)
        self.scenarios: dict[str, str] = {}  # device -> sensor state (generator.SCENARIOS), default normal
        self.seq = int(time.time())
        self.client: httpx.AsyncClient | None = None
        self.me_cache: dict[str, tuple[float, dict]] = {}


rt = Runtime()


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    rt.client = httpx.AsyncClient(base_url=API_URL, timeout=15)
    log.info(f"simulator started, API at {API_URL}")
    yield
    for task in rt.tasks.values():
        task.cancel()
    await rt.client.aclose()


app = FastAPI(title="POD Device Simulator", version="1.0.0", lifespan=lifespan)


# ---------------------------------------------------------------- auth: reuse the API's users

async def current_user(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Log in first")
    cached = rt.me_cache.get(authorization)
    if cached and cached[0] > time.time():
        return {**cached[1], "auth": authorization}
    res = await rt.client.get("/api/v1/auth/me", headers={"Authorization": authorization})
    if res.status_code != 200:
        raise HTTPException(401, "Session expired, log in again")
    rt.me_cache[authorization] = (time.time() + 30, res.json())
    return {**res.json(), "auth": authorization}


def require_admin(user: dict = Depends(current_user)) -> dict:
    if user["role"] != "ADMIN":
        raise HTTPException(403, "Only ADMIN users can register devices")
    return user


# ---------------------------------------------------------------- telemetry sending

def add_log(device_id: str, entry: dict) -> None:
    rt.logs.setdefault(device_id, deque(maxlen=60)).appendleft(
        {"at": datetime.now(timezone.utc).strftime("%H:%M:%S"), **entry}
    )


async def send(device_id: str, mode: str) -> dict:
    """Sends one telemetry request the way a device would and logs what the API answered."""
    row = get_device(device_id)
    sensor = rt.sensors.setdefault(row["device_id"], SensorState(row["profile"]))
    now = datetime.now(timezone.utc)
    key = row["api_key"]
    rt.seq += 1
    idem = f"{row['device_id']}-{rt.seq}"

    if mode == "normal":
        scenario = rt.scenarios.get(row["device_id"], "normal")
        body = {"deviceId": row["device_id"], "readings": sensor.scenario_readings(scenario, now)}
        if scenario != "normal":
            mode = f"normal ({SCENARIOS[scenario]['label']})"
    elif mode == "single":
        body = sensor.next_readings(now)[0]
    elif mode == "breach":
        body = {"deviceId": row["device_id"], "readings": sensor.breach_readings(now)}
    elif mode == "invalid":
        body = {"deviceId": row["device_id"], "readings": invalid_readings(now)}
    elif mode == "malformed":
        body = {"deviceId": row["device_id"], "readings": "not-a-list"}  # broken envelope: the whole request is refused
    elif mode == "duplicate":
        if row["device_id"] not in rt.last_sent:
            raise HTTPException(409, "Send something first, then retry it")
        idem, body = rt.last_sent[row["device_id"]]  # exact retry: same key, same body
    elif mode == "wrong_key":
        body = {"deviceId": row["device_id"], "readings": sensor.next_readings(now)}
        key = key[:-6] + "XXXXXX"
    else:
        raise HTTPException(422, f"unknown mode {mode}")

    try:
        res = await rt.client.post(
            f"/api/v1/devices/{row['device_id']}/telemetry",
            json=body,
            headers={"X-Device-Key": key, "Idempotency-Key": idem},
        )
        answer = res.json() if res.headers.get("content-type", "").find("json") >= 0 else res.text
        status = res.status_code
        replayed = res.headers.get("Idempotent-Replayed") == "true"
    except httpx.HTTPError as exc:  # network failure: a real device would retry later
        answer, status, replayed = {"error": str(exc)}, 0, False

    if (mode.startswith("normal") or mode in ("single", "breach", "invalid")) and status == 200:
        rt.last_sent[row["device_id"]] = (idem, body)
    rt.views.pop(row["device_id"], None)
    rt.overview = None
    entry = {"mode": mode, "status": status, "replayed": replayed, "request": body, "response": answer}
    add_log(row["device_id"], entry)
    return entry


async def run_loop(device_id: str, interval: int) -> None:
    while True:
        try:
            await send(device_id, "normal")
        except Exception as exc:  # keep the device alive whatever happens
            add_log(device_id, {"mode": "normal", "status": 0, "response": {"error": str(exc)}})
        await asyncio.sleep(interval + random.uniform(-0.5, 0.5))


# ---------------------------------------------------------------- HTTP API for the page

class LoginIn(BaseModel):
    email: str
    password: str


class CreateIn(BaseModel):
    deviceId: str = Field(min_length=3, max_length=64)
    name: str
    site: str
    location: str | None = None
    metadata: dict = {}
    reportingIntervalSec: int = Field(10, ge=MIN_INTERVAL, le=3600)
    profile: str = "water_loop"


class ConnectIn(BaseModel):
    deviceId: str = Field(min_length=3, max_length=64)
    apiKey: str = Field(min_length=20, max_length=120)
    profile: str = "water_loop"
    reportingIntervalSec: int = Field(10, ge=MIN_INTERVAL, le=3600)


@app.get("/", include_in_schema=False)
def page():
    return FileResponse(Path(__file__).parent / "static" / "index.html")


@app.get("/health")
def health():
    return {"status": "ok", "api": API_URL}


@app.post("/sim/login")
async def login(body: LoginIn):
    res = await rt.client.post("/api/v1/auth/login", json=body.model_dump())
    if res.status_code != 200:
        raise HTTPException(res.status_code, res.json().get("detail", "Login failed"))
    token = res.json()["accessToken"]
    me = await rt.client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    return {"accessToken": token, "expiresIn": res.json()["expiresIn"], "user": me.json()}


@app.get("/sim/generate")
def generate(profile: str | None = None, _: dict = Depends(current_user)):
    return generate_device(profile)


@app.get("/sim/profiles")
def profiles():
    return {k: {"label": v["label"], "parameters": [s.parameter for s in v["signals"]]} for k, v in PROFILES.items()}


@app.post("/sim/devices", status_code=201)
async def create_device(body: CreateIn, user: dict = Depends(require_admin)):
    """Registers the device in the API (admin token) and keeps its one-time key, like flashing a device."""
    if body.profile not in PROFILES:
        raise HTTPException(422, "unknown profile")
    payload = body.model_dump(exclude={"profile"})
    res = await rt.client.post("/api/v1/devices", json=payload, headers={"Authorization": user["auth"]})
    if res.status_code != 201:
        raise HTTPException(res.status_code, res.json())
    data = res.json()
    save(data["device"]["deviceId"], data["apiKey"], body.profile, body.reportingIntervalSec)
    return {"device": data["device"], "apiKeyPreview": data["apiKey"][:20] + "..."}


@app.post("/sim/devices/connect", status_code=201)
async def connect_device(body: ConnectIn, user: dict = Depends(current_user)):
    """Uses a device that was registered elsewhere (e.g. in Swagger) with the key that was shown once."""
    if body.profile not in PROFILES:
        raise HTTPException(422, "unknown profile")
    res = await rt.client.get(f"/api/v1/devices/{body.deviceId}", headers={"Authorization": user["auth"]})
    if res.status_code != 200:
        raise HTTPException(res.status_code, f"{body.deviceId} is not registered in the API")
    save(res.json()["deviceId"], body.apiKey.strip(), body.profile, body.reportingIntervalSec)
    return {"deviceId": res.json()["deviceId"]}


def set_local_interval(device_id: str, seconds: int, why: str) -> None:
    """Changes how often the simulated device sends; a running device continues at the new pace."""
    with closing(db()) as conn, conn:
        conn.execute("UPDATE devices SET interval = ? WHERE device_id = ?", (seconds, device_id))
    task = rt.tasks.get(device_id)
    if task and not task.done():
        task.cancel()
        rt.tasks[device_id] = asyncio.create_task(run_loop(device_id, seconds))
    add_log(device_id, {"mode": "interval", "status": "-", "response": f"now sending every {seconds} s ({why})"})


def save(device_id: str, api_key: str, profile: str, interval: int) -> None:
    rt.views.pop(device_id, None)
    with closing(db()) as conn, conn:
        conn.execute(
            "INSERT OR REPLACE INTO devices VALUES (?, ?, ?, ?, ?)",
            (device_id, api_key, profile, interval, datetime.now(timezone.utc).isoformat()),
        )


@app.get("/sim/devices")
async def list_devices(user: dict = Depends(current_user)):
    with closing(db()) as conn:
        rows = conn.execute("SELECT * FROM devices ORDER BY created_at DESC").fetchall()

    async def api_view(device_id: str) -> dict:
        # The page polls every few seconds; one GET per device per poll would exceed the API's per-user
        # rate limit (120/min) with a handful of devices. Reuse a recent answer, and keep the last good
        # one when the API says 429, instead of showing UNKNOWN.
        cached = rt.views.get(device_id)
        if cached and time.monotonic() - cached[0] < VIEW_TTL:
            return cached[1]
        res = await rt.client.get(f"/api/v1/devices/{device_id}", headers={"Authorization": user["auth"]})
        if res.status_code == 200:
            rt.views[device_id] = (time.monotonic(), res.json())
            return res.json()
        if res.status_code == 404:  # deleted permanently in the dashboard: stop sending, offer Forget
            rt.views.pop(device_id, None)
            task = rt.tasks.pop(device_id, None)
            if task:
                task.cancel()
            return {"status": "DELETED", "name": "deleted in the API (press Forget)", "site": "-"}
        return cached[1] if cached else {"status": "UNKNOWN"}

    views = await asyncio.gather(*(api_view(r["device_id"]) for r in rows))
    # the reporting interval is the API's setting: follow a change made in the dashboard
    rows = [dict(r) for r in rows]
    for r, v in zip(rows, views):
        api_interval = v.get("reportingIntervalSec")
        if isinstance(api_interval, int) and api_interval != r["interval"] and MIN_INTERVAL <= api_interval <= 3600:
            set_local_interval(r["device_id"], api_interval, "changed in the dashboard")
            r["interval"] = api_interval
    return [
        {
            "deviceId": r["device_id"],
            "profile": r["profile"],
            "interval": r["interval"],
            "running": r["device_id"] in rt.tasks and not rt.tasks[r["device_id"]].done(),
            "scenario": rt.scenarios.get(r["device_id"], "normal"),
            "keyPreview": r["api_key"][:20] + "...",
            "api": {k: v.get(k) for k in ("name", "site", "status", "lastSeenAt", "openAlerts", "latestReadings")},
        }
        for r, v in zip(rows, views)
    ]


@app.post("/sim/devices/{device_id}/start")
async def start(device_id: str, _: dict = Depends(current_user)):
    row = get_device(device_id)
    if row["device_id"] not in rt.tasks or rt.tasks[row["device_id"]].done():
        rt.tasks[row["device_id"]] = asyncio.create_task(run_loop(row["device_id"], row["interval"]))
        add_log(row["device_id"], {"mode": "start", "status": "-", "response": f"sending every {row['interval']} s"})
    return {"running": True}


class IntervalIn(BaseModel):
    seconds: int = Field(ge=MIN_INTERVAL, le=3600)


@app.post("/sim/devices/{device_id}/interval")
async def change_interval(device_id: str, body: IntervalIn, user: dict = Depends(current_user)):
    """Sets the reporting interval in the API (so ONLINE/STALE/OFFLINE use it) and in the simulated device."""
    row = get_device(device_id)
    res = await rt.client.patch(
        f"/api/v1/devices/{row['device_id']}",
        json={"reportingIntervalSec": body.seconds},
        headers={"Authorization": user["auth"]},
    )
    if res.status_code == 403:
        raise HTTPException(403, "Only an admin can change a device's reporting interval")
    if res.status_code != 200:
        raise HTTPException(res.status_code, res.json().get("detail", "API refused the change"))
    rt.views.pop(row["device_id"], None)
    set_local_interval(row["device_id"], body.seconds, "changed here")
    return {"interval": body.seconds}


@app.post("/sim/devices/{device_id}/stop")
async def stop(device_id: str, _: dict = Depends(current_user)):
    row = get_device(device_id)
    task = rt.tasks.pop(row["device_id"], None)
    if task:
        task.cancel()
        add_log(row["device_id"], {"mode": "stop", "status": "-", "response": "device silent (goes OFFLINE after 5 x interval)"})
    return {"running": False}


@app.get("/sim/scenarios")
async def scenarios(_: dict = Depends(current_user)):
    return [{"id": k, **{f: v.get(f) for f in ("label", "severity", "rule")}} for k, v in SCENARIOS.items()]


class ScenarioIn(BaseModel):
    scenario: str


@app.post("/sim/devices/{device_id}/scenario")
async def set_scenario(device_id: str, body: ScenarioIn, _: dict = Depends(current_user)):
    """Sensor state for every following send (Start loop and Send once); sends once now so the change shows at once."""
    if body.scenario not in SCENARIOS:
        raise HTTPException(422, f"unknown sensor state {body.scenario}")
    row = get_device(device_id)
    rt.scenarios[row["device_id"]] = body.scenario
    s = SCENARIOS[body.scenario]
    add_log(row["device_id"], {"mode": "state", "status": "-", "response": f"sensor state: {s['label']}" + (f" (breaks '{s['rule']}' -> {s['severity']} alert)" if s["severity"] else " (alerts resolve after 2 normal readings)")})
    return await send(row["device_id"], "normal")


@app.post("/sim/devices/{device_id}/send/{mode}")
async def send_once(device_id: str, mode: str, _: dict = Depends(current_user)):
    return await send(device_id, mode)


@app.get("/sim/devices/{device_id}/log")
def device_log(device_id: str, _: dict = Depends(current_user)):
    return list(rt.logs.get(device_id.upper(), []))


@app.delete("/sim/devices/{device_id}", status_code=204)
async def forget(device_id: str, _: dict = Depends(current_user)):
    """Removes the device from the simulator only (it stays registered in the API)."""
    row = get_device(device_id)
    task = rt.tasks.pop(row["device_id"], None)
    if task:
        task.cancel()
    with closing(db()) as conn, conn:
        conn.execute("DELETE FROM devices WHERE device_id = ?", (row["device_id"],))


@app.get("/sim/overview")
async def overview(user: dict = Depends(current_user)):
    if rt.overview and time.monotonic() - rt.overview[0] < OVERVIEW_TTL:
        return rt.overview[1]
    h = {"Authorization": user["auth"]}
    summary, alerts = await asyncio.gather(
        rt.client.get("/api/v1/dashboard/summary", headers=h),
        rt.client.get("/api/v1/alerts", params={"limit": 15}, headers=h),
    )
    if summary.status_code != 200 or alerts.status_code != 200:
        if rt.overview:  # rate limited or briefly unavailable: keep showing the last good numbers
            return rt.overview[1]
        raise HTTPException(summary.status_code if summary.status_code != 200 else alerts.status_code, "API unavailable")
    data = {"summary": summary.json(), "alerts": alerts.json().get("data", [])}
    rt.overview = (time.monotonic(), data)
    return data


@app.post("/sim/alerts/{alert_id}/{action}")
async def alert_action(alert_id: str, action: str, user: dict = Depends(current_user)):
    if action not in ("acknowledge", "resolve"):
        raise HTTPException(404)
    res = await rt.client.post(f"/api/v1/alerts/{alert_id}/{action}", headers={"Authorization": user["auth"]})
    rt.overview = None
    rt.views.clear()
    if res.status_code != 200:
        raise HTTPException(res.status_code, res.json().get("detail"))
    return res.json()
