# PoB2 Workbench: outline for the batched build plan

_Date: 2026-12-05. Source: [grill state](2026-12-05-grill-state.md) (D1–D22, confidence 96%), [Lua validation report](lua-validation-report.md), [ADR-0001](../adr/0001-single-pin-parity-oracle.md) and the [glossary](../../CONTEXT.md). This outline replaces [feature-first-plan.md](feature-first-plan.md) wherever the two disagree. Paste this file into a new chat to produce the batched build plan._

**How to use it in the planning chat:**
- Turn §9 into batches. Each batch is independently shippable and testable, and touches as few files as possible.
- Don't re-open D1–D22.
- Work on branch `claude/gracious-keller-tjn875`. PR #17 stays a draft.

---

## 1. Vision and audience

- **Product.** A learning companion for PoE2 builds that grows with the player (D2). The player pastes a PoB2 code (D4). They get plain-words insights, recommendations and visuals, without needing to know the math first.
- **Primary audience.** Invested new players who would otherwise spend hours reading to get through the game (D1). Theorycrafters and creators are served by depth: the Advanced level and Go deeper.
- **Release.** The owner uses it first, then it goes public when it's where they want it. Dec 11, 2026 (PoE2 free release) is context, not a deadline (D20).
- **Graduation.** Players learn enough to read PoB itself. The Advanced level shows where each number lives in PoB (D19).

## 2. Settled decisions (summary)

| # | Decision |
|---|---|
| D1 | Audience: invested new players first; theorycrafters through depth. |
| D2 | A learning companion: plain words, visuals, buttons instead of prior knowledge. |
| D4 | Input is a PoB2 code. Other imports come later. |
| D5 | Keep the current layout and categories. The only addition is the level toggle (D17). |
| D6/D7 | The work is the engines. WASM is the default. Lua is the opt-in deeper tier. |
| D8 | ~45 s per Lua run is acceptable. |
| D9 | Hybrid: Lua goes deeper on a few cards and hosts scenario tools. |
| D10/D21 | Presets go to a separate brainstorm. They start PoB-native (None/Boss/Pinnacle/Uber + enemy level). Arbiter and T10/T16 are not built now. |
| D11/D12 | One pin, `5b1fd93`, everywhere. Parity is the oracle, with a "PoB version differs" banner (ADR-0001). |
| D13 | WASM owns gear/support ranking. Lua `compare` checks the top picks. |
| D14 | Scenario overrides merge into `autoconfig_engine.lua`. Unknown locks raise errors. Analysis mode is retired. |
| D15 | A per-card "Go deeper (~45 s)" button plus a Quick → In-depth Δ in plain words, with an engine/revision label. |
| D16 | Hosting is decided by a separate research chat. Render free is the interim host. |
| D17/D18 | A global Beginner/Intermediate/Advanced toggle in the header. It sets which explanation layers open by default; copy is written once per card. The default is Beginner, saved in localStorage. |
| D19 | Teaching through ranked insights, recommendations and visuals. A PoB bridge line appears at Advanced. |
| D22 | Defaults confirmed: test-debt fixes; scenario dropdown in the Go-deeper area at Intermediate and up; batch order as in §9. |

## 3. Engine roles

### 3.1 Facts (from code and the validation report)

**WASM (`js/pob2-wasm-worker.js`), Lua 5.2 in a Web Worker on `5b1fd93`:**
- message types: `calc`, `parity`, `stat_weights`, `passive_top_nodes`, `support_ranker`, `test_item`, `suggest_upgrade`;
- boot 3.3 s, calc 0.7–8 s.

**Native (`worker/server.py`), LuaJIT:**
- routes:
  - `/api/calc`, with an `analysis` mode;
  - `/api/workbench`, with ops `review`, `scan`, `support_options`, `compare`, `apply`, `verify`, `evidence`, `parity`;
  - `/autoconfig/{inspect,plan,apply,compare,export}`;
  - `/health`.
- Two daemons today: `DAEMON` on `5b1fd93` and `WORKBENCH_DAEMON` on `7d6f530`.

**Parity and pin delta:**
- Native and WASM match on `5b1fd93` for 206/206 values. The one "mismatch" is inf vs inf, a comparator bug.
- The `7d6f530` → `5b1fd93` change gives about +9% TotalDPS, −8.9% EHP and −8.3% elemental max hit. This is a game-data change, not a bug.

### 3.2 Target roles

