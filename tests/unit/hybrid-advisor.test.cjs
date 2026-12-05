const assert = require('node:assert/strict');
const { test } = require('node:test');
const { automaticGoal, score, ranked, distinct, deepRequest } = require('../../js/hybrid-advisor.js');

function trial(edit, before, after) {
  const baseline = { stats: before }, result = { stats: after };
  return { edits: [edit], before: { mapping: baseline, boss: baseline }, profiles: { mapping: result, boss: result } };
}

test('ranks verified improvements for the chosen goal and breaks ties deterministically', () => {
  const stats = { CombinedDPS: 1000, TotalEHP: 2000, Str: 15, ReqStr: 10, SpiritUnreserved: 4 };
  const ring = trial({ kind: 'gear', slot: 'Ring 1' }, stats, { ...stats, CombinedDPS: 1200 });
  const boots = trial({ kind: 'gear', slot: 'Boots' }, stats, { ...stats, CombinedDPS: 1200 });
  const body = trial({ kind: 'gear', slot: 'Body Armour' }, stats, { ...stats, TotalEHP: 2400 });
  const invalid = trial({ kind: 'gear', slot: 'Helmet' }, stats, { ...stats, CombinedDPS: 4000, SpiritUnreserved: -1 });
  const trials = [invalid, ring, boots, body, { edits: [ring.edits[0]], error: 'invalid' }];
  assert.deepEqual(ranked(trials, 'boss'), [boots, ring]);
  assert.deepEqual(ranked(trials, 'defence'), [body]);
  assert.equal(score(invalid, 'boss'), -Infinity);
  assert.deepEqual(distinct([ring, ring, boots, body], 3), [ring, boots, body]);
});

test('an unmet requirement takes priority over a damage gain', () => {
  const stats = { CombinedDPS: 1000, Str: 8, ReqStr: 10, FireResist: 42 };
  const baseline = { boss: { stats } };
  const fix = trial({ kind: 'gear', slot: 'Ring 1' }, stats, { ...stats, Str: 10 });
  const harm = trial({ kind: 'gear', slot: 'Ring 2' }, stats, { ...stats, Str: 7, CombinedDPS: 1200 });
  assert.equal(automaticGoal(baseline).id, 'usability');
  assert.deepEqual(ranked([harm, fix], 'usability'), [fix]);
  assert.equal(automaticGoal({ boss: { stats: { ...stats, Str: 10 } } }).id, 'defence');
});

test('deep requests include the chosen scenario overrides and never pair competing sockets', () => {
  const stats = { CombinedDPS: 100 };
  const edit = (kind, fields, damage) => trial({ kind, ...fields }, stats, { CombinedDPS: damage });
  const rows = [
    edit('support', { group: 4, position: 2, id: 'a' }, 200),
    edit('support', { group: 4, position: 3, id: 'b' }, 180),
    edit('gear', { slot: 'Gloves', target: true }, 150),
    edit('gear', { slot: 'Ring 1', target: true }, 120),
  ];
  const config = { boss: { conditionCritRecently: false } };
  const scope = { 4: true };
  const request = deepRequest(rows, 'boss', config, scope);
  assert.deepEqual(request.profiles, config);
  assert.deepEqual(request.scope, scope);
  assert.equal(request.pairs.length, 3);
  for (const [i, j] of request.pairs) {
    assert.notEqual(request.candidates[i - 1].group || request.candidates[i - 1].slot,
      request.candidates[j - 1].group || request.candidates[j - 1].slot);
  }
});
