#!/usr/bin/env python3
"""
Automated Regression & Integration Test Suite for PoB2 AutoConfig Intelligence.

Boots the live worker HTTP server backed by the persistent LuaJIT PoB2 daemon
and verifies all engine, API, semantic, and round-trip requirements.
"""

import base64
import json
import os
import socket
import subprocess
import sys
import threading
import unittest
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zlib

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORKER_DIR = os.path.join(REPO_ROOT, "worker")
sys.path.insert(0, WORKER_DIR)

POB2_DIR = os.environ.get(
    "POB2_DIR",
    os.path.abspath(os.path.join(REPO_ROOT, "..", "PathOfBuilding-PoE2")),
)
os.environ["POB2_DIR"] = POB2_DIR

import server as worker_server  # noqa: E402


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def http_json(base_url: str, method: str, path: str, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(f"{base_url}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            return err.code, json.loads(raw)
        except Exception:
            return err.code, {"error": raw}


def locate_fixture(rel_candidates):
    for p in rel_candidates:
        if os.path.isfile(p):
            return p
    return None


FIXTURES_DIR = os.environ.get(
    "AUTOCONFIG_FIXTURES_DIR",
    os.path.abspath(os.path.join(REPO_ROOT, "..", "..", "fixtures")),
)
# In-repo fallback: tests/fixtures/autoconfig/monk-configured.xml, decoded from disco-pob-calc's corpus build
# monk-configured. The original ppr8rsQTaioJ.xml was never committed; see tests/fixtures/README.md.
REPO_FIXTURES_DIR = os.path.join(REPO_ROOT, "tests", "fixtures", "autoconfig")
DISCO_CORPUS_DIR = os.environ.get(
    "DISCO_CORPUS_DIR",
    os.path.abspath(os.path.join(REPO_ROOT, "..", "disco-pob-calc", "fixtures", "corpus")),
)


class TestPoB2AutoConfig(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Fixtures and a PoB2 source tree live outside the repo; skip (not error) without them.
        ppr_xml_path = locate_fixture([os.path.join(FIXTURES_DIR, "ppr8rsQTaioJ.xml"),
                                       os.path.join(REPO_FIXTURES_DIR, "monk-configured.xml")])
        if not ppr_xml_path:
            raise unittest.SkipTest(f"Primary fixture not found in {FIXTURES_DIR} or {REPO_FIXTURES_DIR}")
        if not os.path.isdir(os.path.join(POB2_DIR, "src")):
            raise unittest.SkipTest(f"PoB2 source tree not found at {POB2_DIR}")
        with open(ppr_xml_path, "r", encoding="utf-8") as f:
            cls.ppr_xml = f.read()

        cls.port = find_free_port()
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        cls.httpd = worker_server.ThreadingHTTPServer(("127.0.0.1", cls.port), worker_server.WorkerHandler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        worker_server.DAEMON.shutdown()

    def test_01_health_exposes_pinned_commit_sha(self):
        status, data = http_json(self.base_url, "GET", "/health")
        self.assertEqual(status, 200)
        self.assertEqual(data["status"], "ok")
        self.assertTrue(data["pob2_src_present"])
        with open(os.path.join(REPO_ROOT, "wasm", "pob2-data-manifest.json"), "r", encoding="utf-8") as mf:
            manifest = json.load(mf)
        self.assertTrue(data["pob2_commit"].startswith(manifest["pob2Commit"]))
        self.assertEqual(data["pob2_commit_short"], manifest["pob2Commit"])
        self.assertIn("/autoconfig/inspect", data["autoconfig_endpoints"])

    def test_02_invalid_base64_zlib_and_xml_rejected(self):
        bad_payloads = [
            {"code": "not!valid@base64###"},
            {"code": "eNp" + "A" * 20},  # valid base64, invalid zlib
            {"xml": "<NotPoB><Foo/></NotPoB>"},
            {"xml": "<PathOfBuilding2><Broken"},
            {},
        ]
        for payload in bad_payloads:
            status, data = http_json(self.base_url, "POST", "/autoconfig/inspect", payload)
            self.assertEqual(status, 400, f"Expected 400 for {payload}, got {status}: {data}")
            self.assertIn("error", data)

    def test_03_zero_false_missing_placeholder_semantics(self):
        # Construct a variant of ppr8rsQTaioJ with explicit false, explicit 0 (count vs countAllowZero),
        # missing check, and placeholder fallback.
        root = ET.fromstring(self.ppr_xml)
        cfg = root.find("Config")
        cs = cfg.find("ConfigSet")
        for el in list(cs):
            if el.attrib.get("name") in ("conditionEnemyShocked", "conditionCritRecently", "multiplierRage", "enemyFireResist", "enemyLevel"):
                cs.remove(el)
        ET.SubElement(cs, "Input", {"name": "conditionEnemyShocked", "boolean": "false"})
        ET.SubElement(cs, "Input", {"name": "multiplierRage", "number": "0"})
        ET.SubElement(cs, "Input", {"name": "enemyFireResist", "number": "0"})
        ET.SubElement(cs, "Placeholder", {"name": "enemyLevel", "number": "82"})
        # conditionCritRecently intentionally omitted (missing)

        xml_mod = ET.tostring(root, encoding="unicode")
        status, data = http_json(self.base_url, "POST", "/autoconfig/inspect", {"xml": xml_mod})
        self.assertEqual(status, 200, data)

        by_var = {e["var"]: e for e in data["catalogue"]["entries"]}
        self.assertEqual(by_var["conditionEnemyShocked"]["imported_state"], "explicit_false")
        self.assertEqual(by_var["multiplierRage"]["imported_state"], "explicit_zero")
        self.assertFalse(by_var["multiplierRage"]["applies_zero"])  # type="count"
        self.assertEqual(by_var["enemyFireResist"]["imported_state"], "explicit_zero")
        self.assertTrue(by_var["enemyFireResist"]["applies_zero"])  # type="countAllowZero"
        self.assertEqual(by_var["enemyLevel"]["imported_state"], "placeholder_fallback")
        self.assertEqual(by_var["enemyLevel"]["effective_value"], 82)
        if "conditionCritRecently" in by_var:
            self.assertEqual(by_var["conditionCritRecently"]["imported_state"], "missing")

    def test_04_dependency_only_non_activation_and_disabled_gem_exclusion(self):
        # Disable Profane Ritual and Ailith's Chimes while keeping Power Charge dependencies/consumers active
        root = ET.fromstring(self.ppr_xml)
        for gem in root.findall(".//Gem"):
            ns = (gem.attrib.get("nameSpec") or "").lower()
            if "profane ritual" in ns or "ailith" in ns:
                gem.attrib["enabled"] = "false"
        xml_no_gen = ET.tostring(root, encoding="unicode")
        status, data = http_json(self.base_url, "POST", "/autoconfig/plan", {"xml": xml_no_gen})
        self.assertEqual(status, 200, data)
        for prof in data["profiles"]:
            decs = prof["decisions"]
            if "usePowerCharges" in decs:
                self.assertEqual(
                    decs["usePowerCharges"]["status"],
                    "disable",
                    f"Dependency-only usePowerCharges must be disabled in profile {prof['id']}",
                )

    def test_05_ppr8rsQTaioJ_quest_preservation_on_kill_stripping_and_fulldps_audit(self):
        status, plan = http_json(self.base_url, "POST", "/autoconfig/plan", {"xml": self.ppr_xml})
        self.assertEqual(status, 200, plan)
        self.assertGreaterEqual(plan["quest_count"], 6)

        # includeInFullDPS inflation audit
        audit = plan["full_dps_audit"]
        self.assertTrue(audit["inflated"])
        self.assertGreaterEqual(audit["included_count"], 10)
        self.assertTrue(audit["warning"])

        by_id = {p["id"]: p for p in plan["profiles"]}
        self.assertEqual(set(by_id.keys()), {"baseline", "mapping", "sustained_boss", "burst", "defensive"})

        # Quest inputs preserved verbatim in every profile
        root = ET.fromstring(self.ppr_xml)
        imported_quests = {
            el.attrib["name"]: el.attrib.get("string") or el.attrib.get("boolean")
            for el in root.findall(".//ConfigSet[@id='1']/Input")
            if el.attrib.get("name", "").startswith("quest")
        }
        self.assertGreaterEqual(len(imported_quests), 6)
        for pid, prof in by_id.items():
            for qk, qv in imported_quests.items():
                self.assertIn(qk, prof["decisions"], f"Missing quest {qk} in profile {pid}")
                self.assertEqual(prof["decisions"][qk]["status"], "already-native")
                self.assertEqual(" ".join(str(prof["decisions"][qk]["value"]).split()), " ".join(str(qv).split()))

        # Add-free boss strips on-kill buffs; Mapping enables them
        self.assertEqual(by_id["mapping"]["decisions"]["conditionKilledShockedLast3Seconds"]["status"], "enable")
        self.assertEqual(by_id["sustained_boss"]["decisions"]["conditionKilledShockedLast3Seconds"]["status"], "disable")
        self.assertEqual(by_id["burst"]["decisions"]["conditionKilledShockedLast3Seconds"]["status"], "disable")
        self.assertEqual(by_id["defensive"]["decisions"]["conditionKilledShockedLast3Seconds"]["status"], "disable")

        # Hardcoded imported conditionShockEffect=27 stripped in favor of native PoB2 calibration
        self.assertEqual(by_id["sustained_boss"]["decisions"]["conditionShockEffect"]["status"], "disable")

        # User locks override sustained_boss Rage cleanly
        st_lock, locked_plan = http_json(
            self.base_url,
            "POST",
            "/autoconfig/plan",
            {"xml": self.ppr_xml, "locks": {"sustained_boss": {"multiplierRage": 25}}},
        )
        self.assertEqual(st_lock, 200)
        boss_locked = next(p for p in locked_plan["profiles"] if p["id"] == "sustained_boss")
        self.assertEqual(boss_locked["decisions"]["multiplierRage"]["value"], 25)
        self.assertTrue(boss_locked["decisions"]["multiplierRage"]["locked"])

    def test_06_ppr8rsQTaioJ_apply_compare_and_full_roundtrip_export(self):
        # 1. Apply sustained_boss
        st_app, applied = http_json(
            self.base_url,
            "POST",
            "/autoconfig/apply",
            {"xml": self.ppr_xml, "profile": "sustained_boss", "apply_all_profiles": True},
        )
        self.assertEqual(st_app, 200, applied)
        self.assertTrue(applied["imported_preserved"])
        self.assertEqual(len(applied["config_sets"]), 5)
        self.assertGreater(len(applied["groups"]), 5)
        self.assertGreater(applied["defences_live"]["TotalEHP"], 0)

        # 2. Compare all 5 profiles + per-setting deltas
        st_cmp, cmp_data = http_json(
            self.base_url,
            "POST",
            "/autoconfig/compare",
            {"xml": self.ppr_xml, "profile": "sustained_boss"},
        )
        self.assertEqual(st_cmp, 200, cmp_data)
        self.assertEqual(len(cmp_data["profiles"]), 5)
        self.assertGreater(len(cmp_data["per_setting_deltas"]), 0)

        # 3. Export native XML + Base64url share code (preserving '=' padding)
        st_exp, exp = http_json(
            self.base_url,
            "POST",
            "/autoconfig/export",
            {"xml": self.ppr_xml, "active_profile": "sustained_boss"},
        )
        self.assertEqual(st_exp, 200, exp)
        share_code = exp["share_code"]
        self.assertEqual(len(share_code) % 4, 0, "Base64url share code must preserve '=' padding intact")
        decoded_xml = worker_server.decode_pob2_code(share_code)
        self.assertEqual(decoded_xml.strip(), exp["xml"].strip())

        # Verify ConfigSet id="1" untouched + 5 AutoConfig ConfigSets present
        exp_root = ET.fromstring(decoded_xml)
        sets = exp_root.findall(".//Config/ConfigSet")
        self.assertEqual(len(sets), 6)
        cs1 = exp_root.find(".//Config/ConfigSet[@id='1']")
        self.assertIsNotNone(cs1)
        cs1_inputs = {el.attrib["name"]: el.attrib.get("number") or el.attrib.get("boolean") or el.attrib.get("string") for el in cs1.findall("Input")}
        self.assertEqual(cs1_inputs.get("conditionShockEffect"), "27")
        self.assertEqual(cs1_inputs.get("overridePowerCharges"), "5")
        self.assertEqual(cs1_inputs.get("multiplierRage"), "20")

        titles = [s.attrib.get("title") for s in sets]
        for expected in (
            "AutoConfig — Baseline",
            "AutoConfig — Mapping",
            "AutoConfig — Sustained Boss",
            "AutoConfig — Burst",
            "AutoConfig — Defensive",
        ):
            self.assertIn(expected, titles)

        # 4. Round-trip exported share_code back through /api/calc (using decoded XML) & /autoconfig/inspect
        st_rt, rt_ins = http_json(self.base_url, "POST", "/autoconfig/inspect", {"code": share_code})
        self.assertEqual(st_rt, 200, rt_ins)
        self.assertGreater(rt_ins["imported_summary"]["combined_dps"], 100000)

        st_calc, calc_res = http_json(self.base_url, "POST", "/api/calc", {"xml": decoded_xml})
        self.assertEqual(st_calc, 200, calc_res)
        self.assertGreater(calc_res["defences_live"]["TotalEHP"], 0)

    def test_07_additional_fixtures_plan_and_export(self):
        for fname in ("tt5guu08.xml", "E1rA4bMZQG.xml"):
            fpath = os.path.join(FIXTURES_DIR, fname)
            if not os.path.isfile(fpath):
                continue
            with open(fpath, "r", encoding="utf-8") as xf:
                xml = xf.read()
            st, plan = http_json(self.base_url, "POST", "/autoconfig/plan", {"xml": xml})
            self.assertEqual(st, 200, f"Plan failed for {fname}: {plan}")
            self.assertEqual(len(plan["profiles"]), 5)
            st_e, exp = http_json(self.base_url, "POST", "/autoconfig/export", {"xml": xml, "active_profile": "mapping"})
            self.assertEqual(st_e, 200, f"Export failed for {fname}: {exp}")
            self.assertEqual(len(exp["share_code"]) % 4, 0)

    # --- Batch 2 scenario path (D14): overrides reach plan/apply and /api/calc; unknown keys are rejected. ---

    def fireball_xml(self):
        with open(os.path.join(REPO_ROOT, "tests", "fixtures", "corpus", "spell-fireball.code.txt"), encoding="utf-8") as f:
            return worker_server.decode_pob2_code(f.read().strip())

    def apply_summary(self, xml, locks):
        status, data = http_json(self.base_url, "POST", "/autoconfig/apply", {
            "xml": xml, "profile": "sustained_boss", "locks": locks, "apply_all_profiles": False})
        self.assertEqual(status, 200, data)
        return data["summary"]

    def test_08_enemy_fire_resist_changes_fire_dps(self):
        xml = self.fireball_xml()
        low = self.apply_summary(xml, {"*": {"enemyFireResist": 0}})
        high = self.apply_summary(xml, {"*": {"enemyFireResist": 75}})
        self.assertGreater(low["combined_dps"], high["combined_dps"] * 1.2, (low, high))

        rows = {}
        for res in (0, 75):
            status, data = http_json(self.base_url, "POST", "/api/calc",
                                     {"xml": xml, "overrides": {"enemyFireResist": res}})
            self.assertEqual(status, 200, data)
            self.assertEqual(data["overrides_applied"], {"enemyFireResist": res})
            rows[res] = [g["total_dps"] for g in data["groups"]]
        pairs = list(zip(rows[0], rows[75]))
        self.assertTrue(any(a > b for a, b in pairs), pairs)
        self.assertFalse(any(a < b for a, b in pairs), pairs)

    def test_09_enemy_is_boss_and_level_are_planned_and_applied(self):
        xml = self.fireball_xml()
        locks = {"sustained_boss": {"enemyIsBoss": "None", "enemyLevel": 1}}
        status, plan = http_json(self.base_url, "POST", "/autoconfig/plan", {"xml": xml, "locks": locks})
        self.assertEqual(status, 200, plan)
        decisions = next(p for p in plan["profiles"] if p["id"] == "sustained_boss")["decisions"]
        for var, value in (("enemyIsBoss", "None"), ("enemyLevel", 1)):
            self.assertEqual(decisions[var]["value"], value, decisions.get(var))
            self.assertEqual(decisions[var]["status"], "set-value")
            self.assertTrue(decisions[var]["locked"])

        base = self.apply_summary(xml, {})
        not_boss = self.apply_summary(xml, {"sustained_boss": {"enemyIsBoss": "None"}})
        level_1 = self.apply_summary(xml, {"sustained_boss": {"enemyLevel": 1}})
        self.assertGreater(not_boss["combined_dps"], base["combined_dps"], (base, not_boss))
        self.assertNotEqual(level_1["defences"]["TotalEHP"], base["defences"]["TotalEHP"], (base, level_1))

    def test_10_unknown_or_mistyped_config_key_returns_400(self):
        xml = self.fireball_xml()
        cases = (
            ("/api/calc", {"overrides": {"notAConfigKey": 1}}, "Unknown configuration key: notAConfigKey"),
            ("/api/calc", {"overrides": {"enemyIsBoss": "Arbiter"}}, "Invalid value for enemyIsBoss"),
            ("/autoconfig/plan", {"locks": {"*": {"notAConfigKey": True}}}, "Unknown configuration key"),
            ("/autoconfig/apply", {"overrides": {"sustained_boss": {"enemyLevel": "high"}}}, "Invalid value for enemyLevel"),
            ("/autoconfig/plan", {"locks": {"enemyLevel": {"x": 1}}}, "Unknown profile"),
        )
        for path, body, message in cases:
            status, data = http_json(self.base_url, "POST", path, {"xml": xml, **body})
            self.assertEqual(status, 400, (path, body, data))
            self.assertIn("INVALID_CONFIG: " + message, data["error"])
        # List values arrive from the UI as strings; they normalise to the option's own value.
        status, data = http_json(self.base_url, "POST", "/api/calc", {
            "xml": xml, "include_groups": False, "overrides": {"deliriousPercentage": "0"}})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["overrides_applied"], {"deliriousPercentage": 0})


if __name__ == "__main__":
    unittest.main(verbosity=2)
