/**
 * PoB2 Live Headless Engine Bridge (In-Browser WASM Default + Optional HTTP Override)
 *
 * Runs PathOfBuilding-PoE2 HeadlessWrapper.lua directly inside a browser Web Worker
 * via WebAssembly (Lua 5.2 + C bitop/zlib shims) with zero server, zero cost, and
 * zero user configuration. Optionally supports a self-hosted external HTTP worker
 * configured under Engine Settings -> Advanced.
 */

(function (global) {
  'use strict';

  const STORAGE_KEY = 'pob2_studio_aws_live_engine_v1';
  const HOSTED_AWS_ENDPOINT = global.POB2_HOSTED_AWS_ENDPOINT || '';
  const WORKER_SCRIPT = 'js/pob2-wasm-worker.js?v=advisor1';
  // A POST must outlive the worker's own worst case (queue on the engine lock + daemon boot + calculation), or the
  // browser gives up on a job the worker still finishes, and the retry queues behind it. The worker advertises those
  // limits in /health "timeouts" (seconds); until it has answered, assume its defaults (60 + 45 + 90).
  const HTTP_TIMEOUT_MARGIN_MS = 15000;
  const HTTP_TIMEOUT_MS = (60 + 45 + 90) * 1000 + HTTP_TIMEOUT_MARGIN_MS;
  const serverTimeouts = new Map();
  const WARMUP_TTL_MS = 4 * 60 * 1000;
  const warmupState = new Map();

  let worker = null;
  let workerReady = false;
  let workerInfo = null;
  let reqSeq = 0;
  const pending = new Map();
  const progressListeners = new Set();

  function getConfig() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return {
        endpoint: String(parsed.endpoint || '').trim().replace(/\/+$/, ''),
        token: String(parsed.token || '').trim(),
      };
    } catch (_) {
      return { endpoint: '', token: '' };
    }
  }

  function saveConfig(endpoint, token) {
    const cleanEndpoint = String(endpoint || '').trim().replace(/\/+$/, '');
    const clean = {
      endpoint: cleanEndpoint,
      // A token only belongs to a user-supplied worker; never keep one without its endpoint.
      token: cleanEndpoint ? String(token || '').trim() : '',
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch (_) {
      // Ignore storage quota errors
    }
    return clean;
  }

  function isWasmSupported() {
    return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
  }

  function getMode() {
    const cfg = getConfig();
    if (cfg.endpoint) return 'http';
    return isWasmSupported() ? 'wasm' : 'static';
  }

  function isConfigured() {
    return getMode() !== 'static';
  }

  function isWasmReady() {
    return workerReady;
  }

  function getWasmInfo() {
    return workerInfo;
  }

  function onProgress(fn) {
    if (typeof fn === 'function') progressListeners.add(fn);
    return () => progressListeners.delete(fn);
  }

  function emitProgress(evt) {
    for (const fn of progressListeners) {
      try {
        fn(evt);
      } catch (_) {}
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    if (!isWasmSupported()) {
      throw new Error('Web Workers or WebAssembly are not supported in this browser.');
    }
    worker = new Worker(WORKER_SCRIPT);
    worker.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'progress') {
        emitProgress(msg);
        return;
      }
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.type === 'error') {
        entry.reject(new Error(msg.error || 'PoB2 WASM Worker error'));
      } else {
        entry.resolve(msg);
      }
    };
    worker.onerror = (err) => {
      const message = err && err.message ? err.message : 'PoB2 WASM Worker crashed';
      workerReady = false;
      for (const [, entry] of pending) {
        entry.reject(new Error(message));
      }
      pending.clear();
      worker = null;
    };
    return worker;
  }

  // An aborted request stops waiting and ignores its late reply. The WASM VM itself cannot be
  // interrupted, so the worker still finishes the current job before it starts the next one.
  function postWorkerRequest(payload, signal) {
    if (signal?.aborted) return Promise.reject(new DOMException('Cancelled', 'AbortError'));
    const w = ensureWorker();
    const id = ++reqSeq;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (pending.delete(id)) reject(new DOMException('Cancelled', 'AbortError'));
      };
      const settle = (fn) => (value) => {
        signal?.removeEventListener('abort', onAbort);
        fn(value);
      };
      pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      signal?.addEventListener('abort', onAbort, { once: true });
      w.postMessage({ ...payload, id });
    });
  }

  async function initWasm(progressCb) {
    const unsub = progressCb ? onProgress(progressCb) : null;
    try {
      const res = await postWorkerRequest({ type: 'init' });
      workerReady = true;
      workerInfo = {
        pob2Version: res.pob2Version || '',
        pob2Commit: res.pob2Commit || '',
        bootMs: res.bootMs || 0,
        cached: Boolean(res.cached),
      };
      return workerInfo;
    } finally {
      if (unsub) unsub();
    }
  }

  async function clearWasmCache() {
    try {
      await postWorkerRequest({ type: 'clearCache' });
    } catch (_) {
      if (typeof caches !== 'undefined') {
        await caches.delete('pob2-wasm-cache-v1');
      }
    }
    if (worker) {
      worker.terminate();
      worker = null;
    }
    workerReady = false;
    workerInfo = null;
  }

  // Only send the saved token to the endpoint it was saved for, never to the hosted default.
  function tokenFor(endpoint, cfg) {
    return cfg.endpoint && endpoint === cfg.endpoint ? cfg.token : '';
  }

  function buildHeaders(token) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  async function fetchWithTimeout(url, init = {}, timeoutMs = HTTP_TIMEOUT_MS) {
    const controller = new AbortController();
    const externalSignal = init.signal;
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (timedOut) {
        throw new Error(`Worker request timed out after ${Math.round(timeoutMs / 1000)}s. Retry in a few seconds.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  function waitForJobPoll(signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Calculation cancelled', 'AbortError'));
        return;
      }
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException('Calculation cancelled', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }, 2200);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  async function fetchNative(endpoint, path, init, timeoutMs, onJobStatus) {
    let response = await fetchWithTimeout(`${endpoint}${path}`, init, timeoutMs);
    if (response.status !== 202 || endpoint !== HOSTED_AWS_ENDPOINT) return response;
    const job = await response.json();
    if (typeof job.job_id !== 'string' || !/^[a-f0-9]{32}$/.test(job.job_id)) {
      throw new Error('The native worker returned an invalid calculation ID. Please retry.');
    }
    const deadline = Date.now() + 120000;
    onJobStatus?.(job.status);
    while (Date.now() < deadline) {
      await waitForJobPoll(init.signal);
      response = await fetchWithTimeout(`${endpoint}/jobs/${job.job_id}`, { signal: init.signal },
        Math.max(1, Math.min(10000, deadline - Date.now())));
      if (response.status === 429) continue;
      if (response.status !== 202) return response;
      onJobStatus?.((await response.json()).status);
    }
    throw new Error('The native calculation timed out. Please retry.');
  }

  function rememberServerTimeouts(ep, health) {
    const t = health && health.timeouts;
    if (!t) return;
    const total = ['lock', 'boot', 'calc'].reduce((sum, k) => sum + (Number(t[k]) > 0 ? Number(t[k]) : 0), 0);
    if (total > 0) serverTimeouts.set(ep, total * 1000 + HTTP_TIMEOUT_MARGIN_MS);
  }

  function requestTimeoutFor(ep) {
    return serverTimeouts.get(ep) || HTTP_TIMEOUT_MS;
  }

  // GET /health to learn the worker state. Resolves with
  // { ok, status, health } and never rejects. A successful answer is reused for WARMUP_TTL_MS, or for
  // options.maxAgeMs when the caller needs fresher daemon state; a failed one is not cached.
  function warmUp(endpointOverride, options = {}) {
    const cfg = getConfig();
    const ep = endpointOverride !== undefined ? String(endpointOverride).trim().replace(/\/+$/, '') : (cfg.endpoint || HOSTED_AWS_ENDPOINT);
    if (!ep) return Promise.resolve({ ok: true, skipped: true, health: null });
    const now = Date.now();
    const maxAge = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : WARMUP_TTL_MS;
    const existing = warmupState.get(ep);
    if (existing) {
      if (existing.promise) return existing.promise;
      if (now - existing.at < maxAge) return Promise.resolve({ ...existing.result, cached: true });
    }
    const promise = fetchWithTimeout(`${ep}/health`, {
      method: 'GET',
      headers: tokenFor(ep, cfg) ? { Authorization: `Bearer ${tokenFor(ep, cfg)}` } : {},
    }, options.timeoutMs || 65000)
      .then(async (res) => {
        const health = res.ok ? await res.json().catch(() => null) : null;
        if (health) rememberServerTimeouts(ep, health);
        return { ok: res.ok, status: res.status, health };
      })
      .catch((err) => ({ ok: false, error: err && err.message ? err.message : String(err), health: null }))
      .then((result) => {
        const entry = warmupState.get(ep);
        if (entry && entry.promise === promise) {
          if (result.ok) warmupState.set(ep, { at: Date.now(), promise: null, result });
          else warmupState.delete(ep);
        }
        return result;
      });
    warmupState.set(ep, { at: now, promise });
    return promise;
  }

  async function testConnection(endpointOverride, tokenOverride) {
    const cfg = getConfig();
    const ep = endpointOverride !== undefined ? String(endpointOverride).trim().replace(/\/+$/, '') : cfg.endpoint;
    const tk = tokenOverride !== undefined ? String(tokenOverride).trim() : cfg.token;
    if (!ep) {
      return { ok: true, data: { engine: 'In-Browser PoB2 WASM Engine (Lua 5.2)', status: workerReady ? 'ready' : 'standby' } };
    }
    try {
      const res = await fetchWithTimeout(`${ep}/health`, {
        method: 'GET',
        headers: tk ? { Authorization: `Bearer ${tk}` } : {},
      }, 65000);
      if (!res.ok) {
        return { ok: false, error: `Worker returned HTTP ${res.status}` };
      }
      const data = await res.json();
      rememberServerTimeouts(ep, data);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: `Could not reach ${ep}/health (${err.message || err})` };
    }
  }

  function computeLiveVsXmlDeltas(xmlStats, liveDefences) {
    const keys = [
      { key: 'TotalEHP', label: 'Total EHP' },
      { key: 'Life', label: 'Life' },
      { key: 'EnergyShield', label: 'Energy Shield' },
      { key: 'PhysicalMaximumHitTaken', label: 'Phys Max Hit' },
      { key: 'FireMaximumHitTaken', label: 'Fire Max Hit' },
      { key: 'ColdMaximumHitTaken', label: 'Cold Max Hit' },
      { key: 'LightningMaximumHitTaken', label: 'Lightning Max Hit' },
      { key: 'ChaosMaximumHitTaken', label: 'Chaos Max Hit' },
    ];
    return keys.map(({ key, label }) => {
      const xmlVal = Number((xmlStats && xmlStats[key]) || 0) || 0;
      const liveVal = Number((liveDefences && liveDefences[key]) || 0) || 0;
      const delta = liveVal - xmlVal;
      const pct = xmlVal > 0 ? (delta / xmlVal) * 100 : 0;
      return { key, label, xmlVal, liveVal, delta, pct };
    });
  }

  async function runWasmWorkerTask(payload, options = {}) {
    if (!payload.xml || !String(payload.xml).includes('<PathOfBuilding')) {
      throw new Error('Valid decoded PoB2 XML is required for live engine calculation.');
    }
    if (!isWasmSupported()) {
      throw new Error('WebAssembly is not supported in this browser.');
    }
    const unsub = typeof options.onProgress === 'function' ? onProgress(options.onProgress) : null;
    try {
      const res = await postWorkerRequest(payload, options.signal);
      workerReady = true;
      return res.data;
    } finally {
      if (unsub) unsub();
    }
  }

  async function runLiveCalculation(xmlText, options = {}) {
    if (!xmlText || !xmlText.includes('<PathOfBuilding')) {
      throw new Error('Valid decoded PoB2 XML is required for live engine calculation.');
    }

    const mode = getMode();
    if (mode === 'http') {
      const cfg = getConfig();
      const payload = {
        xml: xmlText,
        include_groups: options.includeGroups !== false,
        include_flasks_off: Boolean(options.includeFlasksOff),
        mode: options.mode || 'mapping',
        what_if_mods: Array.isArray(options.whatIfMods) ? options.whatIfMods : [],
      };
      const res = await fetchNative(cfg.endpoint, '/api/calc', {
        method: 'POST',
        headers: buildHeaders(cfg.token),
        body: JSON.stringify(payload),
      }, requestTimeoutFor(cfg.endpoint));
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch (_) {
        throw new Error(`Worker returned non-JSON response (HTTP ${res.status}).`);
      }
      if (!res.ok) {
        throw new Error(json.error || `Worker calculation failed (HTTP ${res.status}).`);
      }
      return json;
    }

    if (mode !== 'wasm') {
      throw new Error('WebAssembly is not supported in this browser, and no external HTTP worker is configured.');
    }

    return runWasmWorkerTask(
      {
        type: 'calc',
        xml: xmlText,
        includeGroups: options.includeGroups !== false,
        includeFlasksOff: Boolean(options.includeFlasksOff),
        whatIfMods: Array.isArray(options.whatIfMods) ? options.whatIfMods : [],
      },
      options
    );
  }

  // Go deeper (outline §4/§5): Quick is always the in-browser WASM engine; In-depth is the native Lua worker under
  // a Scenario. The client gives the calculation about 90 s, then reports a timeout.
  const GO_DEEPER_TIMEOUT_MS = 90 * 1000;

  function runWasmCalc(xmlText, options = {}) {
    return runWasmWorkerTask({ type: 'calc', xml: xmlText, includeGroups: true, includeFlasksOff: false, whatIfMods: [] }, options);
  }

  // One Go deeper request to the native Lua worker: caller's signal, a ~90 s budget, JSON in and out.
  async function runDeepRequest(path, body, options = {}) {
    const ep = requireNativeEndpoint(getAutoConfigEndpoint());
    const cfg = getConfig();
    const res = await fetchNative(ep, path, {
      method: 'POST',
      headers: buildHeaders(tokenFor(ep, cfg)),
      body: JSON.stringify(body || {}),
      signal: options.signal,
    }, options.timeoutMs || GO_DEEPER_TIMEOUT_MS, options.onJobStatus);
    let json;
    try {
      json = JSON.parse(await res.text());
    } catch (_) {
      throw new Error(`Worker returned non-JSON response (HTTP ${res.status}).`);
    }
    if (!res.ok) throw new Error(json.error || `Worker request failed (HTTP ${res.status}).`);
    return json;
  }

  function runDeepCalc(xmlText, overrides, options = {}) {
    return runDeepRequest('/api/calc', { xml: xmlText, include_groups: true, overrides: overrides || {} }, options);
  }

  function runWasmParity(xml, signal) {
    return runWasmWorkerTask({ type: 'parity', xml }, { signal });
  }

  async function runWorkbench(xml, request, signal, onJobStatus) {
    const config = getConfig();
    const endpoint = requireNativeEndpoint(config.endpoint || HOSTED_AWS_ENDPOINT);
    let response;
    try {
      response = await fetchNative(endpoint, '/api/workbench', {
        method: 'POST',
        headers: buildHeaders(tokenFor(endpoint, config)),
        body: JSON.stringify({ ...request, xml }),
        signal,
      }, requestTimeoutFor(endpoint), onJobStatus);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      if (error.message && error.message.includes('timed out')) throw error;
      throw new Error('Could not reach the native Lua worker. Check Live Engine settings and try again.');
    }
    if (response.status === 404) {
      throw new Error('This endpoint lacks the Workbench calculation API. Connect an updated worker in Live Engine settings.');
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Lua calculation failed (HTTP ${response.status}).`);
    if (result.engine !== 'native-luajit' || result.contract_version !== 1) {
      throw new Error('The worker returned an unsupported calculation contract.');
    }
    return result;
  }

  function runStatWeights(xmlText, options = {}) {
    return runWasmWorkerTask({ type: 'stat_weights', xml: xmlText, pinnacleBoss: Boolean(options.pinnacleBoss) }, options);
  }

  function runPassiveTopNodes(xmlText, options = {}) {
    return runWasmWorkerTask(
      { type: 'passive_top_nodes', xml: xmlText, maxDist: options.maxDist || 5 },
      options
    );
  }

  function runSupportRanker(xmlText, options = {}) {
    return runWasmWorkerTask(
      { type: 'support_ranker', xml: xmlText, socketGroup: options.socketGroup || 0 },
      options
    );
  }

  function runItemTest(xmlText, rawText, options = {}) {
    return runWasmWorkerTask(
      { type: 'test_item', xml: xmlText, rawText: String(rawText || ''), slot: options.slot || '' },
      options
    );
  }

  function runSuggestUpgrade(xmlText, options = {}) {
    return runWasmWorkerTask(
      { type: 'suggest_upgrade', xml: xmlText, slot: options.slot || 'auto' },
      options
    );
  }


  function requireNativeEndpoint(endpoint) {
    if (!endpoint) throw new Error('The hosted AWS worker is unavailable. Connect a native worker in Live Engine settings.');
    return endpoint;
  }

  function getAutoConfigEndpoint() {
    const cfg = getConfig();
    return cfg.endpoint || HOSTED_AWS_ENDPOINT;
  }

  async function postAutoConfig(path, body) {
    const cfg = getConfig();
    const ep = requireNativeEndpoint(getAutoConfigEndpoint());
    const res = await fetchNative(ep, path, {
      method: 'POST',
      headers: buildHeaders(tokenFor(ep, cfg)),
      body: JSON.stringify(body || {}),
    }, requestTimeoutFor(ep));
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      throw new Error(`AutoConfig worker returned non-JSON response (HTTP ${res.status}).`);
    }
    if (!res.ok) {
      throw new Error(json.error || `AutoConfig request failed (HTTP ${res.status}).`);
    }
    return json;
  }

  function runAutoConfigInspect(inputPayload) {
    return postAutoConfig('/autoconfig/inspect', inputPayload);
  }

  function runAutoConfigPlan(inputPayload, options = {}) {
    return postAutoConfig('/autoconfig/plan', {
      ...inputPayload,
      locks: options.locks || {},
      overrides: options.overrides || {},
    });
  }

  function runAutoConfigApply(inputPayload, options = {}) {
    return postAutoConfig('/autoconfig/apply', {
      ...inputPayload,
      profile: options.profile || 'sustained_boss',
      locks: options.locks || {},
      overrides: options.overrides || {},
      apply_all_profiles: options.applyAllProfiles !== false,
    });
  }

  function runAutoConfigCompare(inputPayload, options = {}) {
    return postAutoConfig('/autoconfig/compare', {
      ...inputPayload,
      profile: options.profile || 'sustained_boss',
      locks: options.locks || {},
      overrides: options.overrides || {},
    });
  }

  function runAutoConfigExport(inputPayload, options = {}) {
    return postAutoConfig('/autoconfig/export', {
      ...inputPayload,
      active_profile: options.activeProfile || 'sustained_boss',
      locks: options.locks || {},
      overrides: options.overrides || {},
    });
  }

  global.PoB2LiveEngine = {
    STORAGE_KEY,
    HOSTED_AWS_ENDPOINT,
    getConfig,
    saveConfig,
    getMode,
    isConfigured,
    isWasmSupported,
    isWasmReady,
    getWasmInfo,
    onProgress,
    initWasm,
    clearWasmCache,
    testConnection,
    warmUp,
    computeLiveVsXmlDeltas,
    runLiveCalculation,
    runWasmParity,
    runWasmCalc,
    runDeepCalc,
    runDeepRequest,
    GO_DEEPER_TIMEOUT_MS,
    runWorkbench,
    runAdvisor: (xml, request, signal) => runWasmWorkerTask({ type: 'advisor', xml, request }, { signal }),
    runStatWeights,
    runPassiveTopNodes,
    runSupportRanker,
    runItemTest,
    runSuggestUpgrade,
    getAutoConfigEndpoint,
    runAutoConfigInspect,
    runAutoConfigPlan,
    runAutoConfigApply,
    runAutoConfigCompare,
    runAutoConfigExport,
  };
})(typeof window !== 'undefined' ? window : globalThis);
