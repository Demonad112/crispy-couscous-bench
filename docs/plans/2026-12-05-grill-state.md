# Grill state: PoB2 Workbench direction (complete 2026-12-05)

_Snapshot of the grilling session on [feature-first-plan.md](feature-first-plan.md). The grilling found a different product than the plan describes. Where the two disagree, this document wins. The Lua engine was validated in a separate chat ([lua-validation-report.md](lua-validation-report.md)); the grill resumed with that evidence._

---

## 1. Settled decisions

| # | Topic | Decision | Effect on the original plan |
|---|---|---|---|
| D1 | Who it's for | **Invested new players** (the main focus) who would otherwise need hours of reading to get through PoE2. The owner builds it for themselves first; public release follows once it's where they want it. Theorycrafters and creators are served second, by depth, not by the default UI. | Plan was written for power users and optimisation. Re-aim it. |
| D2 | Product shape | **A learning companion that grows with the player.** Plain words, visuals and selectable buttons by default, so no prior knowledge is needed. It surfaces things a player wouldn't know unless they ran that calculation (e.g. "this change is a large increase", "variants of this do X"). As the player learns, they can go deeper, and eventually graduate to PoB itself. | New core principle. The plan's "easiest fix first" and ranked feed still fit, but as teaching tools. |
| D3 | Timing | PoE2 official free release is **Dec 11, 2026** (per owner). A wave of new players arrives then. | Shapes the scope of the first release (not yet decided, see Q-open). |
| D4 | Input | **The player has a PoB2 code in hand.** Other import paths (account import, templates, etc.) are planned by the owner but out of scope here. | Plan §3.1 decode step unchanged. |
| D5 | UI / layout | **Keep the current first screen, layout and categories as they are.** No UI redesign in this work. | Drops the plan's goal selector, single-panel redesign and unified feed as near-term work (they can return later). |
| D6 | Focus of this work | **The engines:** configure WASM and native Lua properly and make them work together. | The plan's engine/architecture parts (§4) stay relevant; product sections (§3) are mostly deferred. |
| D7 | Engine roles | **WASM is the default.** Its features show first. **Lua is an opt-in, more capable tier** the user chooses for deeper or better results. | Matches plan Phase 1 / Phase 2 in spirit. |
| D8 | Latency | **~45 s for a Lua run is acceptable.** Capability matters more than speed. | Weakens the plan's "native must be fast" pressure. Hosting choice can favour capability and free limits over cold-start time. |
| D9 | Lua ↔ WASM relationship | **Hybrid.** (a) **Go deeper:** Lua extends only a few WASM features: **EHP**, **skill DPS**, and **recalculation for validation**, plus maybe 1–2 more. Not every tool. (b) **Advanced Lua-only tools**, including **scenario selection**: boss tiers (e.g. Standard, Pinnacle, Arbiter) and map tiers (e.g. T10 vs T16, with those monsters), among others. Lua is used *after* WASM, as the next step. | Replaces the plan's fixed "Deep = profiles + swap ranking + config" with "go deeper on EHP/DPS/validation + scenario tools". |
| D10 | Scenario presets | **Deferred to a dedicated brainstorm chat** that understands the Lua engine (after it's validated). Don't design presets here. | Plan's "5 AutoConfig profiles" is now provisional. |
| D11 | Pin | Carried over from the plan: **`5b1fd93` everywhere.** Not re-grilled. Fact: `worker/Dockerfile` still sets `WORKBENCH_POB2_COMMIT=7d6f530`, so the migration isn't done. | Unchanged. |
| D12 | Correctness oracle and pin | **WASM↔Lua parity on `5b1fd93` is the source of truth.** The workbench moves from `7d6f530` to `5b1fd93`, and `test_workbench.py` is re-baselined with the report's §4 values (after one more run to capture L57/L59 and the group names). Bare asserts become soft checks so that one drift doesn't hide the rest. When the stats saved in the XML differ from the computed ones, show a plain-words **"your PoB version differs"** banner. The single daemon replaces the dual daemon, which removes the ~48 s cold boot on every tree switch. | Completes D11. Retires `WORKBENCH_DAEMON`. |
| D13 | Ranking owner | **WASM owns gear and support ranking** (`support_ranker`, `test_item`, `suggest_upgrade`). **Lua checks it:** "Go deeper" re-runs the top picks in workbench `compare`, under the chosen scenario, to confirm or reorder them. This is one of the "1–2 more" go-deeper features. The other is the **autoconfig plan** (Lua-only already). | Settles the overlap flagged in report §5. |
| D14 | Scenario override path | **Merge into `autoconfig_engine.lua`.** Move the validated arbitrary-`varControls` overrides from `native_analysis.lua` into it. An unknown or unsupported lock key raises an error instead of being silently ignored. Fix the type check so list options (`deliriousPercentage`) are accepted. Then retire `analysis:true`, `native_analysis.lua`, the legacy `autoconfig.lua` and `groups_lib.lua`. | One config engine for scenarios. |
| D15 | Go-deeper UX | **A per-card button plus Δ.** Only the paired cards (EHP, skill DPS, ranking, validation) get a "Go deeper (~45 s)" button. While it runs, the card shows progress. Afterwards it shows **Quick → In-depth** with a plain-words delta (e.g. "Confirmed within 0.1%", "Against a Pinnacle boss: −31% DPS") and a small engine/revision label. There is no global deep-run button and no separate Lua tab. | Fits D5 (layout unchanged) and D9 (pairing). |
| D16 | Hosting | **Decided in a separate research chat** (prompt in §6). Render free stays the interim host. Criteria: free tier, runs the existing Docker image, cold first call ≤45 s, ≥512 MB RAM, CORS to GitHub Pages, no self-managed VM. | Replaces the open hosting branch with a hand-off. The result needs an ADR. |
| D17 | Growth mechanism | **A global level toggle: Beginner / Intermediate / Advanced.** | New UI control (a header toggle). It's the one exception to D5. |
| D18 | What the toggle changes | **Detail depth, not rewritten copy.** Each card is written once, in layers: plain answer → "Why?" → the math with PoB terms. The level sets which layers are open by default: Beginner shows the plain answer, Intermediate adds "Why?", Advanced shows everything plus PoB stat names and the Go-deeper buttons up front. Layers can still be expanded by hand. The default level is Beginner, saved in localStorage. | One copy per card. |
| D19 | What teaches | **Insights, recommendations, and visuals.** Each result leads with a ranked plain-words insight and a recommendation ("biggest win: X, +40%; Y barely matters"), shown visually (bars, before/after, Δ charts) rather than as a wall of text. Assumed default: Advanced adds a one-line "Where this lives in PoB" bridge as the path to graduating to PoB. | Applies D2. |
| D20 | Dec 11 | **No date pressure.** Dec 11 is context. Build in batch order (by dependency) and release publicly when it's where the owner wants it (D1). | Removes the launch-scope cut. |
| D21 | Scenario presets | **PoB-native first:** None / Boss / Pinnacle / Uber via `enemyIsBoss`, plus enemy level. Arbiter and T10/T16 map tiers are **not built now**, because PoB2 has no model for them. The presets brainstorm (D10) may propose them later as our own sourced bundles. Pushback recorded: this drops part of D9's wish list. | Narrows D9(b). |

## 2. Facts gathered (from the code, 2026-12-05)

**WASM worker (`js/pob2-wasm-worker.js`) message types:** `calc`, `parity`, `stat_weights`, `passive_top_nodes`, `support_ranker`, `test_item`, `suggest_upgrade`.

**Native worker (`worker/server.py`) routes:**
- `POST /api/calc`: options `analysis`, `include_flasks_off`, `include_groups`
- `POST /api/workbench`: operations `review`, `scan`, `support_options`, `apply`, `compare`
- `POST /autoconfig/{inspect,plan,apply,compare,export}`
- `GET /health`

**Observation:** today the two engines are mostly *separate feature sets*, not one feature at two depths. D9 requires deliberate pairing (WASM EHP ↔ Lua EHP, etc.).

## 3. Lua validation: done

Report: [lua-validation-report.md](lua-validation-report.md). Key facts used here:
- Native Lua matches WASM on `5b1fd93`: 206/206 comparable values across 23 builds.
- The workbench runs on `7d6f530`. Each tree switch costs a cold boot.
- Scenario tiers: Boss, Pinnacle and Uber exist in PoB (`enemyIsBoss`). **Arbiter and T10/T16 map tiers don't exist in PoB**, so they must be our own config bundles.
- Render free at about 0.1 CPU: a cold first call takes about 49 s, which is over the 45 s timeout. Warm calls take 0.2–7 s.
- Test debt:
  - the autoconfig regression test is skipped for lack of a fixture;
  - four WASM ops have no tests;
  - the comparator treats inf vs inf as a mismatch;
  - the sample, warmup and upgraded fixtures carry fake PlayerStats.

**Default handling of test debt (not re-asked):**
- Restore the autoconfig fixture.
- Add tests for workbench parity and the four untested WASM ops.
- Make the comparator treat inf == inf as a match.
- Regenerate the three fixtures' PlayerStats, or strip them.

## Confidence (final, owner confirmed the defaults on 2026-12-05)

| Branch | Weight | Score |
|---|---|---|
| B1 Lua findings → decisions | 20 | 100% |
| B2 Go-deeper UX contract | 15 | 95% |
| B3 Hosting (delegated, D16) | 15 | 85% |
| B4 Progression and learning layer | 25 | 95% |
| B5 Scope | 15 | 100% |
| B6 Presets hand-off | 10 | 100% |
| **Total** | | **96%** |

**D22. Defaults, confirmed by the owner:**
1. Test debt is handled as listed in §3.
2. The scenario selector is a small dropdown (None / Boss / Pinnacle / Uber + enemy level) inside each card's Go-deeper area. It shows at Intermediate and above. The default comes from the build's saved config.
3. The level toggle sits in the existing header bar. That's the only layout addition (D17).
4. The PoB bridge line appears at Advanced only (D19).
5. ADR-0001 records the single pin (`5b1fd93`) and parity as the oracle. ADR-0002 records hosting once the research chat decides.
6. Batch order: pin + tests → scenario path merge → go-deeper EHP/DPS → level toggle + layered cards → insights/visuals → ranking check + autoconfig go-deeper → hosting move → presets.

## 4. Open branches

All branches are decided or handed off. The outline is in [outline.md](outline.md). Next come two separate chats: hosting research (§6) and presets brainstorm (§7).

---

## 5. Prompt for the Lua validation chat (copy and paste)

```text
Repo: Demonad112/POB2-workbench. Read docs/plans/2026-12-05-grill-state.md first (it overrides docs/plans/feature-first-plan.md where they disagree), then README.md, docs/wasm-engine-architecture.md and docs/autoconfig-intelligence.md.

GOAL
Validate the native Lua engine (worker/) end to end and confirm that what it DOES is aligned with what I WANT. Do not add features or redesign UI. Produce evidence, then interview me, then write a report I will bring back to the planning chat.

WHAT I WANT FROM LUA (target behaviour, from the grill)
- WASM in the browser is the default; Lua is an opt-in deeper tier used AFTER WASM. ~45 s per Lua run is acceptable; capability over speed.
- Lua "goes deeper" on only a few WASM features: EHP, skill DPS, and recalculation to validate numbers (plus maybe 1-2 others, to be decided).
- Lua also hosts advanced tools such as scenario selection (boss tiers: Standard / Pinnacle / Arbiter; map tiers: T10 vs T16 monsters). Presets are designed later; only check whether the current engine could support them.
- Single PoB2 pin 5b1fd93 everywhere is the decided target.

DO, IN ORDER
1. Inventory. List every native capability (/api/calc options, /api/workbench ops review/scan/support_options/apply/compare, /autoconfig/* ops, /health) and every WASM message type (calc, parity, stat_weights, passive_top_nodes, support_ranker, test_item, suggest_upgrade). For each: what it computes, inputs/outputs, which UI control in js/ triggers it, which PoB2 commit it runs on, and its tests.
2. Run it. Build and run worker/ locally (Docker; run long commands in the background). Run the existing tests (worker/test_*.py, tests/e2e). Report pass/fail with output; do not skip or weaken tests.
3. Correctness. Using worker/warmup_build.xml, the sample build in js/sample-build.js and any fixtures available, compare for the same build: saved XML stats vs native Lua vs WASM (the existing parity path, tolerance 0.1 abs / 0.01% rel). Cover Full DPS, per-skill TotalDPS/CombinedDPS, EHP, max hit per element, resists. Flag every mismatch and attribute it (pin difference, config/profile difference, Full DPS scope, bug).
4. Pin check. Workbench still uses WORKBENCH_POB2_COMMIT=7d6f530 in worker/Dockerfile. Determine what breaks if it moves to 5b1fd93 (which test assertions move); do the move on a branch only if tests can be re-baselined with clear evidence, otherwise report.
5. Fit to target. For each capability, verdict: KEEP (serves go-deeper EHP/DPS/validation or scenarios), FIX (right idea, wrong/unclear behaviour), MERGE (duplicates WASM or another op), RETIRE (no place in the target). Note which WASM feature each Lua capability would pair with as its "go deeper" step, and gaps where a pairing is needed but missing.
6. Scenario readiness. Can the current config/profile machinery (autoconfig_engine.lua, Workbench profiles) express boss-tier and map-tier scenarios? What's missing (e.g. enemy level, boss damage/resists, map mods)?
7. Performance. Time cold start, warm /api/calc, a workbench compare and an autoconfig plan locally, and on the hosted Render worker if reachable. Note memory use.
8. Interview me with multiple-choice popups (AskUserQuestion), one question at a time, to confirm each KEEP/FIX/MERGE/RETIRE verdict and any behaviour where intent is unclear. Push back if something I pick conflicts with the target above.

DELIVERABLE
Write docs/plans/lua-validation-report.md with: capability inventory table; test results; parity/mismatch table with causes; pin-migration result; verdict table (with my confirmed answers); scenario-readiness gaps; timings; and a short "decisions needed in planning" list. Commit it on your branch and push. Separate facts, interpretation and recommendations.
```

---

## 6. Prompt for the hosting research chat (copy and paste)

```text
Repo: Demonad112/POB2-workbench. Read docs/plans/2026-12-05-grill-state.md, docs/plans/outline.md and docs/plans/lua-validation-report.md (§7 timings) first.

GOAL
Pick where the native LuaJIT worker (worker/Dockerfile) runs. Do research and measurements only; don't change app code. The result is an ADR.

HARD CRITERIA
- Free tier, no card charges.
- Runs the existing Docker image.
- Cold first /api/calc ≤45 s (Render free measured 49.5 s at about 0.1 CPU).
- ≥512 MB RAM (peak RSS 262 MiB).
- CORS to https://demonad112.github.io.
- No self-managed VM patching.

DO
1. Shortlist current free options: Render free (with and without keep-warm), Hugging Face Spaces (Docker), Fly.io, Koyeb, Google Cloud Run free tier, Oracle Always Free (as a reference only). Use primary docs, dated, and note limits: CPU, RAM, sleep policy, monthly hours, request timeout, egress, ToS on keep-alive pings.
2. Where an account exists, deploy the image and measure cold wake, first calc, warm calc, workbench review and autoconfig plan, after the single-pin move (D12).
3. Interview me with AskUserQuestion, one question at a time, recommended option first.
4. Write docs/adr/0002-worker-hosting.md and update the grill state. Commit on the working branch. Separate facts, interpretation and recommendation.
```

## 7. Prompt for the scenario presets brainstorm chat (copy and paste)

```text
Repo: Demonad112/POB2-workbench. Read docs/plans/2026-12-05-grill-state.md (D9, D10, D14, D21), docs/plans/outline.md and docs/plans/lua-validation-report.md (§6) first.

GOAL
Brainstorm and specify the scenario presets used by "Go deeper", with me, one popup question at a time (AskUserQuestion, recommended option first). Don't write engine code.

CONSTRAINTS
- Overrides go through autoconfig_engine.lua (D14).
- Start PoB-native: enemyIsBoss None / Boss / Pinnacle / Uber, enemyLevel (ConfigOptions.lua around 1978–1982) (D21).
- Arbiter and T10/T16 map tiers aren't in PoB2. Propose them only as optional custom bundles with a cited source per number, versioned in the repo. I decide whether they ship.
- Each preset needs a plain-words beginner explanation (D18/D19).

DELIVERABLE
docs/plans/scenario-presets.md: the preset list, the config keys and values each one sets, the beginner copy, what each changes in EHP/DPS, the test fixtures needed (including a fire build to prove the resist overrides work), and open questions. Commit on the working branch.
```
