# Public Lua release handoff

The Quick-to-Deep release is on `main`. The repository includes the worker, API bridge, infrastructure template, local setup, and signed-out release checks.

| Component | Production state |
| --- | --- |
| Website | [PoB2 Workbench on GitHub Pages](https://demonad112.github.io/crispy-couscous-bench/) |
| Pages feature release | `019877a` · [Pages deployment](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47634545651) |
| Public API | `https://ta1a3lacbd.execute-api.us-east-2.amazonaws.com/prod` |
| Public bridge | `us-east-2`, CloudFormation stack `pob2-public-api-test`, `prod` stage, repo commit `b54d5c6` |
| Private worker | `pob2-workbench-aws-test`, with an IAM-protected Function URL |
| Worker image | Repo commit `a109fbc`, ECR digest `sha256:b9d894c8d73a9fb282d1c3a4fe8ad8030fa4f8fbb8afdc357a3a8b68d002c821` · [Worker release](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47633708716) |
| PoB2 revision | `5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1` in both browser WASM and native LuaJIT |

Quick calculations start and stay in browser WASM. Go deeper uses the public API or the visitor's configured native worker. API Gateway calls the bridge Lambda, whose IAM role invokes the private worker. The `AsyncCalculations` setting is `advisor,compare,verify,/autoconfig/apply,/autoconfig/export`. The bridge also queues `/api/calc` requests with What-If modifiers so a supported batch can finish past API Gateway's 30-second limit. Pair export and ordinary DPS and defence calculations return synchronously. The browser keeps Quick visible while polling.

The stage is configured for four requests per second with burst eight, with a shared three-calculation limit. Public limits are 512 KiB of JSON and 384 KiB of decoded XML. Request logs omit build XML. Job results are available for 15 minutes, with a one-day private S3 object lifecycle.

## Verification

- The signed-out production browser started in WASM, completed queued fresh verification and the selected upgrade pair, then downloaded and reimported the pair as PoB2 XML. The unsigned API smoke also verified the queued 20-modifier What-If batch and synchronous Pinnacle damage and defence. [Production smoke run](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47634970468)
- Local testing passed 14 browser checks, 53 unit checks, and 44 native Workbench checks. The same-origin Docker site started in WASM and completed a fresh LuaJIT verification.
- Both engines matched at PoB2 `5b1fd93` with the same build context and skill scope. The earlier audit matched 50 values across five builds. The release checks also verified nonzero Full DPS of 116.46 for Contagion and 32.32 for Raise Zombie with each skill scoped on its own.
- The test API returned queued fresh verification and all 21 rows for a 20-modifier What-If request, including the combined result. The existing signed-out Pages client also completed queued verification against the test API. [Test-stage smoke run](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47634243456)
- The worker release verified the IAM-protected Function URL and confirmed HTTP 403 for an unsigned direct request. The previous production validation also verified Workbench review, AutoConfig plan, gear and support comparisons, and the public calculation limit. [Previous production release](https://github.com/Demonad112/crispy-couscous-bench/actions/runs/47607616791)

## Operations and rollback

- Dispatch `CI` with `public_api_url` set to `https://ta1a3lacbd.execute-api.us-east-2.amazonaws.com/prod` to rerun the API and browser smoke checks.
- In the signed-out browser smoke log, **Pages assets** covers the page, its scripts and stylesheets, and the hosted endpoint configuration. **Browser WASM** covers build import and Quick startup before any AWS calculation is submitted. **AWS job polling** covers queued verification and the selected upgrade pair. Look for the job ID, elapsed time, and last poll status in the log. The API check also exercises the queued What-If batch and logs the ID, duration, and final HTTP status of each job.
- Pages uses `POB2_PUBLIC_AWS_ENDPOINT` when set, otherwise `aws/pages-api-url.txt`. Clear both and redeploy Pages for WASM-only operation. [AWS deployment and rollback](AWS_DEPLOYMENT.md)
- To restore the previous production worker, use digest `sha256:b02bcd285b0e4c3e28879a846f626576eaed5b89f8ca1ee5b9077539abbf5528`. To restore the previous bridge, render the template from `c09b31e` and use `AsyncCalculations=advisor,compare,/autoconfig/apply,/autoconfig/export`. Keep the Function URL IAM-protected.
- For local testing, use the private full-site preview in the [README](../README.md).
