# PoB2 Workbench on AWS

The replica uses project GitHub Pages, an AWS Lambda Function URL, Lambda Web Adapter 1.1.0, and the existing native Python HTTP server and persistent LuaJIT daemon. The in-browser WASM engine stays the default for its original calculation paths. The native routes require a configured worker.

## Account and configuration

| Item | Setting |
| --- | --- |
| Region | us-east-2. The account service control policy denies Lambda and ECR discovery in us-east-1. |
| ECR | Private `pob2-workbench-aws-replica`, immutable commit tags and digest deploys, AES-256 |
| Function | `pob2-workbench-aws-test`, x86_64, 2048 MB, 90 s, 512 MB ephemeral storage |
| Concurrency | On demand. The account quota is 10, below Lambda's required 100 unreserved units. |
| Network | No VPC or NAT gateway. Buffered Function URL, AWS_IAM authentication |
| Runtime | 8080, dedicated /readyz probe returning HTTP 200 only if runtime prerequisites pass, /health retains the existing schema |
| Logs | `/aws/lambda/pob2-workbench-aws-test`, seven-day retention |
| Browser CORS | `https://demonad112.github.io`. The Python worker owns CORS headers. |
| Cold start | The first native request starts Lua and waits on the existing bounded handshake. Lua boot 25 s, calculation 55 s, lock wait 5 s. The startup sample job is disabled in Lambda. Subsequent invocations may reuse the daemon and cache. |
| Storage | Image root is read-only on Lambda. HOME, temporary files and scratch XML resolve to /tmp. |

The initial AWS check reported an active Free plan, US$116.28 in remaining credits, plan end April 20, 2027, and zero actual spend. The existing monthly budget has a US$1 limit and an actual-spend email notification above US$0.01. The account's Free plan prevents out-of-pocket charges during the plan. The budget is a notification. Check the remaining balance and plan state in Billing and Cost Management before bootstrapping, extending, or exposing this worker. ECR image storage, Lambda requests/duration, CloudWatch ingestion/storage, and internet egress can consume credits when applicable. The same-region ECR and Lambda placement avoids a cross-region image path. Avoid premium ECR scanning and keep only the active and rollback digests after validation.

## Bootstrap and deploy

1. Confirm the active Free plan, positive credit balance, credits expiration, budget subscription and relevant service availability. Use us-east-2. Preserve the pre-existing ECR repository named `pob2-workbench`.
2. Use the account's GitHub IAM OIDC provider for `https://token.actions.githubusercontent.com` with audience `sts.amazonaws.com`. Use this repository’s immutable OIDC subject including its owner and repository IDs. Deploy `aws/registry.yml` as stack `pob2-aws-replica-registry` with the provider ARN and IAM capability. The workflow uses this target’s provisioned role ARN out of the box. Set `POB2_AWS_DEPLOY_ROLE_ARN` to the stack output if you recreate the registry stack.
3. The AWS worker workflow always builds and exercises the image on PRs. Dispatch AWS worker from main with `publish=true`. Only main is trusted for ongoing deployments. The workflow checks the account's plan, publishes a single-platform immutable tag with attestations disabled, and reports the image digest. Its AWS role can publish images and update/invoke only the named worker.
4. For first install, deploy `aws/function.yml` as stack `pob2-aws-replica-function` with the digest from CI and IAM capability. Record the resolved digest, check Active and Successful, and run authenticated validation. Subsequent releases can update the image by digest through Actions. Record the digest in the CloudFormation stack parameter for consistent future updates.
5. Verify the Function URL with a SigV4 signer and a same-account identity allowed both `lambda:InvokeFunctionUrl` and `lambda:InvokeFunction`. Deploy the frontend with Settings → Pages → GitHub Actions. The Pages workflow reads `POB2_PUBLIC_AWS_ENDPOINT`; leave it unset for the IAM-only verification. The checked-in configuration deliberately has an empty endpoint. Never embed credentials in Pages.
6. A browser using the existing anonymous frontend cannot call IAM-only Lambda. Public access requires separate explicit approval and verified cost controls. For a separately authorized public release, use URL-scoped permissions for both invocation actions, verify positive and negative access cases, set the Pages variable, redeploy, and check real browser preflight and native calls. CORS alone does not authorize access.

