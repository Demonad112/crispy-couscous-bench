// Unit tests for the WASM <-> Lua parity comparator (js/parity-compare.js). Run: node --test tests/unit/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { equivalent } = require('../../js/parity-compare.js');

test('inf == inf in every encoding the engines emit', () => {
  assert.equal(equivalent('inf', 'inf'), true);
  assert.equal(equivalent(Infinity, 'inf'), true);
  assert.equal(equivalent('inf', Infinity), true);
  assert.equal(equivalent(Infinity, Infinity), true);
  assert.equal(equivalent('-inf', -Infinity), true);
});

test('inf never matches a finite value or the opposite sign', () => {
  assert.equal(equivalent('inf', 1e300), false);
  assert.equal(equivalent('inf', '-inf'), false);
  assert.equal(equivalent(Infinity, -Infinity), false);
});

test('finite values use 0.1 abs / 0.01% rel tolerance', () => {
  assert.equal(equivalent(100, 100.1), true);
  assert.equal(equivalent(100, 100.2), false);
  assert.equal(equivalent(1_000_000, 1_000_099), true);
  assert.equal(equivalent(1_000_000, 1_000_200), false);
});

test('missing, NaN and non-numeric values never match', () => {
  assert.equal(equivalent(undefined, undefined), false);
  assert.equal(equivalent(NaN, NaN), false);
  assert.equal(equivalent('abc', 'abc'), false);
  assert.equal(equivalent(5, undefined), false);
});
