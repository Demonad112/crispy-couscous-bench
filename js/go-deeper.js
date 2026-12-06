/* Go deeper (outline §4, D15/D22): per-card opt-in Lua run for the EHP and skill DPS cards.
   Quick = in-browser WASM calc; In-depth = the native Lua worker's /api/calc under the chosen Scenario
   (Scenario presets of PoB-native config overrides, validated by autoconfig_engine.lua). Both use PoB2 rev 5b1fd93.
   Batch 6 (D13): the ranking check re-runs WASM's top support picks in the workbench `compare` op and explains, in
   plain words, where Lua agrees or reorders them; the autoconfig plan (Lua-only) is offered as Go deeper on the
   Configuration Review card. Every Lua call shares the same wake/retry pattern inside the ~90 s budget. */
(function (global) {
  'use strict';

  const DEFAULT_REV = '5b1fd93';
  const PARITY_PCT = 0.1; // "Confirmed within 0.1%"
  const VERSION_DIFF_PCT = 1; // saved XML stats vs computed: beyond rounding noise
  const BOSS_LABELS = { None: 'a normal monster', Boss: 'a standard boss', Pinnacle: 'a Pinnacle boss', Uber: 'an Uber Pinnacle boss' };

  // Scenario presets (docs/plans/scenario-presets.md). Native PoB config keys only (D14/D21); ids of the first four equal
  // their enemyIsBoss value. `rank` presets use enemyIsBoss alone, the only override workbench_request.overlay accepts.
  const ELE = (n) => ({ enemyFireResist: n, enemyColdResist: n, enemyLightningResist: n });
  const PRESETS = [
    { id: '', label: "Build's saved config", overrides: {}, rank: true,
      copy: "Uses the enemy settings saved in your build, so the numbers match what you see in Path of Building." },
    { id: 'None', label: 'Normal monster', overrides: { enemyIsBoss: 'None' }, rank: true, words: 'against a normal monster',
      copy: "Uses PoB's normal enemy tier and keeps the rest of your saved settings." },
    { id: 'Boss', label: 'Standard boss', overrides: { enemyIsBoss: 'Boss' }, rank: true, words: 'against a standard boss',
      copy: "Uses PoB's standard boss tier and keeps the rest of your saved settings." },
    { id: 'Pinnacle', label: 'Pinnacle boss', overrides: { enemyIsBoss: 'Pinnacle' }, rank: true, words: 'against a Pinnacle boss',
      copy: "An endgame Guardian or Pinnacle boss: +50% elemental resistances and it hits harder and penetrates. The usual test for 'can I beat this fight?'." },
    { id: 'Uber', label: 'Uber Pinnacle boss', overrides: { enemyIsBoss: 'Uber' }, rank: true, words: 'against an Uber Pinnacle boss',
      copy: "Uses PoB's Uber Pinnacle tier. Your saved build and other settings still apply." },
    { id: 'Pinnacle85', label: 'Pinnacle boss, level 85', overrides: { enemyIsBoss: 'Pinnacle', enemyLevel: 85 }, words: 'against a level-85 Pinnacle boss',
      copy: "A Pinnacle boss at the maximum enemy level (85). It is harder to evade and hits harder than the level the game assumes for your character." },
    { id: 'Unresisted', label: 'Unresisted enemy (0% resists)', overrides: { enemyIsBoss: 'Pinnacle', ...ELE(0) }, words: 'against an enemy with 0% elemental resistance',
      copy: "A Pinnacle boss with its resistances stripped to 0%. Shows how much of your damage the boss's resistances are eating; fire, cold and lightning builds gain the most." },
    { id: 'CappedRes', label: 'Heavily resistant boss (75% resists)', overrides: { enemyIsBoss: 'Pinnacle', ...ELE(75) }, words: 'against a boss with 75% elemental resistance',
      copy: "A Pinnacle boss pushed to the resistance cap. Shows how well your damage holds up when the target soaks up your element; penetration matters here." },
  ];
  const presetById = (id) => PRESETS.find((p) => p.id === id) || PRESETS[0];
  const presetOptions = (rankOnly) => PRESETS.filter((p) => !rankOnly || p.rank)
    .map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('');

  const MAX_HITS = Object.fromEntries(['Physical', 'Fire', 'Cold', 'Lightning', 'Chaos']
    .map((type) => [`${type}MaximumHitTaken`, `${type} max hit`]));
  const VERIFY_STATS = { FullDPS: 'Full DPS', TotalDPS: 'Main skill DPS', CombinedDPS: 'Main skill combined DPS',
    AverageDamage: 'Average damage', TotalEHP: 'Effective hit pool', ...MAX_HITS };

  const CARDS = {
    ehp: {
      anchor: 'defenceMetrics',
      title: 'Total EHP',
      noun: 'EHP',
      xmlKey: 'TotalEHP',
      pick: (calc) => num(calc && calc.defences_live && calc.defences_live.TotalEHP),
    },
    dps: {
      anchor: 'damagePipeline',
      title: 'Main skill DPS',
      noun: 'DPS',
      xmlKey: 'CombinedDPS',
      pick: (calc, build) => mainSkillDps(calc, build),
    },
  };

  let build = null;
  let quickPromise = null; // one WASM calc per loaded build, shared by both cards
  const state = {}; // per card: { controller, ticker }

  function num(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmt(v) {
    if (v === 'inf' || v === '-inf') return v === 'inf' ? '∞' : '−∞';
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (a >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
    return Math.round(v).toLocaleString('en-US');
  }

  // Same rule for both engines: the decoder's main group (XML numbering), its best active skill; else the best group.
  function mainSkillDps(calc, b) {
    const groups = (calc && calc.groups) || [];
    if (!groups.length) return null;
    const main = ((b && b.skills) || []).find((s) => s.is_main);
    const rows = main ? groups.filter((g) => g.xml_index === main.group) : [];
    const selected = rows.find((g) => g.skill === main.active_skill);
    if (selected) return num(selected.combined_dps);
    const pool = rows.length ? rows : groups;
    return Math.max(...pool.map((g) => num(g.combined_dps) || 0));
  }

  function pct(from, to) {
    if (!(from > 0) || to === null) return null;
    return ((to - from) / from) * 100;
  }

  function signedPct(p) {
    const r = Math.round(p * 10) / 10;
    return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toFixed(Math.abs(r) < 10 ? 1 : 0)}%`;
  }

  const isAdvanced = () => document.documentElement.dataset.level === 'advanced';

  // Scenario controls are an Advanced-level feature (D17): below it they're hidden and never sent.
  function applyLevel() {
    document.querySelectorAll('[data-go-deeper] .gd-scenario').forEach((el) => { el.hidden = !isAdvanced(); });
    document.querySelectorAll('[data-gd-scope]').forEach((el) => {
      el.hidden = !isAdvanced() || !el.querySelector('input');
    });
  }

  function wirePresetCopy(root) {
    const sel = root.querySelector('[data-gd-boss]');
    sel.addEventListener('change', () => { root.querySelector('[data-gd-preset-copy]').textContent = presetById(sel.value).copy; });
  }

  function scenarioOf(root) {
    if (!isAdvanced()) return {};
    const levelRaw = root.querySelector('[data-gd-level]').value.trim();
    const overrides = { ...presetById(root.querySelector('[data-gd-boss]').value).overrides };
    if (levelRaw !== '') {
      const lvl = Math.round(Number(levelRaw));
      if (Number.isFinite(lvl) && lvl >= 1 && lvl <= 85) overrides.enemyLevel = lvl;
    }
    return overrides;
  }

  function scenarioWords(overrides) {
    const hit = PRESETS.filter((p) => p.words && Object.keys(p.overrides).every((k) => overrides[k] === p.overrides[k]))
      .sort((a, b) => Object.keys(b.overrides).length - Object.keys(a.overrides).length)[0];
    if (hit && !(overrides.enemyLevel && overrides.enemyLevel !== hit.overrides.enemyLevel)) return hit.words;
    const parts = [];
    if (overrides.enemyIsBoss) parts.push(`against ${BOSS_LABELS[overrides.enemyIsBoss] || overrides.enemyIsBoss}`);
    if (overrides.enemyLevel) parts.push(`at enemy level ${overrides.enemyLevel}`);
    return parts.join(' ');
  }

  // One plain-words line for the Quick -> In-depth delta.
  function deltaLine(card, quick, deep, overrides) {
    const p = pct(quick, deep);
    if (p === null) return `In-depth ${card.noun} is ${fmt(deep)}.`;
    const scenario = scenarioWords(overrides);
    if (Math.abs(p) <= PARITY_PCT) {
      return scenario ? `${capital(scenario)}: no change in ${card.noun} (within 0.1%).` : 'Confirmed within 0.1%.';
    }
    if (scenario) return `${capital(scenario)}: ${signedPct(p)} ${card.noun}.`;
    return `The Lua engine differs from the quick estimate by ${signedPct(p)} ${card.noun}.`;
  }

  function capital(s) {
    return s ? s[0].toUpperCase() + s.slice(1) : s;
  }

  function areaHtml(key) {
    const card = CARDS[key];
    return `
      <div class="go-deeper" data-go-deeper="${key}">
        <div class="gd-banner" data-gd-banner hidden></div>
        <div class="gd-controls">
          <button type="button" class="btn btn-ghost btn-sm" data-gd-calculate>Calculate Quick</button>
          <button type="button" class="btn btn-secondary btn-sm" data-gd-run>Go deeper: ${key === 'ehp' ? 'check defences' : 'check main skill'}</button>
          ${key === 'dps' ? '<button type="button" class="btn btn-secondary btn-sm" data-gd-full>Go deeper: Full DPS</button>' : ''}
          <label class="gd-scenario">Scenario
            <select data-gd-boss aria-label="${esc(card.title)} scenario">${presetOptions(false)}</select>
          </label>
          <label class="gd-scenario">Enemy level
            <input type="number" min="1" max="85" step="1" inputmode="numeric" data-gd-level placeholder="saved" aria-label="${esc(card.title)} enemy level" />
          </label>
          <p class="gd-preset-copy gd-scenario" data-gd-preset-copy>${esc(PRESETS[0].copy)}</p>
        </div>
        <div class="gd-status" data-gd-status role="status" aria-live="polite"></div>
        <div class="gd-result" data-gd-result hidden>
          ${key === 'ehp' ? '<details data-gd-hit-row hidden><summary>Quick maximum hits by damage type</summary><div data-gd-quick-hits></div></details>' : ''}
          <p class="gd-line" data-gd-quick-row hidden>Quick ${esc(card.title)}: <strong data-gd-quick>—</strong> <span class="gd-label" data-gd-quick-label></span></p>
          <p class="gd-line" data-gd-line></p>
          <p class="gd-hint" data-gd-why hidden></p>
          <details data-gd-details hidden>
            <summary>Before and after</summary>
            <p>In-depth ${esc(card.title)}: <strong data-gd-deep>—</strong> <span class="gd-label" data-gd-deep-label></span></p>
            <div data-gd-observations></div>
          </details>
        </div>
      </div>`;
  }

  function snapshotArea(key) {
    return `<div ${key === 'verify' ? 'class="go-deeper" ' : ''}data-gd-snapshot="${key}">
      ${key === 'verify' ? '<button type="button" class="btn btn-secondary btn-sm" data-gd-verify>Go deeper: fresh verification</button>' : ''}
      ${key === 'modifiers' ? '<button type="button" class="btn btn-secondary btn-sm" data-gd-modifiers>Go deeper: recheck What-If and flask effects</button>' : ''}
      ${key === 'full' ? '<details data-gd-scope hidden><summary>Choose Full DPS skill groups</summary><div class="wb-scope-list"></div></details>' : ''}
      <button type="button" class="btn btn-ghost btn-sm" data-gd-cancel hidden>Stop waiting</button>
      <div class="gd-status" data-gd-status role="status"></div>
      <div data-gd-result hidden>
        <p class="gd-line" data-gd-line></p>
        <p class="gd-hint" data-gd-why></p>
        <details><summary>Before and after</summary><div data-gd-observations></div></details>
      </div>
    </div>`;
  }

  function numericTable(metrics, before, after, fromLabel, toLabel) {
    const rows = Object.entries(metrics).filter(([metric]) => before?.[metric] != null || after?.[metric] != null);
    if (!rows.length) return '';
    return `<div class="table-scroll"><table class="data-table">
      <thead><tr><th scope="col">Metric</th><th scope="col">${esc(fromLabel)}</th><th scope="col">${esc(toLabel)}</th><th scope="col">Change</th></tr></thead>
      <tbody>${rows.map(([metric, label]) => {
        const from = before?.[metric], to = after?.[metric];
        const change = Number.isFinite(from) && Number.isFinite(to) ? pct(from, to) : null;
        const exact = (value) => Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : fmt(value);
        const tone = change > 0 ? 'wb-delta-pos' : change < 0 ? 'wb-delta-neg' : '';
        return `<tr><th scope="row">${esc(label)}</th><td>${exact(from)}</td><td>${exact(to)}</td>
          <td class="${tone}">${change === null ? '—' : signedPct(change)}</td></tr>`;
      }).join('')}</tbody>
    </table></div>`;
  }

  function ensureArea(key) {
    const anchor = document.getElementById(CARDS[key].anchor);
    if (!anchor) return null;
    const panel = anchor.closest('.forge-panel') || anchor.parentElement;
    let root = panel.querySelector(`[data-go-deeper="${key}"]`);
    if (!root) {
      anchor.insertAdjacentHTML('afterend', areaHtml(key));
      root = panel.querySelector(`[data-go-deeper="${key}"]`);
      root.querySelector('[data-gd-run]').addEventListener('click', () => run(key));
      root.querySelector('[data-gd-calculate]').addEventListener('click', () => calculateQuick(key, root));
      if (key === 'dps') {
        root.insertAdjacentHTML('afterend', snapshotArea('full'));
        root.querySelector('[data-gd-full]').addEventListener('click', () => runSnapshot('full'));
        const full = root.nextElementSibling;
        full.querySelector('[data-gd-scope]').addEventListener('change', () => {
          full.querySelector('[data-gd-result]').hidden = true;
        });
      }
      wirePresetCopy(root);
      applyLevel();
    }
    return root;
  }

  function wasmRev() {
    const info = global.PoB2LiveEngine && global.PoB2LiveEngine.getWasmInfo && global.PoB2LiveEngine.getWasmInfo();
    const c = info && (info.pob2Commit || info.pob2_commit);
    return c ? String(c).slice(0, 7) : DEFAULT_REV;
  }

  function quick() {
    if (!quickPromise) {
      const b = build;
      quickPromise = global.PoB2LiveEngine.runWasmCalc(b.raw_xml).catch((err) => {
        if (b === build) quickPromise = null; // let a retry re-run it
        throw err;
      });
    }
    return quickPromise;
  }

  function stop(key) {
    const s = state[key];
    if (!s) return;
    if (s.ticker) s.ticker.stop();
    if (s.controller) s.controller.abort();
    delete state[key];
  }

  function reset(key) {
    stop(key);
    const root = ensureArea(key);
    if (!root) return;
    root.querySelector('[data-gd-result]').hidden = true;
    root.querySelector('[data-gd-quick-row]').hidden = true;
    const hits = root.querySelector('[data-gd-hit-row]');
    if (hits) {
      hits.hidden = true;
      hits.open = false;
    }
    root.querySelector('[data-gd-details]').hidden = true;
    root.querySelector('[data-gd-details]').open = false;
    root.querySelector('[data-gd-line]').textContent = '';
    root.querySelector('[data-gd-why]').hidden = true;
    root.querySelector('[data-gd-calculate]').disabled = false;
    root.querySelector('[data-gd-calculate]').textContent = 'Calculate Quick';
    root.querySelector('[data-gd-status]').innerHTML = '';
    root.querySelector('[data-gd-banner]').hidden = true;
    root.querySelector('[data-gd-run]').disabled = false;
    root.querySelector('[data-gd-boss]').value = '';
    root.querySelector('[data-gd-preset-copy]').textContent = PRESETS[0].copy;
    root.querySelector('[data-gd-level]').value = '';
  }

  function plainError(err) {
    const msg = String((err && err.message) || err || '');
    if (/timed out/i.test(msg)) return 'The Lua engine did not answer within 90 s. It may still be waking up after being idle; retrying usually works.';
    if (/INVALID_CONFIG/.test(msg)) return `The scenario was rejected: ${msg.replace(/^.*INVALID_CONFIG:\s*/, '')}`;
    if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return "Couldn't reach the Lua engine. Check your connection, then retry.";
    return `The Lua engine couldn't finish: ${msg || 'unknown error'}`;
  }

  function isNetworkError(err) {
    return /Failed to fetch|NetworkError|Load failed/i.test(String((err && err.message) || err || ''));
  }

  // Engine phase from the worker's /health (Batch 9): "starting" while the daemon boots or the boot warmup still
  // holds it, else "running". No health (an old worker, a mock, or no answer) reads as "running".
  const STARTING_WARMUP = ['pending', 'booting', 'running'];
  function enginePhase(health) {
    if (!health || typeof health !== 'object') return 'running';
    if (health.daemon_alive === false) return 'starting';
    if (health.warmup && STARTING_WARMUP.includes(health.warmup.state)) return 'starting';
    return 'running';
  }

  // The wait hint in brackets, from this host's recent runs when /health reports them (worker `recent`, ms).
  const DEFAULT_WAIT = 'usually about 45 s; the first run after the engine has been idle can take up to 90 s';
  function waitEstimate(health) {
    const recent = (health && health.recent) || {};
    const secs = (ms) => Math.max(1, Math.round(ms / 1000));
    const ok = (ms) => Number.isFinite(ms) && ms > 0;
    if (enginePhase(health) === 'starting') {
      return ok(recent.cold_ms_median)
        ? `starting up; recent first runs took about ${secs(recent.cold_ms_median)} s`
        : 'starting up; the first run after a wake usually takes under a minute';
    }
    if (ok(recent.warm_ms_median)) return `the engine is warm; recent runs took about ${secs(recent.warm_ms_median)} s each`;
    return DEFAULT_WAIT;
  }

  const PHASE_WORDS = {
    connecting: 'Contacting the Lua engine…',
    waking: 'Waiting for the Lua worker to respond…',
    queued: 'Waiting in the Lua worker queue…',
    starting: 'Starting PoB in Lua…',
    retrying: 'Waking the Lua engine, retrying…',
  };
  const WAKE_HINT_MS = 3000; // a /health slower than this means the host was asleep

  function abortPromise(signal) {
    return new Promise((_, reject) => {
      if (signal.aborted) reject(new Error('aborted'));
      else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  }

  // Ask /health first (it wakes a sleeping host and says whether PoB is still booting), inside the same budget.
  async function engineHealth(deadline, signal, onPhase) {
    const eng = global.PoB2LiveEngine;
    if (!eng.warmUp) return null;
    onPhase('connecting', null);
    const slow = setTimeout(() => onPhase('waking', null), WAKE_HINT_MS);
    try {
      const res = await Promise.race([
        eng.warmUp(undefined, { maxAgeMs: 10000, timeoutMs: Math.max(1000, deadline - Date.now()) }),
        abortPromise(signal),
      ]);
      return (res && res.health) || null;
    } catch (err) {
      if (signal.aborted) throw err;
      return null;
    } finally {
      clearTimeout(slow);
    }
  }

  // A sleeping host can answer with a bare 502 (no CORS headers), which the browser reports as a network error.
  // Treat those as "waking" and retry inside one ~90 s budget (outline §5) before giving up.
  // call(timeoutMs) issues one request; every Go deeper Lua call goes through here. onPhase(phase, health).
  async function withWake(call, signal, onPhase) {
    const budget = global.PoB2LiveEngine.GO_DEEPER_TIMEOUT_MS || 90000;
    const deadline = Date.now() + budget;
    const health = await engineHealth(deadline, signal, onPhase);
    onPhase(enginePhase(health), health);
    for (;;) {
      try {
        return await call(Math.max(1000, deadline - Date.now()));
      } catch (err) {
        if (signal.aborted || !isNetworkError(err)) throw err;
        if (Date.now() + 5000 >= deadline) throw new Error(`Worker request timed out after ${Math.round(budget / 1000)}s`);
        onPhase('retrying', health);
        await new Promise((r) => setTimeout(r, 5000));
        if (signal.aborted) throw err;
      }
    }
  }

  function deepCalcWithWake(xml, overrides, signal, onPhase) {
    return withWake((timeoutMs) => global.PoB2LiveEngine.runDeepCalc(xml, overrides, { signal, timeoutMs }), signal, onPhase);
  }

  function deepRequestWithWake(path, body, signal, onPhase) {
    return withWake((timeoutMs) => global.PoB2LiveEngine.runDeepRequest(path, body, {
      signal, timeoutMs, onJobStatus: (status) => onPhase(status === 'queued' ? 'queued' : 'running'),
    }), signal, onPhase);
  }

  // Progress ticker shared by every Go deeper area: returns { phase(name, health), stop }.
  function ticker(status, what) {
    const started = Date.now();
    let phase = 'running';
    let health = null;
    const tick = () => {
      const s = Math.round((Date.now() - started) / 1000);
      const words = PHASE_WORDS[phase] || what;
      status.innerHTML = `<span class="gd-spinner" aria-hidden="true"></span> ${esc(words)} ${s} s <span class="gd-hint">(${esc(waitEstimate(health))})</span>`;
    };
    tick();
    const timer = setInterval(tick, 1000);
    return {
      phase: (p, h) => { phase = p; if (h) health = h; tick(); },
      stop: () => clearInterval(timer),
    };
  }

  async function calculateQuick(key, root) {
    const myBuild = build;
    const btn = root.querySelector('[data-gd-calculate]');
    btn.disabled = true;
    const hadError = btn.textContent === 'Retry Quick';
    btn.textContent = 'Calculating Quick…';
    try {
      const calc = await quick();
      if (myBuild === build) {
        showQuick(root, CARDS[key], CARDS[key].pick(calc, myBuild), calc);
        if (hadError && !state[key]) root.querySelector('[data-gd-status]').textContent = '';
      }
    } catch (error) {
      if (myBuild === build) btn.textContent = 'Retry Quick';
      if (myBuild === build && !state[key]) root.querySelector('[data-gd-status]').textContent = error.message;
    } finally {
      if (myBuild === build) {
        if (btn.textContent !== 'Retry Quick') btn.textContent = 'Calculate Quick';
        btn.disabled = false;
      }
    }
  }

  function offerRetry(status, error, retry) {
    status.innerHTML = `<span class="gd-error">${esc(plainError(error))}</span> <button type="button" class="btn btn-ghost btn-sm" data-gd-retry>Retry</button>`;
    status.querySelector('[data-gd-retry]').addEventListener('click', retry);
  }

  async function runNativeCard(key, task, calculate) {
    const source = build;
    const root = document.querySelector(`[data-gd-snapshot="${key}"]`);
    const btn = document.querySelector(`[data-gd-${key}]`);
    if (!source?.raw_xml || !root || !btn || state[key]) return;
    const status = root.querySelector('[data-gd-status]');
    const cancel = root.querySelector('[data-gd-cancel]');
    const scope = root.querySelector('[data-gd-scope]');
    const controller = new AbortController();
    const { signal } = controller;
    const t = ticker(status, task);
    state[key] = { controller, ticker: t };
    btn.disabled = true;
    if (scope) scope.inert = true;
    cancel.hidden = false;
    cancel.onclick = () => {
      controller.abort();
      t.stop();
      status.textContent = 'Stopped waiting for LuaJIT.';
    };
    try {
      const render = await calculate(source, root, signal, t.phase);
      if (signal.aborted || source !== build) return;
      render();
      root.querySelector('[data-gd-result]').hidden = false;
      status.textContent = '';
    } catch (error) {
      if (!signal.aborted && source === build) offerRetry(status, error, () => runNativeCard(key, task, calculate));
    } finally {
      t.stop();
      if (state[key]?.controller === controller) delete state[key];
      if (source === build) {
        btn.disabled = false;
        if (scope) scope.inert = false;
        cancel.hidden = true;
        cancel.onclick = null;
      }
    }
  }

  function runSnapshot(key) {
    const full = key === 'full';
    const task = full ? 'Calculating configured Full DPS…' : 'Reimporting this build in a fresh Lua session…';
    return runNativeCard(key, task, async (source, root, signal, phase) => {
      const quickBaseline = full
        ? calculateQuick('dps', document.querySelector('[data-go-deeper="dps"]'))
        : global.PoB2LiveEngine.runWasmParity(source.raw_xml, signal).catch(() => null);
      const scope = full && isAdvanced() ? Object.fromEntries([...root.querySelectorAll('[data-gd-group]')]
        .filter((input) => input.checked !== (input.dataset.imported === 'true'))
        .map((input) => [input.dataset.gdGroup, input.checked])) : {};
      const request = { xml: source.raw_xml, operation: full ? 'parity' : 'verify', scope };
      const response = await deepRequestWithWake('/api/workbench', request, signal, phase);
      const browser = await quickBaseline;
      return () => renderSnapshot(root, source, response, browser, full, Object.keys(scope).length > 0);
    });
  }

  function renderSnapshot(root, source, response, browser, full, hasScope) {
    const native = response.baseline;
    if (!native?.stats) throw new Error('The worker returned no build statistics.');
    const label = `LuaJIT · ${response.pob_commit?.slice(0, 7) || DEFAULT_REV}`;
    const line = root.querySelector('[data-gd-line]');
    const why = root.querySelector('[data-gd-why]');
    const details = root.querySelector('[data-gd-observations]');
    if (full) {
      line.textContent = native.stats.FullDPS > 0
        ? `Configured Full DPS is ${fmt(native.stats.FullDPS)}.` : 'PoB returned no positive Full DPS for this build.';
      why.textContent = hasScope
        ? 'LuaJIT rebuilt Full DPS using your selected skill groups. Quick shows the main skill.'
        : 'Full DPS uses the skills and counts included in your saved PoB configuration. Quick shows the main skill.';
      const current = numericTable({ FullDPS: 'Full DPS' }, { FullDPS: num(source.stats?.FullDPS) }, native.stats, 'Saved export', label);
      const contributions = (native.contributions || []).map((row) => `<li>${esc(row.name)} × ${esc(row.count)} · ${fmt(row.total)} DPS</li>`).join('');
      details.innerHTML = current + (contributions ? `<ul>${contributions}</ul>` : '');
    } else {
      const metrics = Object.keys(VERIFY_STATS).filter((metric) => browser?.stats?.[metric] != null && native.stats[metric] != null);
      const differences = metrics.filter((metric) => !global.PoB2ParityCompare.equivalent(browser.stats[metric], native.stats[metric]));
      const revisionsMatch = browser?.pob2_commit && browser.pob2_commit === response.pob_commit;
      const browserContext = browser?.context;
      const nativeContext = native.context;
      const config = browserContext?.config || {};
      const nativeConfig = nativeContext?.config || {};
      const contextMatch = browserContext && nativeContext
        && JSON.stringify(browserContext.groups) === JSON.stringify(nativeContext.groups)
        && ['main_group', 'config_set', 'skill_set', 'item_set', 'tree_set'].every((key) => browserContext[key] === nativeContext[key])
        && Object.keys(config).length === Object.keys(nativeConfig).length
        && Object.keys(config).every((key) => config[key] === nativeConfig[key]);
      line.textContent = 'LuaJIT finished a fresh recalculation.';
      why.textContent = 'The original build was reimported in LuaJIT. A browser comparison was unavailable.';
      if (metrics.length && !revisionsMatch) {
        why.textContent = 'The browser and worker used different PoB revisions.';
      } else if (metrics.length && !contextMatch) {
        why.textContent = 'The browser and worker used different build selections.';
      } else if (metrics.length) {
        line.textContent = differences.length ? `${differences.length} of ${metrics.length} metrics differ after a fresh reimport.`
          : `Fresh verification matched all ${metrics.length} metrics.`;
        why.textContent = 'LuaJIT reloaded the original build from scratch and compared the figures with browser WASM.';
      }
      details.innerHTML = numericTable(VERIFY_STATS, browser?.stats, native.stats,
        browser ? `WASM · ${browser.pob2_commit?.slice(0, 7) || wasmRev()}` : 'Quick unavailable', label);
    }
  }

  function runModifiers() {
    return runNativeCard('modifiers', 'Checking the saved build and temporary changes in LuaJIT…', async (source, root, signal, phase) => {
      const whatIf = document.getElementById('whatIfInput').value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const response = await deepRequestWithWake('/api/calc', { xml: source.raw_xml, include_groups: whatIf.length > 0,
        include_flasks_off: true, what_if_mods: whatIf }, signal, phase);
      return () => renderModifiers(root, source, response);
    });
  }

  function renderModifiers(root, source, response) {
    const rows = response.what_if_results || [];
    const combined = rows.find((row) => row.combined) || rows[0];
    const ehp = pct(num(response.defences_live?.TotalEHP), num(response.flasks_off_defences?.TotalEHP));
    root.querySelector('[data-gd-line]').textContent = combined
      ? `${combined.label}: ${signedPct(combined.dps_delta_pct)} main skill DPS and ${signedPct(combined.ehp_delta_pct)} effective hit pool.`
      : ehp === null ? 'LuaJIT completed the defence check.' : `With flasks and charms off: ${signedPct(ehp)} effective hit pool.`;
    root.querySelector('[data-gd-why]').textContent = 'LuaJIT recalculated temporary modifiers and switched flask and charm effects off in a separate run.';
    const main = source.skills?.find((skill) => skill.is_main);
    const savedSkill = response.groups?.find((row) => row.xml_index === main?.group && row.skill === main?.active_skill);
    const before = response.what_if_baseline || { dps: savedSkill?.combined_dps, ehp: response.defences_live?.TotalEHP };
    const revision = response.pob2_commit?.slice(0, 7) || DEFAULT_REV;
    root.querySelector('[data-gd-observations]').innerHTML = '<h4>Flasks and charms</h4>' +
      numericTable({ ...MAX_HITS, TotalEHP: 'Effective hit pool' },
        response.defences_live, response.flasks_off_defences, 'Saved state', `Off · LuaJIT ${revision}`) +
      rows.map((row) => `<h4>${esc(row.label)}</h4>${numericTable({ dps: 'Main skill DPS', ehp: 'Effective hit pool' },
        before, { dps: row.new_dps, ehp: row.new_ehp }, 'Before', `After · LuaJIT ${revision}`)}`).join('');
  }

  async function run(key) {
    if (!build || !build.raw_xml || !global.PoB2LiveEngine) return;
    const card = CARDS[key];
    const root = ensureArea(key);
    stop(key);
    const myBuild = build;
    const overrides = scenarioOf(root);
    const level = root.querySelector('[data-gd-level]');
    if (isAdvanced() && !level.reportValidity()) return;
    const btn = root.querySelector('[data-gd-run]');
    const status = root.querySelector('[data-gd-status]');
    const result = root.querySelector('[data-gd-result]');
    const controller = new AbortController();
    btn.disabled = true;
    const t = ticker(status, 'Running full PoB in Lua…');
    state[key] = { controller, ticker: t };

    // Quick (WASM) first if it isn't there yet, so a Lua failure still leaves the Quick number on the card.
    const quickRun = quick().then((calc) => {
      if (myBuild !== build) return null;
      const q = card.pick(calc, myBuild);
      showQuick(root, card, q, calc);
      return { value: q, calc };
    }, () => ({ value: null, calc: null }));
    try {
      const [deepCalc, { value: q, calc }] = await Promise.all([
        deepCalcWithWake(myBuild.raw_xml, overrides, controller.signal, t.phase),
        quickRun,
      ]);
      if (myBuild !== build) return;
      const deep = card.pick(deepCalc, myBuild);
      const rev = deepCalc && deepCalc.pob2_commit ? String(deepCalc.pob2_commit).slice(0, 7) : DEFAULT_REV;
      const revDiffers = calc?.pob2_commit && String(calc.pob2_commit).slice(0, 7) !== rev;
      result.hidden = false;
      root.querySelector('[data-gd-deep]').textContent = fmt(deep);
      root.querySelector('[data-gd-deep-label]').textContent = `Lua · ${rev}`;
      root.querySelector('[data-gd-line]').textContent = revDiffers
        ? `In-depth ${card.noun} is ${fmt(deep)}. The engines used different PoB revisions.`
        : deltaLine(card, q, deep, overrides);
      const why = root.querySelector('[data-gd-why]');
      why.textContent = Object.keys(overrides).length
        ? 'LuaJIT applied the selected enemy settings to the saved build.'
        : 'Both engines recalculated the same saved build settings.';
      why.hidden = false;
      root.querySelector('[data-gd-details]').hidden = false;
      root.querySelector('[data-gd-observations]').innerHTML = key === 'ehp'
        ? numericTable({ ...MAX_HITS, TotalEHP: 'Effective hit pool' }, calc?.defences_live, deepCalc.defences_live, 'Quick', 'In-depth') +
          '<p>Max hit is the largest single hit you can survive. Effective hit pool models durability across repeated hits.</p>'
        : numericTable({ CombinedDPS: card.title }, { CombinedDPS: q }, { CombinedDPS: deep }, 'Quick', 'In-depth');
      status.innerHTML = '';
    } catch (err) {
      if (myBuild !== build || controller.signal.aborted) return;
      offerRetry(status, err, () => run(key));
    } finally {
      t.stop();
      if (state[key] && state[key].controller === controller) delete state[key];
      if (myBuild === build) btn.disabled = false;
    }
  }

  function showQuick(root, card, q, calc) {
    const commit = calc.pob2_commit;
    const rev = commit ? String(commit).slice(0, 7) : wasmRev();
    root.querySelector('[data-gd-result]').hidden = false;
    root.querySelector('[data-gd-quick-row]').hidden = false;
    root.querySelector('[data-gd-quick]').textContent = fmt(q);
    root.querySelector('[data-gd-quick-label]').textContent = `WASM · ${rev}`;
    const hits = root.querySelector('[data-gd-hit-row]');
    if (hits && calc.defences_live) {
      hits.querySelector('[data-gd-quick-hits]').innerHTML = `<ul>${Object.entries(MAX_HITS).map(([key, label]) =>
        `<li>${esc(label)} · ${fmt(num(calc.defences_live[key]))}</li>`).join('')}</ul>`;
      hits.hidden = false;
    }
    // Version banner: the stats PoB saved in the XML disagree with what rev 5b1fd93 computes.
    const saved = num(build && build.stats && build.stats[card.xmlKey]);
    const p = saved > 0 && q !== null ? pct(saved, q) : null;
    const banner = root.querySelector('[data-gd-banner]');
    if (p !== null && Math.abs(p) > VERSION_DIFF_PCT) {
      banner.textContent = `This export saved ${fmt(saved)} ${card.noun}. Quick recalculated it using PoB 2 rev ${rev}.`;
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }


  // ---------- Batch 6: ranking check (WASM support_ranker -> Lua workbench compare) ----------

  const RANK_TOP = 5;
  const CLOSE_PCT = 1; // Lua DPS gains within 1 point of each other are a near-tie

  function ordinal(i) {
    return `#${i + 1}`;
  }

  /* Plain-words verdict on two orderings of the same picks.
     wasm: [{ name, pct }] in WASM order. lua: { [name]: { pct } | { error } }. Returns { verdict, line, rows, notes }. */
  function explainRanking(wasm, lua, ctx = {}) {
    const tested = wasm.filter((w) => lua[w.name] && Number.isFinite(lua[w.name].pct));
    const luaOrder = tested.slice().sort((a, b) => lua[b.name].pct - lua[a.name].pct || wasm.indexOf(a) - wasm.indexOf(b));
    const wasmOrder = tested; // already in WASM order
    const luaRank = new Map(luaOrder.map((w, i) => [w.name, i]));
    const wasmRank = new Map(wasmOrder.map((w, i) => [w.name, i]));
    const rows = wasm.map((w) => {
      const l = lua[w.name];
      if (!l || !Number.isFinite(l.pct)) {
        return { name: w.name, wasmPct: w.pct, luaPct: null, wasmRank: null, luaRank: null, move: 'untested', note: (l && l.error) || 'Lua could not test it' };
      }
      const wr = wasmRank.get(w.name);
      const lr = luaRank.get(w.name);
      return { name: w.name, wasmPct: w.pct, luaPct: l.pct, wasmRank: wr, luaRank: lr, move: lr < wr ? 'up' : lr > wr ? 'down' : 'same' };
    });
    const scenario = ctx.scenario ? `${capital(ctx.scenario)}: ` : '';
    const notes = [];
    let verdict;
    let line;
    if (tested.length < 2) {
      verdict = 'untested';
      line = tested.length ? `${scenario}Lua could test only ${tested[0].name}, so there's no order to check.` : `${scenario}Lua couldn't test any of these picks.`;
    } else {
      const moved = luaOrder.filter((w, i) => wasmOrder[i] !== w);
      if (!moved.length) {
        verdict = 'confirmed';
        line = `${scenario}Lua confirms all ${tested.length} picks in the same order. Top pick: ${luaOrder[0].name}.`;
      } else if (luaOrder[0] === wasmOrder[0]) {
        verdict = 'reordered';
        const pair = moved.length === 2 && luaRank.get(moved[0].name) === wasmRank.get(moved[1].name);
        line = pair
          ? `${scenario}Top pick holds (${luaOrder[0].name}); ${ordinal(wasmRank.get(moved[1].name))} and ${ordinal(wasmRank.get(moved[0].name))} swap.`
          : `${scenario}Top pick holds (${luaOrder[0].name}); the rest reorder: ${moved.map((w) => `${w.name} ${ordinal(wasmRank.get(w.name))} → ${ordinal(luaRank.get(w.name))}`).join(', ')}.`;
      } else {
        verdict = 'new_top';
        line = `${scenario}Lua puts ${luaOrder[0].name} first (the quick ranking had it ${ordinal(wasmRank.get(luaOrder[0].name))}); ${wasmOrder[0].name} drops to ${ordinal(luaRank.get(wasmOrder[0].name))}.`;
      }
      // Close calls: a swap between picks Lua scores within 1 point is a near-tie, not a real disagreement.
      for (let i = 0; i + 1 < luaOrder.length; i++) {
        const a = luaOrder[i];
        const b = luaOrder[i + 1];
        if (Math.abs(lua[a.name].pct - lua[b.name].pct) < CLOSE_PCT && wasmRank.get(a.name) > wasmRank.get(b.name)) {
          notes.push(`${a.name} and ${b.name} are within ${CLOSE_PCT}% of each other in Lua, so their order is close to a tie.`);
        }
      }
    }
    rows.filter((r) => r.move === 'untested').forEach((r) => notes.push(`Lua couldn't test ${r.name}: ${r.note}.`.replace(/\.\.$/, '.')));
    if (ctx.replaced) {
      notes.push(`Why the numbers differ: the quick ranking adds each support as an extra gem; Lua swaps it in for ${ctx.replaced} and runs full PoB. Compare the order, not the % values.`);
    }
    return { verdict, line, rows, notes };
  }

  let rankData = null;
  let rankPicks = [];

  function rankAreaHtml() {
    return `
      <div class="go-deeper" data-go-deeper="rank">
        <div class="gd-controls">
          <button type="button" class="btn btn-secondary btn-sm" data-gd-run>Go deeper: check this ranking in Lua (~45 s)</button>
          <label class="gd-scenario">Scenario
            <select data-gd-boss aria-label="Ranking check scenario">${presetOptions(true)}</select>
          </label>
          <p class="gd-preset-copy gd-scenario" data-gd-preset-copy>${esc(PRESETS[0].copy)}</p>
        </div>
        <div class="gd-status" data-gd-status role="status" aria-live="polite"></div>
        <div class="gd-result" data-gd-result hidden>
          <p class="gd-line" data-gd-line></p>
          <p class="gd-hint">The browser added each support as a trial. LuaJIT tests it in an occupied socket.</p>
          <details><summary>Before and after</summary><div class="table-scroll"><table class="data-table gd-rank-table">
            <thead><tr><th>Pick</th><th class="num">Quick <span class="gd-label" data-gd-quick-label></span></th><th class="num">In-depth <span class="gd-label" data-gd-deep-label></span></th><th>Lua says</th></tr></thead>
            <tbody data-gd-rank-rows></tbody>
          </table></div>
          <ul class="gd-notes" data-gd-notes></ul></details>
        </div>
      </div>`;
  }

  function offerRankCheck(data, picks) {
    const out = document.getElementById('advisorSupportsOutput');
    if (!out) return;
    let root = document.querySelector('[data-go-deeper="rank"]');
    if (!root) {
      out.insertAdjacentHTML('afterend', rankAreaHtml());
      root = document.querySelector('[data-go-deeper="rank"]');
      root.querySelector('[data-gd-run]').addEventListener('click', runRankCheck);
      wirePresetCopy(root);
      applyLevel();
    }
    if (data !== rankData) {
      stop('rank');
      root.querySelector('[data-gd-result]').hidden = true;
      root.querySelector('[data-gd-status]').innerHTML = '';
      root.querySelector('[data-gd-run]').disabled = false;
    }
    rankData = data;
    rankPicks = (picks || []).slice(0, RANK_TOP).map((p) => ({ name: p.name, pct: Number(p.dps_delta_pct) }));
    root.hidden = rankPicks.length < 2;
  }

  function signedPts(v) {
    return v === null || v === undefined ? '—' : signedPct(v);
  }

  async function runRankCheck() {
    const root = document.querySelector('[data-go-deeper="rank"]');
    if (!root || !build || !build.raw_xml || rankPicks.length < 2) return;
    stop('rank');
    const myBuild = build;
    const myData = rankData;
    const picks = rankPicks.slice();
    const boss = isAdvanced() ? presetById(root.querySelector('[data-gd-boss]').value).overrides.enemyIsBoss || '' : '';
    const btn = root.querySelector('[data-gd-run]');
    const status = root.querySelector('[data-gd-status]');
    const controller = new AbortController();
    const signal = controller.signal;
    btn.disabled = true;
    const t = ticker(status, 'Re-running the top picks in full PoB (Lua)…');
    state.rank = { controller };
    const call = (body) => deepRequestWithWake('/api/workbench', { ...body, xml: myBuild.raw_xml }, signal, t.phase);
    try {
      const review = await call({ operation: 'review' });
      const groups = review.groups || [];
      const mainGroup = review.baseline && review.baseline.main_group;
      const group = groups.find((g) => myData.socket_group != null && g.xml_index === myData.socket_group) || groups.find((g) => g.group === mainGroup);
      if (!group || group.group !== mainGroup) throw new Error('RANK_SCOPE: the Lua check covers the main skill group only.');
      const supports = (group.supports || []).filter((g) => g.enabled);
      if (!supports.length) throw new Error('RANK_SCOPE: this skill has no support for Lua to swap, so it cannot check the ranking.');
      const replaced = supports[supports.length - 1];
      const options = await call({ operation: 'support_options', group: group.group, position: replaced.id });
      const byName = new Map((options.candidates || []).map((c) => [String(c.name).toLowerCase(), c.id]));
      const lua = {};
      const edits = [];
      const names = [];
      picks.forEach((p) => {
        const id = byName.get(p.name.toLowerCase());
        if (id) { edits.push({ kind: 'support', group: group.group, position: replaced.id, id }); names.push(p.name); }
        else lua[p.name] = { error: `it can't replace ${replaced.name} in this group` };
      });
      if (edits.length) {
        const overlay = boss ? { enemyIsBoss: boss } : {};
        const cmp = await call({ operation: 'compare', profiles: { mapping: {}, boss: overlay }, candidates: edits });
        const base = (cmp.baselines && cmp.baselines.boss) || {};
        const metric = Number(base.CombinedDPS) > 0 ? 'CombinedDPS' : 'FullDPS';
        (cmp.results || []).forEach((row) => {
          const name = names[row.index - 1];
          const trial = row.profiles && row.profiles.boss;
          const d = trial && Number(trial.delta && trial.delta[metric]);
          lua[name] = Number.isFinite(d) && Number(base[metric]) > 0 ? { pct: (d / Number(base[metric])) * 100 } : { error: row.error || 'no result' };
        });
        root.dataset.luaRev = cmp.pob_commit ? String(cmp.pob_commit).slice(0, 7) : DEFAULT_REV;
      }
      if (myBuild !== build || myData !== rankData) return;
      const ex = explainRanking(picks, lua, { scenario: boss ? scenarioWords({ enemyIsBoss: boss }) : '', replaced: replaced.name });
      renderRankResult(root, ex);
      status.innerHTML = '';
    } catch (err) {
      if (myBuild !== build || signal.aborted) return;
      const msg = String((err && err.message) || err);
      status.innerHTML = /^RANK_SCOPE:/.test(msg)
        ? `<span class="gd-error">${esc(msg.replace(/^RANK_SCOPE:\s*/, '').replace(/^./, (c) => c.toUpperCase()))}</span>`
        : `<span class="gd-error">${esc(plainError(err))}</span> <button type="button" class="btn btn-ghost btn-sm" data-gd-retry>Retry</button>`;
      const retry = status.querySelector('[data-gd-retry]');
      if (retry) retry.addEventListener('click', runRankCheck);
    } finally {
      t.stop();
      if (state.rank && state.rank.controller === controller) delete state.rank;
      if (myBuild === build) btn.disabled = false;
    }
  }

  function renderRankResult(root, ex) {
    const moveText = { same: '= same place', up: '↑ moves up', down: '↓ moves down', untested: '— not tested' };
    root.querySelector('[data-gd-result]').hidden = false;
    root.dataset.verdict = ex.verdict;
    root.querySelector('[data-gd-line]').textContent = ex.line;
    root.querySelector('[data-gd-quick-label]').textContent = `WASM · ${wasmRev()}`;
    root.querySelector('[data-gd-deep-label]').textContent = `Lua · ${root.dataset.luaRev || DEFAULT_REV}`;
    root.querySelector('[data-gd-rank-rows]').innerHTML = ex.rows.map((r) => `
      <tr data-move="${r.move}"><th scope="row">${esc(r.name)}</th>
        <td class="num">${r.wasmRank === null ? '—' : ordinal(r.wasmRank)} <small>${esc(signedPts(r.wasmPct))}</small></td>
        <td class="num">${r.luaRank === null ? '—' : ordinal(r.luaRank)} <small>${esc(signedPts(r.luaPct))}</small></td>
        <td class="gd-move is-${r.move}">${moveText[r.move]}</td></tr>`).join('');
    root.querySelector('[data-gd-notes]').innerHTML = ex.notes.map((n) => `<li>${esc(n)}</li>`).join('');
  }

  // ---------- Batch 6: autoconfig plan as Go deeper (Lua-only, D13) ----------

  const CHANGE_STATUSES = new Set(['enable', 'disable', 'set-value']);

  function sameValue(a, b) {
    return a !== undefined && b !== undefined && String(a) === String(b);
  }

  // Per profile: settings the plan would change from the saved config, and saved settings it strips.
  function summarisePlan(plan) {
    const profiles = (plan && plan.profiles) || [];
    const rows = profiles.map((p) => {
      const decisions = Object.values(p.decisions || {});
      const changes = decisions.filter((d) => CHANGE_STATUSES.has(d.status)
        && !(d.status === 'set-value' && sameValue(d.value, d.imported_value))
        && !(d.status === 'disable' && (d.imported_value === undefined || d.imported_value === false)));
      return {
        id: p.id,
        title: String(p.title || p.id).replace(/^AutoConfig\s*[—-]\s*/, ''),
        changes: changes.length,
        examples: changes.slice(0, 2).map((d) => d.label || d.var),
        stripped: (p.conflicts || []).length,
        checked: decisions.length,
      };
    });
    const checked = rows.length ? Math.max(...rows.map((r) => r.checked)) : 0;
    const ranked = rows.slice().sort((a, b) => b.changes - a.changes);
    let line;
    if (!rows.length) line = 'The Lua engine returned no profiles.';
    else if (!ranked[0].changes) line = `Lua checked ${checked} combat settings for ${rows.length} situations. Your saved config already matches every one.`;
    else {
      const top = ranked[0];
      line = `Lua checked ${checked} combat settings for ${rows.length} situations. ${top.title} differs most from your saved config: ${top.changes} change${top.changes === 1 ? '' : 's'}${top.examples.length ? ` (e.g. ${top.examples.join(', ')})` : ''}.`;
    }
    return { rows: ranked, line, checked };
  }

  function configAreaHtml() {
    return `
      <div class="go-deeper" data-go-deeper="config">
        <p class="panel-desc">Which combat settings fit each situation (Mapping, Sustained Boss, Burst, Defensive) and which of your saved ones PoB can't back up.</p>
        <div class="gd-controls"><button type="button" class="btn btn-secondary btn-sm" data-gd-run>Go deeper: AutoConfig plan (~45 s)</button></div>
        <div class="gd-status" data-gd-status role="status" aria-live="polite"></div>
        <div class="gd-result" data-gd-result hidden>
          <p class="gd-line" data-gd-line></p>
          <span class="gd-label" data-gd-deep-label></span>
          <ol class="insight-bars" data-gd-plan-rows></ol>
        </div>
      </div>`;
  }

  function ensureConfigArea() {
    const anchor = document.getElementById('wbReview');
    if (!anchor) return null;
    let root = document.querySelector('[data-go-deeper="config"]');
    if (!root) {
      anchor.insertAdjacentHTML('afterend', configAreaHtml());
      root = document.querySelector('[data-go-deeper="config"]');
      root.querySelector('[data-gd-run]').addEventListener('click', runConfigPlan);
    }
    return root;
  }

  async function runConfigPlan() {
    const root = ensureConfigArea();
    if (!root || !build || !build.raw_xml) return;
    stop('config');
    const myBuild = build;
    const btn = root.querySelector('[data-gd-run]');
    const status = root.querySelector('[data-gd-status]');
    const controller = new AbortController();
    btn.disabled = true;
    const t = ticker(status, 'Planning combat settings in full PoB (Lua)…');
    state.config = { controller };
    try {
      const plan = await deepRequestWithWake('/autoconfig/plan', { xml: myBuild.raw_xml, locks: {}, overrides: {} }, controller.signal, t.phase);
      if (myBuild !== build) return;
      const sum = summarisePlan(plan);
      root.querySelector('[data-gd-result]').hidden = false;
      root.querySelector('[data-gd-line]').textContent = sum.line;
      root.querySelector('[data-gd-deep-label]').textContent = `Lua · ${plan.pob2_commit ? String(plan.pob2_commit).slice(0, 7) : DEFAULT_REV}`;
      const top = Math.max(1, ...sum.rows.map((r) => r.changes));
      root.querySelector('[data-gd-plan-rows]').innerHTML = sum.rows.map((r) => `
        <li><span class="ib-label">${esc(r.title)}</span>
          <span class="ib-track"><span class="ib-fill" style="width:${Math.max(2, Math.round((r.changes / top) * 100))}%"></span></span>
          <span class="ib-val">${r.changes} change${r.changes === 1 ? '' : 's'}${r.stripped ? ` · ${r.stripped} saved setting${r.stripped === 1 ? '' : 's'} not backed` : ''}</span></li>`).join('');
      status.innerHTML = '';
    } catch (err) {
      if (myBuild !== build || controller.signal.aborted) return;
      status.innerHTML = `<span class="gd-error">${esc(plainError(err))}</span> <button type="button" class="btn btn-ghost btn-sm" data-gd-retry>Retry</button>`;
      status.querySelector('[data-gd-retry]').addEventListener('click', runConfigPlan);
    } finally {
      t.stop();
      if (state.config && state.config.controller === controller) delete state.config;
      if (myBuild === build) btn.disabled = false;
    }
  }

  function onBuildLoaded(b) {
    if (b === build) return;
    build = b;
    quickPromise = null;
    Object.keys(CARDS).forEach(reset);
    ['rank', 'config', 'full', 'verify', 'modifiers'].forEach(stop);
    const anchor = document.getElementById('liveVerifyAnchor');
    if (anchor && !anchor.firstElementChild) {
      anchor.innerHTML = snapshotArea('verify') + snapshotArea('modifiers');
      anchor.querySelector('[data-gd-verify]').addEventListener('click', () => runSnapshot('verify'));
      anchor.querySelector('[data-gd-modifiers]').addEventListener('click', runModifiers);
    }
    document.querySelectorAll('[data-gd-snapshot]').forEach((root) => {
      root.querySelector('[data-gd-result]').hidden = true;
      root.querySelector('[data-gd-status]').textContent = '';
      root.querySelector('[data-gd-result] details').open = false;
      root.querySelector('[data-gd-cancel]').hidden = true;
      const options = root.querySelector('[data-gd-scope]');
      if (options) {
        options.open = false;
        options.inert = false;
        const groups = (b.skills || []).filter((skill) => skill.enabled && skill.gems.some((gem) => !gem.is_support));
        options.querySelector('.wb-scope-list').innerHTML = groups.map((skill) => `<label><input type="checkbox"
          data-gd-group="${esc(skill.group)}" data-imported="${skill.include_in_full_dps}"${skill.include_in_full_dps ? ' checked' : ''}>
          ${esc(skill.active_skill)} · group ${esc(skill.group)}</label>`).join('');
      }
    });
    applyLevel();
    document.querySelectorAll('[data-gd-full], [data-gd-verify], [data-gd-modifiers]').forEach((button) => { button.disabled = false; });
    rankData = null;
    const rank = document.querySelector('[data-go-deeper="rank"]');
    if (rank) rank.hidden = true;
    const config = ensureConfigArea();
    if (config) {
      config.querySelector('[data-gd-result]').hidden = true;
      config.querySelector('[data-gd-status]').innerHTML = '';
      config.querySelector('[data-gd-run]').disabled = false;
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('pob2:level', applyLevel);
  }
  global.PoB2GoDeeper = {
    onBuildLoaded, run, offerRankCheck, runRankCheck, runConfigPlan,
    explainRanking, summarisePlan, waitEstimate, _deltaLine: deltaLine, _mainSkillDps: mainSkillDps,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = { explainRanking, summarisePlan, PRESETS, waitEstimate, enginePhase };
})(typeof window !== 'undefined' ? window : globalThis);
