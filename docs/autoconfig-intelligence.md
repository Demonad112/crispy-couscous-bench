# PoB2 AutoConfig Intelligence — Architecture, Rules & Assumptions

## Overview
The **PoB2 AutoConfig Intelligence** engine inspects decoded Path of Building 2 builds inside the pinned native LuaJIT `PathOfBuilding-PoE2` engine (`5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1`), discovers native `ConfigOptions` dynamically, extracts active-scope mechanic evidence without trusting imported config/stat inflation, and generates 5 native `ConfigSet` profiles alongside the untouched imported `ConfigSet id="1"`.

## Engine Alignment & Worker Execution
- **Pinned Engine SHA**: `worker/Dockerfile` and `wasm/pob2-data-manifest.json` are aligned to `5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1` (`5b1fd93`). `GET /health` exposes both `pob2_commit` and `pob2_commit_short`.
- **Persistent LuaJIT Daemon**: `worker/server.py` manages a single warm `luajit headless_calc.lua --daemon` process serialized via `threading.Lock()` (keeping RAM well inside Render's 512 MB limit), with `select`-based timeout recovery, automatic crash restart, and a 64-entry SHA-256 LRU cache.
- **Native ConfigTab APIs**: Legacy `build.configTab.input.customMods` mutations have been replaced with native `ConfigTab` `customModsList` blocks, `NewConfigSet()`, `SetActiveConfigSet()`, `BuildModList()`, and `build:SaveDB()` (`ConfigTab:Save()`).

## Dynamic Native Config Catalogue & Value Semantics
`worker/autoconfig_engine.lua` loads `require("Modules.ConfigOptions")` at runtime and classifies every variable's imported state into one of five distinct states:
- `missing`: `input[var] == nil` and no placeholder exists.
- `explicit_false`: `input[var] == false`.
- `explicit_zero`: `input[var] == 0` (note: PoB2's `ConfigTab:BuildModList()` skips `apply()` for `type="count"` when `0`, whereas `countAllowZero`, `integer`, and `float` apply `0`).
- `placeholder_fallback`: `input[var] == nil` with an active `placeholder[var]` or `defaultPlaceholderState`.
- `explicit_value`: explicit non-false, non-zero imported value.

## Active-Scope Evidence Extraction & Clean Baseline Probe
Before classifying mechanics, the engine runs a temporary quest-only probe (`__AutoConfig_CleanProbe__`, immediately deleted afterward) so that:
- Exported `PlayerStat` / `FullDPS` XML attributes and imported `Config` toggles (such as `conditionShockEffect=27`, `overridePowerCharges=5`, `multiplierRage=20`) are **never** treated as proof that a condition is achievable.
- Only enabled `skillsTab.socketGroupList` entries, enabled gems, active `itemsTab` equipped items (`env.player.itemList`), allocated `spec.allocNodes`, and resolved `ModDB`/`calcsEnv` tables are inspected.
- All `quest*` inputs are preserved verbatim across every generated profile.
- `includeInFullDPS` is audited across active socket groups to flag non-concurrent/competing active skills that inflate combined `FullDPS`.

## Mechanic Classification & Decision Rules
Every finding is classified into one of 8 roles: `source`, `dependency`, `amplifier`, `capacity`, `consumer`, `restriction`, `trigger`, or `replacement`.
- **No Dependency-Only Activation**: A condition is never enabled solely because a modifier depends on it or because toggling it raises DPS.
- **Decision Statuses**: `enable`, `disable`, `set-value`, `already-native`, `conditional`, `unknown`, `conflict`, `unsupported`.

### Supported Mechanic Rules
1. **Campaign Quest Rewards (`quest*`) & `resistancePenalty`**: Preserved verbatim across all 5 profiles (`already-native`).
2. **Static Defences**: `conditionHaveEnergyShield` enabled when baseline ES > 0 and modifiers query `HaveEnergyShield`.
3. **Steady Main-Skill Actions**: `conditionUsedSkillRecently`, `conditionAttackedRecently`, `conditionCastSpellRecently`, `conditionHitRecently`, and `conditionLeeching*` enabled when the main skill's native flags/leech mods confirm them.
4. **Crit / Non-Crit Recently**: Modeled via binomial hit probability `1 - (1 - p)^(speed * window)` over 4s (`CritRecently`, `NonCritRecently`) and 8s (`CritInPast8Sec`), requiring >= 85% uptime for sustained activation.
5. **On-Kill Buffs (`conditionKilledRecently`, `conditionKilledShockedLast3Seconds`)**: Enabled in **Mapping** when on-kill triggers/dependencies exist (e.g., `Herald of Thunder`, `Innervate`, `Thrill of the Kill II`), and **explicitly stripped (`false`)** in **Sustained Boss**, **Burst**, and **Defensive**.
6. **Charges (Power / Frenzy / Endurance)**: Distinguishes corpse-dependent generators (`Profane Ritual` without `Unearth`/`Desecrate`/`Sacrifice` -> Mapping-viable only) from non-corpse generators (`Ailith's Chimes` on `Mantra of Destruction`, `Siphoning Strike`, non-corpse item/passive grants). When active consumers (`Charged Staff`, `Falling Thunder`) coexist with rotation-gated generation, **Sustained Boss** caps sustained average charges rather than assuming permanent max cap; **Burst** uses the build's verified maximum.
7. **Rage**: Models on-hit generation (`Rage III`, `MaximumRage`) against active consumers (`Rageforged II` consuming 10 Rage). **Mapping** and **Burst** use build maximum; **Sustained Boss** models conservative sustained average (~65% of max when a consumer is linked).
8. **Combo**: Calibrated from active skill `active_skill_required_number_of_combo_stacks` / `Multiplier:ComboStacksMax` when melee/attack combo builders are present.
9. **Elemental Ailments & Buildup (Shock, Chill, Ignite, Bleed, Poison, Daze, Freeze)**: Uses native main-skill per-hit chance, duration, and `Cannot*` restrictions. Strips hardcoded imported `conditionShockEffect` / `conditionEnemyChilledEffect` overrides so native PoB2 computes target-calibrated magnitudes against `Pinnacle` vs `None`. Never assumes permanent Freeze on Pinnacle bosses.
10. **Profane Ground**: Enabled in **Mapping** when `Profane Ritual` is active; disabled in add-free boss profiles unless a corpse spawner is present.
11. **Defensive Scenario**: Sets `enemyIsBoss = "Pinnacle"`, `EHPUnluckyWorstOf = 2` (unlucky avoidance weighting), enables `conditionBeenHitRecently` when reactive mitigation depends on it, and strips unreliable offensive/on-kill toggles.

## Remaining Unsupported / Unmodeled Mechanics
- **Multi-Skill Rotation Simulation**: PoB2's native calculator evaluates one active skill per pass and sums `includeInFullDPS` linearly; exact time-sliced multi-skill rotation DPS (e.g., alternating `Whirling Assault` -> `Tempest Bell` -> `Storm Wave` -> `Mantra of Destruction` -> `Falling Thunder`) is flagged in `full_dps_audit` rather than simulated outside Lua.
- **Weapon-Swap Buff Carryover**: Inactive weapon sets are ignored by default; temporary buffs carried across weapon swaps require explicit user locks/overrides.
- **Party / Aura-Bot / Minion-Specific Custom Synergies**: Party buffs and niche minion-only conditional mechanics default to `conditional` or `unknown` unless explicitly locked by the user.
- **CustomModifierBlock Emission**: Reserved strictly for verified mechanics unsupported by native PoB2 `ConfigOptions`; standard supported mechanics always use native `ConfigSet` inputs.
