# Scenario presets (Batch 8)

Scenario work is on hold. See the [current engine handoff](hybrid-engine-handoff.md) for the next implementation scope and the [scenario candidate catalog](scenario-candidate-catalog.md) for the deferred research. The Batch 8 notes below describe the existing controls.

Specification for the "Go deeper" scenario presets: they replace the Advanced-only boss `<select>` in `js/go-deeper.js` on the EHP card, the main-skill DPS card and the ranking check. Written without the interactive brainstorm (the run was told not to ask questions); every choice below is a default the owner can overrule in review.

## Rules
- **D14:** overrides go through `autoconfig_engine.lua` (`M.validateOverrides`, applied by `M.applyOverrides` on `/api/calc`). A preset is a flat map of PoB `ConfigOptions` keys; nothing else is sent.
- **D21:** PoB-native first. Every preset below uses only `enemyIsBoss`, `enemyLevel` and the enemy resistance options PoB already ships (`ConfigOptions.lua` at pin `5b1fd93`, lines 1978–2177). **Arbiter and T10/T16 map tiers are not shipped.** PoB2 has no tier data, and a bundle needs a cited source for each number. See open questions.
- **D17/D18/D19:** presets stay Advanced-only (below Advanced the controls are hidden and nothing is sent). Each preset carries plain-words copy, shown under the select.
- **Ranking check:** the workbench overlay (`worker/workbench_request.py::overlay`) accepts only `enemyIsBoss` and a few boolean conditions. The ranking check therefore lists only presets whose whole override map is `{enemyIsBoss}` (marked **rank** below). `overlay` is **not widened** this batch; see open questions.

## Presets
`id` is the `<option>` value. The first four ids equal their `enemyIsBoss` value, so the saved scenario control keeps its old values.

| id | Label | Config sent | rank |
|---|---|---|---|
| *(empty)* | Build's saved config | `{}` | yes |
| `None` | Normal monster | `enemyIsBoss: None` | yes |
| `Boss` | Standard boss | `enemyIsBoss: Boss` | yes |
| `Pinnacle` | Pinnacle boss | `enemyIsBoss: Pinnacle` | yes |
| `Uber` | Uber Pinnacle boss | `enemyIsBoss: Uber` | yes |
| `Pinnacle85` | Pinnacle boss, level 85 | `enemyIsBoss: Pinnacle`, `enemyLevel: 85` | no |
| `Unresisted` | Unresisted enemy (0% resists) | `enemyIsBoss: Pinnacle`, `enemyFire/Cold/LightningResist: 0` | no |
| `CappedRes` | Heavily resistant boss (75% resists) | `enemyIsBoss: Pinnacle`, `enemyFire/Cold/LightningResist: 75` | no |

The existing free "Enemy level" number input stays; when filled it overrides the preset's own `enemyLevel`. Types check against `validateOverrides`: `enemyIsBoss` is a `list` (value matched exactly), `enemyLevel` is `count`, the resist keys are `countAllowZero`; all accepted. Chaos resistance is left alone on purpose: the presets are about the three elements PoB's boss tiers scale.

## Beginner copy
Shown under the select when a preset is chosen (the same text lives in `PRESETS[].copy`).
- **Build's saved config:** Uses the enemy settings saved in your build, so the numbers match what you see in Path of Building.
- **Normal monster:** An ordinary map monster. Good for judging how fast you clear and how you hold up in regular maps.
- **Standard boss:** A regular boss: +30% elemental resistances, more armour and evasion than a monster. Expect less damage dealt than on a normal monster.
- **Pinnacle boss:** An endgame Guardian or Pinnacle boss: +50% elemental resistances and it hits harder and penetrates. The usual test for "can I beat this fight?".
- **Uber Pinnacle boss:** The hardest tier: Pinnacle resistances, tougher defences, 70% less damage taken, and the biggest hits. If you survive this, you survive anything.
- **Pinnacle boss, level 85:** A Pinnacle boss at the maximum enemy level (85). It is harder to evade and hits harder than the level the game assumes for your character.
- **Unresisted enemy:** A Pinnacle boss with its resistances stripped to 0%. Shows how much of your damage the boss's resistances are eating; fire, cold and lightning builds gain the most.
- **Heavily resistant boss:** A Pinnacle boss pushed to the resistance cap. Shows how well your damage holds up when the target soaks up your element; penetration matters here.

The result line reuses the preset's words ("Against a Pinnacle boss: −12.0% DPS."); a manual level appends "at enemy level N".

## Measured effect (native `/api/calc`, pin `5b1fd93`)
Percentages are vs the build's saved config. The corpus builds are saved as Pinnacle, so `Pinnacle` reads 0%. Main skill = group 1, `combined_dps`.

| Preset | EHP (all builds) | Fire build DPS (Fireball) | Monk DPS (Quarterstaff Strike) |
|---|---|---|---|
| Normal monster | +5.6% | +67.9% | +1.7% |
| Standard boss | +2.6% | +33.5% | +1.6% |
| Pinnacle | 0% | 0% | 0% |
| Uber | −2.9% | −70.0% | −69.9% |
| Pinnacle, level 85 | −3.1% | −0.0% | −0.3% |
| Unresisted | 0% | +67.9% | +1.3% |
| Heavily resistant | 0% | −42.0% | −17.0% |

Reading: boss tier moves EHP through enemy damage and accuracy, and moves DPS through enemy resistance, armour and the Uber 70% damage taken reduction. Enemy resistance presets change DPS only, never EHP (resistances on the enemy don't change what hits you). They mainly matter for builds whose damage is elemental.

## Fixtures
- **Fire build for resist overrides:** the corpus has no fire build (all five `corpus/*.code.txt` decode to the same Invoker Monk). Derive one: decode `corpus/attack.code.txt`, replace the group-1 main gem with `gemId="Metadata/Items/Gem/SkillGemFireball" nameSpec="Fireball" skillId="FireballPlayer" variantId="Fireball"` and delete the `Heavy Swing` support. Fireball scales 1,210 DPS (Pinnacle) → 1,851–2,032 (0% fire res) → 702 (75% resists), so it proves resist overrides reach the calc. Not committed: no test needs it (one e2e only, per the run rules).
- **Page e2e (committed):** one test picks a preset, asserts the request's `overrides` equal its map and that its beginner copy appears.
- **Recorded fixtures:** `sample-calc.json` and `ranking-check.json` keep their shapes, so they are not re-recorded.

## Open questions
1. **Arbiter / T10 / T16 bundles.** Not shipped: no cited source for the per-tier numbers is in the repo. If wanted, add as `tests/fixtures/` or `data/` JSON with a citation per number and a version, then map each to `enemyLevel` + resist keys.
2. **Ranking check on resist presets.** Needs `overlay` (and the Lua `workbench.lua` overlay path) to accept `enemy*Resist` and `enemyLevel`. Not widened: no preset needs it for correctness, and the ranking check still answers "which support first" for the boss tiers.
3. **Resist presets on non-elemental builds.** A physical or chaos build sees ~no change; the beginner copy says "elemental builds gain the most". Could be hidden by main-skill damage type later.
4. **Is Pinnacle +50% on top of a 75% preset?** PoB lets config resist raise the enemy max; `enemyMaxResist` (check) pins it at 75. Left unset, matching the PoB UI default.
