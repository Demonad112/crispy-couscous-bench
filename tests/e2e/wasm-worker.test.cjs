// End-to-end checks for the in-browser PoB2 WASM worker (js/pob2-wasm-worker.js via js/live-engine.js).
// Run: node --test tests/e2e/   (needs the `playwright` package and a Chromium build)
//
// Covers the P1 fixes that only show up in a real browser:
//   - What-If / flasks-off evaluation restores the loaded build (the VM keeps it across messages)
//   - An aborted parity request rejects with AbortError and its late reply never resolves a later request
//   - Support ranker maps decoder (XML-order) group numbers onto PoB's live socketGroupList
//   - Go deeper (Batch 3): clicking the EHP and DPS buttons shows Quick (WASM) -> In-depth (Lua) on the real page

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { inflateSync } = require('node:zlib');
const { chromium } = require('playwright');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CALC_TIMEOUT_MS = 180_000;
// The hosted Lua worker is mocked. No test contacts a live endpoint.
const NATIVE_URL = 'https://pob2-native.example.test';

let server;
let browser;
let page;
let baseUrl;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (_) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Static server did not start: ${url}`);
}

// Runs fn(engine, xml, ...args) in the page; engine is the PoB2LiveEngine global, xml the sample build.
function inPage(fn, ...args) {
  return page.evaluate(
    ({ src, args }) => {
      // eslint-disable-next-line no-new-func
      const f = new Function(`return (${src})`)();
      return f(window.PoB2LiveEngine, window.PoB2SampleBuild.xml, ...args);
    },
    { src: fn.toString(), args },
  );
}

before(async () => {
  const port = await freePort();
  server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
  });
  baseUrl = `http://127.0.0.1:${port}`;
  const harness = `${baseUrl}/tests/e2e/harness.html`;
  await waitForServer(harness);
  browser = await chromium.launch();
  page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(CALC_TIMEOUT_MS);
  page.on('pageerror', (err) => console.error('pageerror:', err));
  await page.goto(harness);
  const mode = await page.evaluate(() => window.PoB2LiveEngine.getMode());
  assert.equal(mode, 'wasm', 'harness must run the in-browser WASM engine, not an HTTP worker');
});

after(async () => {
  await browser?.close();
  server?.kill();
});

test('WASM calc returns groups and defences for the sample build', { timeout: CALC_TIMEOUT_MS }, async () => {
  const res = await inPage(async (E, xml) => E.runLiveCalculation(xml, {}));
  assert.equal(res.engine, 'pob2-wasm-lua52');
  assert.ok(res.groups.length > 0, 'expected socket groups');
  assert.ok(res.groups.some((g) => g.total_dps > 0), 'expected a group with DPS');
  assert.ok(res.defences_live.TotalEHP > 0, 'expected EHP');
});

test('Full DPS parity includes nonzero damage from DoT and minions', { timeout: CALC_TIMEOUT_MS }, async () => {
  const native = process.env.POB2_LOCAL_NATIVE;
  const fixtures = [
    ['dot-contagion', 'Contagion', 116.45666666667],
    ['minion-zombie', 'Raise Zombie', 32.323330783767],
  ];
  for (const [name, skill, nativeDps] of fixtures) {
    const code = readFileSync(path.join(REPO_ROOT, 'tests/fixtures/corpus', `${name}.code.txt`), 'utf8').trim();
    const input = inflateSync(Buffer.from(code, 'base64url')).toString();
    const xml = await page.evaluate(({ input, skill }) => {
      const doc = new DOMParser().parseFromString(input, 'application/xml');
      const groups = [...doc.querySelectorAll('Skills Skill')];
      const matching = groups.filter((group) => [...group.querySelectorAll('Gem')]
        .some((gem) => gem.getAttribute('nameSpec') === skill));
      if (matching.length !== 1) throw new Error(`Expected one skill group for ${skill}`);
      for (const group of groups) group.setAttribute('includeInFullDPS', String(group === matching[0]));
      return new XMLSerializer().serializeToString(doc);
    }, { input, skill });
    const browser = await inPage((engine, _sample, xml) => engine.runWasmParity(xml), xml);
    assert.equal(browser.context.groups.length, 1, skill);
    assert.ok(browser.stats.FullDPS > 0 && Math.abs(browser.stats.FullDPS - nativeDps) <= 0.1, skill);
    if (native) {
      const response = await fetch(`${native}/api/workbench`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ xml, operation: 'parity' }),
      });
      assert.equal(response.status, 200, skill);
      const result = await response.json();
      assert.equal(result.pob_commit, browser.pob2_commit, skill);
      const nativeContext = Object.fromEntries(Object.keys(browser.context)
        .map((key) => [key, result.baseline.context[key]]));
      assert.deepEqual(nativeContext, browser.context, skill);
      assert.ok(Math.abs(result.baseline.stats.FullDPS - browser.stats.FullDPS) <= 0.1, skill);
    }
  }
});

