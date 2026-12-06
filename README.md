# PoB2 Build Studio (PoB2 Workbench)

A **Path of Building 2 (PoB2)** Build Codex with local import and inspection, a browser WebAssembly engine, and a native LuaJIT worker for combat profiles and swap comparisons.

**Live Site:** `https://demonad112.github.io/crispy-couscous-bench/`

## Features

- **In-Browser WebAssembly (WASM) PoB2 Lua Engine (Zero-Config Default):** Runs real `PathOfBuildingCommunity/PathOfBuilding-PoE2` (`HeadlessWrapper.lua`) directly inside a dedicated browser Web Worker via Lua 5.2.4 compiled to WebAssembly (`wasm/pob2-lua.wasm` + stripped `wasm/pob2-data.tar.gz`, ~4.7 MB total, cached locally in Cache Storage for <1s repeat loads). Unlocks true per-skill `--groups` `TotalDPS` vs. `CombinedDPS` (`showAverage` per-use tags), live-vs-XML defence deltas, **Flasks & Charms OFF** boss stress-test recalculations, and real custom-modifier **What-If** simulations with zero server, zero cost, and zero setup.
- **1-Click Endgame Progression Advisor (4 Live WASM Tools):** Accessible from the **Progression Advisor** tab or the Overview quick-launch bar, auto-booting the in-browser PoB2 WASM engine on demand:
  1. **Stat Weight & Bottleneck Finder ("Why did my damage hit a wall?"):** Probes 11 standardized offensive & defensive unit modifiers live to rank exact `% DPS` / `% EHP` scalers with a plain-English bottleneck diagnosis.
  2. **Next-Point Passive Heatmap / Top-5 Nodes ("Where should my next 5 points go?"):** Scans reachable notables/keystones (1–5 points away) via `GetMiscCalculator()` to rank Top-5 DPS/pt and Top-5 EHP/pt nodes plus the Top-3 weakest allocated leaf nodes for safe refunds.
  3. **Live Support Gem Auto-Ranker ("Best support gem swaps"):** Tests every compatible PoB2 support gem on your active skill with clean rollback, reporting exact `% DPS`, Combined vs. Total DPS deltas, Mana cost warnings, and Lineage / Burst-Bossing tags.
  4. **Paste-an-Item Tester + Smart Upgrade Suggester ("Is this item an upgrade?"):** Paste any PoE2 `Ctrl+C` item to verify exact DPS, EHP, Max Hit, Resistance, Spirit, and Attribute requirement warnings—or auto-pick your weakest rare slot to generate and prove a realistic rare upgrade in WASM with 1-click Copy & Load-into-Tester.
- **Side-by-Side Build Diff Studio (`Compare (VS)`):** Load any two builds (drag-and-drop `.txt`/`.xml`, share codes, Recent Builds, or 1-click Sample Baseline vs. Upgraded) to view emerald/ember delta bars, a 6-axis combat & defence radar chart, segmented Resistance & Attribute gauges, and automated Support Gem & Gear Slot diffs.
- **URL Hash Sharing & Link Import:** Generate shareable `#build=<code_or_compressed>` and `#compare=<A>|<B>` links directly from the browser, or paste `pobb.in` links and raw PoB2 XML directly into the loader.
- **Boss Readiness & Pinnacle Survivability Matrix:** Benchmark Physical, Fire, Cold, Lightning, and Chaos Max Hit Taken against editable **T15 Map Boss**, **Pinnacle Boss**, and **Uber Pinnacle Boss** thresholds with a **Flask & Charm OFF** stress-test toggle (using live WASM recalculation when loaded) and one-shot bottleneck remediation callouts.
- **Multi-Snapshot Progression Timeline:** Track 2–6 character milestones (e.g., Act 6 -> Early Maps -> T15 Farm -> Pinnacle Bossing) with multi-series Chart.js curves (Full DPS, Total EHP, Life + ES, Chaos Res) and biggest-jump table highlights.
- **Discord / Reddit Build Card PNG Exporter:** Render and download a crisp **1200×675** dark-fantasy obsidian-and-brass summary card directly from an HTML5 Canvas.
- **Mapping vs. Bossing Support Gem Optimizer:** Toggle between Mapping and Bossing modes (with optional Lineage supports) while enforcing sustained-vs-finisher mechanics (`Culmination` and `Rageforged` reserved for one-use payoff skills).

