import time
import fake
import monitor, scheduler, store
from test_vakt import with_app

def test_live_reads_often_but_not_too_often():
    async def t(c, api, posts):
        n = 0
        async def charge(vin):
            nonlocal n; n += 1
            return api.data["charge"]
        api.get_charge_state = charge
        a = await (await c.get("/api/live")).json(); b = await (await c.get("/api/live")).json()
        assert n == 1 and a["_at"] == b["_at"] and a["_paused"] is False and "_limit" in a
    with_app(t)

def test_live_steps_aside_for_lynks_own_app():
    import aiohttp
    async def t(c, api, posts):
        store.save("last.json", {"_at": "2026-12-25T00:00:00+00:00"})
        async def no(vin): raise aiohttp.ClientResponseError(None, (), status=403)
        claims = []
        async def claim(): claims.append(1); return True
        api.validate_session = claim
        for f in ("charge_state", "climate_state", "fuel_state", "doors_windows", "vehicle_data", "vehicle_metadata", "location"):
            setattr(api, "get_" + f, no)
        got = await (await c.get("/api/live")).json()
        assert got["_paused"] is True and not claims
    with_app(t)

def test_no_trip_row_until_the_car_is_parked():
    async def t(c, api, posts):
        store.save("trips.json", [{"date": "2026-12-20", "odo": 61000}])
        api.data["vehicle"]["driveModeEnabled"] = True; await c.get("/api/live")
        assert len(store.load("trips.json", [])) == 1
        api.data["vehicle"]["driveModeEnabled"] = False; c.app["live"]["at"] = float("-inf"); await c.get("/api/live")
        assert len(store.load("trips.json", [])) == 2
    with_app(t)

def test_gentle_pace():
    s = fake.payload(); assert scheduler.pace_of(s) == scheduler.BUSY
    s["charge"]["batteryState"]["status"] = "DISCONNECTED"; assert scheduler.pace_of(s) == scheduler.GENTLE == 15 and scheduler.pace_of({}) == 15
    s["vehicle"]["driveModeEnabled"] = True; assert scheduler.pace_of(s) == scheduler.BUSY

def test_consumption_and_fluids_from_the_older_service():
    import inventory
    from lynk import legacy
    fuel = legacy.readable({"fuel": {"averageConsumption": .04, "averageConsumptionLatestDrivingCycle": .025}})["fuel"]
    assert fuel == {"averageConsumption": 4.0, "averageConsumptionLatestDrivingCycle": 2.5}
    assert legacy.readable({"fuel": {"averageConsumption": 5.4}})["fuel"]["averageConsumption"] == 5.4
    s = lambda v: {"old": {"record": {"maintenanceStatus": {"brakeFluidLevelStatus": v, "coolantLevelStatus": "NORMAL"}}}}
    assert inventory.warnings(s("NORMAL")) == [] and any(w.startswith("Bromsvätska") for w in inventory.warnings(s("LOW")))