| Card or feature | Quick result (WASM, default) | Go deeper (Lua, opt-in) |
|---|---|---|
| EHP / max hit | `calc` | `/api/calc` under the chosen Scenario |
| Skill DPS (Total/Combined/Full) | `calc` | `/api/calc` under the chosen Scenario |
| Validation | n/a | `op=parity`: "Confirmed within 0.1%", or an explained Δ |
| Gear/support ranking (D13) | `support_ranker`, `test_item`, `suggest_upgrade` | workbench `compare` on the top 3–5 picks: confirm or reorder |
| Config plan (D13) | n/a | `/autoconfig/plan` (the 5 profiles), Lua-only |
| Stat weights, passive top nodes | `stat_weights`, `passive_top_nodes` | none (WASM only) |

Lua-only tools: the Scenario selector (D21) and the autoconfig plan.

### 3.3 Component verdicts (report §5, applied)

- **KEEP:** `headless_calc evaluateBuild`; the workbench `parity` op.
- **FIX:** move workbench review/scan/compare/apply/verify/evidence to `5b1fd93`.
- **KEEP + FIX:** `autoconfig_engine.lua`:
  - absorb the varControls overrides;
  - make unknown or unsupported locks raise errors;
  - accept list-valued options.
- **MERGE then RETIRE:** `native_analysis.lua`, the legacy `autoconfig.lua`, `groups_lib.lua` and `analysis:true`.
- **RETIRE:** the dual-daemon runtime (`WORKBENCH_DAEMON`).

## 4. Go-deeper UX contract (D15, D22)

1. **Where the button appears.** Only the paired cards get "Go deeper (~45 s)": EHP, skill DPS, ranking, validation. At Advanced the buttons sit up front; at lower levels, inside the card's expandable area.
2. **Scenario dropdown.** It sits in the Go-deeper area and is visible from Intermediate up. Options: None / Boss / Pinnacle / Uber + enemy level. It defaults to the build's saved config.
3. **While running.** Progress on the card, with an honest wait estimate. A cold start can exceed 45 s on the interim host (§5).
4. **Result.** Quick → In-depth, with a Δ bar and one plain-words line. Examples: "Confirmed within 0.1%"; "Against a Pinnacle boss: −31% DPS"; "Top pick holds; #2 and #3 swap under Uber".
5. **Label.** A small engine and revision label (`WASM · 5b1fd93` / `Lua · 5b1fd93`).
6. **Banner.** When the stats saved in the XML diverge from the computed ones: "Your PoB version differs. Numbers here use PoB 2 rev 5b1fd93."
7. **Errors.** A failure or timeout keeps the Quick result visible, with a retry button and a plain-words reason.

## 5. Hosting (D16)

- **Fact.** Render free (~0.1 CPU / 512 MB):
  - cold first call: 49.5 s (`/api/calc`) and 48.5 s (workbench review), both over the 45 s timeout;
  - warm calls: 0.2–7 s;
  - RSS peak: 262 MiB.
  The 0.1 CPU figure is the validation chat's assumption.
- **Interpretation.** The single pin removes the tree-switch cold boot, but not the first cold start.
- **Recommendation.** Keep Render as the interim host. Run the hosting research chat (grill state §6) after Batch 1, re-measure, and record the result in ADR-0002. Until then, the client timeout should allow for a cold start: about 90 s with the progress message.

## 6. Progression and learning layer (D17–D19)

- **Level toggle.** It lives in the existing header bar. Beginner is the default, and the choice is saved in localStorage.
- **Card layers, written once:**

  | Layer | Content | Open by default at |
  |---|---|---|
  | Insight | The plain answer: a ranked insight and a recommendation | Beginner and up |
  | Why? | The mechanic in simple words | Intermediate and up |
  | The math | PoB stat names, formulas and raw numbers, plus "Where this lives in PoB" (tab + stat) | Advanced |

  At any level, a player can expand a closed layer by hand.
- **Visual-first.** Before/after bars, Δ charts and ranked lists replace text walls. The existing Chart.js, timeline and boss-matrix visuals are reused.
- **Insight style.** Lead with the largest lever ("Biggest win: X, +40% DPS. Y barely matters"). Show variants as before/after.
- **Glossary chips.** Terms like EHP, Max Hit and Combined DPS get inline chips, sourced from one glossary file so the wording stays consistent.

## 7. Scope

There's no fixed launch cut (D20). Build in the batch order in §9 and release when the owner is satisfied. Not in scope for this plan:
- account import and other inputs (D4);
- a UI redesign beyond the toggle (D5);
- Arbiter and T10/T16 tiers (D21);
- presets beyond PoB-native, until the presets chat decides.

## 8. Hand-offs (separate chats)

