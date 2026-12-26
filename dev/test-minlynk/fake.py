"""Simulerad bil och simulerat Home Assistant. Kör direkt för att prova appen: python fake.py (appkod: testkod1234)."""
import asyncio, os, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "minlynk"))
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())
from car import Car

KEY = "testkod1234"

def payload():
    at = "2026-12-22T20:00:00Z"
    return {"charge": {"batteryState": {"stateOfCharge": .64, "remainingRange": 38, "status": "CHARGING", "updatedAt": at,
                                         "chargingSpeed": {"kW": 3.2}, "remainingChargingTime": 95}},
            "climate": {"status": "INACTIVE", "interiorTemperature": -4.5, "isEngineStartedWhenActive": False, "targetTemperature": 21,
                        "isTargetTemperatureConfigurable": False, "isUsageLimited": True, "engineStatus": "OFF",
                        "heaters": {"frontLeftSeat": {"status": "INACTIVE"}}, "nyttFalt": {"vin": "HEMLIGT", "varde": 7}},
            "fuel": {"fuelState": {"percentageOfRemainingFuel": .75, "remainingRange": 410}},
            "doors": {"doorFrontLeftStatus": "CLOSED", "trunkStatus": "CLOSED", "windowFrontLeftStatus": "CLOSED"},
            "vehicle": {"centralLock": {"status": "LOCKED"}, "driveModeEnabled": False},
            "meta": {"vehicle": {"odometer": 61234, "softwareVersion": "1.2.3"}, "fuelInfo": {"tankCapacity": 42}},
            "location": {"vehicleLocation": {"longAddress": "Exempelgatan 1, 982 31 Gällivare",
                                              "coordinates": {"latitude": 67.1342, "longitude": 20.6598}}}}

class FakeAPI:
    def __init__(self):
        self.data, self.calls, self.down, self.heats = payload(), [], False, True
    async def validate_session(self):
        if self.down:
            raise ConnectionError
        return True
    async def refresh_tokens(self):
        if self.down:
            raise ConnectionError
    async def get_vehicles(self):
        return [{"vehicle": {"vin": "TEST", "model": "CX11_A1"}}]  # samma form som Lynks svar
    def __getattr__(self, name):
        part = {"get_charge_state": "charge", "get_climate_state": "climate", "get_fuel_state": "fuel",
                "get_doors_windows": "doors", "get_vehicle_data": "vehicle", "get_vehicle_metadata": "meta",
                "get_location": "location"}.get(name)
        async def call(vin, *args):
            if part:
                if self.data[part] is None:
                    raise ConnectionError
                return self.data[part]
            self.calls.append((name, *args))
            if name == "lock_door": self.data["vehicle"]["centralLock"]["status"] = "LOCKED"
            if name == "unlock_door": self.data["vehicle"]["centralLock"]["status"] = "UNLOCKED"
            if name == "start_conditioning" and self.heats: self.data["climate"]["status"] = "ACTIVE_HEATING"
            if name == "stop_conditioning": self.data["climate"]["status"] = "INACTIVE"
        return call

def old_payload():
    return {"record": {"battery": {"voltage": 12.62, "chargeLevel": 88}, "climate": {"exteriorTemp": {"temp": -11.5}},
                       "maintenanceStatus": {"distanceToService": 8200, "daysToService": 143, "washerFluidLevelStatus": "NORMAL",
                                             "vehicleUpdatedAt": "2026-12-22T19:55:00Z"},
                       "fuel": {"level": 99, "averageConsumptionLatestDrivingCycle": 5.4}, "position": {"latitude": 67.1, "altitude": 365}},
            "shadow": {"vrs": {"vehicleTyresStatus": {"driverFrontTyre": {"pressure": 247}, "passengerFrontTyre": {"pressure": 244},
                                                       "driverRearTyre": {"pressure": 251}, "passengerRearTyre": {"pressure": 238}}},
                       "vms": {"bulbStatus": {"lowBeamLeft": "OK"}}}}

