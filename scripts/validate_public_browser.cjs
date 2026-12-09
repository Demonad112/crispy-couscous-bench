const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { inflateSync } = require('node:zlib');
const { chromium } = require('playwright');

const SITE = 'https://demonad112.github.io/crispy-couscous-bench/';
const PIN = '5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1';

async function importBuild(page, value) {
  await page.locator('#codeInput').evaluate((input, text) => { input.value = text; }, value);
  await page.locator('#btnDecode').evaluate((button) => button.click());
}

async function step(name, check) {
  console.log(`Checking ${name}`);
  try {
    await check();
  } catch (error) {
    throw new Error(`${name} failed: ${error.message}`, { cause: error });
  }
  console.log(`Passed ${name}`);
}

async function checkPages(page, api, site) {
  const failedAssets = [];
  const isAsset = (request) => ['script', 'stylesheet'].includes(request.resourceType());
  const onResponse = (response) => {
    if (isAsset(response.request()) && response.status() >= 400) {
      failedAssets.push(`${response.status()} ${response.url()}`);
    }
  };
  const onRequestFailed = (request) => {
    if (isAsset(request)) failedAssets.push(`${request.failure().errorText} ${request.url()}`);
  };
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);
  try {
    const response = await page.goto(`${site}?release-smoke=${Date.now()}`, { timeout: 30_000 });
    assert.ok(response?.ok(), `Pages returned HTTP ${response?.status()} for ${site}`);
    assert.ok(failedAssets.length === 0, failedAssets.join('\n'));
    const endpoint = await page.evaluate(() => window.PoB2LiveEngine?.HOSTED_AWS_ENDPOINT);
    assert.equal(endpoint, api, 'Pages live-engine script or hosted AWS endpoint is missing or incorrect');
  } finally {
    page.off('response', onResponse);
    page.off('requestfailed', onRequestFailed);
  }
}

async function checkJob(page, api, operation, submit, finish) {
  const polls = new Map();
  const started = performance.now();
  let submission = 'no POST response';
  let jobId;
  let jobUrl;
  const isSubmission = (request) => request.url() === `${api}/api/workbench`
    && request.method() === 'POST' && request.postDataJSON()?.operation === operation;
  const recordPoll = (request, status) => {
    if (request.method() !== 'GET' || !request.url().startsWith(`${api}/jobs/`)) return;
    const statuses = polls.get(request.url()) || [];
    statuses.push(status);
    polls.set(request.url(), statuses);
  };
  const onResponse = (response) => recordPoll(response.request(), response.status());
  const onRequestFailed = (request) => {
    const error = request.failure().errorText;
    if (isSubmission(request)) submission = `POST ${error}`;
    recordPoll(request, error);
  };
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);
  const details = () => {
    const statuses = polls.get(jobUrl) || [];
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    return `${operation}: ${submission}, job ID ${jobId ?? 'unavailable'}, elapsed ${seconds}s, `
      + `last poll ${statuses.at(-1) ?? 'none'} (all polls: ${statuses.join(', ') || 'none'})`;
  };
  try {
    await Promise.all([
      page.waitForResponse((response) => isSubmission(response.request()))
        .then(async (response) => {
          submission = `POST HTTP ${response.status()}`;
          assert.ok(response.request().headers().authorization === undefined, 'expected a signed-out request');
          assert.equal(response.status(), 202, 'expected the calculation to be queued');
          const { job_id } = await response.json();
          assert.match(job_id, /^[a-f0-9]{32}$/, 'expected a valid job ID');
          jobId = job_id;
          jobUrl = `${api}/jobs/${jobId}`;
        }),
      submit(),
    ]);
    await finish?.();
    assert.ok(polls.get(jobUrl)?.includes(200), 'expected a successful GET for the accepted job');
    console.log(details());
  } catch (error) {
    throw new Error(`${details()}. ${error.message}`, { cause: error });
  } finally {
    page.off('response', onResponse);
    page.off('requestfailed', onRequestFailed);
  }
}

