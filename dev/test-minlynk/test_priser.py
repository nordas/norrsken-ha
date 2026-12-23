import asyncio, time
import fake, battery, prices, route, store
from ha import HA

T = 1798032600
# Oskars laddning, avrundad: 0 till 100 % på en fas där annat också går igång
LOAD = [(T - 40000, 420), (T, 428), (T + 840, 2740), (T + 1500, 2560), (T + 2050, 4540), (T + 4300, 3000), (T + 5100, 2580), (T + 7800, 2505),
        (T + 17700, 2576), (T + 21400, 384), (T + 21420, 2660), (T + 26700, 2560), (T + 27700, 300), (T + 30400, 400)]
SOC = [(T - 5000, 30), (T + 780, 0), (T + 3540, 10), (T + 25260, 94), (T + 26160, 100)]

def test_battery_health_from_a_long_charge():
    [c] = battery.charges(LOAD, SOC)
    assert (c["from"], c["to"]) == (0, 100) and 15 < c["kwh"] < 16.8 and 92 <= c["health"] <= 100

def test_battery_health_needs_a_finished_long_charge():
    assert battery.charges([], []) == [] == battery.charges(LOAD, [])
    assert battery.charges(LOAD, [(T, 70), (T + 9000, 100)]) == []
    assert battery.charges(LOAD[:-2], SOC) == []  # pågår än

def test_each_charge_is_saved_once(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "DATA", tmp_path)
    class House:
        token = "t"
        async def history(self, entity, start):
            from datetime import datetime, timezone
            return [{"last_changed": datetime.fromtimestamp(t, timezone.utc).isoformat(), "state": str(v)} for t, v in (SOC if "batteri" in entity else LOAD)] + [{"last_changed": "x", "state": "unavailable"}]
    assert battery.summary()["now"] is None
    for _ in range(2):
        asyncio.run(battery.check(House(), "sensor.fas"))
    s = battery.summary()
    assert len(s["list"]) == 1 and s["now"] == s["list"][0]["health"]

CIRCLE = "<tr><td>Produktnamn: </td><td>miles 95</td><td>Pris: 18,34</td><td>Ändringsdatum: 2026-12-23</td></tr>"
PREEM = "<td>Preem Evolution Bensin 95</td><td>Pris inkl. moms</td><td>18,24&nbsp;kr/l</td><td>Gäller fr.om 2026-12-22</td>"

def test_list_price_is_read_and_kept(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "DATA", tmp_path)
    assert prices.parse(CIRCLE, prices.SOURCES["Circle K"][1]) == (18.34, "2026-12-23")
    assert prices.parse(PREEM, prices.SOURCES["Preem"][1]) == (18.24, "2026-12-22")
    assert prices.parse(CIRCLE.replace("18,34", "1,83"), prices.SOURCES["Circle K"][1]) is None
    asked, answer = [], {"Circle K": (18.34, "2026-12-23"), "Preem": (18.24, "2026-12-22")}
    async def fetch(s, name):
        asked.append(name)
        return answer.get(name)
    monkeypatch.setattr(prices, "fetch", fetch)
    want = {"price": 18.29, "date": "2026-12-23", "from": ["Circle K", "Preem"]}
    assert asyncio.run(prices.petrol(None)) == want == asyncio.run(prices.petrol(None)) and len(asked) == 2
    answer.clear()  # sidorna slutar svara: det senaste priset finns kvar, men inte hur länge som helst
    store.save("prices.json", {**store.load("prices.json", {}), "tried": 0})
    assert asyncio.run(prices.petrol(None)) == want
    store.save("prices.json", {**store.load("prices.json", {}), "at": time.time() - 8 * 86400})
    assert asyncio.run(prices.petrol(None)) is None
    assert asyncio.run(prices.add(None, "fuel", [{"name": "OKQ8"}])) == [{"name": "OKQ8"}]

def test_price_at_the_station_follows_the_chain():
    at = lambda n: prices.at_station({"price": 18.29}, n)
    assert (at("OKQ8 Exempelstad"), at("Ingo"), at("Bysmacken"), at("Bingo mack")) == (18.2, 18.0, 18.1, 18.1)

def test_free_and_paid_chargers():
    assert route.cost({"fee": "no"}) == (True, None)
    assert route.cost({"fee": "yes", "charge": "4,50 SEK/kWh"}) == (False, "4,50 SEK/kWh")
    assert route.cost({"fee": "yes"}) == (False, None) and route.cost({}) == (None, None)

def test_phones_get_their_real_names():
    ha = HA(None, "t")
    async def call(method, path, body=None):
        return [["iPhone O.N", None, ["Oskar"]], ["iPhone (10)", "Köket", []]] if path == "template" else None
    ha._call = call
    got = asyncio.run(ha.phones())
    assert got["mobile_app_iphone_o_n"] == "iPhone O.N (Oskar)" and got["mobile_app_iphone_10"] == "Köket" == got["mobile_app_koket" if "mobile_app_koket" in got else "mobile_app_k_ket"]

def test_charger_price_own_then_map_then_operator(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "DATA", tmp_path)
    c = lambda **x: {"name": "Laddstation", "lat": 60.1, "lon": 20.2, "free": None, "price": None, **x}
    add = lambda x: asyncio.run(prices.add(None, "charging_station", [x]))[0]
    assert add(c(brand="E.ON Drive"))["kwh"] == 4.95 and add(c(name="Recharge Torget"))["kwh"] == 5.99
    assert "kwh" not in add(c(brand="Neonhuset")) and "kwh" not in add(c(brand="Recharge", free=True))
    prices.set_own(60.1, 20.2, 3.5)
    assert add(c(brand="Recharge", free=True)) | {} == {**c(brand="Recharge", free=False), "kwh": 3.5, "source": "own"}
    prices.set_own(60.1, 20.2, 0)
    assert add(c())["free"] is True
    prices.set_own(60.1, 20.2, None)
    assert add(c()) == c()
