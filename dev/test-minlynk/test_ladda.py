import asyncio, time
from datetime import datetime
import fake
import charge, store
from test_vakt import with_app, notices, settle

class Car:
    """obeys: vad bilen lyder, 'stop' eller 'schema'."""
    def __init__(self, obeys): self.obeys, self.calls, self.status = obeys, [], "CHARGING"
    async def command(self, name, *a):
        self.calls.append(name)
        if (name, self.obeys) in (("stop_charging", "stop"), ("set_charge_schedule", "schema")): self.status = "CONNECTED"
    async def charge_state(self): return {"batteryState": {"status": self.status}}

class HA:
    def __init__(self): self.told = []
    async def state(self, e): return None
    async def notify(self, t): self.told.append(t)

def last(status, soc, now, odo=1):
    store.save("last.json", {"_at": datetime.fromtimestamp(now).astimezone().isoformat(), "meta": {"vehicle": {"odometer": odo}},
                             "charge": {"batteryState": {"status": status, "stateOfCharge": soc}}})

def fresh():
    store.save("laddning.json", {}); store.save("log.json", [])

def test_stop_falls_back_to_the_cars_schedule_and_remembers():
    fresh(); log = []
    a = Car("schema")
    assert asyncio.run(charge.stop(a, HA(), log.append, 0)) == (True, "Bilen laddar inte.")
    assert a.calls == ["stop_charging", "set_charge_schedule"] and charge.load()["way"] == "schema" and charge.load()["hold"]
    b = Car("schema"); asyncio.run(charge.stop(b, HA(), log.append, 0)); assert b.calls == ["set_charge_schedule"]
    fresh(); c = Car("stop"); asyncio.run(charge.stop(c, HA(), log.append, 0)); assert c.calls == ["stop_charging"]
    fresh(); d = Car(None); ok, text = asyncio.run(charge.stop(d, HA(), log.append, 0))
    assert not ok and d.calls[-1] == "stop_charge_schedule" and charge.load()["hold"] is None  # inget kvar i bilen

def test_window_is_never_now_even_if_the_car_counts_in_utc():
    for month in (1, 7):
        for hour in range(24):
            now = datetime(2026, month, 5, hour, 30, tzinfo=charge.TZ); w = charge.far_window(now)
            for clock in (now, now.astimezone(charge.ZoneInfo("UTC"))):
                m = lambda t: int(t[:2]) * 60 + int(t[3:])
                wait = (m(w["cycleStartTime"]) - m(clock.strftime("%H:%M"))) % 1440
                assert 1440 - 300 <= wait <= 1440 or wait >= 1200, (month, hour, wait)

def test_limit_stops_once_and_unplugging_releases():
    fresh(); car, ha, log, now = Car("schema"), HA(), [], time.time()
    go = lambda at: asyncio.run(charge.tick(car, ha, log.append, now=at, pace=0))
    last("CHARGING", .9, now); go(now); assert not car.calls  # ingen gräns vald
    charge.save(limit=80); last("CHARGING", .7, now); go(now); assert not car.calls
    last("CHARGING", .81, now); go(now)
    assert "set_charge_schedule" in car.calls and len(ha.told) == 1 and "80 %" in ha.told[0]
    n = len(car.calls); go(now + 20); assert len(car.calls) == n
    last("DISCONNECTED", .81, now + 60); go(now + 61)
    assert car.calls[-1] == "stop_charge_schedule" and charge.load()["hold"] is None
    go(now + 90); assert car.calls.count("stop_charge_schedule") == 1

def test_limit_that_fails_is_told_once_and_own_start_wins():
    fresh(); car, ha, now = Car(None), HA(), time.time()
    go = lambda at: asyncio.run(charge.tick(car, ha, lambda t: None, now=at, pace=0))
    charge.save(limit=80); last("CHARGING", .85, now); go(now)
    last("CHARGING", .9, now + 4000); go(now + 4001)
    assert len(ha.told) == 1 and "gick inte att hålla" in ha.told[0]
    fresh(); charge.save(limit=80, skip=True); car.calls.clear(); go(now + 4001); assert not car.calls
    last("DISCONNECTED", .9, now + 5000); go(now + 5001); assert not charge.load()["skip"]

def test_app_guards_the_limit_and_start_removes_the_hold():
    async def t(c, api, posts):
        fresh()
        got = await (await c.post("/api/limit", json={"percent": 80})).json()
        assert not got["ok"] and got["guard"] and charge.load()["limit"] == 80
        charge.save(hold=time.time()); api.calls.clear()
        await c.post("/api/cmd", json={"action": "charge_start"}); await settle()
        assert [x[0] for x in api.calls][:2] == ["stop_charge_schedule", "start_charging"] and charge.load()["skip"]
    with_app(t)
