# PoB2 In-Browser WebAssembly (WASM) Lua Engine — Architecture Blueprint

## 1. Executive Summary

This blueprint defines the 100% client-side WebAssembly Lua runtime embedded into **PoB2 Build Studio** (`Demonad112/POB2-workbench`) so visitors get authentic `PathOfBuildingCommunity/PathOfBuilding-PoE2` calculations—per-skill `--groups` `TotalDPS` vs. `CombinedDPS` (`showAverage`), live-vs-XML defence deltas, Flasks & Charms OFF stress-testing, and What-If custom-modifier simulations—directly inside a browser Web Worker with zero server, zero cost, and zero user configuration.

---

## 2. Lua Runtime Selection for WebAssembly

### Why Not LuaJIT Directly in WASM?
WebAssembly enforces strict W^X (Harvard architecture: code tables cannot be dynamically written as executable native x86/ARM machine code at runtime), so LuaJIT's tracing JIT compiler cannot emit native code inside a browser WASM sandbox. Running LuaJIT in pure interpreter mode still requires platform-specific DynASM assembly backends not portable to WASM.

### Static Audit of `PathOfBuildingCommunity/PathOfBuilding-PoE2`
An automated scan of all 1,004 Lua files across `src/HeadlessWrapper.lua`, `src/Launch.lua`, `src/Modules/`, `src/Classes/`, `src/Data/`, `src/TreeData/`, and `runtime/lua/` revealed:

| Language / API Feature | Hits in PoB2 | Files | Impact on Runtime Choice |
|---|---:|---:|---|
| `goto` / `::label::` | 44 / 22 | 12 / 11 | **Blocks vanilla Lua 5.1** (LuaJIT backported `goto` from Lua 5.2) |
| Global `unpack(...)` | 155 | 25 | Requires `LUA_COMPAT_ALL` (or `unpack = table.unpack`) |
| `bit.*` (`band`, `bor`, `lshift`, ...) | 55 | 18 | Requires LuaJIT-compatible signed 32-bit C `bit` module |
| `Deflate` / `Inflate` | 15 | 8 | Requires C `zlib` bindings (zlib + gzip headers) |
| `lua-utf8` (`require('lua-utf8')`) | 22 | 3 | Requires `lua-utf8` preload shim |
| `loadstring` | 2 | 2 | Requires `LUA_COMPAT_ALL` |
| `jit.*` (`jit.opt.start`, `sha2.lua`) | 3 | 2 | Guarded or trivial no-op shim |
| `setfenv` / `getfenv` | 0 | 0 | No Lua 5.1 environment-manipulation blockers |
| `require('ffi')` | 0 | 0 | Zero LuaJIT FFI dependencies in headless path |
| `table.new` / `table.clear` | 0 | 0 | Not required |

### Runtime Comparison