test('What-If and flasks-off evaluation restore the loaded build', { timeout: CALC_TIMEOUT_MS }, async () => {
  const res = await inPage(async (E, xml) => {
    const base = await E.runLiveCalculation(xml, {});
    const whatIf = await E.runLiveCalculation(xml, {
      whatIfMods: ['100% increased Damage', '+500 to maximum Life'],
    });
    const flasksOff = await E.runLiveCalculation(xml, { includeFlasksOff: true });
    // Same XML: the worker reuses the loaded build, so any leaked customMods/flask state shows here.
    const again = await E.runLiveCalculation(xml, {});
    return { base, whatIf, flasksOff, again };
  });
  const { base, whatIf, flasksOff, again } = res;

  assert.ok(whatIf.what_if_results.length >= 2, 'expected per-mod what-if rows');
  const dmg = whatIf.what_if_results.find((r) => r.label === '100% increased Damage');
  assert.ok(dmg && dmg.dps_delta_pct > 0, `what-if damage mod should raise DPS: ${JSON.stringify(dmg)}`);
  assert.ok(flasksOff.flasks_off_defences, 'expected flasks-off defences');

  // The what-if rows must not bleed into the build's own result.
  assert.deepEqual(whatIf.defences_live, base.defences_live, 'what-if run changed baseline defences');
  assert.deepEqual(
    again.groups.map((g) => [g.skill, g.total_dps]),
    base.groups.map((g) => [g.skill, g.total_dps]),
    'group DPS changed after What-If / flasks-off runs',
  );
  assert.deepEqual(again.defences_live, base.defences_live, 'defences changed after What-If / flasks-off runs');
});

test('aborted parity rejects and its late reply does not resolve the next request', { timeout: CALC_TIMEOUT_MS }, async () => {
  const res = await inPage(async (E, xml) => {
    const ac = new AbortController();
    const parity = E.runWasmParity(xml, ac.signal);
    ac.abort();
    let abortName = null;
    try {
      await parity;
    } catch (err) {
      abortName = err.name;
    }
    // The worker still finishes the parity job first; this calc must get its own (calc-shaped) reply.
    const next = await E.runLiveCalculation(xml, {});
    const parityAgain = await E.runWasmParity(xml);

    const pre = new AbortController();
    pre.abort();
    let preAbortName = null;
    try {
      await E.runWasmParity(xml, pre.signal);
    } catch (err) {
      preAbortName = err.name;
    }
    return { abortName, preAbortName, nextKeys: Object.keys(next), next, parityAgain };
  });
  assert.equal(res.abortName, 'AbortError');
  assert.equal(res.preAbortName, 'AbortError', 'an already-aborted signal must reject without posting');
  assert.ok(res.nextKeys.includes('groups') && !res.nextKeys.includes('context'),
    `next request resolved with the wrong reply: ${res.nextKeys}`);
  assert.ok(res.next.groups.length > 0);
  assert.ok(res.parityAgain.stats && res.parityAgain.stats.FullDPS > 0, 'parity still works after an abort');
});

test('support ranker maps XML group numbers onto live socket groups', { timeout: CALC_TIMEOUT_MS * 2 }, async () => {
  // A sourced group with no matching item is dropped by CalcSetup after load, shifting every later
  // group down one slot in socketGroupList. XML group 1 is the ghost; 2 is Storm Wave; 3 is Falling Thunder.
  const ghost = '<Skill enabled="true" includeInFullDPS="false" source="Item:9999:Ghost Ring" slot="Ring 1" '
    + 'mainActiveSkill="1"><Gem nameSpec="Storm Wave" level="20" quality="0" enabled="true" '
    + 'skillId="StormWavePlayer" gemId="Metadata/Items/Gems/SkillGemStormWave"/></Skill>\n      ';
  const res = await inPage(async (E, xml, ghostSkill) => {
    const shifted = xml.replace('<Skill ', ghostSkill + '<Skill ');
    const out = {};
    for (const idx of [1, 2, 3, 0]) {
      try {
        // 0 = the build's main group; the shifted copy points mainSocketGroup at XML group 3.
        const xmlText = idx === 0 ? shifted.replace('mainSocketGroup="1"', 'mainSocketGroup="3"') : shifted;
        const sr = await E.runSupportRanker(xmlText, { socketGroup: idx });
        out[idx] = { skill: sr.skill, group: sr.socket_group, ranked: sr.compatible_count };
      } catch (err) {
        out[idx] = { error: err.message };
      }
    }
    return out;
  }, ghost);

  assert.match(res[1].error || '', /not active in PoB/, `dropped group should error: ${JSON.stringify(res[1])}`);
  assert.deepEqual([res[2].skill, res[2].group], ['Storm Wave', 2]);
  assert.deepEqual([res[3].skill, res[3].group], ['Falling Thunder', 3]);
  assert.ok(res[3].ranked > 0, 'expected compatible supports to rank');
  // The main group is reported by its XML number too, not its live socketGroupList index.
  assert.deepEqual([res[0].skill, res[0].group], ['Falling Thunder', 3], `main group: ${JSON.stringify(res[0])}`);
});

