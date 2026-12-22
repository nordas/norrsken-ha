import asyncio
from datetime import datetime, timezone
from lynk.api import LynkCoAPI
import store

class NotLoggedIn(Exception):
    pass

class Car:
    """Kontot har bara en session. Vi tar den först när den behövs; bakgrundsavläsning är avstängd som standard."""

    def __init__(self, session, on_status=None):
        self.session = session
        self.on_status = on_status  # anropas efter varje lyckad avläsning
        self.lock = asyncio.Lock()
        self.load()

    def load(self):
        t = store.load("tokens.json", None)
        self.vin, self.api = None, None
        if t:
            self.device = t["device"]
            self.api = LynkCoAPI(self.session, t["access"], t["refresh"], self.device, self._save)

    def _save(self, access, refresh):
        store.save("tokens.json", {"access": access, "refresh": refresh, "device": self.device})

    async def _claim(self):
        if self.api is None:
            raise NotLoggedIn
        try:
            ok = await self.api.validate_session()
        except Exception:
            ok = False
        if not ok:  # utgången token ger 401 här
            await self.api.refresh_tokens()
            if not await self.api.validate_session():
                raise RuntimeError("Lynk & Co godkände inte sessionen")
        if not self.vin:
            cars = await self.api.get_vehicles()
            if not cars:
                raise RuntimeError("Inga bilar på kontot")
            self.vin = cars[0]["vin"]

    async def status(self):
        async with self.lock:
            await self._claim()
            calls = {"charge": self.api.get_charge_state, "climate": self.api.get_climate_state,
                     "fuel": self.api.get_fuel_state, "doors": self.api.get_doors_windows,
                     "vehicle": self.api.get_vehicle_data, "meta": self.api.get_vehicle_metadata,
                     "location": self.api.get_location}
            res = await asyncio.gather(*(f(self.vin) for f in calls.values()), return_exceptions=True)
        if all(isinstance(v, Exception) for v in res):
            raise res[0]
        s = {k: (None if isinstance(v, Exception) else v) for k, v in zip(calls, res)}
        s["_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        s["_missing"] = [k for k, v in zip(calls, res) if isinstance(v, Exception)]
        store.save("last.json", s)
        if self.on_status:
            await self.on_status(s)
        return s

    async def locate(self):
        async with self.lock:
            await self._claim()
            await self.api.request_location(self.vin)

    async def set_limit(self, percent, wait=30):
        """Skickar laddgränsen och läser tillbaka den. Returnerar värdet bilen rapporterar."""
        async with self.lock:
            await self._claim()
            await self.api.set_charge_limit(self.vin, percent)
        await asyncio.sleep(wait)
        async with self.lock:
            await self._claim()
            state = await self.api.get_charge_state(self.vin)
        return ((state.get("batteryState") or {}).get("chargeLimit") or {}).get("value")

    async def command(self, name, *args):
        async with self.lock:
            await self._claim()
            await getattr(self.api, name)(self.vin, *args)

    async def vehicle_data(self):
        async with self.lock:
            await self._claim()
            return await self.api.get_vehicle_data(self.vin)

    async def climate(self):
        async with self.lock:
            await self._claim()
            return await self.api.get_climate_state(self.vin)

    async def start(self, temp):
        async with self.lock:
            await self._claim()
            await self.api.start_conditioning(self.vin, temp)

    async def stop(self):
        async with self.lock:
            await self._claim()
            await self.api.stop_conditioning(self.vin)

def is_active(climate):
    return str((climate or {}).get("status") or "").upper().startswith("ACTIVE")

def is_driving(climate):
    return str((climate or {}).get("status") or "").upper().startswith("DRIVE")
