# Hybrid upgrade advisor

## Engine audit

The target begins at `b7f963b30a1c12ecd6bb6fa09246020f84eba7d7`. The WASM manifest and native Dockerfile pin PoB2 at `5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1`. The signed AWS baseline reported the same pin. Its resolved image digest was `sha256:0e833f551ec8b67bfb59a2640d29df2a222dd8c26f46f1ad4b0cb09bb2a5acbe`, configured with 2,048 MB, a 90-second function timeout, and `AWS_IAM` Function URL authentication.

| Capability | Browser at baseline | Native at baseline | Advisor |
| --- | --- | --- | --- |
| Build and scenario calculation | Pinned Lua 5.2, selected skills, defence, flask-off stress test and imported configuration parity | Pinned LuaJIT, Workbench profile review and Full DPS scope, AutoConfig and fresh reimport | Shared profile assumptions, scope and mutation code. The browser pass measures selected-skill results. Deep Analysis also measures configured Full DPS. |
| Gems | The support ranker appends compatible supports for the selected group | Comparison replaces a socket and checks candidates for one scope at a time | Actual support socket replacements in the selected group and weapon set. A bounded, deterministic shortlist is available on import, with a longer pass for a chosen socket. Comparable self-cast active swaps are limited to the implemented Fireball/Spark pair. |
| Gear | Typed item test and suggested modifier templates | Occupied-slot edits and verified ranges on equipped rares | Reuses PoB2 parsing, slot compatibility and unambiguous higher rolls on the equipped item. Typed items use the same trial path. |
| Rotation and defence | Per-skill damage plus flask/charm stress results | Per-skill rows and full snapshot metrics | Sustained boss baseline plus supported actions and state changes. Example mechanics include strike-generated Combo for Tempest Bell and a state after spending imported Power Charges. |
| Combined edits | Separate probes | The original compare operation restricts a batch to one gear slot or one support socket | The advisor operation independently recalculates compatible pairs. Edits to the same item slot or skill group conflict. |

Mapping uses normal enemies. Sustained Boss uses the existing generic Pinnacle setting without importing an on-kill bonus by default. The remaining settings are inherited from the build, and explicit Workbench overrides take precedence. The browser and native calculations preserve the selected skill, item, tree and config sets. Rotation comparisons keep enemy configuration fixed. A Tempest Bell row reports the average hit for the selected Bell part. Damage values for different actions describe different snapshots.

Upgrades must improve the current goal and cannot introduce or worsen a measured equipment or reservation deficit. Automatic mode prioritizes an unmet requirement, then weak elemental resistance, then boss damage. The detailed gem results keep the selected skill's damage, per-use output, minion damage or measured utility cost where available. Finisher advice is limited to verified prerequisites. Trigger frequency and fight timing are outside the snapshot model. Generated item targets carry no listing, cost or availability claim.

The browser samples up to 24 candidates by default, and Deep Analysis sends up to eight leading swaps and three candidate pairs. The native advisor rejects unsupported inputs and conflicting edits. Workbench results report calculated rows, rejections and skipped work. The browser retains its completed rows while native calculations run. Each runtime uses its own baseline when ranking because the fast browser path and native Full DPS calculate different scopes. The shared selected-skill damage, defensive outputs and configuration can be compared directly when inputs agree.

## Reproduce the checks

Run these commands in a checkout of this branch. The repo ships the fixture corpus used by the browser and native tests.

```sh
node --test tests/unit/*.test.cjs
(cd worker && python3 -m unittest -v test_server_unit)
docker build -t pob2-hybrid-local worker/
docker run --rm -p 127.0.0.1:8080:8080 pob2-hybrid-local
```

In another shell, run the fixture benchmark and the integration checks.

```sh
python3 scripts/validate_hybrid_advisor.py --url http://127.0.0.1:8080 --wait-ready --all-fixtures
python3 worker/test_workbench.py --endpoint http://127.0.0.1:8080
python3 worker/smoke_test.py http://127.0.0.1:8080 --timeout 120
POB2_LOCAL_NATIVE=http://127.0.0.1:8080 node --test --test-name-pattern='hybrid advisor' tests/e2e/wasm-worker.test.cjs
```