test('a What-If that throws after applying customMods leaves the loaded build intact', { timeout: CALC_TIMEOUT_MS * 2 }, async () => {
  // Talks to the worker directly: ?fault_injection=1 arms the test-only hook, which live-engine.js never adds.
  // An injected fault keeps the build loaded, so the clean calc after it runs on the same VM state.
  const res = await page.evaluate(async (xml) => {
    const spawnWorker = (url) => {
      const w = new Worker(url);
      let seq = 0;
      const pending = new Map();
      w.onmessage = (e) => {
        const m = e.data || {};
        const p = pending.get(m.id);
        if (!p || m.type === 'progress') return;
        pending.delete(m.id);
        if (m.type === 'error') p.reject(new Error(m.error));
        else p.resolve(m.data);
      };
      const req = (msg) => new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        w.postMessage({ ...msg, id });
      });
      return { w, req };
    };
    const calc = (xmlText, extra = {}) => ({ type: 'calc', xml: xmlText, whatIfMods: [], ...extra });
    const fault = { point: 'whatif_after_mods', at: 1 };
    const mods = ['100% increased Damage', '+500 to maximum Life'];
    const summary = (d) => ({
      reloaded: d.xml_reloaded,
      defences: d.defences_live,
      groups: d.groups.map((g) => [g.skill, g.total_dps]),
    });

    const faulty = spawnWorker('js/pob2-wasm-worker.js?fault_injection=1');
    await faulty.req(calc(xml));
    let faultError = null;
    try {
      await faulty.req(calc(xml, { whatIfMods: mods, fault }));
    } catch (err) {
      faultError = err.message;
    }
    const afterFault = summary(await faulty.req(calc(xml)));
    faulty.w.terminate();

    // A fresh VM for the reference result; without the query flag the same fault must be inert.
    const plain = spawnWorker('js/pob2-wasm-worker.js');
    const fresh = summary(await plain.req(calc(xml)));
    let inert;
    try {
      const d = await plain.req(calc(xml, { whatIfMods: mods, fault }));
      inert = { ok: true, rows: d.what_if_results.length };
    } catch (err) {
      inert = { ok: false, error: err.message };
    }
    plain.w.terminate();
    return { faultError, afterFault, fresh, inert };
  }, await page.evaluate(() => window.PoB2SampleBuild.xml));

  assert.match(res.faultError || '', /injected fault: whatif_after_mods/, `fault did not fire: ${res.faultError}`);
  assert.equal(res.afterFault.reloaded, false, 'clean calc after the fault reloaded the XML, so it proves nothing');
  assert.equal(res.fresh.reloaded, true);
  assert.deepEqual(res.afterFault.defences, res.fresh.defences, 'defences_live differ from a fresh run after the fault');
  assert.deepEqual(res.afterFault.groups, res.fresh.groups, 'group DPS differs from a fresh run after the fault');
  assert.ok(res.inert.ok && res.inert.rows >= 2, `fault must be inert without ?fault_injection=1: ${JSON.stringify(res.inert)}`);
});

test('every WASM group xml_index names the decoder group with the same skill', { timeout: CALC_TIMEOUT_MS * 2 }, async () => {
  // The shifted copy adds a ghost group (dropped by PoB) holding the same skill as XML group 2, so an
  // index that is off by one, or matched by skill name alone, lands on the wrong decoder group.
  const ghost = '<Skill enabled="true" includeInFullDPS="false" source="Item:9999:Ghost Ring" slot="Ring 1" '
    + 'mainActiveSkill="1"><Gem nameSpec="Storm Wave" level="20" quality="0" enabled="true" '
    + 'skillId="StormWavePlayer" gemId="Metadata/Items/Gems/SkillGemStormWave"/></Skill>\n      ';
  const res = await inPage(async (E, xml, ghostSkill) => {
    const out = {};
    for (const [name, text] of [['sample', xml], ['shifted', xml.replace('<Skill ', ghostSkill + '<Skill ')]]) {
      const calc = await E.runLiveCalculation(text, {});
      const decoded = window.PoB2Decoder.extractBuildData(text);
      out[name] = {
        groups: calc.groups.map((g) => ({ group: g.group, xml_index: g.xml_index, skill: g.skill })),
        decoder: decoded.skills.map((s) => ({
          group: s.group,
          actives: s.gems.filter((gem) => !gem.is_support).map((gem) => gem.name),
        })),
      };
    }
    return out;
  }, ghost);

  for (const [name, { groups, decoder }] of Object.entries(res)) {
    assert.ok(groups.length > 0, `${name}: no groups`);
    const gemNames = new Set(decoder.flatMap((d) => d.actives));
    const xmlByLive = new Map();
    for (const g of groups) {
      if (g.xml_index === null) {
        // Only a group PoB adds after load (the unarmed/weapon default attack) may lack an XML number.
        assert.ok(!gemNames.has(g.skill), `${name}: live group ${g.group} (${g.skill}) has no xml_index`);
        continue;
      }
      assert.ok(Number.isInteger(g.xml_index), `${name}: live group ${g.group} xml_index ${g.xml_index}`);
      const d = decoder.find((x) => x.group === g.xml_index);
      assert.ok(d, `${name}: live group ${g.group} -> xml_index ${g.xml_index} is not a decoder group`);
      // A skill granted by a gem (Charged Staff -> Charged Shockwave) has no gem of its own name; for those
      // the one-to-one check below is the guard.
      if (gemNames.has(g.skill)) {
        assert.ok(d.actives.includes(g.skill),
          `${name}: live group ${g.group} (${g.skill}) -> xml_index ${g.xml_index} is ${JSON.stringify(d)}`);
      }
      const prev = xmlByLive.get(g.group);
      assert.ok(prev === undefined || prev === g.xml_index, `${name}: live group ${g.group} has two xml_index values`);
      xmlByLive.set(g.group, g.xml_index);
    }
    const xmlIdx = [...xmlByLive.values()];
    assert.equal(new Set(xmlIdx).size, xmlIdx.length, `${name}: two live groups share an xml_index: ${xmlIdx}`);
  }
  assert.ok(res.shifted.groups.every((g) => g.xml_index !== 1), 'the dropped ghost group must not be referenced');
  assert.ok(res.shifted.groups.some((g) => g.xml_index !== g.group), 'shifted build should map live != XML');
});

