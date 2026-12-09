const assert = require('node:assert/strict');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { chromium } = require('playwright');
const { runBrowserSmoke } = require('../../scripts/validate_public_browser.cjs');

const SITE = 'https://release-smoke.test/';
const ENGINE = path.join(__dirname, '../../js/live-engine.js');
const JOB_ID = 'a'.repeat(32);
let browser;

before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function withMockSite({ stage = 'prod', missingScript, withoutWasm, pollStatuses = [] }, check) {
  const api = `${SITE}${stage}`;
  const page = await browser.newPage();
  try {
    if (withoutWasm) await page.addInitScript(() => { window.WebAssembly = undefined; });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      url.search = '';
      switch (url.href) {
        case SITE:
          return route.fulfill({ contentType: 'text/html', body:
            '<script defer src="js/aws-endpoint.js"></script><script defer src="js/live-engine.js"></script>' });
        case `${SITE}js/aws-endpoint.js`:
          return route.fulfill({ contentType: 'application/javascript',
            body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(api)};` });
        case `${SITE}js/live-engine.js`:
          if (missingScript) return route.fulfill({ status: 404 });
          return route.fulfill({ path: ENGINE, contentType: 'application/javascript' });
        case `${api}/api/workbench`:
          return route.fulfill({ status: 202, json: { job_id: JOB_ID, status: 'queued' } });
        case `${api}/jobs/${JOB_ID}`:
          return route.fulfill({ status: pollStatuses.shift() ?? 500, json: { status: 'running' } });
        default:
          return route.abort();
      }
    });
    await check(runBrowserSmoke(page, api, SITE));
  } finally {
    await page.close();
  }
}

test('reports a missing script under Pages assets', async () => {
  await withMockSite({ missingScript: true }, (smoke) =>
    assert.rejects(smoke, /Pages assets failed: 404 https:\/\/release-smoke.test\/js\/live-engine.js/));
});

test('reports unavailable WebAssembly under Browser WASM', async () => {
  await withMockSite({ withoutWasm: true }, (smoke) =>
    assert.rejects(smoke, /Browser WASM failed:[\s\S]*"mode":"static"/));
});

test('reports the accepted AWS job and its last poll status', async () => {
  await withMockSite({ stage: 'test', pollStatuses: [202, 502] }, (smoke) =>
    assert.rejects(smoke, new RegExp(
      `AWS job polling .*failed: verify: POST HTTP 202, job ID ${JOB_ID}, elapsed [0-9.]+s, last poll 502`
      + ' \\(all polls: 202, 502\\)',
    )));
});
