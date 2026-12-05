# PoB2 Workbench: glossary

| Term | Meaning |
|---|---|
| **Quick result** | A number computed by the browser WASM engine (Lua 5.2 in a Web Worker). It's the default and shows instantly. |
| **In-depth result** | The same metric recomputed by the native LuaJIT worker, optionally under a Scenario. It takes up to ~45 s. |
| **Go deeper** | The per-card action that turns a Quick result into an In-depth result. It's offered only on paired cards: EHP, skill DPS, ranking check, validation. |
| **Scenario** | An enemy setup applied to a recalculation, e.g. the `enemyIsBoss` tier (None / Boss / Pinnacle / Uber) plus enemy level. |
| **Level** | The player-chosen detail depth (Beginner / Intermediate / Advanced). It decides which explanation layers are open by default. |
| **Parity** | WASM and native Lua agree on the same build at the same PoB2 pin, within 0.1 absolute or 0.01% relative. This is the correctness oracle. |
| **Pin** | The single PoB2 commit both engines run: `5b1fd93`. |
