// Unit tests for the Batch 6 plain-words ranking check (js/go-deeper.js explainRanking). Run: node --test tests/unit/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { explainRanking } = require('../../js/go-deeper.js');

const wasm = [{ name: 'A', pct: 10 }, { name: 'B', pct: 8 }, { name: 'C', pct: 5 }];

test('same order: Lua confirms the picks', () => {
  const ex = explainRanking(wasm, { A: { pct: 6 }, B: { pct: 4 }, C: { pct: 2 } });
  assert.equal(ex.verdict, 'confirmed');
  assert.equal(ex.line, 'Lua confirms all 3 picks in the same order. Top pick: A.');
  assert.deepEqual(ex.rows.map((r) => r.move), ['same', 'same', 'same']);
});

test('top pick holds and two picks swap, with the scenario and a near-tie note', () => {
  const ex = explainRanking(wasm, { A: { pct: 6 }, B: { pct: 2 }, C: { pct: 2.5 } }, { scenario: 'against an Uber Pinnacle boss' });
  assert.equal(ex.verdict, 'reordered');
  assert.equal(ex.line, 'Against an Uber Pinnacle boss: Top pick holds (A); #2 and #3 swap.');
  assert.deepEqual(ex.rows.map((r) => r.move), ['same', 'down', 'up']);
  assert.match(ex.notes.join(' '), /C and B are within 1% of each other in Lua/);
});

test('a new top pick is named with where both engines placed it', () => {
  const ex = explainRanking(wasm, { A: { pct: 1 }, B: { pct: 3 }, C: { pct: 2 } });
  assert.equal(ex.verdict, 'new_top');
  assert.equal(ex.line, 'Lua puts B first (the quick ranking had it #2); A drops to #3.');
});

test('untested picks are explained and the engines\' method difference is spelled out', () => {
  const ex = explainRanking(wasm, { A: { pct: 4 }, B: { error: "it can't replace Arcane Surge in this group" }, C: { pct: 1 } }, { replaced: 'Arcane Surge' });
  assert.equal(ex.verdict, 'confirmed');
  assert.equal(ex.rows[1].move, 'untested');
  assert.ok(ex.notes.includes("Lua couldn't test B: it can't replace Arcane Surge in this group."));
  assert.match(ex.notes.at(-1), /adds each support as an extra gem; Lua swaps it in for Arcane Surge/);
});
