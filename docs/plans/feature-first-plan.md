# PoB2 Workbench — Feature-First Engine Plan

_Goal: turn a decoded Path of Building 2 code into fast, ranked, easy-to-act-on progression advice. Quick answers appear instantly in the browser; deeper scenario analysis follows from a server-side engine. The current setup is raw material, not a constraint. Everything here must run on free tiers, and everything lives in git._

_Assumptions (change if wrong): "free versioned" = free-tier hosting and a version-controlled repo. Platform limits below are from memory and must be re-checked in Milestone 0 before committing to any host._

---

## 1. What the product is

A player pastes a PoB2 share code, XML or pobb.in link and gets, in order:

1. **Instant (Phase 1, browser/WASM):** what their skills actually do and the easiest things to fix.
2. **Deeper (Phase 2, native Lua, on request):** scenario analysis that needs many recalculations: mapping vs boss profiles, cross-slot swap ranking, config recommendations.

Both phases appear in **one panel**, each section showing its Quick answer first, with Deep rows filling in beneath it.

### Design principles
- **Answer before analysis.** The first useful number appears without waiting on a server.
- **Easiest fix first.** Recommendations are ranked by effort, then by gain.
- **Never mix numbers silently.** Every figure says which engine and PoB2 revision produced it, and Quick vs Deep deltas are shown, not hidden.
- **Server is optional.** If it's asleep or down, Phase 1 still works and nothing is blocked.
- **Free tier or nothing.** Every component must run on a free plan, and the repo is the single source of truth.

---

## 2. Decisions already made

| Area | Decision |
|---|---|
| Phase 1 content | Per-skill DPS table; defence checks (resist caps/overcaps, max hits, EHP vs saved XML); stat-weight bottleneck; top gem/support swaps |
| Phase 1 behaviour | Each panel runs **individually and on demand** (saves CPU; no up-front computation) |
| Phase 2 trigger | Explicit **Deep analysis** button |
| Phase 2 content | Mapping vs boss profile recalcs (5 AutoConfig profiles + Full DPS inflation audit); cross-slot gear and support swap ranking; AutoConfig config recommendations. _Verified export deferred._ |
| Layout | One panel; Quick row on top, Deep rows beneath, each badged with engine + revision |
| Server states | Phase 1 stands alone; a status strip shows waking / queued / unavailable / retry |
| Entry point | User picks a goal (next upgrade, readiness, diagnose, respec); **Diagnose weaknesses** is the suggested default |
| Ranking | **Effort-tiered feed**: free changes → single swaps → items to find; then by gain. Easy fixes first |
| New capabilities | **G** gem level/quality ("level next"), **K** defensive sensitivity, **J** realistic rotation DPS |
| Aim-for depth | **Stat and tier range** ("aim for a T3+ suffix; +X–Y fire res to reach cap") |
| Pin (PoB2 revision) | **Decided: `5b1fd93` everywhere (option A).** Investigation found 7d6f530 was chosen only to match the Disco oracle fixtures (not in this repo, not run in CI). 5b1fd93 is ~4 months newer. Re-record Disco on 5b1fd93 later as a regression oracle, not a gate |
| Build approach | Free to rebuild fully or move platform, provided it is free and git-versioned |

---

## 3. Product specification

### 3.1 Flow
1. **Decode** (pure JS): code → XML → build summary. No recalculation.
2. **Goal selector**: Diagnose weaknesses (suggested) · Next best upgrade · Is my build ready? · Respec/leveling plan.
3. **Phase 1 panels** (WASM, each on demand): see 3.2.
4. **Unified feed**: findings merged and ranked (3.4).
5. **Deep analysis button** → Phase 2 sections stream in beneath their Quick rows (3.3).

### 3.2 Phase 1 panels (browser WASM)

| Panel | Output | Why it's instant-safe |
|---|---|---|
| **Skill DPS** | DPS per socket group (TotalDPS vs CombinedDPS), Full DPS scope flags, realistic-rotation estimate (J, see 3.5) | One baseline recalc |
| **Defence checks** | Resist caps and overcaps, max hit ×5 elements, EHP, spirit/mana, live vs saved-XML deltas | Single recalc plus arithmetic |
| **Bottleneck** | Stat weights (≈11 unit modifiers → %DPS / %EHP) and a one-line diagnosis | Existing WASM advisor logic |
| **Gem & support swaps** | Top support swaps for the main skill; gem level/quality sensitivity (G) | Bounded trial batch, small |

Rule: a panel must stay interactive in a browser tab. Anything needing many recalcs, multiple profiles or cross-slot search goes to Phase 2.

