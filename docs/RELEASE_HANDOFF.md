# Public Lua release handoff

The production release is on `main`. Start a fresh chat from this repository and use this file as deployment context. The repository includes the worker, API bridge, infrastructure template, local preview instructions, and public API validation script.

| Component | Production state |
| --- | --- |
| Website | [PoB2 Workbench on GitHub Pages](https://demonad112.github.io/crispy-couscous-bench/) |
| Public API | `https://ta1a3lacbd.execute-api.us-east-2.amazonaws.com/prod` |
| AWS | `us-east-2`, CloudFormation stack `pob2-public-api-test` promoted to the `prod` stage |
| Private worker | `pob2-workbench-aws-test`, with an IAM-protected Function URL |
| Worker image | Repo commit `6c0b0bc`, ECR digest `sha256:b02bcd285b0e4c3e28879a846f626576eaed5b89f8ca1ee5b9077539abbf5528` |
| PoB2 revision | `5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1` in both browser WASM and native LuaJIT |

The website starts with WASM. Native buttons call the same public API unless a visitor configures a worker override. API Gateway calls the bridge Lambda, whose IAM role invokes the private worker. Advisor and compare requests and AutoConfig apply/export use jobs. Pair export and the tested DPS/EHP scenarios return synchronously. The browser retains WASM results and polls queued jobs.

The stage is configured for four requests per second with burst eight, with a shared three-calculation limit. Public limits are 512 KiB of JSON and 384 KiB of decoded XML. Request logs omit build XML. Job results are available for 15 minutes, with a one-day private S3 object lifecycle.

## What passed

- Signed-out Chromium used browser WASM, both Pinnacle level-83 Go deeper cards, and Deep Analysis through job completion. The exported pair downloaded as PoB2 XML.
- The public API returned Workbench review, AutoConfig plan, support options, and calculated gear and support comparisons. A fourth simultaneous uncached calculation received HTTP 429. The three admitted jobs completed.
- An unsigned direct request to the private Function URL received HTTP 403.
- Cold native calculation took 9.2 seconds. Warm uncached Pinnacle requests took 3.6–3.7 seconds. Production Deep Analysis accepted a full shortlist in 0.26 seconds and completed in 19.9 seconds. Pair export took 5.1 seconds. These timings describe the tested fixtures.
- Browser WASM and native LuaJIT matched all 50 compared values over five fixtures at the shared pin. The DoT and minion fixtures returned zero for `TotalDPS`, so that metric did not establish nonzero DoT or minion damage parity.

## How to resume

- Run `python3 scripts/validate_public_api.py https://ta1a3lacbd.execute-api.us-east-2.amazonaws.com/prod` from the repo root to repeat the unsigned API checks.
- See [AWS deployment and rollback](AWS_DEPLOYMENT.md) before changing infrastructure. Pages uses `POB2_PUBLIC_AWS_ENDPOINT` when set, otherwise `aws/pages-api-url.txt`.
- The last known previous worker digest is `sha256:0e833f551ec8b67bfb59a2640d29df2a222dd8c26f46f1ad4b0cb09bb2a5acbe`. It lacks the Advisor operations. Disable the Pages endpoint before rolling back to it.
- For local testing, use the private full-site preview in the [README](../README.md).

[Worker release run](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47606958619) · [Public Pages release run](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47607616791)
