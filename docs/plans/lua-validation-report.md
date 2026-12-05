# Native Lua engine (worker/): validation report

Date: 2026-12-05. Branch `claude/compassionate-hawking-zhq928`. Nothing was committed or pushed. The worker code was not changed.
Source of truth for the target: grill-state 2026-12-05. WASM is the default engine. Lua is an opt-in deeper tier at about 45 s per run, and it goes deeper on EHP, skill DPS and validation recalc. Lua hosts the boss and map scenario tiers. Single pin: 5b1fd93.

**Interview status:** I asked twice. Both times you said to write findings to a document only. So every choice is listed under "Decisions needed in planning". None is marked as confirmed.

---

## 0. TL;DR

| # | Finding | Kind |
|---|---|---|
| 1 | Native Lua on 5b1fd93 matches WASM on 5b1fd93 on **206/206 comparable values**: per-skill rows, FullDPS, EHP and max hits across 23 builds. The one listed "mismatch" is `inf` vs `inf`, an artefact of the comparator. | Fact |
| 2 | The engine is split across two PoB trees. Workbench review, scan, compare, apply, verify and evidence run on **7d6f530**. Parity, /api/calc, /autoconfig and WASM run on **5b1fd93**. Single-pin is **not** true today. | Fact |
| 3 | Moving to a single pin works mechanically: smoke passes and every endpoint boots. But `test_workbench.py` fails on its first hard-coded number, as expected. The new baselines are in §4. | Fact |
| 4 | The saved-XML oracle agrees with 7d6f530, not with 5b1fd93. On the monk/ninja fixtures, 5b1fd93 gives about +9% TotalDPS, −8.9% EHP and −8.3% max hit. Cause: the PoB version changed, not an engine bug. | Fact + interpretation |
| 5 | Scenario hosting is about half ready. Boss tiers are covered by PoB's `enemyIsBoss` (None, Boss, Pinnacle, Uber). **There is no "Arbiter" tier and no map-tier (T10/T16) model** in PoB2. Only `/api/calc analysis=true` accepts arbitrary enemy stats. Workbench rejects them, and autoconfig ignores them without saying so. | Fact |
| 6 | Speed at 0.1 CPU / 512 MB: the first cold call takes about 49 s (`/api/calc`) or about 48 s (workbench review) and peaks at 262 MiB. That is **above Render's 45 s calc timeout** on a cold instance. Warm calls take 0.2–7 s. | Fact; risk |
| 7 | `/api/calc analysis=true` (native_analysis.lua plus the legacy autoconfig.lua and groups_lib.lua) has no UI caller. It duplicates autoconfig_engine.lua, yet it is the only path that already takes arbitrary scenario overrides. | Fact |

---

## 1. Capability inventory

| Capability | Entry point | Lua module | PoB tree | UI caller | WASM equivalent |
|---|---|---|---|---|---|
| Plain calc (groups, defences, flasks-off, what-if) | `POST /api/calc` | headless_calc.lua `evaluateBuild` | 5b1fd93 | only in explicit http engine mode | `calc` (live-engine) |
| Analysis calc with overrides | `POST /api/calc` `analysis:true` | native_analysis.lua → autoconfig.lua (legacy), groups_lib.lua | 5b1fd93 | **none** | none |
| Workbench review (mapping/boss profiles, decisions) | `POST /api/workbench op=review` | workbench.lua | **7d6f530** | yes | none |
| Workbench scan / support_options / compare (1–12 candidates) | `op=scan/support_options/compare` | workbench.lua | **7d6f530** | yes | `support_ranker`, `test_item`, `suggest_upgrade` (overlap) |
| Workbench apply / verify | `op=apply/verify` (verify is a one-shot subprocess, uncached) | workbench.lua | **7d6f530** | yes | none |
| Workbench evidence | `op=evidence` | autoconfig_engine.lua on workbench tree | **7d6f530** | yes | none |
| Workbench parity | `op=parity` | headless_calc.lua | 5b1fd93 | "Compare engines" | `parity` |
| Autoconfig inspect/plan/apply/compare/export (5 profiles) | `/autoconfig/*` | autoconfig_engine.lua | 5b1fd93 | yes | none |
| Health / timeouts | `GET /health` | server.py | n/a | yes, and it sets the client timeout | n/a |

Runtime facts:
- One ThreadingHTTPServer drives two persistent LuaJIT daemons (`DAEMON` on 5b1fd93 and `WORKBENCH_DAEMON` on 7d6f530) under one `RUNTIME_LOCK`. Each daemon kills the other before it boots, so every switch between trees is a cold boot: about 2.5 s locally and about 48 s at 0.1 CPU.
- The LRU cache holds 64 entries.
- The boot warmup warms `DAEMON` only.

---

## 2. Test results (current pins: 5b1fd93 / 7d6f530)