### 3.3 Phase 2 sections (native Lua, started by the Deep button)

| Section | Output |
|---|---|
| **Profile recalcs** | Baseline, Mapping, Sustained Boss, Burst, Defensive under controlled config overlays; Full DPS inflation audit; per-profile max hits for boss readiness |
| **Swap ranking** | Cross-slot item and support trials under every profile, with guaranteed rollback; ranked by DPS, defence, mana or spirit |
| **Config recommendations** | Which toggles/assumptions to turn on or off, each with the evidence behind it |

Each Deep row is paired with its Quick row and shows `Quick → Deep (Δ)`. Where candidate sets differ (Deep tries more items), the unpaired rows are labelled "Deep only".

### 3.4 Unified feed and effort tiers

Every finding is one record:

```json
{
  "id": "res-fire-overcap-01",
  "goal": "diagnose",
  "tier": "free | swap | find",
  "title": "Fire resistance is 14% under cap",
  "action": "Swap suffix on Body Armour",
  "gain": { "dps_pct": 0, "ehp_pct": 6.2, "maxhit_fire": 1480 },
  "aimFor": { "stat": "fire_res", "needed": 14, "tierRange": "T3+ (35–41%)", "slot": "body" },
  "confidence": "exact | estimate",
  "engine": "wasm | native",
  "revision": "5b1fd93",
  "paired_with": "id of Quick/Deep counterpart"
}
```

**Effort tiers (draft, to be sharpened in the grill):**
- **free**: no item changes: config/flask assumptions, passive respec, gem level or quality, support re-ordering.
- **swap**: change one affix or one gem using what the player already owns or can cheaply reroll.
- **find**: new item or higher-tier affix needed; include "aim for" target.

Sort: tier, then gain. Diagnose goal weights defence/cap violations first.

### 3.5 New capabilities
- **G: Gem level/quality sensitivity.** Trial +1 level/+quality on each gem, rank by gain; "level next" suggestion. Lowest-effort, free for the player.
- **K: Defensive sensitivity.** For each resist/armour/evasion/ES/life point, measure effect on EHP and max hit; names the cheapest defensive improvement.
- **J: Realistic rotation DPS.** Replace the linear Full DPS sum with a time-weighted estimate using cast time and uptime assumptions; flag competing or non-concurrent skills.

### 3.6 Affix aim-for (stat + tier range)
Verified feasible: `ModItem.lua` carries tier, item level requirement, group, weights and stat ranges in the bundle already in use. Remaining work is logic, not data.

### 3.7 Server states
Status strip above the panel: `Deep analysis: ready · waking (~30s) · queued · running (section 2/3) · unavailable, retry`. Phase 1 content never depends on it.

---

## 4. Architecture (platform-agnostic, free-tier first)

### 4.1 Layers
1. **Front end**: static site (decoder, UI, WASM worker). Hosted on any free static host (GitHub Pages, Cloudflare Pages, Netlify; re-check limits).
2. **Shared Lua ops module**: one source of truth for every analysis (`skill_dps`, `defence_checks`, `stat_weights`, `swap_trials`, `profile_recalc`, `config_plan`, `gem_sensitivity`, `defence_sensitivity`, `rotation_dps`). The **same** Lua runs in WASM (Lua 5.2) and on the server (LuaJIT). This replaces the separate WASM handlers and hand-written Workbench rules, so there is one implementation and one set of tests.
3. **WASM worker pool**: several workers in parallel, each running the shared ops, so Phase 1 and any browser-sized batch uses the player's own CPU.
4. **Native job service (optional)**: stateless worker running the same ops on LuaJIT behind a job API.
5. **Contract layer**: JSON schema for findings (3.4) and job messages, versioned in the repo and tested against both runtimes.

### 4.2 Single PoB2 revision
Both runtimes must pin the **same** upstream commit, read at runtime from one manifest and printed in every badge. **Decided: `5b1fd93`** (M0 investigation, 2026-12-05). The WASM bundle and AutoConfig are already on it; only the Workbench daemon moves (`WORKBENCH_POB2_COMMIT` in `worker/Dockerfile`, then drop the second PoB checkout). Upstream diff 7d6f530→5b1fd93 is large (424 files; calcs, ModItem weights/tiers, item parser, tree), so Workbench expectations in `worker/test_workbench.py` (e.g. FullDPS asserted at rel_tol 1e-8) must be re-baselined, and Disco re-recorded on 5b1fd93 as a later regression oracle. Option B (all to `7d6f530`) was rejected: it needs a re-transpiled WASM bundle and drops Baryanic Leylines support.

