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

async function main() {
  const api = process.argv[2];
  assert.match(api, /^https:\/\/[a-z0-9]+\.execute-api\.us-east-2\.amazonaws\.com\/(test|prod)$/);
  const fixture = await readFile(path.join(__dirname, '../tests/fixtures/corpus/monk-configured.code.txt'), 'utf8');
  const xml = inflateSync(Buffer.from(fixture.trim(), 'base64url')).toString();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(125_000);
    if (api.endsWith('/test')) {
      await page.route('**/js/aws-endpoint.js', (route) => route.fulfill({
        contentType: 'application/javascript',
        body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(api)};`,
      }));
    }
    await page.goto(`${SITE}?release-smoke=${Date.now()}`);
    await page.waitForFunction(() => window.PoB2LiveEngine);
    assert.equal(await page.evaluate(() => window.PoB2LiveEngine.HOSTED_AWS_ENDPOINT), api);

    const queued = (operation) => page.waitForResponse((response) => response.url() === `${api}/api/workbench`
      && response.request().method() === 'POST' && response.request().postDataJSON()?.operation === operation
      && response.status() === 202);
    if (api.endsWith('/test')) {
      const accepted = queued('verify');
      const [result] = await Promise.all([page.evaluate((xml) =>
        window.PoB2LiveEngine.runWorkbench(xml, { operation: 'verify' }), xml), accepted]);
      assert.equal(result.pob_commit, PIN);
      assert.ok(result.baseline.stats.FullDPS > 0);
      console.log('Current Pages client completed staged verification through the job endpoint.');
      return;
    }

    let nativePosts = 0;
    page.on('request', (request) => {
      if (request.url().startsWith(`${api}/`) && request.method() === 'POST') {
        assert.equal(request.headers().authorization, undefined);
        nativePosts++;
      }
    });
    await importBuild(page, fixture.trim());
    const advisor = page.locator('#hybridAdvisor');
    await advisor.getByText('Browser calculation', { exact: true }).waitFor();
    await page.locator('[data-tab="skills"]').click();
    await page.locator('#btnRunLiveCalc').click();
    try {
      await page.waitForFunction(() => {
        const meta = document.getElementById('liveCalcMeta');
        const error = document.getElementById('liveEngineError');
        return meta?.textContent || (error?.textContent && !error.hidden);
      }, undefined, { timeout: 60_000 });
      await page.locator('#liveCalcMeta').filter({ hasText: /Quick · Browser WASM/ }).waitFor({ timeout: 3000 });
    } catch (error) {
      const details = await page.evaluate(() => ({
        app: [...document.scripts].find((script) => new URL(script.src, location.href).pathname.endsWith('/js/app.js'))?.src,
        mode: window.PoB2LiveEngine.getMode(),
        meta: document.getElementById('liveCalcMeta')?.textContent,
        status: document.getElementById('liveEngineError')?.textContent,
      }));
      throw new Error(`Quick calculation did not display its WASM label. ${JSON.stringify(details)}`, { cause: error });
    }
    assert.equal(nativePosts, 0);

    await Promise.all([queued('verify'), page.locator('[data-gd-verify]').click()]);
    await page.locator('[data-gd-snapshot="verify"] [data-gd-line]').filter({ hasText: /Fresh verification matched/ }).waitFor();
    assert.ok(await page.locator('#liveCalcMeta').isVisible());
    await page.locator('[data-tab="overview"]').click();
    await advisor.locator('#hybridGoal').selectOption('boss');
    await advisor.getByText('Choose two upgrades to test together', { exact: true }).click();
    await Promise.all([queued('advisor'), advisor.getByRole('button', { name: 'Go deeper: test this pair' }).click()]);
    const pair = advisor.locator('[aria-label="Compatible upgrades tested together"] > article');
    await pair.getByText('Before and after', { exact: true }).click();
    assert.ok(await advisor.getByText('Browser calculation', { exact: true }).isVisible());
    assert.equal(await pair.count(), 1);

    const [download] = await Promise.all([page.waitForEvent('download'), pair.getByRole('button', { name: 'Export pair XML' }).click()]);
    const exported = await readFile(await download.path(), 'utf8');
    const skills = await page.evaluate((text) => window.PoB2Decoder.decodeAndParse(text).skills.length, exported);
    assert.ok(skills > 0);
    console.log(`Signed-out Quick, queued verification, queued pair selection and XML reimport passed (${exported.length} characters).`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