| Suite | Result | Time | Notes |
|---|---|---|---|
| worker/test_server_unit.py | **33 OK** | <1 s | |
| worker/test_autoconfig.py | **skipped (0 run)** | <1 s | Primary fixture `ppr8rsQTaioJ.xml` is not in this repo or disco-pob-calc. This is a real gap: the autoconfig engine has no running regression test. |
| worker/smoke_test.py | **pass** | 16.8 s | |
| worker/test_workbench.py (disco-pob-calc corpus) | **pass** | 1 m 53 s | |
| test_lua_restore + test_group_index (in container, fault injection on) | **6 OK** | 25 s | |
| tests/e2e/wasm-worker.test.cjs (Playwright) | **6/6 pass** | 53 s | |

Deviation from the brief: `git fetch` inside the container failed TLS verification behind the sandbox proxy. I cloned PoB2 on the host and COPY'd it into the image instead, at the same commits. The Dockerfile logic is otherwise unchanged. No test was skipped or weakened by me.

Coverage gaps (fact, from inventory):
- None of these has a test:
  - WASM `stat_weights`, `passive_top_nodes`, `test_item` and `suggest_upgrade`
  - workbench `parity` (unit level)
  - Lua-level `include_flasks_off`
- `test_workbench.py` uses bare `assert`s, so a single drift hides every assertion after it. You can see this in §4.

---

## 3. Parity and mismatch table

Harness: 23 builds (20 corpus fixtures plus warmup, sample and sample-upgraded). Tolerance is 0.1 abs / 0.01% rel. Sources compared:
- n5: native `op=parity`, 5b1fd93
- n7: native workbench review baseline, 7d6f530
- w: WASM `runWasmParity`, 5b1fd93
- saved: the `PlayerStat` values stored in the XML

Metrics: FullDPS, TotalDPS, CombinedDPS, AverageDamage, TotalEHP, the 5 MaximumHitTaken stats and the 4 resists, plus per-group TotalDPS/CombinedDPS.

| Pair | Match | Mismatch | Not comparable | Attribution |
|---|---|---|---|---|
| **n5 vs WASM** | **206** | 1 (ci-es Chaos max hit: `inf` vs `inf`) | 92 (WASM emits no resists or AverageDamage for some rows) | **Engines are identical at the same pin.** The one mismatch is a comparator bug, because inf == inf. |
| n7 vs saved | 52 | 39 | 208 (most corpus XMLs carry no PlayerStats) | All 39 come from sample, sample-upgraded and warmup. Those files contain **hand-written** PlayerStats: round numbers, `targetVersion="0_1"`, FullDPS 412,680 against about 7,300 computed. **Fixture data, not the engine.** Monk/ninja match exactly on 7d6f530. |
| n5 vs saved | 26 | 65 | 208 | Same three bogus fixtures, **plus monk-configured, monk-unconfigured and ninja-default.** See the next table. |
| n5 vs n7 | 142 | 157 | n/a | The pin delta (7d6f530 → 5b1fd93) plus the review baseline being a different profile from parity. |

Pin delta on real fixtures (n5 on 5b1fd93 vs saved, where saved = 7d6f530):

| Build | FullDPS | TotalDPS | TotalEHP | Phys/Fire/Cold/Light max hit | Chaos max hit |
|---|---|---|---|---|---|
| monk-configured | 1,593,648 → 1,624,004 (+1.90%) | +9.11% | −8.92% | −8.32 / −8.33% | −11.46% |
| monk-unconfigured | 391,441 → 411,176 (+5.04%) | +8.86% | −8.92% | −8.33% | −11.46% |
| ninja-default | (0) | +9.15% | −8.92% | −8.33% | −11.46% |

Interpretation:
- The shifts are uniform. All four elemental max hits move by exactly −8.33% across builds, and EHP by −8.92%. That pattern means a game-data change between the two PoB commits (likely the life/ES pool or enemy-damage data), not a calc bug.
- I did not bisect the PoB commit range, so the exact upstream change is **unattributed**.

Scope note: FullDPS is 0 on most corpus fixtures because they have no groups flagged `includeInFullDPS`. Parity on those builds is effectively TotalDPS/EHP parity.

---

## 4. Pin migration (7d6f530 → 5b1fd93, both trees)

Method: image `pob2w:pin5b1`, with `WORKBENCH_POB2_DIR` at 5b1fd93. The same tests were run against it. **I made no branch or commit, because you said not to.**

| Check | Result |
|---|---|
| /health | ok, both pins 5b1fd93 |
| smoke_test.py | **pass** (20.0 s). Review now reports **6 groups** for SAMPLE_XML, up from 5. |
| test_workbench.py | **FAIL at line 38**, the first numeric assert (`FullDPS == 1593648.1072191`). Everything after it was not evaluated. |

