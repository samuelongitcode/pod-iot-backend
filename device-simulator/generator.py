"""Generates fake devices and realistic readings. Pure functions, no I/O (unit-tested)."""

from __future__ import annotations

import random
import secrets
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

SITES = ["Lagos Plant A", "Abeokuta Depot", "Ibadan Station", "Abuja Hub"]
LOCATIONS = ["Line 1 outlet", "Line 2 outlet", "Tank 3", "Intake pump", "Clarifier", "Roof unit"]


@dataclass(frozen=True)
class Signal:
    """One sensor: normal value, how much it wanders, hard limits, the value that breaches a rule."""

    parameter: str
    unit: str
    baseline: float
    step: float
    low: float
    high: float
    breach: float | None = None


PROFILES: dict[str, dict] = {
    "water_loop": {
        "label": "Treatment loop",
        "model": "PX-200",
        "signals": [
            Signal("ph", "pH", 7.2, 0.08, 6.6, 8.2, breach=9.3),
            Signal("temperature", "°C", 27.0, 0.3, 22.0, 32.0, breach=38.5),
            Signal("dissolved_oxygen", "mg/L", 7.0, 0.2, 5.0, 9.0, breach=3.1),
            Signal("turbidity", "NTU", 3.0, 0.4, 0.5, 8.0),
        ],
    },
    "storage_tank": {
        "label": "Storage tank",
        "model": "TX-50",
        "signals": [
            Signal("ph", "pH", 7.4, 0.05, 6.8, 8.0, breach=6.1),
            Signal("temperature", "°C", 25.0, 0.2, 20.0, 30.0, breach=36.0),
            Signal("pressure", "kPa", 150.0, 2.0, 120.0, 180.0),
            Signal("battery_voltage", "V", 12.4, 0.03, 11.8, 12.8),
        ],
    },
    "environment": {
        "label": "Room sensor",
        "model": "EN-10",
        "signals": [
            Signal("temperature", "°C", 29.0, 0.4, 24.0, 34.0, breach=37.0),
            Signal("humidity", "%", 60.0, 1.5, 40.0, 85.0),
            Signal("battery_voltage", "V", 3.7, 0.01, 3.4, 4.1),
        ],
    },
}


# Sensor states for showing the alert severities one at a time (the seeded rules): the device keeps
# sending its normal values, and the state replaces or adds the one parameter that breaks a rule.
SCENARIOS: dict[str, dict] = {
    "normal": {"label": "Normal", "severity": None, "readings": []},
    "ph_high": {"label": "pH high", "severity": "WARNING", "rule": "pH too high > 8.5", "readings": [("ph", 9.3, "pH")]},
    "ph_low": {"label": "pH low", "severity": "WARNING", "rule": "pH too low < 6.5", "readings": [("ph", 6.1, "pH")]},
    "hot": {"label": "Hot", "severity": "CRITICAL", "rule": "Water temperature high > 35", "readings": [("temperature", 38.5, "°C")]},
    "low_oxygen": {"label": "Low oxygen", "severity": "CRITICAL", "rule": "Low dissolved oxygen < 4", "readings": [("dissolved_oxygen", 3.1, "mg/L")]},
    "turbid": {"label": "Cloudy water", "severity": "INFO", "rule": "Turbidity high > 10", "readings": [("turbidity", 12.0, "NTU")]},
}


def generate_device(profile: str | None = None, rng: random.Random | None = None) -> dict:
    """A complete, valid registration payload with an auto-generated identifier."""
    rng = rng or random.Random()
    profile = profile if profile in PROFILES else rng.choice(list(PROFILES))
    p = PROFILES[profile]
    suffix = "".join(rng.choice("0123456789ABCDEF") for _ in range(4))
    return {
        "deviceId": f"POD-SIM-{suffix}",
        "name": f"{p['label']} {suffix}",
        "site": rng.choice(SITES),
        "location": rng.choice(LOCATIONS),
        "reportingIntervalSec": 10,
        "profile": profile,
        "metadata": {
            "model": p["model"],
            "firmware": f"{rng.randint(1, 3)}.{rng.randint(0, 9)}.{rng.randint(0, 9)}",
            "serial": secrets.token_hex(4).upper(),
            "simulated": True,
        },
    }


@dataclass
class SensorState:
    """Current value of every signal of one device (random walk around the baseline)."""

    profile: str
    values: dict[str, float] = field(default_factory=dict)

    def next_readings(self, at: datetime, rng: random.Random | None = None) -> list[dict]:
        rng = rng or random.Random()
        readings = []
        for s in PROFILES[self.profile]["signals"]:
            prev = self.values.get(s.parameter, s.baseline)
            # random step + pull back towards the baseline, kept inside the normal band
            value = prev + rng.gauss(0, s.step) + (s.baseline - prev) * 0.1
            value = min(max(value, s.low), s.high)
            self.values[s.parameter] = value
            readings.append(reading(s.parameter, round(value, 2), s.unit, at))
        return readings

    def scenario_readings(self, scenario: str, at: datetime, rng: random.Random | None = None) -> list[dict]:
        """Normal readings with the scenario's parameter replaced (or added) by a value that breaks a rule."""
        override = {p: reading(p, v, u, at) for p, v, u in SCENARIOS[scenario]["readings"]}
        normal = [r for r in self.next_readings(at, rng) if r["parameter"] not in override]
        return normal + list(override.values())

    def breach_readings(self, at: datetime) -> list[dict]:
        """Values that break the seeded alert rules (pH > 8.5 or < 6.5, temperature > 35, DO < 4)."""
        return [
            reading(s.parameter, s.breach, s.unit, at)
            for s in PROFILES[self.profile]["signals"]
            if s.breach is not None
        ]


def invalid_readings(at: datetime) -> list[dict]:
    """One valid reading plus the typical mistakes real devices make; the API quarantines the bad ones."""
    return [
        reading("ph", 7.1, "pH", at),
        reading("radiation", 0.2, "Sv", at),  # unsupported parameter
        {"parameter": "ph", "value": "7.3", "unit": "pH", "recordedAt": iso(at)},  # string value
        reading("temperature", 25, "lightyears", at),  # wrong unit
        reading("ph", 7.0, "pH", at + timedelta(hours=6)),  # clock 6 h in the future
    ]


def reading(parameter: str, value: float, unit: str, at: datetime) -> dict:
    return {"parameter": parameter, "value": value, "unit": unit, "recordedAt": iso(at)}


def iso(at: datetime) -> str:
    """UTC with milliseconds: two sends within the same second are different readings, not duplicates."""
    return at.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
