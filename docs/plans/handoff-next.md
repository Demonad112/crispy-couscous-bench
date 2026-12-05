# Handoff: next (after Batch 9)

Paste this into a new chat to continue `docs/plans/render-plan.md` (Batches 9–13, which continue `outline.md` §9). Batch 9 is merged (PR #30, `922aca3`). **Owner decision (2026-12-05): the Lua engine stays on Render's free plan.** The run rules are unchanged: one branch, minimal tests, CI green before squash-merge, and a build-log row per merge. `docs/plans/hosting-*.md`, `docs/adr/0002*`, PR #25 and `claude/hosting-validation` belong to the hosting-validation session. Don't touch them.

## State on `main` (after PR #30, `922aca3`)
- **Render (Batch 9):** `render.yaml` mirrors `pob2-workbench-worker` (`srv-dc8511brjlhs738f2h00`, free, oregon, docker, rootDir `worker`). Its build filter ignores `worker/test_*.py` and `worker/smoke_test.py`, but it only takes effect once the owner links the Blueprint.
  - `/health` returns `warmup {state, ms, boot_ms}` and `recent {n, warm_ms_median, cold_ms_median}` over the last 20 successful POSTs. Successful GET/HEAD `/health` requests aren't access-logged.
  - The URL is defined once: `PoB2LiveEngine.HOSTED_RENDER_ENDPOINT` (`js/live-engine.js`). The e2e uses `RENDER_URL`.
  - `warmUp(endpoint, {maxAgeMs, timeoutMs})` resolves `{ok, status, health}`, never rejects, and caches only successes (4 min by default).
- **Go deeper wake flow:** `withWake` in `js/go-deeper.js` first runs `engineHealth` (a `/health` check inside the 90 s budget), then keeps the 5 s network retry. The phases are connecting, waking, starting and retrying. The `ticker` hint comes from the exported `waitEstimate(health)`.
  - Pre-wake (`prewake`) fires on a build load or level change at Intermediate/Advanced, and on pointerover/focusin of `[data-gd-run]`. It never fires at Beginner, because the free instance-hours are shared with POE2-Intelligence.
- Everything from Batches 1–8 stands (presets in `scenario-presets.md`, levels/insights in `js/levels.js`, ranking check, `validateOverrides`). One PoB2 pin, `5b1fd93`.
- **Measured on Render (2026-12-05, before Batch 10):** cold wake 22.6 s to `/health`; `[warmup] ok ms=39093 boot_ms=24803`.

## Owner steps still open (dashboard; don't do them from a chat)
1. Link the Blueprint (New → Blueprint → this repo). The preview must say link/update for `pob2-workbench-worker`, not create.
2. Delete the stray lowercase `port` env var.
3. Decide PR #25 (Railway), which conflicts with the Render decision.

## Next: Batch 10 — cut the cold boot on 0.1 CPU (measured spike)
1. Baseline (n=3) with the current Dockerfile at `docker run --cpus=0.1 --memory=512m`: time to the first `/health` 200, `[warmup] ok ms= boot_ms=`, and image size.
2. Make the Dockerfile multi-stage, so the final image carries no git or transpiler. Precompile the PoB2 tree to LuaJIT bytecode in place (`luajit -b file file`, after the existing compile check). Check that `dofile`/`loadfile` paths and the `.pob2_commit` read still work.
3. Measure again (n=3). **Ship only if daemon boot drops ≥25%** and smoke, `test_lua_restore` + `test_group_index` (`POB2_FAULT_INJECTION=1`), `test_autoconfig`, `test_workbench` and parity pass. Otherwise, record the numbers in the build log and don't ship.
4. Also time a calc-only warmup (an `/api/calc` op) against today's `autoconfig_apply` warmup. Go deeper uses `/api/calc`. Switch only if it's faster and keeps the cache hot for the calls the page makes.
5. After the merge, confirm on Render from the `[warmup]` log line (MCP `list_logs`, resource `srv-dc8511brjlhs738f2h00`) and `curl https://pob2-workbench-worker.onrender.com/health`.

Then Batches 11 (WASM op tests), 12 (ranking check on every preset + fire-build fixture) and 13 (layers/insights on more cards). The done-when for each is in `render-plan.md`.

## Local environment tricks (cloud sandbox)
- Start Docker: `nohup dockerd > <scratch>/dockerd.log 2>&1 &`.
- Container `git fetch` and plain-http apt fail behind the sandbox proxy. Build from a scratch copy of `worker/`:
  - clone PoB2 on the host (`git init`, `git fetch --depth 1 origin 5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1`, checkout, write `.pob2_commit` = `git rev-parse HEAD`, delete `.git`) into `pob2src/`;
  - replace the Dockerfile's `git fetch` RUN with `COPY pob2src ${POB2_DIR}` and drop `git` from apt;
  - copy `/root/.ccr/ca-bundle.crt` into the context, switch `debian.sources` to https and run apt with `-o Acquire::https::CAInfo=<that CA> -o Acquire::https::Proxy=$HTTPS_PROXY` (read the port from the env; it changes per session);
  - `docker build --network host -t pob2-live-worker .` (about 2–3 min).

  Don't commit any of this; CI uses the real Dockerfile.
- Run e2e from a `git worktree` snapshot of the commit (`node --test tests/e2e/wasm-worker.test.cjs`, ~6 min) so further edits don't change the files under test.
- To record native fixtures, drive the real page with Playwright, route `https://pob2-workbench-worker.onrender.com/**` to `http://127.0.0.1:8080` and save each request/response. Trim the fields the client doesn't read.
- Full local gate: `python3 -m unittest test_server_unit` (in `worker/`), `node --test tests/unit/*.test.cjs`, Playwright e2e, then against the container: `smoke_test.py`, `test_lua_restore` + `test_group_index` (with `POB2_FAULT_INJECTION=1`), `test_autoconfig`, `test_workbench.py`.
- Branch deletes are refused by the proxy. Leave them to the owner.

- Render MCP: workspace `tea-d9hak56q1p3s739ikj8g`. Read-only tools (`list_deploys`, `list_logs`, `get_service`) are enough to verify a deploy. Don't change service settings from a chat; `render.yaml` and the owner do that.

## Open items carried forward
- Tests for the WASM ops `stat_weights`, `passive_top_nodes`, `test_item` and `suggest_upgrade` → Batch 11.
- The ranking check covers the main group and the five `enemyIsBoss`-only presets. Resist and level presets need `workbench_request.overlay` widened → Batch 12.
- Arbiter and T10/T16 bundles: parked until every number has a cited source.
- No committed fire-build fixture → Batch 12.
- Layers and insights cover only the 4 diagnostics cards → Batch 13.
- Intermittent LuaJIT segfault (exit -11) in `test_workbench` verify: seen once (PR #26). It didn't recur on #28 or #30. One CI re-run is allowed.