Re-baseline values seen on 5b1fd93 (monk-configured review):

| Assertion (test_workbench.py) | Old (7d6f530) | New (5b1fd93) |
|---|---|---|
| L38 baseline FullDPS | 1593648.1072191 | **1624004.0357656** |
| L39 baseline TotalDPS | 420111.45 | **458380.46469946** |
| L40 baseline TotalEHP | 20451.92 | **18627.321250446** |
| L57 Profane Ground on_minus_off FullDPS | 178558.60 | not reached |
| L59 manual boss FullDPS | 1772206.70 | not reached. Note: on 5b1fd93 the boss-profile FullDPS equals the baseline (1624004.04), because the fixture already has Pinnacle set. |
| L63–71 group names / support count | unchanged expectation | not reached. The group count changed from 5 to 6 in smoke. |

Interpretation:
- The migration is feasible. The evidence is clear for the three baseline numbers: they equal native parity and WASM on 5b1fd93 exactly.
- L57, L59 and the group-name assertions still need one more run, with the earlier asserts updated or converted to soft checks, before a re-baseline commit can be justified.
- Moving the workbench to 5b1fd93 also removes the second daemon's tree, and with it the cold-boot penalty on every tree switch. That is the largest latency win available (§7).

---

## 5. Verdicts (proposed, not confirmed by you)

| Component | Verdict | Why | Pairing / gap |
|---|---|---|---|
| headless_calc `evaluateBuild` (`/api/calc`) | **KEEP** | It is the validation-recalc tier, and parity with WASM is exact. | Pairs with WASM `calc`. Gap: the UI uses it only in http mode, so there is no "deeper check" button on the WASM-default path. |
| workbench `parity` op | **KEEP** | It is the only proof of WASM↔Lua agreement and backs "Compare engines". | Gaps: no unit test, and the comparator treats inf as a mismatch. |
| workbench review/scan/compare/apply/verify/evidence | **FIX** (move to 5b1fd93) | Wrong pin per target, and the tree switch costs a cold boot. | Overlaps WASM `support_ranker`, `test_item` and `suggest_upgrade`. Decide which side owns gear/support ranking. |
| autoconfig_engine.lua (`/autoconfig/*`) | **KEEP + FIX** | The 5 profiles serve "goes deeper". | Gaps: `locks` apply only to keys known to `planProfile`, so `enemyLevel` and enemy resists are **ignored without an error**. Its only regression test is skipped for lack of a fixture. |
| native_analysis.lua + autoconfig.lua + groups_lib.lua (`analysis:true`) | **MERGE then RETIRE** | Dead in the UI and duplicates autoconfig_engine. | Its one unique feature, validated arbitrary `varControls` overrides, is what the scenario tier needs, so move that into autoconfig_engine first. Bug: `deliriousPercentage` (a list option) is rejected with "Invalid value type", so its type check breaks list-valued options. |
| Dual-daemon runtime (`DAEMON` + `WORKBENCH_DAEMON`) | **RETIRE** after the pin move | One tree means one daemon. | Warmup currently warms only `DAEMON`. |
| WASM `stat_weights`, `passive_top_nodes`, `test_item`, `suggest_upgrade` | out of Lua scope; flag only | No tests. | Possible "1–2 more" Lua deep features if WASM turns out too slow (not measured). |

---

## 6. Scenario readiness (feasibility only)

Probes ran on monk-configured, which has Pinnacle saved.

| Probe | Path | Result |
|---|---|---|
| enemyIsBoss None / Boss / Pinnacle / Uber | `/api/calc analysis` | Works. FullDPS 1.673M / 1.667M / 1.624M / **0.488M**. EHP 18,967 / 18,945 / 18,627 / 17,550. |
| enemyIsBoss Uber | workbench `manual.boss` | Works. FullDPS 478,634 (on 7d6f530). |
| enemyIsBoss Uber | `/autoconfig/plan` lock `*` | Works in all 5 profiles. |
| enemyLevel 75 / 80 | `/api/calc analysis` | Accepted. EHP 22,664 / 20,981, DPS moves slightly. |
| enemyLevel 80 | workbench | **HTTP 400** "Unsupported configuration override": the allowlist holds enemyIsBoss plus 7 booleans. |
| enemyLevel 80, enemyFireResist 50 | `/autoconfig/plan` lock | **Ignored without an error.** No profile shows the value. |
| enemyFireResist 50 | analysis | Accepted. No DPS change, which fits because this build deals no fire damage. Not proof that the override works; a fire build is needed to confirm. |
| enemyPhysicalDamage 20000 | analysis | Works. EHP 18,627 → 9,579. |
| deliriousPercentage "100Percent" | analysis | **HTTP 500**, type-check bug (see §5). |