test('Go deeper click shows the In-depth value, and it matches Lua parity on a fixture', { timeout: CALC_TIMEOUT_MS * 2 }, async () => {
  // The Lua worker is replaced by its recorded /api/calc answer for the sample build (tests/fixtures/go-deeper,
  // native LuaJIT on 5b1fd93). WASM runs for real, so "Confirmed within 0.1%" is the two engines agreeing.
  const fs = require('node:fs');
  const native = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'go-deeper', 'sample-calc.json'), 'utf8');
  const bodies = [];
  const app = await browser.newPage();
  app.setDefaultTimeout(CALC_TIMEOUT_MS);
  app.on('pageerror', (err) => console.error('pageerror (app):', err));
  await app.route(`${NATIVE_URL}/**`, async (route) => {
    const req = route.request();
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (req.url().endsWith('/api/calc')) {
      bodies.push(JSON.parse(req.postData()));
      return route.fulfill({ status: 200, headers, contentType: 'application/json', body: native });
    }
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: '{"status":"ok"}' });
  });
  try {
    await app.route('**/js/aws-endpoint.js', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(NATIVE_URL)};`,
    }));
    await app.goto(`${baseUrl}/index.html`);
    await app.evaluate(() => {
      document.getElementById('codeInput').value = window.PoB2SampleBuild.xml;
      document.getElementById('btnDecode').click();
    });
    for (const card of ['ehp', 'dps']) {
      const area = app.locator(`[data-go-deeper="${card}"]`);
      await area.locator('[data-gd-run]').click();
      await area.locator('[data-gd-line]').filter({ hasText: /\S/ }).waitFor();
      const shown = await area.evaluate((el) => ({
        quick: el.querySelector('[data-gd-quick]').textContent,
        deep: el.querySelector('[data-gd-deep]').textContent,
        quickLabel: el.querySelector('[data-gd-quick-label]').textContent,
        deepLabel: el.querySelector('[data-gd-deep-label]').textContent,
        line: el.querySelector('[data-gd-line]').textContent,
        status: el.querySelector('[data-gd-status]').textContent.trim(),
      }));
      assert.match(shown.deep, /\d/, `${card}: no In-depth value: ${JSON.stringify(shown)}`);
      assert.equal(shown.deep, shown.quick, `${card}: ${JSON.stringify(shown)}`);
      assert.equal(shown.line, 'Confirmed within 0.1%.', `${card}: ${JSON.stringify(shown)}`);
      assert.equal(shown.quickLabel, 'WASM · 5b1fd93');
      assert.equal(shown.deepLabel, 'Lua · 5b1fd93');
      assert.equal(shown.status, '', `${card}: progress or error left on the card`);
    }
    assert.deepEqual(bodies.map((b) => b.overrides), [{}, {}], 'saved-config runs send no overrides');

    // The Scenario controls are Advanced-only (Batch 4); Quick/In-depth ran above at the default level.
    await app.evaluate(() => window.PoB2Levels.set('advanced'));
    // The Scenario dropdown and enemy level reach the request as PoB-native overrides.
    const ehp = app.locator('[data-go-deeper="ehp"]');
    await ehp.locator('[data-gd-boss]').selectOption('Pinnacle');
    await ehp.locator('[data-gd-level]').fill('83');
    await ehp.locator('[data-gd-run]').click();
    await ehp.locator('[data-gd-line]').filter({ hasText: /Pinnacle/ }).waitFor();
    assert.deepEqual(bodies.at(-1).overrides, { enemyIsBoss: 'Pinnacle', enemyLevel: 83 });
  } finally {
    await app.close();
  }
});

test('Picking a scenario preset sends its overrides and shows its beginner copy', { timeout: CALC_TIMEOUT_MS * 2 }, async () => {
  const fs = require('node:fs');
  const native = fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'go-deeper', 'sample-calc.json'), 'utf8');
  const bodies = [];
  const app = await browser.newPage();
  app.setDefaultTimeout(CALC_TIMEOUT_MS);
  await app.route(`${NATIVE_URL}/**`, async (route) => {
    const req = route.request();
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (req.url().endsWith('/api/calc')) bodies.push(JSON.parse(req.postData()));
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: req.url().endsWith('/api/calc') ? native : '{"status":"ok"}' });
  });
  try {
    await app.route('**/js/aws-endpoint.js', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(NATIVE_URL)};`,
    }));
    await app.goto(`${baseUrl}/index.html`);
    await app.evaluate(() => {
      window.PoB2Levels.set('advanced');
      document.getElementById('codeInput').value = window.PoB2SampleBuild.xml;
      document.getElementById('btnDecode').click();
    });
    const dps = app.locator('[data-go-deeper="dps"]');
    await dps.locator('[data-gd-boss]').selectOption('CappedRes');
    assert.match(await dps.locator('[data-gd-preset-copy]').textContent(), /resistance cap/);
    await dps.locator('[data-gd-run]').click();
    await dps.locator('[data-gd-line]').filter({ hasText: /75% elemental resistance/ }).waitFor();
    assert.deepEqual(bodies.at(-1).overrides, {
      enemyIsBoss: 'Pinnacle', enemyFireResist: 75, enemyColdResist: 75, enemyLightningResist: 75,
    });
  } finally {
    await app.close();
  }
});

