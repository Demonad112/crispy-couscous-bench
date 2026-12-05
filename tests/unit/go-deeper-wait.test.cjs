// Unit tests for the Batch 9 wake-aware wait copy (js/go-deeper.js waitEstimate / enginePhase). Run: node --test tests/unit/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { waitEstimate, enginePhase } = require('../../js/go-deeper.js');

const DEFAULT = 'usually about 45 s; the first run after the engine has been idle can take up to 90 s';

test('no health, an old worker or a mock keeps the default copy', () => {
  assert.equal(waitEstimate(null), DEFAULT);
  assert.equal(waitEstimate({ status: 'ok' }), DEFAULT);
  assert.equal(waitEstimate({ status: 'ok', recent: { n: 0, warm_ms_median: null, cold_ms_median: null } }), DEFAULT);
  assert.equal(enginePhase({ status: 'ok' }), 'running');
});

test('a warm engine quotes its recent median', () => {
  const h = { daemon_alive: true, warmup: { state: 'ok' }, recent: { n: 5, warm_ms_median: 2400, cold_ms_median: 41000 } };
  assert.equal(enginePhase(h), 'running');
  assert.equal(waitEstimate(h), 'the engine is warm; recent runs took about 2 s each');
  assert.equal(waitEstimate({ recent: { warm_ms_median: 120 } }), 'the engine is warm; recent runs took about 1 s each');
});

test('a booting engine says it is starting, with the cold median when known', () => {
  assert.equal(enginePhase({ daemon_alive: false }), 'starting');
  for (const state of ['pending', 'booting', 'running']) {
    assert.equal(enginePhase({ daemon_alive: true, warmup: { state } }), 'starting', state);
  }
  assert.equal(waitEstimate({ daemon_alive: false, recent: { cold_ms_median: 38600 } }), 'starting up; recent first runs took about 39 s');
  assert.equal(waitEstimate({ warmup: { state: 'booting' } }), 'starting up; the first run after a wake usually takes under a minute');
});

test('a finished, skipped, failed or disabled warmup with a live daemon is running', () => {
  for (const state of ['ok', 'skipped', 'failed', 'disabled']) {
    assert.equal(enginePhase({ daemon_alive: true, warmup: { state } }), 'running', state);
  }
});