## Full DPS, combat profiles, and swap comparisons

1. Import a PoB2 share code or XML. **As Imported** shows the saved values and Full DPS contributions. The original build is retained for the session.
2. Choose **Calculate with Lua**. This sends decoded build XML to the configured native worker or the hosted AWS worker when enabled. **Full DPS & Config** shows the Lua baseline, Mapping and Sustained Boss, and the reason and measured effect for each reviewed setting. Borderline conditions start off. Changes to a profile or Full DPS selection require recalculation.
3. In **Skills & Optimizer**, pick a group and a support to replace. In **Gear Workbench**, pick a slot and paste item tooltips separated by a line containing `===`. You can include a hypothetical top-roll target for a suitable rare. Compare both profiles side by side and rank by Full DPS, a defensive metric, Mana cost, or unreserved Spirit.
4. Apply a candidate to the working build, undo it, or use **Save Snapshot** to copy the current PoB2 code or download text, native XML, or Markdown. Fresh snapshots carry the native saved stats. If settings changed since the last run, PoB recalculates those stats on import.

The native API is `POST /api/workbench`. Worker `/health` reports the supported operations and the PoB2 pin as `pob2_commit`. Interactive calculations share a daemon, and fresh verification starts a separate LuaJIT process. Both use PoB2 commit `5b1fd93`, which matches the browser WASM data manifest (ADR-0001).

Configuration Review covers the encounter type, recent critical hits and self-used skill conditions, imported on-kill assumptions for bosses, and Profane Ground. A Pinnacle boss profile assumes no adds. The recent-crit rule estimates one eligible critical roll per use over four seconds and enables the flag at 90% estimated uptime. Other imported conditions remain in effect. Gear targets use recorded or unambiguous native affix ranges and skip ambiguous hybrids and modified rolls. Full DPS is a theoretical sum of included skills. Support replacements keep the same configuration and Full DPS scope across both scenarios.

### Evidence & Parity

Open **Full DPS & Config** and choose **Compare engines** to recalculate the same build and Full DPS scope in Browser WASM and revision-aligned native Lua. Saved Export shows the stats and scope saved by PoB. Combat profiles and swap trials keep their own displayed revision. A parity verdict requires matching revisions, active sets, effective scalar config inputs, and Full DPS scope. Metrics use a tolerance of 0.1 absolute or 0.01% relative, whichever is larger.

**Trace combat conditions** shows existing AutoConfig evidence alongside the profile's calculated on/off deltas. Applying a ranked swap reruns the profiles and shows changed assumptions and their resulting totals. **Verify native reimport** decodes the generated share code and checks active sets, configuration, Full DPS scope, and reported metrics in a fresh native session.

## How the In-Browser WASM Engine Works

1. **Instant Static Decode First:** Pasting or uploading a PoB2 code decodes and renders the full Build Codex immediately in JavaScript (`js/pob2-decoder.js`) with zero wait.
2. **On-Demand WASM Web Worker (`js/pob2-wasm-worker.js`):** Clicking **Run Live Calc** (or preloading in **Engine Settings**) fetches `wasm/pob2-data.tar.gz` (~4.7 MB — 1,009 headless `.lua` files stripped of textures/art) and `wasm/pob2-lua.wasm` (258 KB), persists them in browser **Cache Storage**, unpacks the bundle into Emscripten `MEMFS`, and boots `HeadlessWrapper.lua` once per session.
3. **Fast Persistent Recalculations:** Because the Lua 5.2 VM stays warm in the Web Worker, subsequent builds, What-If custom modifiers, and Flasks & Charms OFF stress-tests execute locally in ~0.3–2 seconds without re-downloading.
4. **Architecture Blueprint:** See [`docs/wasm-engine-architecture.md`](docs/wasm-engine-architecture.md) for the Lua runtime comparison, C shim details (`bit`, `zlib` `Deflate`/`Inflate`, `GetTime`, `lua-utf8`), Pluto-to-Lua 5.2 transpilation, and Worker message protocol.