Gaps:
1. **Arbiter** does not exist in PoB2 5b1fd93. `enemyIsBoss` offers only None, Standard Boss, Guardian/Pinnacle and Uber (ConfigOptions.lua:1982). It would have to be a custom bundle (for example Uber plus enemyLevel plus resist/damage overrides) defined by us.
2. **Map tiers T10 vs T16** have no model in PoB2: no map-mod section. They are feasible only as our own bundles of enemyLevel (ConfigOptions.lua:1978), enemy resists (2165–2177), enemy damage and penetration (2269–2293) and deliriousPercentage (2140). The bundle values have to come from game data we maintain.
3. Only one path (the analysis mode slated for retirement) accepts these keys today. Workbench rejects them, and autoconfig ignores them without saying so.
4. Feasibility verdict: **feasible on the Lua side** with one override path plus our own tier tables. No PoB changes are needed.

---

## 7. Performance

| Measure | Local, unconstrained (4 CPU / 16 GB) | Docker `--cpus 0.1 --memory 512m` | Render (hosted) |
|---|---|---|---|
| Container to /health | 0.87 s | 1.2 s (the daemon boots lazily or in the background) | cold wake 11.7 s; warm health 0.59 s |
| Daemon boot / warmup | 2.65 s / 4.1 s | included below | n/a |
| First `/api/calc` (sample) | about 1 s | **49.5 s** | not measured warm |
| Repeat `/api/calc` (cache hit) | under 0.1 s | 0.19 s | n/a |
| `/autoconfig/plan` (warm daemon) | 3–7 s | 7.0 s | n/a |
| Workbench review (forces a 7d6f530 cold boot) | 2–12 s | **48.5 s** | n/a |
| Workbench tree-switch cold boot | 2.2–2.9 s | about 40 s or more (inferred) | n/a |
| `/api/calc analysis` | about 1–4 s | n/a | n/a |
| WASM boot / parity / calc (browser) | 3.3 s / 0.65–2.2 s / 0.7–8 s | n/a | n/a |
| RSS | 223 MiB | 262 MiB peak of 512 | n/a |

Interpretation:
- At a 0.1-CPU allotment, the first calc on a cold instance (49.5 s) and the first workbench call (48.5 s) both exceed Render's configured 45 s calc timeout. The 45 s target for a deeper run is met only once the instance is warm.
- The workbench penalty is caused entirely by the second PoB tree. The single-pin move removes it.
- The 0.1 CPU limit is my assumption for Render's plan; I did not read the plan size from Render.

---

## 8. Decisions needed in planning

1. **Correctness oracle.** WASM↔Lua parity on 5b1fd93 (recommended, consistent with single-pin) or the saved PoB XML (which forces you to follow the user's desktop PoB version)? Optionally show a "PoB version differs" banner when saved and computed diverge.
2. **Approve the pin move for the workbench** (7d6f530 → 5b1fd93). This includes re-baselining test_workbench.py with the values in §4, after one more run to capture L57/L59 and the group names. Also consider converting its bare asserts so that one drift does not hide the rest.
3. **Scenario override path.** Move validated arbitrary-`varControls` overrides into autoconfig_engine (and widen the workbench allowlist?), then retire `analysis:true`. Alternatively, keep analysis mode as the scenario API.
4. **Define Arbiter and T10/T16** as our own config bundles: who owns the numbers, and what the source is.
5. **Fix ignored autoconfig locks.** Error on an unknown or unsupported lock key, or apply it generically.
6. **Cold-start budget on Render.** Accept a first-call cost of 45 s or more, raise the plan or timeout, or keep the instance warm. Re-measure after the single pin.
7. **Owner of gear/support ranking.** WASM (`support_ranker`, `test_item`, `suggest_upgrade`) or Lua workbench `compare`? Pick one; the other becomes validation only.
8. **"1–2 more" Lua deep features.** Candidates: autoconfig plan (already Lua-only) and validation of gear/support compare. Pick these after decision 7.
9. **Test debt.**
   - Restore a fixture for test_autoconfig.py.
   - Add tests for workbench parity and the 4 untested WASM ops.
   - Make the parity comparator treat inf == inf as a match.
10. **Bugs found:**
    - `deliriousPercentage` and other list options are rejected by the native_analysis type check.
    - The sample, sample-upgraded and warmup fixtures carry fake PlayerStats; regenerate them or strip the stats.

---

## Appendix: evidence files (scratchpad, not in repo)

All under `/tmp/claude-0/s/538970498193/scratchpad/`:
- Results: `compare.log`, `native_base.json`, `wasm.json`, `scenario.log`, `pin_tw.log`, `pin_smoke.log`, `pin_monk.json`, `constrained.log`
- Harness scripts: `h/native.py`, `h/wasm.cjs`, `h/compare.py`, `h/scenario.py`
