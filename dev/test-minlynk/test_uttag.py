"""Laddstopp, laddgräns och laddtider genom ett smart uttag."""
import asyncio
from datetime import datetime, timezone
import fake, outlet, store
from test_minlynk import data, notices, settle, with_app  # noqa: F401

PLUG = "switch.bilen"

class House:
    """Uttag och elmätare. Bilen drar 2 kW när uttaget är på och laddning pågår där."""
    def __init__(self, monkeypatch, soc=.6, here=True, status="CHARGING"):
        self.said, self.log, self.here, self.dead, self.warming = [], [], here, False, False
        self.flips, self.on, self.at = [], True, 1_800_000_000
        store.save("settings.json", {"outlet": PLUG})
        self.car_is(soc, status)
        async def nap(s): pass
        monkeypatch.setattr(outlet.asyncio, "sleep", nap)
    def car_is(self, soc, status="CHARGING", odo=100, age=0):
        store.save("last.json", {"_at": datetime.fromtimestamp(self.at - age, timezone.utc).isoformat(),
                                 "charge": {"batteryState": {"stateOfCharge": soc, "status": status}}, "meta": {"vehicle": {"odometer": odo}}})
    async def state(self, e):
        if e == PLUG: return None if self.dead else {"state": "on" if self.on else "off"}
        return {"state": str(300 + (2100 if self.on or not self.here else 0))}
    async def _call(self, method, path, body=None):
        if not self.dead: self.on = path.endswith("turn_on"); self.flips.append(self.on)
    async def notify(self, text): self.said.append(text)
    def tick(self, clock=None):
        now = self.at if clock is None else datetime(2026, 12, 25, *map(int, clock.split(":")), tzinfo=outlet.TZ).timestamp()
        asyncio.run(outlet.tick(self, self, self.log.append, now)); return self.on

def test_limit_stops_and_starts_again_after_a_drive(monkeypatch):
    h = House(monkeypatch); outlet.save(limit=80)
    assert h.tick()
    h.car_is(.81); assert not h.tick() and "81 %" in h.said[0] and len(h.said) == 1
    h.car_is(.80, "DISCONNECTED"); assert not h.tick()
    h.at += 900; h.car_is(.69, "DISCONNECTED"); assert h.tick()  # nivån har sjunkit
    h.car_is(.8); assert not h.tick()
    h.car_is(.55, "DISCONNECTED", odo=130); assert h.tick() and outlet.load()["off"] is None

def test_limit_holds_when_the_car_cannot_be_read(monkeypatch):
    h = House(monkeypatch); outlet.save(limit=80)
    h.car_is(.6, age=3600); assert h.tick()
    h.car_is(.6, age=2 * 3600); assert not h.tick()
    h.car_is(.6, age=4 * 3600); assert not h.tick() and not h.tick()
    assert sum("Öppna Min Lynk" in x for x in h.said) == 1

def test_charging_elsewhere_is_left_alone(monkeypatch):
    h = House(monkeypatch, soc=.9, here=False); outlet.save(limit=80)
    assert h.tick() and not h.said
    n = len(h.flips); h.tick(); assert len(h.flips) == n

def test_outlet_is_on_while_the_car_is_heated(monkeypatch):
    h = House(monkeypatch, soc=.9); outlet.save(limit=80)
    assert not h.tick(); h.warming = True; assert h.tick() and h.tick()
    h.warming = False; assert not h.tick() and len(h.said) == 1
    asyncio.run(outlet.by_hand(h, True)); assert h.tick()
    asyncio.run(outlet.by_hand(h, False)); assert not h.tick()
    h.warming = True; assert h.tick(); h.warming = False; assert not h.tick() and outlet.load()["off"] == "user"
    h.car_is(.5, odo=140); assert h.tick()

def test_window_over_midnight_and_own_start(monkeypatch):
    h = House(monkeypatch); outlet.save(window={"start": "22:00", "end": "06:00"})
    assert not h.tick("12:00") and h.tick("22:00") and h.tick("05:59") and not h.tick("06:00")
    asyncio.run(outlet.by_hand(h, True)); assert h.tick("12:00") and h.tick("23:00") and not h.tick("07:00")
    h.on = True; assert h.tick("08:00") and h.tick("08:01")  # påslaget för hand i Home Assistant

def test_unchosen_dead_or_foreign_off_is_not_touched(monkeypatch):
    h = House(monkeypatch, soc=.9); outlet.save(limit=80); h.on = False
    assert not h.tick() and not h.flips
    h.dead = True; h.tick(); assert not h.flips
    h.dead, h.on = False, True; store.save("settings.json", {}); assert h.tick() and not h.flips

def test_app_uses_the_outlet_instead_of_lynk(monkeypatch):
    monkeypatch.setitem(fake.STATES, PLUG, ("on", {"device_class": "outlet", "friendly_name": "Bilen"}))
    async def quick(ha, on, tries=6, pause=1):
        fake.STATES[PLUG] = ("on" if on else "off", fake.STATES[PLUG][1]); return True
    monkeypatch.setattr(outlet, "switch", quick); monkeypatch.setattr(outlet, "CHECK", (0,))
    async def t(c, api, posts):
        assert (await c.put("/api/outlet", json={"entity": "light.x"})).status == 400
        assert (await c.put("/api/outlet", json={"entity": "switch.finns_inte"})).status == 400
        got = await (await c.put("/api/outlet", json={"entity": PLUG})).json()
        assert got["entity"] == PLUG and [PLUG, "Bilen"] in got["choices"] and got["state"] == "on"
        assert await (await c.post("/api/limit", json={"percent": 80})).json() == {"ok": True, "value": 80, "outlet": True}
        await c.post("/api/car/charge", json={"start": "22:00", "end": "06:00", "limit": True, "cycle": True})
        assert (await c.post("/api/car/charge", json={"start": "22:00", "end": "22:00"})).status == 400
        await c.post("/api/cmd", json={"action": "charge_stop"}); await settle()
        assert fake.STATES[PLUG][0] == "off" and "Uttaget är av" in notices(posts)[-1]
        got = await (await c.get("/api/outlet")).json()
        assert got["off"] == "user" and got["limit"] == 80 and got["window"] == {"start": "22:00", "end": "06:00"}
        assert not {"stop_charging", "set_charge_limit", "set_charge_schedule"} & {x[0] for x in api.calls}
        await c.put("/api/outlet", json={"entity": ""})
        assert fake.STATES[PLUG][0] == "on"  # lämnas inte avslaget
        await c.post("/api/cmd", json={"action": "charge_stop"}); assert api.calls[-1][0] == "stop_charging"
    with_app(t)