### 4.3 Deep analysis as a job
`POST /deep` → `{ jobId }`; client polls or streams `GET /deep/{jobId}` returning sections as they finish (`profiles`, `swaps`, `config`). Supports cancel, per-section timeouts and a kill-and-restart watchdog for hung Lua. This removes long-held HTTP requests and matches the "sections fill in" UI.

### 4.4 Caching
- Key results by `sha256(build XML) + revision + profile set`.
- Server: keep recently loaded builds in memory to avoid reloading per operation.
- Client: store the last Deep result per build hash (IndexedDB) so reopening a build shows prior analysis.

### 4.5 Compute placement rule
| Workload | Where |
|---|---|
| Single baseline recalc, defence checks, stat weights, ≤ ~12 trials | Browser WASM |
| Multi-profile recalcs (5), cross-slot trials, config planning | Native job (or a larger WASM pool if benchmarks show it's fast enough) |
| Anything touching many builds or needing persistence | Native / storage service |

**Honest note on "why native":** the browser already runs the same PoB Lua. Native is justified by heavier batches, device-independent results and (later) native ConfigSet export and reimport verification, not by raw capability. A free server with ~0.1 CPU is slower than most players' browsers. If benchmarks show a WASM pool handles Deep workloads in acceptable time, native becomes optional.

### 4.6 Free-tier host candidates (re-verify all limits in M0)
| Option | Notes |
|---|---|
| **No server** (WASM pool only) | Zero cost, zero cold start; simplest. Test whether Deep workloads fit |
| Render free web service (current) | Sleeps, ~0.1 CPU/512 MB; slowest; one daemon only |
| Hugging Face Spaces (Docker, free CPU tier) | Reportedly ~2 vCPU/16 GB, sleeps when idle; promising for LuaJIT |
| Oracle Cloud Always Free (ARM VM) | Reportedly up to 4 OCPU/24 GB; no sleep; needs self-managed ops and an ARM build |
| Fly.io / Koyeb / Cloud Run free allowances | Possible; watch scale-to-zero cold starts and card requirements |
| GitHub Actions | Not suitable for interactive requests |

Selection rule: pick the host that runs the M0 benchmark build fastest within free limits, then isolate host specifics behind the job API so it can be swapped.

---

## 5. Build-vs-keep guidance

Since preserving the current setup is not a goal:

| Keep / reuse | Rewrite / retire |
|---|---|
| JS decoder (`js/pob2-decoder.js`) | Per-feature endpoints and duplicate request handling |
| WASM build pipeline and bridge (`scripts/build-pob2-wasm.sh`, `pob2_wasm_bridge.c`) | Hand-rolled Workbench profile rules (replace with AutoConfig-style overlays) |
| AutoConfig planner logic (`autoconfig_engine.lua`) as the basis for profile overlays | Two-daemon, two-pin server layout |
| Workbench trial/rollback logic (`compare`, restore guarantees, `test_lua_restore.py`) | Mixed routing rules between WASM and native modes |
| Disco fixture corpus (re-baselined if the pin changes) | UI that shows numbers without provenance |

---

## 6. Milestones

### M0: Spikes (decide before building)
1. ~~**Pin investigation**~~ **Done.** Pin A chosen (see 4.2).
2. ~~**Affix tier data**~~ **Done.** `src/Data/ModItem.lua` (2550 entries) has tier (key suffix, e.g. `IncreasedLife9`), `level`, `group`, `type`, `weightKey`/`weightVal` and stat ranges, in both the WASM bundle and the native data. No new export needed. Logic gap: `affixRanges` in `worker/workbench.lua` (~480-515) reads ranges and spawn weight only, not tier, `group` or the tier ladder.
2b. **Pin migration check**: move Workbench to `5b1fd93`, run the Workbench tests, list which assertions move, and sanity-check the 299 changed `weightVal` lines against the tier ranges the gear-target logic uses.
3. **Host benchmark**: run the same Deep workload (5-profile recalc + 12-trial swap batch) on the browser WASM pool and on 2–3 free hosts; record cold start, warm latency, memory.
4. **WASM pool feasibility**: measure parallel workers on mid-range hardware and a phone.
- **Done when:** host choice (or "no server") and the pin migration result are decided and written as ADRs. Pin direction and aim-for feasibility are already settled.

### M1: Phase 1 shell
- Panels: Skill DPS, Defence checks, Bottleneck, Gem & support swaps, each on demand.
- Finding schema, engine/revision badges, goal selector (Diagnose suggested).
- **Done when:** a pasted code yields all four panels in the browser with no server; numbers match fixtures within tolerance.

### M2: Unified feed and effort tiers
- Findings feed with tier/gain sorting and the diagnose weighting; drill-down to panels.
- First easy wins: resist overcaps/undercaps, missing caps, mana/spirit issues.
- **Done when:** feed ranks free → swap → find consistently on the benchmark builds.

### M3: New analyses (browser-sized)
- **G** gem level/quality; **K** defensive sensitivity; **J** realistic rotation DPS.
- **Done when:** each has fixtures with hand-verified expected output and appears in the feed.

### M4: Deep analysis service
- Shared Lua ops module running on the chosen host; job API with streaming sections, cancel, timeouts and watchdog; build cache.
- Profile recalcs (5), swap ranking, config recommendations; Quick/Deep pairing and delta display; status strip.
- **Done when:** the Deep button fills all three sections for the benchmark builds within the agreed time budget, and a cold or down server never degrades Phase 1.

### M5: Aim-for tiers
- Stat and tier range targets on `find` and `swap` findings. Data is already present: group mods by `group` and `type`, rank by tier suffix and `level`, filter by item level and `weightKey` base tags, and use `applyRange` for min/max. Implement once in the shared Lua ops (extending the `affixRanges` logic), so WASM and native give identical targets.
- **Done when:** each item finding shows a defensible target range, validated against PoB's own mod data.

### M6: Hardening
- Input size limits and request rate limits; sandboxed Lua execution; per-build result persistence; fixture expansion (minion, DoT, ES-based, hybrid builds); patch-regression check across two PoB2 revisions.
- **Done when:** a PoB2 patch bump is a scripted change with a diff report, not a manual project.

---

## 7. Risks and open questions

| Risk / question | Mitigation |
|---|---|
| Free hosts change limits or sleep aggressively | Keep Phase 1 server-independent; isolate host behind the job API; benchmark before choosing |
| WASM (Lua 5.2) vs LuaJIT numeric drift | Parity tolerance (0.1 abs / 0.01% rel) as a CI check on the shared ops |
| Tier ranges depend on `weightVal` (299 tier lines changed between pins) | Audit per-tier ranges during the pin migration check; show the revision on every aim-for badge |
| Effort-tier boundaries are subjective | Define in `CONTEXT.md` with examples; test against fixtures |
| Quick/Deep candidate sets differ | Pair by finding id; label unpaired rows "Deep only" |
| PoE2 patch churn | Single manifest-driven pin; regression diff tool (M6) |
| Public endpoint abuse | Size limits, rate limits, no persistence of raw builds without consent |

**Open questions for the grill**
1. Exact tier definitions: what separates "swap" from "find"?
2. How are gains normalised so DPS and defence findings can share one ranking?
3. How much of Deep can a WASM pool absorb before a server is truly necessary?
4. Cancel and timeout behaviour for Deep.
5. Should Deep results persist per build hash, and for how long?
6. Should "verified export" (native ConfigSets, reimport check) return as a later milestone?

---

## 8. Acceptance tests (cross-cutting)
- Same build + same revision → identical findings from WASM and native within tolerance.
- Every number in the UI carries engine and revision; no unlabelled figures.
- Server killed mid-job → Phase 1 unaffected, status strip shows the failure, retry works.
- Rollback guarantee: after any trial batch, the loaded build state equals the pre-trial state.
- Benchmark fixtures cover at least: attack, spell, minion, DoT, ES-based and hybrid defence.

---

## Appendix: Q&A log

| Question | Answer |
|---|---|
| Core job first? | Let users select, **suggest Diagnose weaknesses** as the priority |
| New capabilities | G, K, J |
| Output form | Unified ranked feed |
| Cost handling | Simple and easiest fixes first (suffix swaps, overcap resists, show T3 prefix EHP gain and what to aim for or search for) |
| Phase 1 panels | All four, runnable individually one after another |
| Pin mismatch handling | Asked how to make it possible → unify to one revision; direction decided by investigation |
| Phase 2 trigger | Explicit Deep analysis button |
| Server unavailable | Phase 1 stands alone with a status strip |
| Pin direction | Investigated: report said keep split until Disco re-recorded, else A. **Chosen: A now** (features over oracle parity); Disco re-recorded later as a regression oracle |
| Layout | One panel, Quick row with Deep rows beneath |
| Phase 2 content | Profile recalcs, cross-slot swap ranking, config recommendations |
| Aim-for depth | Stat and tier range |
| Platform | Anything is acceptable if free and git-versioned; rebuild is allowed |
