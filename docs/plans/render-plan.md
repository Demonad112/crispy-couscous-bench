# Render plan: the Lua engine stays on Render (Batches 9–13)

**Owner decision (2026-12-05):** keep Render's **free plan** as the host for the native LuaJIT worker, and improve the Render path instead of moving hosts. Its config lives in git (`render.yaml`). This continues `outline.md` §9.

`hosting-options.md`, ADR-0002 and PR #25 (Railway) belong to the hosting-validation session and are not edited here. PR #25 now conflicts with this decision; the owner decides what happens to it (see owner steps).

## What the live probe found (2026-12-05, read-only)

| Fact | Value |
|---|---|
| Service | `pob2-workbench-worker` (`srv-dc8511brjlhs738f2h00`): free, oregon, docker, rootDir `worker/`, healthCheckPath `/health`, auto-deploy on commit, no build filter |
| Live deploy | `8b3b19a` (Batches 4–8 didn't touch `worker/`) |
| Cold wake | 22.6 s to the first `/health` 200 |
| Daemon boot / warmup | `[warmup] ok ms=39093 boot_ms=24803` on 0.1 CPU |
| First Go deeper after idle | about 60–90 s in total (wake + boot + first calc) |
| User traffic | no POST since the Batch 3 deploy: Go deeper hasn't run live yet |
| Log noise | Render's health checker hits `/health` about every 5 s; each hit wrote an access line |
| Env | `ALLOWED_ORIGIN`, `API_TOKEN` (empty, so no auth), `CALC_TIMEOUT`, plus a stray lowercase `port` that does nothing |
| Shared quota | a second free service in the workspace (POE2-Intelligence) draws on the same 750 instance-hours a month, so pre-waking follows intent, not every visit |

## Batches

| # | Batch | Handoff items | Done when |
|---|---|---|---|
| **9** | Render on free: config in git + a wake-aware Lua path | 7 | `render.yaml` committed. `/health` reports `warmup` and `recent` and isn't access-logged. The page pre-wakes on intent (Intermediate/Advanced, hover/focus on Go deeper). Go deeper shows the real phase and a measured estimate. The Render URL is defined once (`PoB2LiveEngine.HOSTED_RENDER_ENDPOINT`) |
| 10 | Cut the cold boot on 0.1 CPU (measured spike) | — | Multi-stage Dockerfile plus PoB2 tree precompiled to LuaJIT bytecode. Measure at `--cpus=0.1 --memory=512m`, n=3, before and after: daemon boot, warmup, image size. Ship only if boot drops ≥25% and smoke, test_workbench, test_autoconfig and parity pass. Also measure a calc-only warmup against today's `autoconfig_apply` warmup. Confirm on Render from the `[warmup]` log line |
| 11 | WASM op tests | 1 | Harness e2e for `stat_weights`, `passive_top_nodes`, `test_item`, `suggest_upgrade`: shape, finite numbers, sort order, loaded build restored afterwards |
| 12 | Ranking check on every preset | 2, 4 | `workbench_request.overlay` accepts `enemyLevel` and `enemy{Fire,Cold,Lightning,Chaos}Resist` via `autoconfig_engine.validateOverrides`. Worker unit test. Fire-build fixture committed. All presets `rank: true` |
| 13 | Layers + insights beyond the 4 diagnostics cards | 5 | Support ranker, Gear ranker and Boss matrix cards get layers and a leading insight. One e2e |

**Parked:** Arbiter / T10 / T16 (item 3) stay blocked until every number has a cited source. **Watch:** the intermittent LuaJIT segfault (item 6). One CI re-run is allowed; record any recurrence in the build log.

## Batch 9 design notes

- **`render.yaml`** mirrors the live service, so linking it should change only the build filter. `buildFilter` lists both `paths` and `ignoredPaths` in full, because a sync replaces them. Test-only worker changes don't redeploy: every deploy restarts the instance, and the next visitor pays the cold boot again. Env vars are `sync: false`, so linking keeps the dashboard values.
- **`/health`** stays cheap (no Lua call) and gains two additive fields: `warmup: {state, ms, boot_ms}` (state: pending, booting, running, ok, skipped, failed or disabled) and `recent: {n, warm_ms_median, cold_ms_median}` over the last 20 successful POSTs. Old clients and the e2e mocks (`{"status":"ok"}`) are unaffected.
- **Wake flow** (`js/go-deeper.js`): a `/health` call inside the same 90 s budget comes first. The phase reads "Waking the Lua engine…" while there's no answer, "Starting PoB in Lua…" while the daemon or warmup is still starting, then "Running full PoB in Lua…". The existing 5 s network retry stays. `waitEstimate(health)` turns `recent` into the hint and falls back to the old copy when the fields are missing.
- **Pre-wake** happens only on intent: a build loads at Intermediate or Advanced, the level changes to one of those, or the pointer hovers or focus lands on a Go deeper button. `warmUp()` reuses a success for 4 min (Go deeper itself accepts one up to 10 s old), so repeated triggers make no extra request.

## Owner steps (dashboard, one-off)

1. **Link the Blueprint:** Dashboard → New → Blueprint → this repo, branch `main`. The preview must show `pob2-workbench-worker` as an existing service to **link / update**, not **create**. If it says create, cancel: the name or the workspace didn't match. After linking, the only expected diff is the build filter.
2. **Delete the stray `port` env var** on the service. The server reads `PORT` (uppercase), which Render sets.
3. **PR #25 (Railway):** close it or redirect it, since it contradicts this decision. It's the hosting session's PR, so it isn't touched here.
4. Optional: if someone outside the page starts calling the worker, set `API_TOKEN` (today it's empty and the page sends none).
