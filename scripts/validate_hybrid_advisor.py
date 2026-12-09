#!/usr/bin/env python3
"""Exercise the hybrid feature through local HTTP or signed Lambda Invoke."""

import argparse
import base64
import hashlib
import json
import math
import re
import time
import xml.etree.ElementTree as ET
import zlib

from validate_aws_worker import CORPUS, PIN, ORIGIN, http_request, lambda_request


def fixture_xml(name):
    code = (CORPUS / f"{name}.code.txt").read_text().strip()
    return zlib.decompress(base64.urlsafe_b64decode(code + "=" * (-len(code) % 4))).decode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    transport = parser.add_mutually_exclusive_group(required=True)
    transport.add_argument("--url")
    transport.add_argument("--function")
    parser.add_argument("--region", default="us-east-2")
    parser.add_argument("--qualifier")
    parser.add_argument("--wait-ready", action="store_true")
    parser.add_argument("--all-fixtures", action="store_true")
    args = parser.parse_args()
    if args.wait_ready and not args.url:
        parser.error("--wait-ready is for local HTTP")
    headers = {"Content-Type": "application/json", "Origin": ORIGIN}

    def request(method, path, payload=None):
        if args.url:
            return http_request(args.url, method, path, payload, headers)
        return lambda_request(args.function, args.region, method, path, payload, headers, args.qualifier)

    def timed(label, payload, expected=200):
        start = time.monotonic()
        status, _, raw, logs = request("POST", "/api/workbench", payload)
        result = json.loads(raw)
        record = {"trial": label, "status": status, "wall_seconds": round(time.monotonic() - start, 3),
                  "response_bytes": len(raw), "engine_ms": result.get("calc_ms"),
                  "processed": len(result.get("results", [])), "skipped": result.get("skipped_trials", 0)}
        for key, pattern in (
            ("init_ms", r"Init Duration: ([\d.]+) ms"), ("billed_ms", r"Billed Duration: ([\d.]+) ms"),
            ("peak_memory_mb", r"Max Memory Used: ([\d.]+) MB"),
        ):
            match = re.search(pattern, logs)
            if match:
                record[key] = float(match[1])
        print(json.dumps(record), flush=True)
        assert status == expected, result
        if expected == 200:
            assert result["pob_commit"] == PIN
            assert result["build_id"] == hashlib.sha256(payload["xml"].encode()).hexdigest()
        return result

    if args.wait_ready:
        deadline = time.monotonic() + 25
        while True:
            try:
                if request("GET", "/health")[0] == 200:
                    break
            except OSError:
                pass
            if time.monotonic() > deadline:
                raise RuntimeError("Local worker did not answer /health.")
            time.sleep(0.25)
    xml = fixture_xml("monk-configured")
    gear = [{"kind": "gear", "slot": name, "target": True}
            for name in ("Weapon 1", "Body Armour", "Boots", "Amulet", "Ring 1", "Ring 2")]
    small = {"operation": "advisor", "xml": xml, "candidates": [gear[0], gear[-1]],
             "pairs": [[1, 2]], "profiles": {"boss": {"conditionCritRecently": False}}}
    initial = timed("first calculation, two candidates and a pair", small)
    assert initial["pairs"][0]["usable"] and initial["results"][0]["usable"]
    assert initial["baselines"]["boss"]["context"]["config"]["conditionCritRecently"] is False
    shocked_kill = "conditionKilledShockedLast3Seconds"
    assert initial["baselines"]["boss"]["context"]["config"][shocked_kill] is False
    assert initial["baselines"]["mapping"]["context"]["config"][shocked_kill] is True
    assert set(initial["baselines"]) == {"mapping", "boss"}
    assert {step["id"] for step in initial["rotation"]} >= {"sustain"}
    assert all(step["stats"]["TotalEHP"] > 0 for step in initial["rotation"])
    baseline = initial["baselines"]["boss"]["stats"]
    first = initial["results"][0]["profiles"]["boss"]["stats"]
    pair = initial["pairs"][0]["profiles"]["boss"]["stats"]
    assert pair["FullDPS"] > first["FullDPS"] > baseline["FullDPS"]
    assert initial["rotation"][-1]["stats"]["CombinedDPS"] != baseline["CombinedDPS"]
    print(json.dumps({"first": initial["results"][0]["current"][0],
                      "baseline_dps": baseline["FullDPS"], "replacement_dps": first["FullDPS"],
                      "pair_dps": pair["FullDPS"], "baseline_ehp": baseline["TotalEHP"],
                      "pair_ehp": pair["TotalEHP"], "rotation": [step["id"] for step in initial["rotation"]]}), flush=True)

    broad = {**small, "candidates": [*gear, gear[0], {"kind": "gear", "slot": "Invalid", "target": True}],
             "pairs": [[1, 2], [1, 7]]}
    larger = timed("warm uncached, eight candidates and two pairs", broad)
    assert len({r["edits"][0]["slot"] for r in larger["results"] if r.get("usable")}) >= 3
    assert "already submitted" in larger["results"][6]["error"]
    assert "occupied slot" in larger["results"][7]["error"]
    assert "single swaps" in larger["pairs"][1]["error"]
    assert timed("cache hit, eight candidates and two pairs", broad) == larger
    partial = timed("bounded partial request", {**small, "limit": 1})
    assert partial["status"] == "partial" and partial["skipped_trials"] == 1
    assert partial["pairs"][0]["error"]
    timed("invalid profile override", {**small, "profiles": {"boss": {"customMods": False}}}, expected=400)
    export = timed("export compatible pair", {**small, "operation": "advisor_export"})
    assert export["xml"].startswith("<")
    status, _, raw, _ = request("POST", "/api/workbench", {"operation": "verify", "xml": export["xml"]})
    assert status == 200, raw[:1000]
    verified = json.loads(raw)["baseline"]
    assert verified["context"] == initial["pairs"][0]["profiles"]["boss"]["context"]
    for key in ("FullDPS", "TotalEHP", "PhysicalMaximumHitTaken"):
        assert math.isclose(verified["stats"][key], pair[key], rel_tol=1e-6, abs_tol=0.01), (key, verified["stats"][key], pair[key])
    if args.all_fixtures:
        support = {"kind": "support", "group": 15, "position": 2,
                   "id": "Metadata/Items/Gems/SkillGemCloseCombatSupportTwo"}
        alternate = {**support, "id": "Metadata/Items/Gems/SkillGemCloseCombatSupport"}
        gems = timed("Storm Wave socket replacements", {**small, "candidates": [support, alternate], "pairs": [[1, 2]]})
        choice = gems["results"][0]
        assert choice["current"] == ["Branching Fissures II"] and choice["names"] == ["Close Combat II"]
        assert choice["profiles"]["boss"]["skills"]["15"]["stats"]["CombinedDPS"] > choice["before"]["boss"]["skills"]["15"]["stats"]["CombinedDPS"]
        assert "same item slot or skill group" in gems["pairs"][0]["error"]
        # Change one occupied charm in the real Monk fixture to isolate a verified defensive state.
        charm_build = ET.fromstring(xml)
        items = charm_build.find("Items")
        slot = items.find("ItemSet/Slot[@name='Charm 1']")
        slot.set("active", "true")
        item = items.find(f"Item[@id='{slot.get('itemId')}']")
        item.text = ("\nRarity: NORMAL\nAmethyst Charm\nQuality: 0\nLevelReq: 40\n"
                     "Implicits: 1\nUsed when you take Chaos damage from a Hit\n")
        charm_trial = timed("Monk with Amethyst Charm active", {
            "operation": "advisor", "xml": ET.tostring(charm_build, encoding="unicode"), "limit": 1,
        })
        rotation = {step["id"]: step for step in charm_trial["rotation"]}
        sustain, vulnerable = rotation["sustain"], rotation["vulnerable"]
        assert "Charm 1" in vulnerable["inactive_slots"]
        assert sustain["stats"]["TotalEHP"] > vulnerable["stats"]["TotalEHP"]
        assert sustain["stats"]["ChaosMaximumHitTaken"] > vulnerable["stats"]["ChaosMaximumHitTaken"]
        incoming = lambda state: {k: v for k, v in state["context"]["config"].items() if k.startswith("enemy")}
        assert incoming(sustain) == incoming(vulnerable)
        for name in ("attack", "spell-fireball", "minion-zombie", "dot-contagion"):
            result = timed(name, {"operation": "advisor", "xml": fixture_xml(name), "limit": 3})
            assert result["rotation"][0]["stats"]["TotalEHP"] > 0


if __name__ == "__main__":
    main()
