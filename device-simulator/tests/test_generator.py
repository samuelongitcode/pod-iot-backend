import random
import re
from datetime import datetime, timezone

from generator import PROFILES, SCENARIOS, SensorState, generate_device, invalid_readings

NOW = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)


def test_generated_device_is_a_valid_registration():
    d = generate_device("water_loop", random.Random(1))
    assert re.fullmatch(r"POD-SIM-[0-9A-F]{4}", d["deviceId"])
    assert d["name"] and d["site"] and d["reportingIntervalSec"] >= 5
    assert d["metadata"]["simulated"] is True


def test_normal_readings_stay_inside_the_normal_band():
    state = SensorState("water_loop")
    rng = random.Random(7)
    bands = {s.parameter: (s.low, s.high) for s in PROFILES["water_loop"]["signals"]}
    for _ in range(500):
        for r in state.next_readings(NOW, rng):
            low, high = bands[r["parameter"]]
            assert low <= r["value"] <= high
            assert r["recordedAt"] == "2026-12-23T12:00:00.000Z"


def test_breach_readings_break_the_seeded_rules():
    values = {r["parameter"]: r["value"] for r in SensorState("water_loop").breach_readings(NOW)}
    assert values["ph"] > 8.5 and values["temperature"] > 35 and values["dissolved_oxygen"] < 4


def test_invalid_batch_has_exactly_one_valid_reading():
    batch = invalid_readings(NOW)
    assert len(batch) == 5
    assert batch[0] == {"parameter": "ph", "value": 7.1, "unit": "pH", "recordedAt": "2026-12-23T12:00:00.000Z"}


def test_each_sensor_state_breaks_exactly_one_rule_and_keeps_the_rest_normal():
    rules = {"ph_high": ("ph", lambda v: v > 8.5), "ph_low": ("ph", lambda v: v < 6.5), "hot": ("temperature", lambda v: v > 35),
             "low_oxygen": ("dissolved_oxygen", lambda v: v < 4), "turbid": ("turbidity", lambda v: v > 10)}
    for scenario, (param, broken) in rules.items():
        for profile in PROFILES:
            readings = SensorState(profile).scenario_readings(scenario, NOW, random.Random(3))
            by_param = {r["parameter"]: r["value"] for r in readings}
            assert broken(by_param[param]), (scenario, profile)
            assert len(readings) == len(by_param)  # no parameter twice
            normal = {s.parameter: s for s in PROFILES[profile]["signals"]}
            for p, v in by_param.items():
                if p != param:
                    assert normal[p].low <= v <= normal[p].high
    assert SensorState("water_loop").scenario_readings("normal", NOW, random.Random(3))
    assert {s["severity"] for s in SCENARIOS.values()} == {None, "INFO", "WARNING", "CRITICAL"}