async function runBrowserSmoke(page, api, site = SITE) {
  const fixture = await readFile(path.join(__dirname, '../tests/fixtures/corpus/monk-configured.code.txt'), 'utf8');
  const xml = inflateSync(Buffer.from(fixture.trim(), 'base64url')).toString();
  page.setDefaultTimeout(125_000);
  const nativePosts = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${api}/`) && request.method() === 'POST') {
      nativePosts.push({ url: request.url(), signedOut: request.headers().authorization === undefined });
    }
  });
  if (api.endsWith('/test')) {
    await page.route('**/js/aws-endpoint.js', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(api)};`,
    }));
  }
  await step('Pages assets', () => checkPages(page, api, site));
  if (api.endsWith('/test')) {
    await step('AWS job polling (staged verification)', () => checkJob(page, api, 'verify', async () => {
      const result = await page.evaluate((xml) =>
        window.PoB2LiveEngine.runWorkbench(xml, { operation: 'verify' }), xml);
      assert.equal(result.pob_commit, PIN);
      assert.ok(result.baseline.stats.FullDPS > 0);
    }));
    console.log('Current Pages client completed staged verification through the job endpoint.');
    return;
  }

  const advisor = page.locator('#hybridAdvisor');
  await step('Browser WASM', async () => {
    try {
      assert.equal(await page.evaluate(() => window.PoB2LiveEngine.getMode()), 'wasm');
      await importBuild(page, fixture.trim());
      await advisor.getByText('Browser calculation', { exact: true }).waitFor();
      await page.locator('[data-tab="skills"]').click();
      await page.locator('#btnRunLiveCalc').click();
      await page.waitForFunction(() => {
        const meta = document.getElementById('liveCalcMeta');
        const error = document.getElementById('liveEngineError');
        return meta?.textContent || (error?.textContent && !error.hidden);
      }, undefined, { timeout: 60_000 });
      await page.locator('#liveCalcMeta').filter({ hasText: /Quick · Browser WASM/ }).waitFor({ timeout: 3000 });
      assert.deepEqual(nativePosts, [], 'Quick submitted an AWS calculation before opting in');
    } catch (error) {
      const details = await page.evaluate(() => ({
        app: [...document.scripts].find((script) => new URL(script.src, location.href).pathname.endsWith('/js/app.js'))?.src,
        mode: window.PoB2LiveEngine.getMode(),
        meta: document.getElementById('liveCalcMeta')?.textContent,
        status: document.getElementById('liveEngineError')?.textContent,
      }));
      throw new Error(`${error.message} ${JSON.stringify(details)}`, { cause: error });
    }
  });

  await step('AWS job polling (fresh verification)', () => checkJob(page, api, 'verify',
    () => page.locator('[data-gd-verify]').click(), async () => {
      await page.locator('[data-gd-snapshot="verify"] [data-gd-line]').filter({ hasText: /Fresh verification matched/ }).waitFor();
      assert.ok(await page.locator('#liveCalcMeta').isVisible());
    }));
  await step('AWS job polling (selected pair and XML export)', async () => {
    await page.locator('[data-tab="overview"]').click();
    await advisor.locator('#hybridGoal').selectOption('boss');
    await advisor.getByText('Choose two upgrades to test together', { exact: true }).click();
    const pair = advisor.locator('[aria-label="Compatible upgrades tested together"] > article');
    await checkJob(page, api, 'advisor',
      () => advisor.getByRole('button', { name: 'Go deeper: test this pair' }).click(), async () => {
        await pair.getByText('Before and after', { exact: true }).click();
        assert.ok(await advisor.getByText('Browser calculation', { exact: true }).isVisible());
        assert.equal(await pair.count(), 1);
      });

    const [download] = await Promise.all([page.waitForEvent('download'), pair.getByRole('button', { name: 'Export pair XML' }).click()]);
    const exported = await readFile(await download.path(), 'utf8');
    const skills = await page.evaluate((text) => window.PoB2Decoder.decodeAndParse(text).skills.length, exported);
    assert.ok(skills > 0);
    assert.ok(nativePosts.every((request) => request.signedOut), 'expected all AWS submissions to be signed out');
    console.log(`Reimported pair XML (${exported.length} characters).`);
  });
}

async function main() {
  const api = process.argv[2];
  assert.match(api, /^https:\/\/[a-z0-9]+\.execute-api\.us-east-2\.amazonaws\.com\/(test|prod)$/);
  const browser = await chromium.launch();
  try {
    await runBrowserSmoke(await browser.newPage(), api);
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { runBrowserSmoke };
