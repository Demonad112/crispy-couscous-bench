# PoB2 Workbench engine audit and handoff

Audited Workbench `6c0b0bc` with PoB2 `5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1`. Use the current checkout for implementation. The public Lua bridge and its separate deployment verification landed after this audit. [Production release handoff](../RELEASE_HANDOFF.md)

## Next implementation scope

1. Keep browser WASM as the default for simple, guided calculations, including when a native service is configured. Use selectable controls on the existing cards and place detailed controls in Advanced.
2. Offer opt-in LuaJIT when the card can add something concrete, such as scoped Full DPS, compatible combined upgrades, a fresh recalculation, or a deeper calculation breakdown. Use the existing deterministic engine calls and support both self-hosted and deployed native services.
3. Show the before and after, a signed delta with labels as well as color, one plain-language reason, and expandable numbers and assumptions. Lead defence with the biggest survivable hit by damage type and explain effective hit pool as modeled durability across repeated hits. Keep the Quick result visible when Deep fails and offer a retry.
4. Start with a quick check of the current implementation and build the flow. Run relevant existing tests and verify a real Quick-to-Deep flow end to end. Keep performance validation to a smoke check.

Scenario presets, matrices, and changes to scenario behavior are on hold. The existing imported setup remains the baseline for engine work. The files below preserve the prior research for later review.

- [Pinned encounter source audit](pinned-encounter-audit.md) quotes the declarations and apply operations and traces their calculation consumers.
- [Scenario candidate catalog](scenario-candidate-catalog.md) gives 25 candidates and two suggested batches.
- [Earlier product direction](2026-12-05-grill-state.md) records the existing layout and Beginner / Intermediate / Advanced levels.

## Browser WASM capabilities

