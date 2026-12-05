# AWS replica parity report

## Facts

The target import is `73d29892ff93eb8ee99ac5262b25e2930316459e`. Its tree `acfe249691c5c6b74092fd9eaa27e3393ae0e8a9` is identical to its second parent `ba3a54d254b8f7a9585c844f49bd696dbe377037`, the copied source baseline. This comparison uses the target's Git history. The source remote was outside the final repository scope.

| Area | Baseline evidence | Replica verification |
| --- | --- | --- |
| Layout, responsive CSS, assets, WASM data | index.html, styles.css, wasm/ | CSS and WASM assets match byte for byte. Engine status copy and endpoint wiring are the intentional HTML changes. |
| Import, decode, audit, comparison and exports | js/pob2-decoder.js, js/pob2-diff.js, js/pob2-card-export.js, js/app.js | Core feature logic preserved. |
| Browser calculation and ranking | js/pob2-wasm-worker.js, js/go-deeper.js, tests/unit | JS unit tests passed locally. |
| Native PoB2, calculations, scenarios, cache | worker/server.py, headless_calc.lua | 37 Python unit tests passed. A local LuaJIT run verified five real builds and the Pinnacle scenario. Live reference and AWS parity are pending. |
| AutoConfig | inspect, plan, apply, compare, export | All five native routes returned HTTP 200 locally, including a share-code export. |
| Workbench | review, scan, support_options, compare, apply, verify, parity, evidence | Review, verify, parity and evidence returned the native contract locally. |
| GitHub Pages | Existing Actions upload/deploy workflow | Target Pages settings identify the expected URL. Live site and endpoint validation tracked independently. |

### Local runtime measurements

| Test | Client time |
| --- | ---: |
| First real monk calculation, fresh Python and Lua process | 6.836 s |
| Three cached repeats | 0.004–0.005 s |
| Four different uncached builds | 1.249–1.554 s |

These measurements used local LuaJIT with the AWS worker settings. They do not measure Lambda startup, memory, or billing.

## Interpretation

The baseline uses one PoB2 revision, `5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1`, for all native operations. The WASM game data manifest identifies the same revision. The historical second pin is absent from the baseline Dockerfile. The inherited Render Blueprint was removed from the replica.

The standalone Docker target preserves worker startup behavior. The Lambda stage adds the amd64 Web Adapter, a Lambda-only readiness probe, writable /tmp configuration and deadlines that leave room under the 90-second platform timeout. A cold calculation boots Lua under the existing lock. Lambda-side timeouts and buffered payload limits apply.

## Confidence

High for source-tree identity, preserved engine files and application logic, and the local unit test results. End-to-end confidence depends on the image build, native parity, authenticated AWS invocation and observed Pages behavior. Lambda cold and warm timings, billed duration and peak memory require invocation evidence.

## Action

See [AWS deployment, rollback and cleanup](AWS_DEPLOYMENT.md). Keep the hosted Pages endpoint unset until private validation succeeds and explicit public access is authorized.
