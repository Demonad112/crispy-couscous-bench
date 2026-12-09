#!/usr/bin/env python3
"""Run the native Workbench integration checks with Disco's public fixture corpus.

Every check is soft: a failure is recorded with its actual value and the run continues, so one drift cannot hide the
checks after it. The run fails at the end with the full list. Baselines are PoB2 5b1fd93 (ADR-0001)."""

import argparse
import base64
import json
import math
from pathlib import Path
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zlib


def fixture(corpus, name):
    code = (corpus / f"{name}.code.txt").read_bytes().strip()
    return zlib.decompress(base64.urlsafe_b64decode(code + b"=" * (-len(code) % 4))).decode()


DEFAULT_CORPUS = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "corpus"


class Soft:
    """Collects failed checks instead of stopping at the first one."""

    def __init__(self):
        self.failures = []
        self.passed = 0

    def __call__(self, ok, label, actual=None):
        if ok:
            self.passed += 1
        else:
            self.failures.append(f"{label} (actual: {actual!r})")
        return ok

    def close(self, *values, rel=None, abs=0.0, label=""):
        actual, expected = values
        ok = isinstance(actual, (int, float)) and math.isclose(actual, expected, rel_tol=rel or 1e-9, abs_tol=abs)
        return self(ok, f"{label} ≈ {expected}", actual)

    def run(self, label, fn):
        """Run a block; an exception (missing key, HTTP error) is recorded and later blocks still run."""
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001 - every failure is reported at the end
            self.failures.append(f"{label}: {type(exc).__name__}: {exc}")
            return None


