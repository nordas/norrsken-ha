import fake
import diagnos, monitor, store
from test_vakt import with_app

A, B = "2024-01-02T03:04:05Z", "2026-01-02T03:04:05.123Z"
P = lambda e, d, v: {"ecuName": e, "description": d, "value": v}
PAR = {"parameters": {B: [P("BECM", "State Of Health Pack Capacity", "97 %"), P("BECM", "SOH Capacity Cell 1", "96 %"), P("BECM", "SOH Capacity Cell 2", "98 %"),
                          P("ECM", "Total Distance Traveled (Lifetime)", "20000 km"), P("ECM", "Malfunction Indicator Lamp (MIL) Status", "0 Off"),
                          P("ECM", "# of DTCs stored in this ECU", "0"), P("CEM", "ECUSerialNumber", "HEMLIGT")],
                      A: [P("BECM", "State Of Health Pack Capacity", "99 %")]}}
T = lambda e, d: {"ecuName": e, "description": d, "state": {"confirmed": True}}
DTC = {"dtcs": {A: [T("1444", "505F97"), T("9999", "D12B87")], B: [T("FLR", "505F97")]}}
N = lambda p: {"nodeName": "CCM", "hardwarePartNumber": "1", "softwares": [{"softwarePartNumber": p}]}
HW = {"hardwares": {B: [N("B")], A: [N("A")]}}

def test_codes_are_written_the_usual_way():
    assert [diagnos.code(x) for x in ("505F97", "0D0C11", "94C281", "D12B87", "konstig")] == ["C105F-97", "P0D0C-11", "B14C2-81", "U112B-87", "konstig"]

def test_files_become_a_summary():
    store.save("diagnos.json", {})
    assert [diagnos.read(x) for x in (PAR, DTC, HW)] == ["parameters", "dtcs", "hardwares"]
    s = diagnos.summary()
    assert s["parameters"]["health"] | {"at": 0} == {"capacity": 97, "power": None, "ah": None, "cells": 2, "low": 96, "high": 98, "at": 0}
    assert s["parameters"]["life"]["km"] == 20000 and s["parameters"]["engine"] == {"at": B, "lamp": False, "codes": 0}
    first, second = s["dtcs"]["list"]
    assert first == {"code": "C105F-97", "unit": "Radarn fram", "kind": "blockerad eller skymd", "first": A, "last": B, "times": 2} and second["unit"] == "Styrenhet 9999"
    assert s["hardwares"]["changes"] == [{"at": B, "units": [{"unit": "Klimatanläggningen", "does": diagnos.DOES["CCM"], "out": ["A"], "in": ["B"]}]}]
    assert "HEMLIGT" not in (store.DATA / "diagnos.json").read_text()
    assert ("sensor.min_lynk_batterihalsa", 97) in [e[:2] for e in monitor.entities({"_at": "x"})]
    assert diagnos.read({"parameters": {A: [P("BECM", "State Of Health Pack Capacity", "99 %")]}}) and diagnos.summary() == s  # äldre fil

def test_other_files_are_refused():
    for x in ([], {}, {"dtcs": {}}, {"result": "No general data available"}, {"dtcs": {A: [{"x": 1}]}}, {"parameters": {A: 5}}):
        assert diagnos.read(x) is None

def test_upload():
    async def t(c, api, posts):
        store.save("diagnos.json", {})
        r = await c.post("/api/diagnos", json=PAR); assert r.status == 200 and (await r.json())["part"] == "parameters"
        assert (await (await c.get("/api/battery")).json())["own"]["capacity"] == 97
        assert (await c.post("/api/diagnos", json={"a": 1})).status == 400 and (await c.post("/api/diagnos", data="inte json")).status == 400
        store.save("diagnos.json", {})
    with_app(t)
