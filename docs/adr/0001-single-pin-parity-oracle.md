# ADR-0001: Single PoB2 pin, with WASM↔Lua parity as the correctness oracle

Status: accepted (2026-12-05)

## Context
- Workbench ops run on PoB2 `7d6f530`. Everything else (WASM, `/api/calc`, `/autoconfig`, parity) runs on `5b1fd93`.
- Two LuaJIT daemons evict each other, so every tree switch is a cold boot: about 48 s at Render free CPU.
- Native Lua and WASM agree on `5b1fd93` for 206/206 comparable values across 23 builds.
- Saved PoB XML stats follow whichever PoB version the player had. Between the two pins, that means about +9% TotalDPS and −8.9% EHP.

See [lua-validation-report.md](../plans/lua-validation-report.md) §3–4.

## Decision
- Both engines and all native ops run one pin: `5b1fd93`.
- The correctness oracle is WASM↔Lua parity at that pin (0.1 abs / 0.01% rel), not the stats saved in the XML.
- When saved stats diverge, the UI shows a plain-words "your PoB version differs" banner.
- `test_workbench.py` is re-baselined to `5b1fd93`, and its asserts become soft checks.
- `WORKBENCH_DAEMON` is retired.

## Consequences
- Numbers can differ from a player's desktop PoB until they update it. The banner explains why.
- Each pin bump re-baselines the tests once, and the parity tests guard it.
- The second cold boot disappears. One runtime is left to warm and cache.