def check(corpus, endpoint):
    soft = Soft()
    monk = fixture(corpus, "monk-configured")

    def calculate(operation, xml=monk, **fields):
        payload = json.dumps({"xml": xml, "operation": operation, **fields}).encode()
        request = urllib.request.Request(
            endpoint.rstrip("/") + "/api/workbench", data=payload,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=105) as result:
                return json.load(result)
        except urllib.error.HTTPError as error:
            raise AssertionError(f"{operation} returned HTTP {error.code}: {error.read().decode()}") from error

    # Baselines: PoB2 5b1fd93, monk-configured (ADR-0001). B_* values were re-captured from a real run and match
    # lua-validation-report.md §4 (FullDPS/TotalDPS/TotalEHP equal native parity and WASM at this pin).
    B_FULL_DPS = 1624004.0357656
    B_TOTAL_DPS = 458380.46469946
    B_TOTAL_EHP = 18627.321250446
    # Storm Wave, the main skill: live group 15 on 7d6f530, 14 on 5b1fd93, where the disabled level-1 Hollow Resonance
    # copy no longer gets its own live group.
    MAIN_GROUP = 14
    B_GROUND_ON_MINUS_OFF = 178821.15072677  # 7d6f530: 178558.60
    B_MANUAL_GROUND_FULL_DPS = 1802825.1864924  # 7d6f530: 1772206.70

    review = soft.run("review", lambda: calculate("review"))
    if review is None:
        raise AssertionError("review failed; nothing else can run:\n" + "\n".join(soft.failures))
    base = review["baseline"]["stats"]
    soft(review["engine"] == "native-luajit", "review engine is native-luajit", review.get("engine"))
    soft.close(base.get("FullDPS"), B_FULL_DPS, rel=1e-8, label="baseline FullDPS")
    soft.close(base.get("TotalDPS"), B_TOTAL_DPS, abs=0.01, label="baseline TotalDPS")
    soft.close(base.get("TotalEHP"), B_TOTAL_EHP, abs=0.01, label="baseline TotalEHP")

    def verify_block():
        reimport = calculate("verify")
        soft(reimport["pob_commit"] == review["pob_commit"], "verify pob_commit equals review", reimport["pob_commit"])
        soft(reimport["baseline"]["context"] == review["baseline"]["context"], "verify context equals review",
             reimport["baseline"]["context"])
        soft(reimport["baseline"]["stats"]["FullDPS"] == base["FullDPS"], "verify FullDPS equals review",
             reimport["baseline"]["stats"]["FullDPS"])
    soft.run("verify", verify_block)

    def parity_block():
        parity = calculate("parity")
        with urllib.request.urlopen(endpoint.rstrip("/") + "/health", timeout=15) as result:
            health = json.load(result)
        soft(parity["pob_commit"] == health["pob2_commit"], "parity pob_commit equals /health", parity["pob_commit"])
        # Single pin: review, parity and /health all report one revision.
        soft(review["pob_commit"] == health["pob2_commit"], "review pob_commit equals /health (one pin)",
             review["pob_commit"])
        soft(not any(k.startswith("workbench_") and k != "workbench_operations" for k in health),
             "/health reports no second workbench pin", sorted(health))
        soft(bool(parity["baseline"]["context"]["groups"]), "parity baseline has groups", parity["baseline"]["context"])
        soft(parity["baseline"]["stats"]["TotalEHP"] > 0, "parity TotalEHP > 0", parity["baseline"]["stats"]["TotalEHP"])
        # The workbench parity op is the Lua side of WASM parity; at one pin it equals the review baseline numbers.
        for key, expected in (("FullDPS", B_FULL_DPS), ("TotalDPS", B_TOTAL_DPS), ("TotalEHP", B_TOTAL_EHP)):
            soft.close(parity["baseline"]["stats"].get(key), expected, rel=1e-4, abs=0.1, label=f"parity {key}")
    soft.run("parity", parity_block)

    def evidence_block():
        evidence = calculate("evidence")["profiles"]["sustained_boss"]
        soft(bool(evidence["conditionEnemyOnProfaneGround"]["evidence"]), "evidence for Profane Ground",
             evidence.get("conditionEnemyOnProfaneGround"))
    soft.run("evidence", evidence_block)

    def boss_block():
        boss = review["profiles"]["boss"]
        boss_decisions = {row["key"]: row for row in boss["decisions"]}
        soft(bool(boss_decisions["enemyIsBoss"]["imported_default"]), "enemyIsBoss imported_default",
             boss_decisions["enemyIsBoss"])
        ground = boss_decisions["conditionEnemyOnProfaneGround"]
        soft(ground["borderline"] and ground["value"] is False, "Profane Ground borderline and off", ground)
        shocked_kill = "conditionKilledShockedLast3Seconds"
        decision = boss_decisions[shocked_kill]
        soft(decision["imported"] is True and decision["value"] is False,
             "shocked kill is removed in the add-free boss profile", decision)
        soft(review["baseline"]["context"]["config"][shocked_kill] is True,
             "shocked kill stays on in the imported baseline")
        soft(review["profiles"]["mapping"]["context"]["config"][shocked_kill] is True,
             "shocked kill stays on in mapping")
        soft(boss["context"]["config"][shocked_kill] is False and boss["stats"]["FullDPS"] < base["FullDPS"],
             "boss Full DPS is recalculated with shocked kill off", boss["stats"]["FullDPS"])
        manual = calculate("review", manual={"boss": {
            "conditionEnemyOnProfaneGround": True, shocked_kill: True,
        }})["profiles"]["boss"]
        manual_decisions = {row["key"]: row for row in manual["decisions"]}
        soft(manual_decisions[shocked_kill]["manual"] and manual["context"]["config"][shocked_kill] is True,
             "manual shocked-kill override supports fights with adds", manual_decisions[shocked_kill])
        soft.close(manual_decisions["conditionEnemyOnProfaneGround"]["on_minus_off"]["FullDPS"],
                   B_GROUND_ON_MINUS_OFF, abs=0.01,
                   label="Profane Ground on_minus_off FullDPS")
        soft.close(manual["stats"]["FullDPS"], B_MANUAL_GROUND_FULL_DPS, abs=0.02,
                   label="manual Profane Ground boss FullDPS")
    soft.run("boss decisions", boss_block)

    def scan_block():
        scan = calculate("scan")["groups"]
        names = [row["skill"] for row in scan]
        soft({"Cast on Critical", "Profane Ritual", "Charged Shockwave"} <= set(names), "scan group names", names)
        soft(names.count("Hollow Resonance") == 1, "one live Hollow Resonance group (disabled copy has none)", names)
        soft(next((row["group"] for row in scan if row["skill"] == "Storm Wave"), None) == MAIN_GROUP,
             "Storm Wave is the main live group", names)
        soft(review["baseline"]["main_group"] == MAIN_GROUP, "review main_group", review["baseline"]["main_group"])
        scope = calculate("review", scope={"15": False})["baseline"]
        soft(scope["stats"]["FullDPS"] < base["FullDPS"], "scoping out group 15 lowers FullDPS", scope["stats"]["FullDPS"])
        soft(scope["main_group"] == review["baseline"]["main_group"], "scope keeps main group", scope["main_group"])
    soft.run("scan", scan_block)

    profiles = {name: value["overlay"] for name, value in review["profiles"].items()}
    state = {}

    def support_block():
        supports = calculate("support_options", group=MAIN_GROUP, position=2)["candidates"]
        soft(len(supports) >= 12, "at least 12 support candidates", len(supports))
        edits = [{"kind": "support", "group": MAIN_GROUP, "position": 2, "id": candidate["id"]}
                 for candidate in supports[:12]]
        state["edits"] = edits
        support_trials = calculate("compare", profiles=profiles, candidates=edits)["results"]
        soft(all("profiles" in row for row in support_trials), "every support trial has profiles", support_trials[:1])
        saved = calculate("apply", edit=edits[0])["xml"]
        recalculated = calculate("review", saved, manual=profiles)
        soft.close(recalculated["profiles"]["boss"]["stats"]["FullDPS"],
                   support_trials[0]["profiles"]["boss"]["stats"]["FullDPS"], rel=1e-8,
                   label="applied support recalculates to its ranked FullDPS")
    soft.run("support compare/apply", support_block)

    def gear_block():
        build = ET.fromstring(monk)
        slot = "Helmet"
        original_id = build.find(f'./Items/ItemSet/Slot[@name="{slot}"]').get("itemId")
        raw = build.find(f'./Items/Item[@id="{original_id}"]').text.strip()
        item = {"kind": "gear", "slot": slot, "raw": raw}
        invalid = {**item, "raw": "Not an item"}
        gear_trials = calculate("compare", profiles=profiles, candidates=[item, invalid, item])["results"]
        soft(abs(gear_trials[0]["profiles"]["boss"]["delta"]["FullDPS"]) < 0.01, "same helmet is a zero delta",
             gear_trials[0]["profiles"]["boss"]["delta"]["FullDPS"])
        soft(bool(gear_trials[1]["error"]), "invalid item reports an error", gear_trials[1])
        soft(gear_trials[2]["profiles"] == gear_trials[0]["profiles"], "repeat trial is deterministic", None)
        upgraded = calculate("compare", profiles=profiles,
                             candidates=[{"kind": "gear", "slot": "Weapon 1", "target": True}])["results"][0]
        soft(upgraded["profiles"]["boss"]["delta"]["FullDPS"] > 0, "target weapon raises FullDPS",
             upgraded["profiles"]["boss"]["delta"]["FullDPS"])
        saved = ET.fromstring(calculate("apply", edit=item)["xml"])
        soft(saved.find(f'./Items/ItemSet/Slot[@name="{slot}"]').get("itemId") != original_id,
             "applied helmet gets a new item id", None)
    soft.run("gear compare/apply", gear_block)

    def explicit_block():
        explicit = monk.replace("</ConfigSet>",
                                '<Input name="conditionKilledRecently" boolean="false"/>'
                                '<Input name="multiplierRage" number="0"/></ConfigSet>', 1)
        config = ET.fromstring(calculate("apply", explicit, edit=state["edits"][0])["xml"]).find("./Config/ConfigSet")
        soft(config.find('Input[@name="conditionKilledRecently"]').get("boolean") == "false",
             "apply keeps explicit false", None)
        soft(config.find('Input[@name="multiplierRage"]').get("number") == "0", "apply keeps explicit zero", None)
    soft.run("explicit config preserved", explicit_block)

    for name in ("attack", "spell-fireball", "minion-zombie", "dot-contagion"):
        def corpus_block(name=name):
            baseline = calculate("review", fixture(corpus, name))["baseline"]
            soft(bool(baseline["stats"] and baseline["export_stats"]), f"{name} review has stats", None)
        soft.run(f"corpus {name}", corpus_block)

    def fireball_block():
        fireball = ET.fromstring(fixture(corpus, "spell-fireball"))
        config = fireball.find("./Config")
        if config is None:
            config = ET.SubElement(fireball, "Config")
        active = config.find(f'ConfigSet[@id="{config.get("activeConfigSet", "1")}"]')
        if active is None:
            active = config
        ET.SubElement(active, "Input", name="conditionCritRecently", boolean="true")
        ET.SubElement(active, "Input", name="conditionKilledRecently", boolean="true")
        fb = calculate("review", ET.tostring(fireball, encoding="unicode"))
        boss = {row["key"]: row for row in fb["profiles"]["boss"]["decisions"]}
        soft(boss["conditionCritRecently"]["imported"] is True, "crit recently imported", boss["conditionCritRecently"])
        soft(bool(boss["conditionCritRecently"]["borderline"]), "crit recently borderline", boss["conditionCritRecently"])
        soft(boss["conditionCritRecently"]["value"] is False, "crit recently off for boss", boss["conditionCritRecently"])
        soft(boss["conditionKilledRecently"]["value"] is False, "killed recently off for boss",
             boss["conditionKilledRecently"])
    soft.run("fireball decisions", fireball_block)

    print(f"{soft.passed} checks passed, {len(soft.failures)} failed")
    if soft.failures:
        raise AssertionError("Workbench checks failed:\n  - " + "\n  - ".join(soft.failures))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("corpus", type=Path, nargs="?", default=DEFAULT_CORPUS,
                        help="Fixture corpus (default: tests/fixtures/corpus, copied from disco-pob-calc)")
    parser.add_argument("--endpoint", default="http://127.0.0.1:8080")
    args = parser.parse_args()
    check(args.corpus, args.endpoint)
    print("Native Workbench integration checks passed.")
