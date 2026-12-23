import asyncio, time
from datetime import datetime, timedelta, timezone
import inventory, store, volt
from lynk.legacy import readable

def shot(v, hours_ago):
    at = (datetime.now(timezone.utc) - timedelta(hours=hours_ago)).isoformat()
    return {"_at": at, "_old_at": at, "old": {"record": {"battery": {"voltage": v}}}}

def test_every_reading_is_kept_once_and_a_weak_battery_is_told_once():
    assert volt.remember(shot(14.2, 9)) is None
    s = shot(12.6, 8)
    assert volt.remember(s) is None and volt.remember(s) is None
    assert volt.remember(shot(12.1, 7)) == "12 V-batteriet är svagt (12,1 V). Kör eller ladda bilen."
    assert volt.remember(shot(12.0, 6)) is None and volt.remember(shot(14.3, 5)) is None
    assert volt.remember({"_at": "2026-12-24T00:00:00Z", "old": None}) is None
    x = volt.summary()
    assert len(x["list"]) == 5 and (x["low"], x["high"], x["rest"][1]) == (12.0, 14.3, 12.0)

def test_history_from_home_assistant_is_fetched_once_and_old_tenths_are_corrected():
    store.save("volt.json", {})
    volt.remember(shot(14.2, 1))
    class Ha:
        calls = 0
        async def history(self, entity, start):
            self.calls += 1
            t = lambda h: (datetime.now(timezone.utc) - timedelta(hours=h)).isoformat()
            return [{"state": "142", "last_changed": t(20)}, {"state": "unavailable", "last_changed": t(19)}, {"state": "12.7", "last_changed": t(10)}, {"state": "14.2", "last_changed": t(0.5)}]
    ha = Ha()
    asyncio.run(volt.seed(ha)); asyncio.run(volt.seed(ha))
    assert ha.calls == 1 and [v for _, v in volt.summary()["list"]] == [14.2, 12.7, 14.2]

def test_empty_12v_fields_are_listed_as_missing():
    r = readable({"battery": {"voltage": 142, "chargeLevel": 0, "health": 0, "charge": "CHARGE_UNSPECIFIED", "powerLevel": "0", "energyLevel": 0}})
    got = inventory.inventory({"old": {"record": r}})
    names = [x["name"] for g in got["groups"] for x in g["rows"]]
    assert "12 V spänning" in names and not {"12 V hälsa", "12 V laddning", "12 V effektnivå", "12 V energinivå", "12 V laddnivå"} & set(names)
    assert "12 V hälsa" in [x["name"] for x in got["missing"]] and got["other"] == []
