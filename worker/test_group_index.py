#!/usr/bin/env python3
"""Daemon socket-group numbering: every group row the LuaJIT daemon reports (calc and autoconfig_apply) carries
`xml_index`, the decoder's <Skill> number, which can differ from its live socketGroupList index once PoB drops or
folds groups after load.

The sample build gets a ghost group prepended: a sourced group whose item does not exist, holding the same skill as
the next group. PoB drops it, so every later group's live index is one less than its XML number, and a name-only
match would land on the ghost.

Needs LuaJIT and the PoB2 tree, i.e. the worker image:
    docker run --rm -v "$PWD":/repo:ro -w /repo/worker pob2-live-worker python3 -m unittest -v test_group_index
Skips cleanly anywhere else.
"""

import os
import shutil
import sys
import unittest
import xml.etree.ElementTree as ET

WORKER_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, WORKER_DIR)

POB2_DIR = os.environ.get("POB2_DIR", "/opt/PathOfBuilding-PoE2")
READY = shutil.which("luajit") and os.path.isdir(os.path.join(POB2_DIR, "src"))

GHOST = (
    '<Skill enabled="true" includeInFullDPS="false" source="Item:9999:Ghost Ring" slot="Ring 1" mainActiveSkill="1">'
    '<Gem nameSpec="Storm Wave" level="20" quality="0" enabled="true" skillId="StormWavePlayer" '
    'gemId="Metadata/Items/Gems/SkillGemStormWave"/></Skill>\n      '
)


def decoder_groups(xml_text):
    """XML-order active-gem names per group, the way js/pob2-decoder.js numbers them (active <SkillSet> only)."""
    skills = ET.fromstring(xml_text).find("Skills")
    sets = skills.findall("SkillSet")
    active = [s for s in sets if s.get("id") == skills.get("activeSkillSet")] or sets[:1] or [skills]
    groups = {}
    for i, sk in enumerate(active[0].findall("Skill"), start=1):
        groups[i] = [
            g.get("nameSpec") or g.get("skillId") or ""
            for g in sk.findall("Gem")
            if "Support" not in (g.get("gemId", "") + g.get("skillId", "")) and g.get("isSupport") != "true"
        ]
    return groups


@unittest.skipUnless(READY, "needs the worker image (LuaJIT, PoB2 tree)")
class GroupIndexTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import server  # noqa: E402 (reads the PoB2 dirs at import)
        from smoke_test import sample_xml

        cls.server = server
        sample = sample_xml("SAMPLE_XML")
        cls.builds = {"sample": sample, "shifted": sample.replace("<Skill ", GHOST + "<Skill ", 1)}

    @classmethod
    def tearDownClass(cls):
        cls.server.DAEMON.shutdown()

    def check_rows(self, name, xml_text, rows):
        decoder = decoder_groups(xml_text)
        gem_names = {n for names in decoder.values() for n in names}
        xml_by_live = {}
        self.assertTrue(rows, f"{name}: no group rows")
        for row in rows:
            live, idx, skill = row["group"], row.get("xml_index"), row["skill"]
            if idx is None:
                # Only a group PoB adds after load (the default weapon attack) may lack an XML number.
                self.assertNotIn(skill, gem_names, f"{name}: live group {live} ({skill}) has no xml_index")
                continue
            self.assertIn(idx, decoder, f"{name}: live group {live} -> xml_index {idx} is not a decoder group")
            # A skill granted by a gem (Charged Staff -> Charged Shockwave) has no gem of its own name.
            if skill in gem_names:
                self.assertIn(skill, decoder[idx], f"{name}: live group {live} ({skill}) -> xml_index {idx}")
            self.assertEqual(xml_by_live.setdefault(live, idx), idx, f"{name}: live group {live} has two xml_index")
        values = list(xml_by_live.values())
        self.assertEqual(len(set(values)), len(values), f"{name}: two live groups share an xml_index: {values}")
        return xml_by_live

    def test_calc_groups_carry_xml_index(self):
        for name, xml_text in self.builds.items():
            res = self.server.DAEMON.request("calc", xml_text, {"include_groups": True}, cacheable=False)
            mapping = self.check_rows(name, xml_text, res["groups"])
            if name == "shifted":
                self.assertNotIn(1, mapping.values(), "the dropped ghost group must not be referenced")
                self.assertTrue(any(live != idx for live, idx in mapping.items()), mapping)

    def test_autoconfig_apply_groups_carry_xml_index(self):
        for name, xml_text in self.builds.items():
            res = self.server.DAEMON.request("autoconfig_apply", xml_text, {"profile": "mapping"}, cacheable=False)
            mapping = self.check_rows(name, xml_text, res["groups"])
            if name == "shifted":
                self.assertNotIn(1, mapping.values(), "the dropped ghost group must not be referenced")
                self.assertTrue(any(live != idx for live, idx in mapping.items()), mapping)


if __name__ == "__main__":
    unittest.main(verbosity=2)