| Candidate | Compatibility with PoB2 | Pros | Cons | Decision |
|---|---|---|---|---|
| **Custom Lua 5.2.4 + `LUA_COMPAT_ALL` via Emscripten** | **Full** (`goto` + `unpack` + `loadstring` + C `bit`/`zlib`) | Zero JS-interop overhead in hot calculation loops; tiny binary (~300 KB); native `MEMFS`; matches proven [atty303/pob-web](https://github.com/atty303/pob-web) approach | Requires C bridge (~250 LOC) and reproducible Emscripten build script | **Selected** |
| **Lua 5.1.5 via Emscripten** | **Broken** (44 `goto` statements in `CalcSetup.lua`, `CalcPerform.lua`, `Build.lua`, `Data.lua`) | Native `unpack` / `loadstring` | Fails to parse PoB2 without patching 12 upstream PoB2 files | Rejected |
| **Wasmoon (Lua 5.4)** | **Broken** (drops `unpack`, `loadstring`, `module`, `bit`; Lua 5.4 integer/float coercion differences) | Prebuilt npm package | Breaks PoB2 compatibility; JS bridge overhead per call | Rejected |
| **wasmoon-lua5.1** | **Broken** (Lua 5.1 lacks `goto` + missing C `zlib`/`bit` bindings) | Prebuilt 5.1 VM | Same `goto` blocker as vanilla Lua 5.1 | Rejected |

---

## 3. C Bridge & Host Shims (`pob2_wasm_bridge.c`)

Compiled directly with `lua-5.2.4` (`-DLUA_COMPAT_ALL -O2`) and Emscripten's `-sUSE_ZLIB=1`:

- **`bit` library** (`_G.bit` & `package.loaded["bit"]`): Signed 32-bit two's-complement implementations of `tobit`, `bnot`, `band`, `bor`, `bxor`, `lshift`, `rshift`, `arshift`, `rol`, `ror`, `bswap`, `tohex` matching LuaJIT's `bitop`.
- **`Deflate(data, isGzip)` / `Inflate(data)`**: Native C `zlib` bindings supporting both standard zlib (`windowBits = 15`) and gzip (`windowBits = 15 + 16`) with automatic header detection (`windowBits = 15 + 32`).
- **`GetTime()`**: Monotonic millisecond timer backed by `emscripten_get_now()`.
- **`lua-utf8` preload**: Pure-Lua UTF-8 string module preloaded in `package.preload["lua-utf8"]` covering `reverse`, `gsub`, `find`, `sub`, `len`, `lower`, `upper`, `byte`, `char`.
- **`_SimpleGraphic.def.lua` & `HeadlessWrapper.lua`**: Executed unmodified from the mounted PoB2 virtual filesystem (`/pob2/src`), with `lcurl.safe` bypassed just as in upstream `HeadlessWrapper.lua`.
- **Persistent `lua_State`**: Initialized once per Web Worker lifecycle (~1–2s cold boot), then reused across subsequent `calc`, `what_if`, and `flasks_off` runs (~100–300 ms per recalculation), with `pob2_gc()` (`LUA_GCCOLLECT`) invoked after each job.

---

## 4. PoB2 Asset Audit, Packaging & Caching Strategy

### Asset Strip Audit
Raw `PathOfBuildingCommunity/PathOfBuilding-PoE2` is ~442 MB, dominated by `src/TreeData/*/*.dds.zst` (312 MB) and `.png` sprite sheets (47 MB) plus `src/Assets/` and `src/Export/`. Stripping all textures, art, fonts, export scripts, and duplicate `tree.json` files leaves only headless-required `.lua` sources (`src/*.lua`, `src/Modules/`, `src/Classes/`, `src/Data/`, `src/TreeData/**/tree.lua`, `src/TreeData/legion/tree-legion.lua`, `runtime/lua/`):

- **File count**: 1,010 `.lua` files
- **Uncompressed size**: 37.57 MB (`src/Data` 23.25 MB, `src/TreeData` 9.69 MB, `src/Modules` 2.53 MB, `src/Classes` 1.73 MB, `runtime/lua` 0.32 MB)
- **Compressed bundle (`wasm/pob2-data.tar.gz`, gzip -9)**: **~4.7 MB**
- **WASM runtime (`wasm/pob2-lua.wasm` + `wasm/pob2-lua.js`)**: **~0.35 MB**
- **Total first-load download**: **~5.0 MB** (well below GitHub's 100 MB per-file limit and fast over standard broadband).

### Caching Strategy
1. `js/pob2-wasm-worker.js` fetches `wasm/pob2-data-manifest.json` (contains bundle version hash & byte size) and checks browser **Cache Storage** (`caches.open('pob2-wasm-cache-v1')`).
2. On cache miss, the worker streams `wasm/pob2-data.tar.gz` via `response.body.getReader()`, posting real byte-level download progress (`0–60%`), stores the response in Cache Storage, decompresses via native `DecompressionStream('gzip')` (with `pako` fallback), unpacks the TAR entries into Emscripten `MEMFS` (`60–85%`), and boots `HeadlessWrapper.lua` (`85–100%`).
3. On repeat visits, the cached `.tar.gz` loads from local browser storage in **<1 second** with zero network transfer.

---

## 5. Web Worker Message Protocol (`js/pob2-wasm-worker.js`)

All messages use a structured `{ id, type, ... }` envelope:

### Main Thread -> Worker
- `{ id, type: 'init' }` — Download/load cached bundle, mount `MEMFS`, initialize `HeadlessWrapper.lua`.
- `{ id, type: 'calc', xml, whatIfMods?: string[], flasksOff?: boolean }` — Load build XML, compute per-skill `--groups`, live defences, and optional What-If deltas (or unbuffed Flasks & Charms OFF recalculation).
- `{ id, type: 'clearCache' }` — Purge Cache Storage entry for forced refresh.

### Worker -> Main Thread
- `{ type: 'progress', stage: 'download'|'unpack'|'boot'|'ready', percent: 0..100, loadedBytes?, totalBytes?, message }`
- `{ id, type: 'ready', pob2Version, bootMs, cached }`
- `{ id, type: 'result', data: { groups, defences_live, what_if_results, flasks_off_defences? }, calcMs }`
- `{ id, type: 'error', error: string }`

---

## 6. Zero-Config UX & Fallback Design

1. **Instant Static Decode First**: Pasting or uploading a PoB2 share code continues to decode and render the full Build Codex instantaneously via `js/pob2-decoder.js` (0 ms wait).
2. **Zero-Config WASM Default**: Clicking **Run Live Calc**, running **What-If Simulator**, or toggling **Stress-Test: Flasks & Charms OFF** on the Boss Readiness tab automatically initializes the in-browser WASM worker with a clean progress bar (`Loading PoB2 WASM Engine… ~4.7 MB — cached locally after first run`).
3. **Optional External Worker Override**: Power users running a self-hosted LuaJIT Docker/Fly.io worker can still configure an external endpoint under **Live Engine Settings -> Advanced (External HTTP Worker)**; leaving it blank uses the built-in WASM engine.