test('Configured native worker keeps Live Calc local, then retries Full DPS and runs fresh verification', { timeout: CALC_TIMEOUT_MS * 2 }, async () => {
  const app = await browser.newPage();
  app.setDefaultTimeout(45000);
  const requests = [];
  const native = process.env.POB2_LOCAL_NATIVE;
  const endpoint = NATIVE_URL + '/custom';
  const job = '1'.repeat(32);
  const verifyJob = '2'.repeat(32);
  let receivedFullRequest = false;
  let verifySubmissions = 0;
  let verifyPolls = 0;
  let scopedRequest;
  const revision = '5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1';
  const fixture = { pob_commit: revision, baseline: { stats: { FullDPS: 1400, TotalEHP: 1000 }, contributions: [
    { name: 'Test skill', count: 1, total: 1400 },
  ] } };
  await app.route(`${endpoint}/**`, async (route) => {
    const request = route.request();
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, authorization' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const path = new URL(request.url()).pathname.replace('/custom', '');
    requests.push({ path, token: request.headers().authorization });
    const body = request.postDataJSON();
    const reply = (status, json) => route.fulfill({ status, headers, json });
    if (path === '/health') return reply(200, { status: 'ok' });
    if (path === '/jobs/' + job) return reply(200, fixture);
    if (path === '/jobs/' + verifyJob) {
      verifyPolls++;
      if (verifyPolls === 1) return reply(429, { error: 'Polling limit reached.' });
      if (verifyPolls === 2) return route.abort('connectionreset');
      return reply(200, fixture);
    }
    if (body?.operation === 'parity' && !receivedFullRequest) {
      receivedFullRequest = true;
      return reply(503, { error: 'Worker is temporarily unavailable.' });
    }
    if (body?.operation === 'parity' && Object.keys(body.scope || {}).length) scopedRequest = body.scope;
    if (!native) {
      if (body?.operation === 'verify') verifySubmissions++;
      return reply(202, { job_id: body?.operation === 'verify' ? verifyJob : job, status: 'queued' });
    }
    const upstream = await fetch(native + path, {
      method: request.method(), headers: { 'Content-Type': 'application/json' }, body: request.postData(),
    });
    return reply(upstream.status, await upstream.json());
  });
  try {
    await app.goto(`${baseUrl}/index.html`);
    await app.evaluate(([url]) => {
      window.PoB2LiveEngine.saveConfig(url, 'test-token');
      document.getElementById('codeInput').value = window.PoB2SampleBuild.xml;
      document.getElementById('btnDecode').click();
    }, [endpoint]);
    await app.locator('[data-tab="skills"]').click();
    await app.locator('#btnRunLiveCalc').click();
    await app.locator('#liveCalcMeta').filter({ hasText: /Quick · Browser WASM/ }).waitFor();
    assert.deepEqual(requests, [], 'Quick must run without contacting LuaJIT');
    await app.locator('[data-tab="overview"]').click();
    const dps = app.locator('[data-go-deeper="dps"]');
    await dps.locator('[data-gd-calculate]').click();
    await dps.locator('[data-gd-quick-row]').waitFor();
    const quick = await dps.locator('[data-gd-quick]').textContent();
    await dps.locator('[data-gd-full]').click();
    const full = app.locator('[data-gd-snapshot="full"]');
    const retry = full.getByRole('button', { name: 'Retry' });
    await retry.waitFor();
    assert.equal(await dps.locator('[data-gd-quick]').textContent(), quick);
    assert.ok(await dps.locator('[data-gd-quick-row]').isVisible());
    await retry.click();
    await full.locator('[data-gd-line]').filter({ hasText: /Full DPS/ }).waitFor();
    await full.getByText('Before and after', { exact: true }).click();
    await full.getByRole('columnheader', { name: /LuaJIT/ }).waitFor();
    await app.evaluate(() => window.PoB2Levels.set('advanced'));
    await full.getByText('Choose Full DPS skill groups').click();
    const included = full.locator('[data-gd-group][data-imported="true"]').first();
    await included.uncheck();
    await dps.locator('[data-gd-full]').click();
    await full.locator('[data-gd-why]').filter({ hasText: /selected skill groups/ }).waitFor();
    assert.equal(scopedRequest[await included.getAttribute('data-gd-group')], false);
    assert.ok(requests.every((row) => row.token === 'Bearer test-token'));
    if (!native) assert.ok(requests.some((row) => row.path === '/jobs/' + job), 'custom deployed APIs should poll queued jobs');

    await app.locator('[data-tab="skills"]').click();
    await app.locator('[data-gd-verify]').click();
    const verify = app.locator('[data-gd-snapshot="verify"]');
    if (!native) {
      await verify.locator('[data-gd-status]').filter({ hasText: 'Waiting in the Lua worker queue' }).waitFor();
      await verify.getByRole('button', { name: 'Stop waiting' }).click();
      await verify.getByText('Stopped waiting for LuaJIT.').waitFor();
      assert.ok(await app.locator('#liveCalcMeta').isVisible());
      await app.locator('[data-gd-verify]').click();
    }
    await verify.locator('[data-gd-line]').filter({ hasText: native ? /Fresh verification matched/ : /fresh recalculation/ }).waitFor();
    if (!native) assert.equal(verifySubmissions, 2, 'polling failures must not submit another verification');
    assert.ok(await app.locator('#liveCalcMeta').isVisible());
    if (native) {
      await app.locator('#whatIfInput').fill('+200 to maximum Life\n+20% to Chaos Resistance');
      await app.locator('[data-gd-modifiers]').click();
      const modifiers = app.locator('[data-gd-snapshot="modifiers"]');
      await modifiers.locator('[data-gd-line]').filter({ hasText: /All 2 modifiers combined/ }).waitFor();
      await modifiers.getByText('Before and after', { exact: true }).click();
      await modifiers.getByRole('rowheader', { name: 'Chaos max hit' }).waitFor();
    }
  } finally {
    await app.close();
  }
});