Default initialization fetches the pinned PoB data archive and runs Lua in a browser worker. `init` reports worker readiness and `clearCache` clears cached browser engine assets. Operation routing is in [pob2-wasm-worker.js](../../js/pob2-wasm-worker.js#L1565) and transport wrappers in [live-engine.js](../../js/live-engine.js#L345). The local analysis handlers are in [progression-advisor.js](../../js/progression-advisor.js#L637).

| Operation | Current calculation and entry point | Fit to the agreed direction |
|---|---|---|
| `calc` | Applies the saved build and skill scope. Returns selected skill damage, defences, optional skill groups, optional per-line and combined custom-mod tests, and optional defence with flask/charm effects off. The general live calculator and Quick on the DPS and EHP cards use this path. | Core Quick workload. Arbitrary typed enemy overlays and richer ailment inputs/outputs need wiring for Quick scenarios. |
| `advisor` | Shared Workbench Lua ranks edited gems/gear in mapping and sustained-boss profiles. Quick uses selected-skill results and exposes limited explanatory context. Opens through the Hybrid Advisor. | Keep first-pass comparisons close to the build. Run expensive paired or grouped evaluations only on request. |
| `parity` | Shared export snapshot for saved build configuration, selected sets, skill groups, Full DPS and defence. Workbench parity UI runs both engines. | Use as the Quick-side comparison oracle or verification input. |
| `stat_weights` | Runs marginal custom-stat probe trials on the selected build with optional Pinnacle comparison. Exposed in the local stat-weight tools. | Show which stat moved this build and the tested increment. Larger multi-scenario probe sets are Deep candidates. |
| `passive_top_nodes` | Compares eligible nearby passive candidates and ranks modeled changes. Exposed in the passive tools. | Fast local ranking with candidate count and scope visible. |
| `support_ranker` | Ranks legal candidate support changes for a selected skill under the supported baseline. Exposed by support tools. | Quick ranking. Deep can rerun top candidates across matched scenarios or check compatible pairs. |
| `test_item` | Tests a proposed item edit against the equipped setup. Exposed by the item tools. | Quick isolated gear change, with active item set and selected skill reported. |
| `suggest_upgrade` | Estimates upgrade levers using local what-if trials. Exposed by the optimizer tools. | Quick educational ranking. Confirm surprising or build-wide recommendations with scoped recalculation. |

## Native LuaJIT capabilities

The same PoB2 source is loaded by the native process. A persistent daemon handles interactive calls. The native server adds endpoint validation, process lifecycle, cache handling and fresh verification. [Dockerfile](../../worker/Dockerfile#L3) · [server.py](../../worker/server.py#L523) · [Workbench dispatch](../../worker/workbench.lua#L1087)

| Route / operation | Current calculation or action | How it fits |
|---|---|---|
| `GET /health` | Reports runtime availability, supported revision and worker state. Go deeper probes/retries when needed. | Native readiness, independent of Quick. |
| `POST /api/calc` | Accepts build XML, `what_if_mods`, `include_groups`, `include_flasks_off`, and one flat typed `overrides` map. Returns selected-skill stats, defence, optional groups and individual/combined modifier results. | Existing native scenario building block. Matrix batching needs a shared driver and an explicit API operation. |
| `/api/workbench` `review`, `scan`, `support_options` | Reviews saved scope, equipment, active settings and mapping/boss profiles. Scans skill groups and returns eligible support swaps. | Supplies context and eligible candidate lists for deeper checks. |
| `/api/workbench` `compare` | Compares support or item edits under named profiles. Restores the build after each candidate even when a trial fails. | Recheck rankings under consistent conditions. Expand the currently narrow profile overlay policy before using numeric and effect-based presets here. |
| `/api/workbench` `apply` | Applies a supported edit to a copy and returns build XML. | Optional export step after a player chooses an edit. |
| `/api/workbench` `advisor`, `advisor_export` | Native in-depth advisor measures scoped Full DPS, single edits and compatible pairs under shared profiles. It reports skipped rows and can prepare build XML. Also measures rotation assumptions and flask/charm-off durability where relevant. | Existing example of work that earns the longer wait. Report partial outcomes and show each pair beside both singles. |
| `/api/workbench` `parity`, `verify`, `evidence` | Saved-context snapshot, clean-process reimport validation, and active AutoConfig findings/mechanics. | Use matching scopes and revisions to confirm numbers or explain baseline discrepancies. Fresh verification can carry a separate startup cost. |
| `/autoconfig/inspect`, `plan` | Reads configuration groups and produces explicit profile proposals, locks and evidence for applicable settings. | Bring condition evidence into the Advanced details so the player can see which temporary states are assumed. |
| `/autoconfig/apply`, `compare`, `export` | Applies/compares deterministic config profiles and can export the chosen profile to XML. | Use for review and explicit export. Keep testing hypothetical scenarios reversible. |

Workbench also has local diagnostic, visualization and export UI using decoded snapshots. Its existing Boss Readiness matrix assigns app-defined thresholds. The separate Go deeper dropdown has eight choices covering saved settings, four generic tiers, level 85 and 0%/75% elemental resistance. The rank check supports only the existing subset. The current normal/boss copy implies clear performance and extra boss armour, and the Uber copy claims universal survival. Replace those claims when building measured cards. The level input can display 100 even though PoB clamps to 85. [Boss Readiness definitions](../../js/pob2-boss-matrix.js#L12) · [Existing dropdown](../../js/go-deeper.js#L18)

## Engine integration notes

The scenario-specific items below are reference material for when scenario work resumes.

1. Use one typed scenario contract and one allowlist policy shared across Quick, Deep, and candidate ranking. Existing native calc validates against PoB vars, takes finite numeric and typed list values, and interprets `false` as clearing a non-check value. Workbench ranking and its Lua configuration currently accept a narrower set. Validate per-key bounds and named presets before executing. Resolve named defaults in the shared runner so the browser does not need to clear a long list of config fields through the existing 64-key HTTP override limit. [Native override policy](../../worker/autoconfig_engine.lua#L331) · [HTTP override cap](../../worker/server.py#L603) · [Workbench request validation](../../worker/workbench_request.py#L22) · [Workbench configuration](../../worker/workbench.lua#L154)
2. Compute a scenario baseline and variant on identical skill, item, weapon, tree, config scope and PoB revision. Record normalized overrides, resolved defaults and effective conditions. Compare like-for-like outputs. Keep a scenario delta distinct from a selected-skill-to-Full-DPS scope change and from a same-input cross-engine check. Restore or reload after each trial, including partial failure and retry. [Current Quick and Deep transport](../../js/live-engine.js#L415) · [Existing card implementation](../../js/go-deeper.js#L356)
3. Run one browser worker message for a small group of simple variants when possible. A Deep matrix should use one request with a bounded set of trials and a partial-results report. Today the calc route accepts a single scenario. Its current Deep client budget is around 90 seconds. Show the distinction between waking the service, calculating, and explicit fresh verification. Give the user cancellation and retry. Coalesce the calcs behind adjacent DPS and defence cards that request identical context. [Wake logic](../../js/go-deeper.js#L281) · [Native client](../../js/live-engine.js#L415)
4. Preserve the default Quick route when configuring a native URL. Some existing general live-calculation settings switch that tab to HTTP. The Quick card and Advisor already explicitly target browser WASM. Validate the published frontend against both a local endpoint and an authenticated deployed endpoint. The native Function URL remains IAM-protected. The later production release verified a browser-facing API Gateway bridge to that worker. A fully network-isolated installation would additionally need local static assets, WASM data and a local Deep worker. The agreed direct-calculation setup can still use a hosted worker. [Transport mode](../../js/live-engine.js#L63) · [Frontend dependencies](../../index.html#L8) · [Production release handoff](../RELEASE_HANDOFF.md)

## Ideas carried over from PoE2Brain

Translate sustainable-state audits, calc breakdowns, scenario matrices, temporary edits and marginal stat ablation into selectable deterministic tools. Show the build requirement that limits a result, such as Spirit or attributes, and preserve trial history when that helps compare changes or reimport a chosen variant. Item, rune, jewel, support and passive candidates can share the same before/after contract as their actual edit support becomes available. Current Workbench coverage is strongest for supports, item edits, nearby passives and scalar custom mods. External trade and live data require a different dependency. [PoE2Brain MCP and CLI reference](https://github.com/lifan-builds/poe2brain/blob/main/README.md#11-mcp-tool--cli-command-reference)

## Verification and open evidence

- Browser Node unit tests passed 15/15 and browser e2e passed 12/12. One additional Hybrid Advisor e2e used a live local native worker and passed in 27.35 seconds wall time. Saved-context parity passed for 50/50 reported values across attack, spell, minion, damage-over-time and multi-skill fixtures, with matching revision, selected sets, config and DPS group lists. The parity check covered the existing paths and matching values can include zero. In particular, the minion and damage-over-time fixtures did not establish nonzero parity for `TotalDPS`. [Production parity notes](../RELEASE_HANDOFF.md)
- The native run passed 37 server unit tests, 44 Workbench integration checks and the Hybrid Advisor benchmark. For its Monk fixture, Full DPS moved from 1,557,361 to 1,684,718 with the leading single edit and to 1,709,321 with a compatible pair. EHP moved from 18,627 to 18,644. This benchmark observed 8.459 seconds from cold, 9.131 seconds warm uncached and 0.020 seconds cached locally. Those are sample observations of this workload on the local worker.
- A live Fireball calc returned 1,209.97 DPS in saved Pinnacle, 2,031.17 Normal, 1,615.89 Standard, and 362.99 Uber. Under Pinnacle with elemental resistance overridden, 0% produced 2,031.78 DPS and 75% produced 702.02, with identical 15,408.93 EHP and 15,596 fire maximum hit. Enemy level 85 and submitted 100 returned identical results. These measured the existing flat native calc path. The proposed controlled defaults and combined matrix remain to be implemented and tested.
- For the next implementation, exercise the changed behavior through the normal cards, including the Quick result remaining available after a native failure. The timing samples above are reference points for a smoke check.
