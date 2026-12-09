#!/usr/bin/env python3
"""Verify the public calculation API without AWS credentials."""
import argparse
import json
import time
import urllib.error
import urllib.request
from xml.etree import ElementTree

from validate_hybrid_advisor import fixture_xml

ORIGIN = "https://demonad112.github.io"
PIN = "5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1"


def request(base, path, payload=None, headers=None, method=None):
    body = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(base + path, body, headers={
        "Origin": ORIGIN, "Content-Type": "application/json", **(headers or {}),
    }, method=method)
    try:
        response = urllib.request.urlopen(req, timeout=35)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, response.read()


def calculate(base, path, payload, label, *, expect_queued=False):
    start = time.monotonic()
    status, _, body = request(base, path, payload)
    accepted = round(time.monotonic() - start, 2)
    queued = status == 202
    job = None
    if expect_queued:
        assert queued, f"{label} must return HTTP 202, got {status}"
    if queued:
        job = json.loads(body)["job_id"]
        until = time.monotonic() + 120
        while status in (202, 429) and time.monotonic() < until:
            time.sleep(2.2)
            try:
                status, _, body = request(base, f"/jobs/{job}")
            except OSError as error:
                elapsed = round(time.monotonic() - start, 2)
                raise RuntimeError(
                    f"{label}: job ID {job}, elapsed {elapsed}s, last HTTP {status}: {error}"
                ) from error
    elapsed = round(time.monotonic() - start, 2)
    print(json.dumps({"trial": label, "status": status, "seconds": elapsed,
                      "accepted_seconds": accepted, "queued": queued, "job_id": job}), flush=True)
    assert status == 200, body[:500]
    return json.loads(body)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("url")
    parser.add_argument("--quick", action="store_true")
    parser.add_argument("--quick-to-deep", action="store_true",
                        help="also verify queued fresh reimport and native What-If baselines")
    args = parser.parse_args()
    base = args.url.rstrip("/")
    status, headers, _ = request(base, "/api/calc", headers={
        "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type",
    }, method="OPTIONS")
    assert status in (200, 204) and headers["Access-Control-Allow-Origin"] == ORIGIN
    status, _, body = request(base, "/health")
    assert status == 200, body[:500]
    health = json.loads(body)
    assert health["pob2_commit"] == PIN and "advisor_export" in health["workbench_operations"]
    print(json.dumps({"revision": PIN, "daemon_alive_before_test": health["daemon_alive"]}), flush=True)
    assert request(base, "/api/workbench", {"xml": "<PathOfBuilding2/>", "operation": "unknown"})[0] == 400
    assert request(base, "/api/calc", {"xml": "x" * (513 * 1024)})[0] == 413
    assert request(base, "/jobs/" + "a" * 32)[0] == 404

    xml = fixture_xml("monk-configured")
    if args.quick_to_deep:
        parity = calculate(base, "/api/workbench", {"xml": xml, "operation": "parity"}, "Saved-context parity")
        verify = calculate(base, "/api/workbench", {"xml": xml, "operation": "verify"}, "Fresh verification",
                           expect_queued=True)
        assert verify["pob_commit"] == parity["pob_commit"] == PIN
        for field in ("context", "stats"):
            assert verify["baseline"][field] == parity["baseline"][field], field
        modifiers = [f"+{index * 10} to maximum Life" for index in range(1, 20)] + ["+20% to Chaos Resistance"]
        what_if = calculate(base, "/api/calc", {"xml": xml, "include_groups": True, "include_flasks_off": True,
                                                "what_if_mods": modifiers},
                            "Maximum native What-If batch and flasks off", expect_queued=True)
        assert what_if["what_if_baseline"]["dps"] > 0
        assert what_if["what_if_baseline"]["ehp"] > 0
        assert what_if["flasks_off_defences"]["TotalEHP"] > 0
        assert len(what_if["what_if_results"]) == len(modifiers) + 1 and what_if["what_if_results"][-1]["combined"]
    for level in (83, 84):
        calc = calculate(base, "/api/calc", {"xml": xml, "include_groups": True,
                         "overrides": {"enemyIsBoss": "Pinnacle", "enemyLevel": level}}, f"Pinnacle level {level}")
        assert calc["pob2_commit"] == PIN and calc["defences_live"]["TotalEHP"] > 0
        assert calc["overrides_applied"] == {"enemyIsBoss": "Pinnacle", "enemyLevel": level}
        assert any(group["combined_dps"] > 0 for group in calc["groups"])
    gear = [{"kind": "gear", "slot": slot, "target": True} for slot in
            ("Weapon 1", "Ring 2", "Body Armour", "Boots", "Amulet", "Ring 1", "Belt", "Helmet")]
    candidates = gear[:2] if args.quick else gear
    pairs = [[1, 2]] if args.quick else [[1, 2], [1, 3], [1, 4]]
    advisor = {"operation": "advisor", "xml": xml, "candidates": candidates,
               "pairs": pairs, "limit": len(candidates)}
    result = calculate(base, "/api/workbench", advisor, "Deep Analysis")
    pair = result["pairs"][0]
    assert pair["usable"] and result["pob_commit"] == PIN
    assert pair["profiles"]["boss"]["stats"]["FullDPS"] > 0
    export = calculate(base, "/api/workbench", {"xml": xml, "operation": "advisor_export",
                       "candidates": gear[:2], "profile": "boss"}, "Export pair XML")
    assert ElementTree.fromstring(export["xml"]).tag == "PathOfBuilding2"
    if not args.quick:
        calculate(base, "/api/workbench", {"xml": xml, "operation": "review"}, "Workbench review")
        calculate(base, "/autoconfig/plan", {"xml": xml}, "AutoConfig plan")


if __name__ == "__main__":
    main()