test('Level toggle changes which layers are open, gates scenario controls, and survives a reload', { timeout: CALC_TIMEOUT_MS }, async () => {
  const ctx = await browser.newContext();
  // Intermediate/Advanced pre-wake the Lua worker (Batch 9): answer its /health here instead of the real host.
  await ctx.route(`${NATIVE_URL}/**`, (route) => route.fulfill({
    status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: '{"status":"ok"}',
  }));
  const app = await ctx.newPage();
  app.setDefaultTimeout(CALC_TIMEOUT_MS);
  const state = () => app.evaluate(() => ({
    level: document.documentElement.dataset.level,
    why: document.querySelector('details[data-layer="why"]').open,
    math: document.querySelector('details[data-layer="math"]').open,
    scenario: !document.querySelector('[data-go-deeper="ehp"] .gd-scenario').hidden,
  }));
  try {
    await app.route('**/js/aws-endpoint.js', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(NATIVE_URL)};`,
    }));
    await app.goto(`${baseUrl}/index.html`);
    await app.evaluate(() => {
      document.getElementById('codeInput').value = window.PoB2SampleBuild.xml;
      document.getElementById('btnDecode').click();
    });
    await app.locator('[data-go-deeper="ehp"]').waitFor();
    assert.deepEqual(await state(), { level: 'beginner', why: false, math: false, scenario: false });
    await app.locator('[data-level-btn="intermediate"]').click();
    assert.deepEqual(await state(), { level: 'intermediate', why: true, math: false, scenario: false });
    await app.locator('[data-level-btn="advanced"]').click();
    assert.deepEqual(await state(), { level: 'advanced', why: true, math: true, scenario: true });
    await app.reload();
    await app.evaluate(() => {
      document.getElementById('codeInput').value = window.PoB2SampleBuild.xml;
      document.getElementById('btnDecode').click();
    });
    await app.locator('[data-go-deeper="ehp"]').waitFor();
    assert.deepEqual(await state(), { level: 'advanced', why: true, math: true, scenario: true });
  } finally {
    await ctx.close();
  }
});

test('Every layered card leads with a computed insight and a visual at Beginner (Batch 5)', { timeout: CALC_TIMEOUT_MS }, async () => {
  const ctx = await browser.newContext();
  const app = await ctx.newPage();
  app.setDefaultTimeout(CALC_TIMEOUT_MS);
  try {
    await app.route('**/js/aws-endpoint.js', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(NATIVE_URL)};`,
    }));
    await app.goto(`${baseUrl}/index.html`);
    await app.evaluate(() => {
      document.getElementById('codeInput').value = window.PoB2SampleBuild.xml;
      document.getElementById('btnDecode').click();
    });
    await app.locator('[data-insight-ready]').first().waitFor({ state: 'attached' });
    const cards = await app.evaluate(() => [...document.querySelectorAll('[data-card-layers]')].map((layers) => {
      const panel = layers.closest('.forge-panel');
      const insight = layers.firstElementChild;
      const lead = insight.querySelector('[data-insight-lead]');
      return {
        card: panel.querySelector('.panel-head h2').textContent.trim(),
        level: document.documentElement.dataset.level,
        layersFollowHead: layers.previousElementSibling === panel.querySelector('.panel-head'),
        insightFirst: insight.matches('[data-layer-insight]') && insight.dataset.insightReady === 'true',
        visible: insight.getBoundingClientRect().height > 0,
        lead: lead ? lead.textContent.trim() : '',
        rec: (insight.querySelector('[data-insight-rec]') || {}).textContent || '',
        visual: Boolean(insight.querySelector('.insight-visual')),
        why: layers.querySelector('details[data-layer="why"]').open,
        math: layers.querySelector('details[data-layer="math"]').open,
      };
    }));
    assert.equal(cards.length, 4, `expected the 4 layered cards: ${JSON.stringify(cards)}`);
    for (const c of cards) {
      assert.equal(c.level, 'beginner');
      assert.ok(c.layersFollowHead && c.insightFirst && c.visible, `${c.card}: insight does not lead: ${JSON.stringify(c)}`);
      assert.match(c.lead, /^#1 .*\d/, `${c.card}: lead is not a ranked, computed insight: ${c.lead}`);
      assert.match(c.rec, /^Do this: \S/, `${c.card}: no recommendation`);
      assert.ok(c.visual, `${c.card}: no visual`);
      assert.deepEqual([c.why, c.math], [false, false], `${c.card}: deeper layers open at Beginner`);
    }
  } finally {
    await ctx.close();
  }
});