The Playwright check serves the app on loopback, imports the Monk build and tests desktop and narrow-screen layouts. With `POB2_LOCAL_NATIVE` set, it routes native calls to the local worker and verifies a combined result. CI also tests the WASM flow when native access is unavailable. For a manual loopback preview use `python3 -m http.server 8000 --bind 127.0.0.1` and set the browser's Live Engine endpoint to the local worker after configuring the worker's CORS origin for `http://127.0.0.1:8000`.

After the existing main-only OIDC workflow deploys the new image, run the same benchmark through signed Lambda Invoke.

```sh
python3 scripts/validate_hybrid_advisor.py \
  --function pob2-workbench-aws-test --region us-east-2 --all-fixtures
```

Run the first calculation before probing health if collecting cold-start data. Lambda log tails report billed duration and peak memory. The script records wall time, candidate counts, response bytes, invalid requests, cached responses, an independently calculated pair and a fresh PoB2 reimport. See [AWS deployment](AWS_DEPLOYMENT.md) for the signed Function URL check.

## Local results

On the configured Monk, replacing Skull Song with the pinned higher-roll quarterstaff target raised Sustained Boss Full DPS from 1,557,361 to 1,684,718. Pairing it with the Viper Whorl ring target reached 1,709,321 Full DPS and raised EHP from 18,627 to 18,644. A fresh headless PoB2 import reproduced the pair's Full DPS, EHP, physical maximum hit and calculation context. The exported XML preserves untouched item records and uses the inline modifier ranges for new items.

The extended Storm Wave socket check measured Close Combat II at 543,677 selected-skill DPS versus 459,084 with Branching Fissures II under the fixture settings, both at 97 Mana per use. Close Combat scales with proximity. For the rotation, after spending the imported Power Charges, Storm Wave dropped from 459,084 to 359,999 selected-skill DPS. This fixture reported 18,627 EHP and 4,751 physical maximum hit in both states. A controlled variant equipped the pinned Amethyst Charm and marked it active in the same Monk. Turning that charm off cut EHP from 19,917 to 18,627 and chaos maximum hit from 11,484 to 7,086 with the same incoming enemy settings.

The private loopback browser check passed at desktop width and at 390 px. It exercised real WASM import, goal switching, the Monk rotation, native pair verification and the pair export control. Native results took about 19 seconds from the browser request. The constrained test Chromium used a local-storage and canvas substitute for unrelated app features.

| Measured workload | Wall time | Processed | Response |
| --- | ---: | ---: | ---: |
| Chromium loopback WASM, cold browser, automatic scan | 24.60 s | 24 candidates | 455,927 bytes |
| Local LuaJIT, first native calculation | 14.48 s | 2 candidates and 1 pair | 80,817 bytes |
| Local LuaJIT, warm uncached | 16.34 s | 8 candidates and 2 pair requests | 149,771 bytes |
| Local LuaJIT, cached repeat | 0.01 s | Same 8 candidates and 2 pair requests | 149,771 bytes |
| Existing deployed baseline, signed attack calculation | 6.45 s | Stock `/api/calc` | 331 bytes |

The deployed baseline signed attack calculation billed 5,816 ms and used 281 MB peak memory. Those AWS figures describe the existing image. The local timings describe this branch. GitHub rejected branch and blob writes with HTTP 403, so GitHub CI and signed AWS checks of the new image are pending the branch, PR and main-only release workflow.

## Rollback

1. Revert the feature commit through a target-only PR. The default Pages workflow publishes the reverted site after the revert merges.
2. If the native image was published, point the existing function to the previous known-good digest listed above and wait for both Active and Successful. Update the CloudFormation digest parameter as described in [AWS deployment](AWS_DEPLOYMENT.md).
3. Repeat the signed health and calculation checks. Confirm the Function URL still reports `AWS_IAM`. The main-only OIDC trust and private endpoint model are used throughout.
