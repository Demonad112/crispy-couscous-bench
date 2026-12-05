# AWS replica parity report

## Facts

The target import `73d29892ff93eb8ee99ac5262b25e2930316459e` and its second parent `ba3a54d254b8f7a9585c844f49bd696dbe377037` share the exact Git tree `acfe249691c5c6b74092fd9eaa27e3393ae0e8a9`. The parent is the copied source baseline verified from the target repository. The original repository and its Render deployment were outside the final write scope.

- [Target implementation PR #1](https://github.com/Demonad112/crispy-couscous-bench/pull/1)
- [AWS image build, deployment and signed URL validation](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47531725577)
- [Application tests](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47531731157)
- Image build commit `68a820341951607d138b8b21508acf350c8e29cf`
- Active image `sha256:0e833f551ec8b67bfb59a2640d29df2a222dd8c26f46f1ad4b0cb09bb2a5acbe`. Rollback image `sha256:846b56d216b05d110be665e07c14a9d7b9c2aa403a70b6af05ee308a62601171`.
- [Private Function URL](https://giceclraeto43y2juvwrsdczeq0lsxrk.lambda-url.us-east-2.on.aws/) in us-east-2, AWS_IAM and buffered. The deployment check observed HTTP 403 unsigned and HTTP 200 signed, with the Pages origin in the CORS header.
- [GitHub Pages target](https://demonad112.github.io/crispy-couscous-bench/). Pages uses the original browser engine. The hosted AWS endpoint remains private at the owner's direction.
- AWS Free plan active through April 20, 2027, subject to credit depletion. Initial credits were US$116.28. The post-deploy API showed US$136.28 and US$0 reported spend in the existing budget. The budget sends an email above US$0.01 actual spend. Billing can lag.

| Area | Baseline behavior | Replica verification |
| --- | --- | --- |
| UI, responsive CSS, assets and WASM data | Static GitHub Pages, local WASM by default | CSS and WASM assets are byte-identical. Browser and WASM integration suite passed. Engine status copy and target endpoint are the intended visible changes. |
| Import, decoding, audit, build comparisons and exports | Existing build inspection, diagnostics and exports | Core feature logic retained. Decoder, build-diff and engine assets are byte-identical. |
| Native calculations and scenarios | Python HTTP wrapper and pinned LuaJIT | AWS matched the complete normalized outputs of five fixtures and a Pinnacle scenario from the copied runtime. The same local outputs matched live Render under the comparison script's numerical tolerance. |
| AutoConfig | Inspect, plan, apply, compare and export | The restricted Docker test passed all five routes. AWS apply matched the local result exactly after removing timing fields. Local inspect, plan, apply and export matched Render. Render returned 504 for compare, so its output could not be compared. |
| Workbench and ranking | Review, scan, support options, compare, apply, verify, parity and evidence. Browser scenario ranking has separate tests. | Workbench integration and browser ranking checks passed. All eight operations returned their contracts on authenticated AWS. Review matched the complete local native result. Render returned 504 on the live review comparison. |
| HTTP, cache and recovery | Existing request/response shapes, validation, CORS, warm LuaJIT daemon and LRU cache | Restricted Docker CI verified native execution and restarted the killed daemon using an uncached request. Authenticated Lambda returned health 200, preflight 204 and invalid build 400 with a single Pages CORS header. Unsigned browser preflight to the private URL is outside the chosen access model. |

### Actual Lambda timings

Cold trials started with a calculation and no health prewarming. All three included Lambda `Init Duration`. Wall time includes the authenticated client request. The first two trials used the rollback image. The third used the active release image.

| Trial | Wall time | Init | Billed | Peak memory |
| --- | ---: | ---: | ---: | ---: |
| First deployment, first calculation | 12.505 s | 3344.51 ms | 11960 ms | 303 MB |
| Fresh published version 1 | 7.756 s | 180.81 ms | 7171 ms | 335 MB |
| Active release image after code update | 7.881 s | 408.54 ms | 6927 ms | 320 MB |
| Seven measured warm cache hits | 0.268–0.784 s | — | 5–6 ms | 320–335 MB |
| Four warm uncached builds, active image | 1.498–1.938 s | — | 1262–1611 ms | 328–348 MB |
| Uncached Pinnacle scenario, active image | 3.402 s | — | 3220 ms | 353 MB |

The highest Lambda memory reading across all API validation was 355 MB. The separate local test measured 6.836 s for the first calculation, 0.004–0.005 s for cache hits and 1.249–1.554 s for four new builds.

## Interpretation

The copied baseline uses the single upstream revision `5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1` for all native operations and the WASM manifest. Its Dockerfile contains no separate Workbench pin. The Lambda image preserves those inputs and the native Lua sources. Intentional changes include a pinned amd64 Lambda Web Adapter stage, a dedicated readiness probe, writable /tmp, Lambda runtime limits, worker endpoint configuration and status copy, the removed Render Blueprint, Infrastructure as Code, and target-only GitHub Pages and deployment automation. The AWS account only permits the selected workload in us-east-2. The concurrency quota of 10 prevents reserving one slot under Lambda's unreserved-capacity rule.

## Confidence

High for baseline tree identity, pinned native execution, the calculated fixture outputs, runtime benchmarks, private URL access and the tested UI workflows. Render timed out on Workbench review and AutoConfig compare during live comparisons. The authorized IAM-only URL requires signed requests, so the public Pages frontend cannot invoke it directly.

## Action

See [deploying, validating, rolling back and cleaning up](AWS_DEPLOYMENT.md). Keep the hosted Pages endpoint unset for IAM-only operation. The deployment role's ongoing trust is scoped to the target main branch.