class FakeOld:
    """Den äldre tjänsten. Värmen startar den här vägen om api.heats_old är satt."""
    def __init__(self, api):
        self.api, self.data, self.error = api, old_payload(), None
        api.heats_old = False
    async def read(self, vin, force=False):
        return None if self.error else self.data
    def __getattr__(self, name):
        async def call(vin, *args):
            self.api.calls.append(("old_" + name, *args))
            if name == "climate_start" and self.api.heats_old: self.api.data["climate"]["status"] = "ACTIVE_HEATING"
        return call

def fake_car(old=False):
    car = Car(None)
    car.api = FakeAPI()
    car.old = FakeOld(car.api) if old else None
    return car

STATES = {"update.min_lynk_uppdatering": ("on", {"title": "Min Lynk", "installed_version": "0.6.0", "latest_version": "0.6.1", "in_progress": False}),
          "weather.hem": ("cloudy", {"temperature": -12}), "sensor.ute": ("-3.5", {}),
          "sensor.apparat_bil_effekt": ("3150", {}), "sensor.apparat_bil_energi_manad": ("234.4", {}),
          "sensor.apparat_bil_kostnad_manad": ("411.9", {})}

PRESS = None  # kö med skript som testet kör

async def fake_ha():
    """Startar en liten HA-server. Returnerar (runner, basadress, posts)."""
    global PRESS
    from aiohttp import web
    PRESS = asyncio.Queue()
    posts = []
    def row(k): return {"entity_id": k, "state": STATES[k][0], "attributes": STATES[k][1]}
    async def get(r):
        path = r.match_info["p"]
        if r.headers.get("Authorization") != "Bearer t": raise web.HTTPUnauthorized
        if path == "states": return web.json_response([row(k) for k in STATES])
        if path == "services": return web.json_response([{"domain": "notify", "services": {"mobile_app_iphone": {}, "send_message": {}}}])
        k = path.removeprefix("states/")
        if k not in STATES: raise web.HTTPNotFound
        return web.json_response(row(k))
    async def post(r):
        posts.append((r.match_info["p"], await r.json()))
        return web.json_response([])
    async def delete(r):
        posts.append(("DELETE " + r.match_info["p"], None))
        return web.json_response({})
    async def socket(r):
        """Som HA: nyckel först, sedan händelser. Testet trycker genom att lägga namn i press."""
        ws = web.WebSocketResponse(); await ws.prepare(r)
        await ws.send_json({"type": "auth_required"})
        assert (await ws.receive_json())["access_token"] == "t"
        await ws.send_json({"type": "auth_ok"})
        sub = await ws.receive_json()
        await ws.send_json({"id": sub["id"], "type": "result", "success": True, "result": None})
        while not ws.closed:
            name = await PRESS.get()
            await ws.send_json({"id": sub["id"], "type": "event", "event": {"event_type": "mobile_app_notification_action" if isinstance(name, dict) and "action" in name else sub["event_type"], "data": {k: v for k, v in name.items() if k != "user"} if isinstance(name, dict) else {"kommando": name},
                                                                                           "context": {"user_id": name.get("user") if isinstance(name, dict) else None}}})
        return ws
    app = web.Application()
    app.add_routes([web.get("/api/websocket", socket), web.delete("/api/{p:.+}", delete), web.get("/api/{p:.+}", get), web.post("/api/{p:.+}", post)])
    runner = web.AppRunner(app, shutdown_timeout=.1); await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0); await site.start()
    return runner, f"http://127.0.0.1:{site._server.sockets[0].getsockname()[1]}/api", posts

async def main():
    import aiohttp
    from aiohttp import web
    import app as minlynk, store
    from ha import HA
    store.save("trips.json", [{"date": "2026-12-21", "time": "16:40", "odo": 61200, "fuel": .8, "liters": 33.6, "soc": .3, "addr": "Jobbgatan 2, Gällivare"},
                              {"date": "2026-12-20", "odo": 61150, "fuel": .85, "liters": 35.7, "soc": .9}])
    _, base, _ = await fake_ha()
    async with aiohttp.ClientSession() as s:
        app = minlynk.make_app(KEY, fake_car(old=True), HA(s, "t", base)); app["pace"] = 0
        runner = web.AppRunner(app); await runner.setup()
        await web.TCPSite(runner, "127.0.0.1", int(os.environ.get("PORT", 8420))).start()
        await asyncio.Event().wait()

if __name__ == "__main__":
    asyncio.run(main())