test('Ranking check explains Lua vs WASM top picks, and the AutoConfig plan runs as Go deeper (Batch 6)', { timeout: CALC_TIMEOUT_MS * 3 }, async () => {
  // WASM ranks supports for real. The Lua worker is replaced by its recorded answers for the sample build
  // (tests/fixtures/go-deeper/ranking-check.json: native LuaJIT on 5b1fd93, unused fields trimmed).
  const fs = require('node:fs');
  const fx = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tests', 'fixtures', 'go-deeper', 'ranking-check.json'), 'utf8'));
  const sent = [];
  const app = await browser.newPage();
  app.setDefaultTimeout(CALC_TIMEOUT_MS);
  app.on('pageerror', (err) => console.error('pageerror (app):', err));
  await app.route(`${NATIVE_URL}/**`, async (route) => {
    const req = route.request();
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const url = new URL(req.url());
    const body = req.method() === 'POST' ? JSON.parse(req.postData()) : {};
    const key = url.pathname === '/api/workbench' ? body.operation : url.pathname;
    sent.push({ key, body });
    const answer = fx.responses[key];
    if (!answer) return route.fulfill({ status: 200, headers, contentType: 'application/json', body: '{"status":"ok"}' });
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(answer) });
  });
  try {
    await app.route('**/js/aws-endpoint.js', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(NATIVE_URL)};`,
    }));
    await app.goto(`${baseUrl}/index.html`);
    await app.evaluate(() => {
      document.getElementById('codeInput').value = window.PoB2SampleBuild.xml;
      document.getElementById('btnDecode').click();
    });
    await app.locator('[data-advisor-tool="supports"]').first().click();
    const rank = app.locator('[data-go-deeper="rank"]');
    await rank.locator('[data-gd-run]').waitFor({ state: 'visible' });
    await rank.locator('[data-gd-run]').click();
    await rank.locator('[data-gd-line]').filter({ hasText: /\S/ }).waitFor();
    const shown = await rank.evaluate((el) => ({
      verdict: el.dataset.verdict,
      line: el.querySelector('[data-gd-line]').textContent,
      rows: [...el.querySelectorAll('[data-gd-rank-rows] tr')].map((tr) => tr.dataset.move),
      notes: el.querySelector('[data-gd-notes]').textContent,
      labels: [el.querySelector('[data-gd-quick-label]').textContent, el.querySelector('[data-gd-deep-label]').textContent],
      status: el.querySelector('[data-gd-status]').textContent.trim(),
    }));
    assert.deepEqual(sent.filter((s) => s.key !== '/health').map((s) => s.key), ['review', 'support_options', 'compare']);
    assert.deepEqual(sent.find((s) => s.key === 'compare').body.candidates, fx.compare_candidates, 'WASM picks map to the recorded Lua candidates');
    assert.equal(shown.verdict, fx.expect.verdict, JSON.stringify(shown));
    assert.equal(shown.line, fx.expect.line);
    assert.ok(shown.rows.length >= 2 && shown.rows.every((m) => ['same', 'up', 'down', 'untested'].includes(m)), JSON.stringify(shown.rows));
    assert.match(shown.notes, /Compare the order, not the % values/);
    assert.deepEqual(shown.labels, ['WASM · 5b1fd93', 'Lua · 5b1fd93']);
    assert.equal(shown.status, '');

    await app.evaluate(() => document.querySelector('.tab-btn[data-tab="workbench"]').click());
    const cfg = app.locator('[data-go-deeper="config"]');
    await cfg.locator('[data-gd-run]').click();
    await cfg.locator('[data-gd-line]').filter({ hasText: /\S/ }).waitFor();
    const plan = await cfg.evaluate((el) => ({
      line: el.querySelector('[data-gd-line]').textContent,
      rows: el.querySelectorAll('[data-gd-plan-rows] li').length,
      label: el.querySelector('[data-gd-deep-label]').textContent,
    }));
    assert.match(plan.line, /^Lua checked \d+ combat settings for 5 situations\./, JSON.stringify(plan));
    assert.equal(plan.rows, 5);
    assert.equal(plan.label, 'Lua · 5b1fd93');
  } finally {
    await app.close();
  }
});

test('hybrid advisor opens on import and keeps both profiles visible on a narrow screen', { timeout: CALC_TIMEOUT_MS }, async () => {
  const fs = require('node:fs');
  const zlib = require('node:zlib');
  const code = fs.readFileSync(path.join(REPO_ROOT, 'tests/fixtures/corpus/monk-configured.code.txt'), 'utf8').trim();
  const xml = zlib.inflateSync(Buffer.from(code, 'base64url')).toString();
  const app = page;
  await app.setViewportSize({ width: 1240, height: 900 });
  app.setDefaultTimeout(CALC_TIMEOUT_MS);
  await app.route((url) => url.origin !== baseUrl && url.origin !== NATIVE_URL, (route) => route.abort());
  const native = process.env.POB2_LOCAL_NATIVE;
  if (native) {
    await app.route('**/js/aws-endpoint.js', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `window.POB2_HOSTED_AWS_ENDPOINT = ${JSON.stringify(NATIVE_URL)};`,
    }));
    await app.route(`${NATIVE_URL}/**`, async (route) => {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, authorization' };
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const upstream = await fetch(native + new URL(request.url()).pathname, {
        method: request.method(), headers: { 'Content-Type': 'application/json' }, body: request.postData() || undefined,
      });
      return route.fulfill({ status: upstream.status, headers, contentType: 'application/json', body: await upstream.text() });
    });
  }
  try {
    await app.goto(`${baseUrl}/index.html`);
    await app.evaluate((xmlText) => { document.getElementById('codeInput').value = xmlText; }, xml);
    await app.locator('#btnDecode').evaluate((button) => button.click());
    const panel = app.locator('#hybridAdvisor');
    await panel.getByText('Browser calculation', { exact: true }).waitFor();
    assert.equal(await panel.locator('#hybridContent > .hybrid-grid > article').count(), 3);
    await panel.locator('#hybridGoal').selectOption('defence');
    assert.match(await panel.locator('#hybridContent > .hybrid-grid > article').first().textContent(), /Dire Span/);
    await panel.locator('#hybridGoal').selectOption('boss');
    await panel.getByText('Boss skill rotation and survivability', { exact: true }).evaluate((summary) => summary.click());
    assert.match(await panel.locator('[data-hybrid-section="rotation"]').innerText(), /Quarterstaff Strike[\s\S]*Storm Wave[\s\S]*Tempest Bell/);
    await app.setViewportSize({ width: 390, height: 844 });
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 2), 'advisor overflows the mobile viewport');
    assert.ok(await panel.getByRole('columnheader', { name: 'Damage' }).first().isVisible());
    const button = panel.getByRole('button', { name: 'Go deeper: compare upgrades' });
    await button.evaluate((control) => control.click());
    if (native) {
      await panel.getByText('Deep calculation', { exact: true }).waitFor();
      await panel.getByText('Compatible upgrades tested together', { exact: true }).waitFor();
      await panel.getByText('Before and after', { exact: true }).first().click();
      await panel.getByRole('button', { name: 'Export pair XML' }).first().waitFor();
      assert.equal(await panel.locator('#hybridContent > .hybrid-grid > article').count(), 3);
      await panel.getByText('Choose two upgrades to test together', { exact: true }).click();
      const pairRequests = [];
      const trackPair = (request) => {
        if (request.method() === 'POST' && request.url().endsWith('/api/workbench')) {
          const body = request.postDataJSON();
          if (body.operation === 'advisor') pairRequests.push(body);
        }
      };
      app.on('request', trackPair);
      await panel.getByRole('button', { name: 'Go deeper: test this pair' }).click();
      await app.waitForFunction(() => !document.getElementById('hybridDeep').disabled &&
        document.querySelectorAll('[aria-label="Compatible upgrades tested together"] > article').length === 1);
      app.off('request', trackPair);
      assert.equal(pairRequests[0]?.candidates.length, 2);
      assert.deepEqual(pairRequests[0]?.pairs, [[1, 2]]);
      const pair = panel.locator('[aria-label="Compatible upgrades tested together"] > article');
      await pair.getByText('Before and after', { exact: true }).click();
      const [download] = await Promise.all([
        app.waitForEvent('download'), pair.getByRole('button', { name: 'Export pair XML' }).click(),
      ]);
      const exported = readFileSync(await download.path(), 'utf8');
      const skills = await app.evaluate((text) => window.PoB2Decoder.decodeAndParse(text).skills.length, exported);
      assert.ok(skills > 0, 'the tested pair should export a build that can be reimported');
    } else {
      await panel.getByText(/Connect a native worker/).waitFor();
      await panel.getByText('Browser calculation', { exact: true }).waitFor();
    }
  } finally {
    await app.close();
  }
});