| Chat | Prompt | Output | When |
|---|---|---|---|
| Hosting research | grill state §6 | `docs/adr/0002-worker-hosting.md` | After Batch 1, which provides single-pin timings |
| Scenario presets brainstorm | grill state §7 | `docs/plans/scenario-presets.md` | After Batch 2, which provides the scenario path |

## 9. Suggested batch order (with dependencies)

| # | Batch | Depends on | Done when |
|---|---|---|---|
| 1 | **Single pin and test health.** Move the workbench to `5b1fd93` and retire `WORKBENCH_DAEMON`. Re-baseline `test_workbench.py` (convert to soft checks; capture L57/L59 and the group names). Comparator: inf == inf. Restore the `test_autoconfig.py` fixture. Fix or strip the fake PlayerStats in the sample, sample-upgraded and warmup fixtures. | n/a | `/health` reports one pin; all suites pass, with none skipped; the parity test covers the workbench op |
| 2 | **Scenario path.** Merge the varControls overrides into `autoconfig_engine.lua`. Unknown locks raise errors. List options are accepted. Retire `analysis:true` and its modules. | 1 | Tests show `enemyIsBoss`, `enemyLevel` and enemy resists applied (with a fire-build fixture) and an unknown key rejected |
| 3 | **Go deeper: EHP and skill DPS.** Per-card button, progress, Quick → In-depth Δ, labels, version-differs banner, error/retry, scenario dropdown (PoB-native). | 1, 2 | E2E: click → In-depth value shown, and it equals parity on a fixture |
| 4 | **Level toggle and layered cards.** Header toggle, three layers, localStorage default, glossary chips. | none (UI only); can run in parallel with 2–3 | E2E: toggling changes which layers are open; reload keeps the level |
| 5 | **Insights and visuals.** A ranked insight and recommendation per card. Before/after and Δ visuals. The Advanced PoB bridge line. | 4 | Every existing card leads with an insight at Beginner |
| 6 | **Ranking check and autoconfig go-deeper.** Lua `compare` confirms or reorders WASM's top picks. Autoconfig plan offered as Go deeper. Tests for `stat_weights`, `passive_top_nodes`, `test_item` and `suggest_upgrade`. | 1–3 | Agreements and disagreements are explained in plain words; the 4 WASM ops have tests |
| 7 | **Hosting move.** Run the hosting research chat, write ADR-0002, deploy, re-measure. | 1 | Cold first call ≤45 s, or the ADR documents the accepted trade-off |
| 8 | **Presets.** Run the brainstorm chat, then implement the presets it specifies. | 2, 3 | `scenario-presets.md` is implemented with beginner copy |

## 10. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Numbers differ from the player's desktop PoB (+9% DPS / −9% EHP across versions) | Trust loss for beginners | Version-differs banner (D12) |
| Cold start over 45 s on Render free | Go deeper times out on the first use | 90 s client timeout plus progress; hosting research (Batch 7) |
| Re-baselining hides a real regression | A bad baseline gets locked in | Baselines must equal WASM parity at `5b1fd93` (the report shows they do for the three main numbers) |
| Scenario overrides fail silently (the validation found this) | Wrong In-depth numbers | Unknown locks raise errors (D14); fire-build fixture |
| Copy grows across three layers | Content debt | One copy per card, layered (D18); one shared glossary |
| PoB upstream bumps the pin | Baselines drift | ADR-0001 process: bump, re-baseline, parity must still pass |
| Dropping Arbiter/T10–T16 leaves part of D9 unmet | Feature gap | Presets chat may add sourced custom bundles later |

## 11. Acceptance criteria (whole plan)

1. **Single pin.** One PoB2 pin (`5b1fd93`) in `/health`, the Dockerfile and the WASM manifest. One daemon.
2. **Parity.** WASM↔Lua parity passes on the corpus, within 0.1 abs / 0.01% rel. No test is skipped.
3. **Go deeper.** Go deeper exists only on the EHP, skill DPS, ranking and validation cards. Each shows Quick → In-depth with a plain-words Δ and a revision label.
4. **Scenarios.** The Scenario dropdown (None/Boss/Pinnacle/Uber + enemy level) changes In-depth results. Unsupported keys raise errors.
5. **Level toggle.** It persists across reloads. Beginner shows only insights; Advanced shows the math and the PoB bridge.
6. **Insights.** Every existing card leads with a ranked insight and a visual at Beginner.
7. **Records.** ADR-0001 is accepted. ADR-0002 is written. `CONTEXT.md` terms are used consistently in the UI and code.
8. **Layout.** The current layout and categories are unchanged apart from the header toggle.