## Validation

Use the pinned, bundled build corpus. This command uses authenticated Lambda Invoke and verifies real response fields:

    python3 scripts/validate_aws_worker.py --function pob2-workbench-aws-test --require-cold --warm 4 --suite --baseline https://pob2-workbench-worker.onrender.com

Run the first calculation against at least three fresh execution environments with no health calls beforehand. Use three distinct qualified versions created after controlled configuration changes if needed. Require `Init Duration` in each invocation's log tail. Record client seconds, `Max Memory Used`, billed duration, and the resolved image digest. Use CloudWatch logs to verify the daemon startup, warm cache hits and distinct environments. Remove benchmark versions afterwards. Use `--url` for unsigned HTTP on a local container or a separately approved public Function URL. Use a SigV4-capable client separately for the private URL path.

## Rollback and cleanup

Unset the Pages endpoint variable and redeploy Pages to disable browser access. Switch the function to the previous known-good ECR digest, wait for Active/Successful and validate with authenticated Invoke. Update the stack's digest parameter to match. Revert the target release through a new PR if necessary. In the AWS Console, check Billing → Free Tier, Credits and Budgets, and CloudWatch → Log groups → the worker log group.

For full teardown, delete the dedicated function stack and benchmark versions first. Remove the tested digest and other project-only images from the dedicated ECR repo, then delete the registry stack. Delete the GitHub OIDC provider only after verifying that no remaining IAM role relies on it. Remove the repository's AWS variables and review the budget and credits. The original Render worker and the unrelated ECR repository are outside teardown scope.

## References

- [Lambda Web Adapter](https://github.com/aws/aws-lambda-web-adapter)
- [Lambda container requirements](https://docs.aws.amazon.com/lambda/latest/dg/images-create.html)
- [AWS Free plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html)
- [Function URL authorization](https://docs.aws.amazon.com/lambda/latest/dg/urls-auth.html)
- [ECR pricing](https://aws.amazon.com/ecr/pricing/) · [Lambda pricing](https://aws.amazon.com/lambda/pricing/) · [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/)

## Public calculation API

The browser uses an API Gateway HTTP API in us-east-2. Its bridge Lambda invokes the existing worker through the Lambda Invoke API with an IAM role. The worker Function URL keeps AWS_IAM authentication. GitHub Pages injects the production API URL from `POB2_PUBLIC_AWS_ENDPOINT` or, if unset, `aws/pages-api-url.txt`. The native endpoint stays optional and the browser still starts with WASM.

Render the infrastructure with `python3 scripts/render_public_api.py`. Deploy the rendered template with IAM capability using `StageName=test` first. Use `scripts/validate_public_api.py <ApiUrl> --quick --quick-to-deep` against the test stack output. When updating production, explicitly set `AsyncCalculations=advisor,compare,verify,/autoconfig/apply,/autoconfig/export`, because an existing stack can retain its previous parameter value. Fresh verification starts a separate LuaJIT process, so the bridge queues it. A queued request returns HTTP 202 and an opaque job ID. The browser polls `GET /jobs/{id}` and retrieves the normal worker response when it completes. A visitor can retry a failed calculation or stop waiting while keeping browser results visible.

The API accepts decoded PoB2 XML up to 384 KiB within a JSON body up to 512 KiB. Stage throttling targets four requests per second with a burst of eight. A shared lease table admits at most three public calculations at a time. The production Pages origin is allowed by CORS. Request logs record route, status and latency. Job results, including exported XML when requested, are stored in a private encrypted bucket. The job ID can retrieve a result for 15 minutes and the bucket expires objects after one day.

To roll back browser access, unset the endpoint repository variable if present, clear `aws/pages-api-url.txt`, and redeploy Pages. To disable the endpoint immediately, remove the production API stage. To roll back the worker image, update the existing Lambda to the previous tested immutable digest and wait for Active and Successful. Keep the Function URL authenticated throughout.