## Refreshing the PoB2 Data Pack After Game Patches

When `PathOfBuildingCommunity/PathOfBuilding-PoE2` releases a new game patch or passive tree update, refresh the data bundle in one command:

```bash
# Option A: Refresh only the stripped PoB2 Lua data pack (requires only python3 + git)
git clone --depth 1 https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2.git /tmp/pob2
python3 scripts/package_pob2_data.py /tmp/pob2 wasm/

# Option B: Full rebuild of both the Lua 5.2 WASM binary and PoB2 data pack (requires Emscripten)
./scripts/build-pob2-wasm.sh
```

Commit the updated `wasm/pob2-data.tar.gz` and `wasm/pob2-data-manifest.json` and push to `main`. The version hash in `pob2-data-manifest.json` automatically invalidates old browser caches for returning visitors.

## GitHub Pages Deployment

Automatic deployment is configured in `.github/workflows/pages.yml` on every push to `main`:

1. Push commits to `main`.
2. In GitHub, open **Settings -> Pages** and ensure **Source** is set to **GitHub Actions**.
3. The live static app publishes to `https://demonad112.github.io/crispy-couscous-bench/`.

## Quick and Go deeper calculations

Quick calculations run in browser WASM even when a LuaJIT worker is configured. Use **Go deeper** on the damage and defence cards to check the saved setup, calculate Full DPS, or view maximum hits. In Advanced, you can choose which skill groups count toward Full DPS.

The upgrade advisor keeps its browser results and can test a shortlist or two compatible upgrades you select. In **Skills**, the Live Calc card can recheck What-If modifiers and flask effects or verify the original build in a fresh LuaJIT process. Each native action sends the build to the selected worker.

## Self-hosting the native LuaJIT worker (`worker/`)

### Private full-site preview

From the repository root, build and start the standalone worker with the website mounted read-only.
The preview serves the website and the native API on the same loopback origin. The browser starts
with WASM and can use Go deeper, Calculate with Lua, and AutoConfig immediately.

```bash
docker build --target standalone -t pob2-live-worker worker/
docker run --rm --name pob2-private-preview \
  -p 127.0.0.1:3000:8080 \
  -e POB2_PREVIEW_SITE_DIR=/site \
  -e ALLOWED_ORIGIN=http://127.0.0.1:3000 \
  -v "$PWD:/site:ro" pob2-live-worker
```

Open `http://127.0.0.1:3000` in a browser on the machine running Docker. The site-serving
mode is opt-in for standalone workers. GitHub Pages configures its worker separately.

### Standalone API

Under **Live Engine → Custom LuaJIT worker**, enter the base URL of a self-hosted or deployed worker and its optional bearer token. For a separate frontend origin, set the worker's `ALLOWED_ORIGIN` to that origin. Clearing the custom URL restores the site's deployed worker when one is available.

```bash
cd worker
docker build -t pob2-live-worker .
docker run -p 8080:8080 -e ALLOWED_ORIGIN="https://demonad112.github.io" pob2-live-worker
```
With the native worker running, verify the configuration, scope, replacement trials and saved XML against the Disco fixtures:

```bash
python3 worker/test_workbench.py --endpoint http://127.0.0.1:8080  # corpus defaults to tests/fixtures/corpus
```
