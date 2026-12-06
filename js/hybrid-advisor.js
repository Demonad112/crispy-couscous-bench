/* Guided upgrade comparisons backed by the shared PoB2 Workbench calculations. */
(function (global) {
  'use strict';

  const profileNames = { mapping: 'Mapping', boss: 'Sustained Boss' };
  const goalNames = { mapping: 'Clear maps', boss: 'Beat bosses', defence: 'Stay alive', usability: 'Meet build requirements' };
  const maxHits = ['Physical', 'Fire', 'Cold', 'Lightning', 'Chaos'];
  const labels = {
    FullDPS: 'Full DPS', CombinedDPS: 'Skill DPS', TotalDPS: 'Skill DPS', AverageDamage: 'Damage per use',
    TotalEHP: 'Effective hit pool', ManaCost: 'Mana per use', ManaPerSecondCost: 'Mana per second',
    SpiritUnreserved: 'Unreserved Spirit', ManaUnreserved: 'Unreserved Mana', LifeUnreserved: 'Unreserved Life',
    FireResist: 'Fire resistance', ColdResist: 'Cold resistance', LightningResist: 'Lightning resistance',
    ChaosResist: 'Chaos resistance',
    ...Object.fromEntries(maxHits.map((type) => [type + 'MaximumHitTaken', type + ' max hit'])),
  };
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const format = (value) => Number.isFinite(value) ? number.format(value) : value === 'inf' ? 'Unbounded in PoB2' : '—';
  const $ = (id) => document.getElementById(id);
  const pct = (before, after) => Number.isFinite(before) && Number.isFinite(after) && before > 0 ?
    (after - before) / before : 0;
  const target = (edit) => edit.kind === 'gear' ? edit.slot : `Skill group ${edit.group}`;
  const identity = (row) => JSON.stringify(row.edits);
  const valid = (row) => Boolean(row?.before && row.profiles);

  function deficits(stats) {
    const values = {};
    for (const attribute of ['Str', 'Dex', 'Int']) {
      const req = stats['Req' + attribute];
      const have = stats[attribute];
      if (Number.isFinite(req) && Number.isFinite(have)) values[attribute] = Math.max(0, req - have);
    }
    for (const key of ['SpiritUnreserved', 'ManaUnreserved', 'LifeUnreserved']) {
      if (Number.isFinite(stats[key])) values[key] = Math.max(0, -stats[key]);
    }
    return values;
  }

  function usability(before, after) {
    const old = deficits(before);
    const next = deficits(after);
    let fixed = 0;
    let worsened = false;
    for (const [key, value] of Object.entries(next)) {
      if (value > (old[key] ?? 0)) worsened = true;
      if (value === 0 && old[key] > 0) fixed++;
    }
    return { fixed, worsened };
  }

  function automaticGoal(baselines) {
    const stats = baselines.boss.stats;
    if (Object.values(deficits(stats)).some((n) => n > 0)) {
      return { id: 'usability', why: 'PoB2 reports an unmet attribute or reservation requirement.' };
    }
    if (['FireResist', 'ColdResist', 'LightningResist'].some((key) => Number.isFinite(stats[key]) && stats[key] < 70)) {
      return { id: 'defence', why: 'At least one elemental resistance is below 70% in this build.' };
    }
    return { id: 'boss', why: 'Boss damage is the default when the build has no clear requirement or resistance problem.' };
  }

  function damageKey(state, skill) {
    if (skill?.show_average ?? state.show_average) return 'AverageDamage';
    return skill ? 'CombinedDPS' : state.stats.FullDPS > 0 ? 'FullDPS' : 'CombinedDPS';
  }

  function score(row, goal, useSkill = false) {
    if (!valid(row) || row.usable === false) return -Infinity;
    for (const profile of Object.keys(profileNames)) {
      if (usability(row.before[profile].stats, row.profiles[profile].stats).worsened) return -Infinity;
    }
    const profile = goal === 'mapping' ? 'mapping' : 'boss';
    const baseline = row.before[profile], trial = row.profiles[profile];
    const group = useSkill && row.edits[0].group;
    const baseSkill = group && baseline.skills?.[group];
    const trialSkill = group && trial.skills?.[group];
    if (goal === 'usability') return usability(baseline.stats, trial.stats).fixed;
    if (goal === 'defence') {
      const resist = ['FireResist', 'ColdResist', 'LightningResist'].reduce((gain, key) => {
        const before = baseline.stats[key], after = trial.stats[key];
        return gain + (Number.isFinite(before) && Number.isFinite(after) ? (Math.min(75, after) - Math.min(75, before)) / 150 : 0);
      }, 0);
      return pct(baseline.stats.TotalEHP, trial.stats.TotalEHP) + resist;
    }
    if (baseSkill?.role === 'utility') return pct(trialSkill?.stats.ManaCost, baseSkill.stats.ManaCost);
    const key = damageKey(baseline, baseSkill);
    const before = baseSkill?.role === 'minion' && baseSkill.minion || (baseSkill || baseline).stats;
    const after = trialSkill?.role === 'minion' && trialSkill.minion || (trialSkill || trial).stats;
    return pct(before[key], after[key]);
  }

  function ranked(rows, goal, useSkill = false) {
    return rows.map((row) => ({ row, value: score(row, goal, useSkill) }))
      .filter(({ value }) => value > 0.0005)
      .sort((a, b) => b.value - a.value || (identity(a.row) < identity(b.row) ? -1 : Number(identity(a.row) > identity(b.row))))
      .map(({ row }) => row);
  }

  function distinct(rows, limit) {
    const seen = new Set();
    return rows.filter((row) => {
      const name = target(row.edits[0]);
      if (seen.has(name)) return false;
      seen.add(name);
      return true;
    }).slice(0, limit);
  }

  function deepRequest(browserRows, goal, profileOverrides, scope) {
    const validRows = browserRows.filter(valid);
    const byGoal = ['mapping', 'boss', 'defence', 'usability'].flatMap((id) => distinct(ranked(validRows, id), 3));
    const shortlist = Array.from(new Set([...distinct(ranked(validRows, goal), 6), ...byGoal,
      ...distinct(validRows.filter((row) => row.edits[0].kind === 'gear'), 3), ...validRows])).slice(0, 8);
    const pairs = [];
    const leaders = distinct(ranked(shortlist, goal), 6);
    for (const [index, first] of leaders.entries()) {
      for (const second of leaders.slice(index + 1)) {
        pairs.push([shortlist.indexOf(first) + 1, shortlist.indexOf(second) + 1]);
        if (pairs.length === 3) break;
      }
      if (pairs.length === 3) break;
    }
    return { operation: 'advisor', candidates: shortlist.map((row) => row.edits[0]), pairs, limit: 8,
      profiles: profileOverrides, scope };
  }

  let state;
  function browserRows(view) {
    return Array.from(new Map([...view.browser.results, ...(view.targeted?.results || []), ...(view.supplied?.results || [])]
      .map((row) => [identity(row), row])).values());
  }

  function goalFor(result) {
    const id = $('hybridGoal').value;
    return id === 'auto' ? automaticGoal(result.baselines) : { id, why: 'You selected this goal.' };
  }

  function profileTable(row, group) {
    const rows = [];
    for (const [id, name] of Object.entries(profileNames)) {
      const baseline = row.before[id], trial = row.profiles[id];
      const baseSkill = group && baseline.skills?.[group];
      const trialSkill = group && trial.skills?.[group];
      const key = damageKey(baseline, baseSkill);
      const before = baseSkill?.role === 'minion' && baseSkill.minion || (baseSkill || baseline).stats;
      const after = trialSkill?.role === 'minion' && trialSkill.minion || (trialSkill || trial).stats;
      const damage = labels[key] + ' ' + format(before[key]) + ' → ' + format(after[key]);
      const ehp = format(baseline.stats.TotalEHP) + ' → ' + format(trial.stats.TotalEHP);
      rows.push(`<tr><th scope="row">${name}</th><td>${damage}</td><td>${ehp}</td></tr>`);
    }
    return `<table><thead><tr><th>Profile</th><th>Damage</th><th>EHP</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }

  function tradeoffs(row, group) {
    const before = row.before.boss, after = row.profiles.boss;
    const from = (group && before.skills?.[group] || before).stats;
    const to = (group && after.skills?.[group] || after).stats;
    const keys = ['ManaCost', 'ManaPerSecondCost', 'SpiritUnreserved', 'FireResist', 'ColdResist',
      'LightningResist', 'ChaosResist', ...maxHits.map((kind) => kind + 'MaximumHitTaken')];
    return keys.filter((key) => Number.isFinite(from[key]) && Number.isFinite(to[key]) && Math.abs(from[key] - to[key]) > 0.005)
      .map((key) => `${labels[key]} ${format(from[key])} → ${format(to[key])}`);
  }

  function settings(value) {
    return `<pre>${escape(JSON.stringify(value, null, 2))}</pre>`;
  }

  function card(row, result, goal, skillView = false) {
    const edit = row.edits[0];
    const group = skillView && edit.group;
    const detail = tradeoffs(row, group);
    const index = state.exports.push({ row, result }) - 1;
    const location = edit.kind === 'gear' ? `Items → ${edit.slot}` : `Skills → group ${edit.group}, socket ${edit.position}`;
    const item = row.items?.['1'];
    const oldItem = row.equipped_items?.['1'];
    const gain = score(row, goal, skillView);
    const skill = group && row.before.boss.skills?.[group];
    const advice = {
      mapping: 'Raises measured damage while clearing maps.',
      boss: skill?.role === 'utility' ? 'Reduces the Mana needed for this utility skill.' : 'Raises measured damage in the sustained boss profile.',
      defence: 'Improves effective hit pool or elemental resistance.',
      usability: 'Meets an attribute or reservation requirement the imported build missed.',
    };
    const why = row.rejection || (gain > 0.0005 ? advice[goal] : 'Measured trade-off for this goal.');
    const formatLine = (line) => line.trim().replace(/\{[^}]*\}/g, '');
    const oldLines = new Set((oldItem || '').split('\n').map(formatLine));
    const changed = item?.split('\n').map(formatLine).filter((line) => line && !oldLines.has(line));
    const origin = result.engine === 'native-luajit' ? 'Deep calculation' : 'Browser calculation';
    return `<article><h4>${escape(row.current?.[0])} → ${escape(row.names?.[0])}</h4>
      <p>${escape(location)} · ${origin}. ${escape(why)}</p>${profileTable(row, group)}
      ${edit.target && changed?.length ? `<p>Higher rolls to look for. ${changed.map(escape).join(' · ')}</p>` : ''}
      ${detail.length ? `<p>${detail.map(escape).join(' · ')}</p>` : ''}
      ${row.mechanics?.['1'] ? `<p>${escape(row.mechanics['1'])}</p>` : ''}
      <details><summary>Show why</summary><p>Open PoB2 → ${escape(location)}. ${skill?.weapon_set ? `Use weapon set ${escape(skill.weapon_set)}. ` : ''}Open Calcs for damage and maximum hits.
      Open Configuration to match the inputs below.</p>${settings(row.profiles.mapping.context)}${settings(row.profiles.boss.context)}
      ${item ? `<details><summary>Current item and replacement PoB text</summary><pre>${escape(oldItem)}</pre><pre>${escape(item)}</pre>
      <button type="button" data-hybrid-item="${index}">Copy replacement item</button></details>` : ''}
      ${row.usable === false ? '' : `<button type="button" data-hybrid-export="${index}">Export Sustained Boss build XML</button>`}</details></article>`;
  }

  function rotation(result, open) {
    const states = result.rotation || [];
    const stateLabels = { setup: 'Set up', sustain: 'Sustain', burst: 'Burst', vulnerable: 'Recover or reposition' };
    return `<details ${open}><summary>Boss skill rotation and survivability</summary>
      <p>EHP estimates repeated-hit survival under these inputs. Max hit estimates the largest single hit of each type. These are snapshots.</p>
      <div class="hybrid-grid">${states.map((step) => {
        const key = step.show_average ? 'AverageDamage' : 'CombinedDPS';
        const stepStats = step.minion ? { ...step.stats, [key]: step.minion[key] } : step.stats;
        const values = [key, 'ManaCost', 'ManaPerSecondCost', 'TotalEHP', ...maxHits.map((type) => type + 'MaximumHitTaken')];
        return `<article><h4>${stateLabels[step.id]} · ${escape(step.skill)}</h4><p>${escape(step.prerequisite)}${step.weapon_set ? ` Weapon set ${step.weapon_set}.` : ''}</p>
          <ul>${values.filter((type) => stepStats[type] != null).map((type) =>
            `<li>${escape(type === key && step.damage_label || labels[type])} ${format(stepStats[type])}</li>`).join('')}</ul>
          <details><summary>Show why</summary>${step.inactive_slots?.length ?
            `<p>Items → turn off ${step.inactive_slots.map(escape).join(', ')}.</p>` : ''}
          ${settings(step.context)}</details></article>`;
      }).join('')}</div>
      ${states.length <= 1 ? '<p>PoB2 calculated one sustained state. Extra steps need a verified skill or buff prerequisite.</p>' : ''}</details>`;
  }

  function skillOptions(groups, group, position) {
    return `<form id="hybridSkillForm">
      <label for="hybridSkill">Skill</label><select id="hybridSkill">${groups.map((row) =>
        `<option value="${row.xml_index}"${row === group ? ' selected' : ''}>${escape(row.skill)}</option>`).join('')}</select>
      <label for="hybridSocket">Support socket</label><select id="hybridSocket">${group?.supports.filter((item) => item.enabled).map((item) =>
        `<option value="${item.id}"${item.id === position ? ' selected' : ''}>${escape(item.name)}</option>`).join('') || ''}</select>
      <button type="submit" ${group?.supports.some((item) => item.enabled) ? '' : 'disabled'}>Test this socket</button></form>`;
  }

  function render() {
    if (!state?.browser) return;
    const { browser, native, targeted, supplied } = state;
    const result = browser;
    const goal = goalFor(result);
    const rows = browserRows(state);
    const top = distinct(ranked(rows, goal.id), 3);
    const gearRows = rows.filter((row) => row.edits[0].kind === 'gear');
    const gear = distinct(ranked(gearRows, goal.id), 3);
    const sidegrade = gearRows.find((row) => valid(row) && !gear.includes(row) && !ranked([row], goal.id).length &&
      Number.isFinite(score(row, goal.id)) && tradeoffs(row).length);
    const groups = browser.groups;
    const group = groups.find((row) => row.xml_index === state.group) || groups[0];
    const targetedGroup = targeted?.groups.find((row) => row.xml_index === state.group);
    const displayed = new Set([...document.querySelectorAll('#hybridContent details[data-hybrid-section][open]')].map((el) => el.dataset.hybridSection));
    const open = (id) => `data-hybrid-section="${id}"${displayed.has(id) ? ' open' : ''}`;
    state.exports = [];
    const gearText = $('hybridItemText')?.value ?? '';
    const selectedSlot = $('hybridItemSlot')?.value;
    const slotOptions = (browser.equipped || []).map((slot) =>
      `<option${selectedSlot === slot ? ' selected' : ''}>${escape(slot)}</option>`).join('');
    $('hybridContent').innerHTML = `<p><strong>Browser calculation</strong> ·
      ${escape(result.pob_commit?.slice(0, 7))} · ${goalNames[goal.id]}. ${goal.why}</p>
      <p>${result.results.filter(valid).length} swaps calculated.${result.skipped_trials ? ` ${result.skipped_trials} candidates remain outside this pass.` : ''}</p>
      <div class="hybrid-grid">${top.map((row) => card(row, result, goal.id)).join('') ||
        '<p>No verified improvement for this goal in the tested candidates.</p>'}</div>
      ${pairControls(rows, goal.id)}
      ${native ? nativeResults(native, goal.id) : ''}
      <details ${open('gems')}><summary>Best gem replacements for my skills</summary>
      ${skillOptions(groups, group, state.position)}
      ${groups.map((skill) => {
        const source = targetedGroup?.xml_index === skill.xml_index ? targeted : browser;
        const candidates = source.results.filter((row) => row.edits[0]?.group === skill.xml_index);
        const supports = candidates.filter((row) => row.edits[0].kind === 'support');
        const skillGoal = goal.id === 'mapping' ? 'mapping' : 'boss';
        const best = ranked(supports, skillGoal, true);
        const alternative = best.slice(1).find((row) => tradeoffs(row, skill.xml_index).join() !== tradeoffs(best[0], skill.xml_index).join());
        const active = candidates.find((row) => row.edits[0].kind === 'active' && valid(row));
        return `<h3>${escape(skill.skill)}</h3>
          <p>Browser calculation · ${supports.filter(valid).length} support swaps checked
          ${skill.compatible_supports ? ` out of ${skill.compatible_supports} PoB-compatible choices for the default socket` : ''}.</p>
          <div class="hybrid-grid">${[best[0], alternative].filter(Boolean).map((row) => card(row, source, skillGoal, true)).join('') ||
            '<p>No measured damage improvement for the tested socket. Utility effects may require a separate scenario.</p>'}</div>
          ${active ? `<h4>Active skill comparison</h4>${card(active, source, skillGoal, true)}` :
            '<p>Comparable active skill swap unavailable.</p>'}`;
      }).join('')}</details>
      <details ${open('gear')}><summary>Top replacements for items I’m wearing</summary>
        <p>Upgrade targets keep the equipped item base and use verified higher rolls. Check the current and replacement PoB text before shopping.</p>
        <div class="hybrid-grid">${gear.map((row) => card(row, supplied?.results.includes(row) ? supplied : result, goal.id)).join('') || '<p>No usable item upgrade verified for this goal.</p>'}</div>
        ${sidegrade ? `<details><summary>Measured sidegrade</summary>${card(sidegrade, supplied?.results.includes(sidegrade) ? supplied : result, goal.id)}</details>` : ''}
        ${slotOptions ? `<form id="hybridItemForm"><label for="hybridItemSlot">Equipped slot</label>
          <select id="hybridItemSlot">${slotOptions}</select><label for="hybridItemText">Item tooltip to compare</label>
          <textarea id="hybridItemText" maxlength="12000" required rows="4">${escape(gearText)}</textarea>
          <button type="submit">Test this item</button></form>` : ''}
        ${supplied?.results[0]?.error ? `<p>${escape(supplied.results[0].error)}</p>` : ''}</details>
      ${rotation(result, open('rotation'))}`;
    if (state.pairPicks.length > 1) {
      const selected = (index, fallback) => {
        const match = state.pairPicks.findIndex((row) => identity(row) === state.pairSelection?.[index]);
        return match < 0 ? fallback : match;
      };
      $('hybridPairFirst').value = selected(0, 0);
      $('hybridPairSecond').value = selected(1, 1);
    }
  }

  function pairControls(rows, goal) {
    const picks = distinct([...ranked(rows, goal), ...rows.filter(valid)], 12);
    state.pairPicks = picks;
    if (picks.length < 2) return '';
    const options = picks.map((row, index) => `<option value="${index}">${escape(row.names[0])} ·
      ${escape(row.edits[0].slot || 'skill group ' + row.edits[0].group)}</option>`).join('');
    return `<details ${state.pairSelection ? 'open' : ''}><summary>Choose two upgrades to test together</summary>
      <form id="hybridPairForm">
        <label for="hybridPairFirst">First upgrade</label><select id="hybridPairFirst">${options}</select>
        <label for="hybridPairSecond">Second upgrade</label><select id="hybridPairSecond">${options}</select>
        <button type="submit">Go deeper: test this pair</button>
      </form></details>`;
  }

  function nativeResults(native, goal) {
    const rows = distinct(ranked(native.results || [], goal), 3);
    return `<section aria-label="In-depth upgrades">
      <p><strong>Deep calculation</strong> · LuaJIT ${escape(native.pob_commit?.slice(0, 7))}
      ${native.status === 'partial' ? ' · Some trials were skipped.' : ''}</p>
      ${combined(native, goal)}
      <details><summary>LuaJIT single upgrades</summary><div class="hybrid-grid">
        ${rows.map((row) => card(row, native, goal)).join('') || '<p>No single upgrade improved this goal in the tested candidates.</p>'}
      </div></details></section>`;
  }

  function combined(native, goal) {
    const rows = [...ranked(native.pairs, goal), ...native.pairs.filter(valid)];
    if (!rows.length) return native.pairs.some((row) => row.skipped)
      ? '<p>The worker finished the available single swaps before reaching a usable pair.</p>'
      : `<p>${escape(native.pairs.find((row) => row.error)?.error || 'No compatible pair was calculated.')}</p>`;
    const pairs = [...new Set(rows)];
    return `<section aria-label="Compatible upgrades tested together"><h3>Compatible upgrades tested together</h3>
      ${pairs.map((pair) => {
        const singles = pair.indices.map((i) => native.results[i - 1]);
        const pairScore = score(pair, goal);
        const usable = Number.isFinite(pairScore);
        const improves = usable && singles.every((row) => pairScore > score(row, goal));
        const baseline = pair.before.boss.stats;
        const after = pair.profiles.boss.stats;
        const change = pct(baseline.FullDPS, after.FullDPS) * 100;
        const signed = baseline.FullDPS > 0 && Number.isFinite(after.FullDPS)
          ? ` Full DPS ${change >= 0 ? '+' : '−'}${Math.abs(change).toFixed(1)}% against the boss.` : '';
        return `<article><h4>${pair.names.map(escape).join(' + ')}</h4>
          <p>${!usable ? escape(pair.rejection || 'Together these edits leave an unmet build requirement.')
            : improves ? 'The pair improves on either edit alone for your goal.'
              : 'At least one single edit is as good or better for your goal.'}${signed}</p>
          <p>LuaJIT recalculated both changes together and compared them with each edit on its own.</p>
          <details><summary>Before and after</summary><div class="table-scroll"><table class="data-table">
            <thead><tr><th>Build</th><th>Boss Full DPS</th><th>Boss EHP</th></tr></thead>
            <tbody>${[['Before', pair.before.boss], ...singles.map((row) => [row.names[0], row.profiles.boss]),
              ['Both upgrades', pair.profiles.boss]].map(([name, snapshot]) => `<tr><th scope="row">${escape(name)}</th>
              <td>${format(snapshot.stats.FullDPS)}</td><td>${format(snapshot.stats.TotalEHP)}</td></tr>`).join('')}</tbody>
          </table></div>
          ${profileTable(pair)}${usable ? `<button type="button" data-hybrid-export="${state.exports.push({ row: pair, result: native }) - 1}">Export pair XML</button>` : ''}</details></article>`;
      }).join('')}</section>`;
  }

  async function calculate(view, request, native = false, retry) {
    if (view.abort) view.abort.abort();
    const controller = new AbortController();
    view.abort = controller;
    $('hybridDeep').disabled = true;
    $('hybridCancel').hidden = !native;
    $('hybridStatus').textContent = native ? 'Testing the shortlist and compatible pairs in native PoB2…' : 'Calculating with browser PoB2…';
    try {
      const method = native ? 'runWorkbench' : 'runAdvisor';
      const result = await global.PoB2LiveEngine[method](view.xml, request, controller.signal, (status) => {
        if (state === view && view.abort === controller) {
          $('hybridStatus').textContent = status === 'queued'
            ? 'Deep Analysis is queued…' : 'Testing shortlisted swaps and compatible pairs in native PoB2…';
        }
      });
      if (state !== view || view.abort !== controller) return;
      if (native && result.build_id && view.browser?.build_id && result.build_id !== view.browser.build_id) {
        throw new Error('The native worker returned results for a different build. Browser results are still available.');
      }
      if (native && view.browser?.pob_commit && result.pob_commit !== view.browser.pob_commit) {
        throw new Error('The native worker uses a different PoB2 revision. Browser results are still available.');
      }
      return result;
    } catch (error) {
      if (state === view && view.abort === controller && error.name !== 'AbortError') {
        const status = $('hybridStatus');
        status.textContent = error.message;
        if (retry) {
          const button = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Retry' });
          button.className = 'btn btn-ghost btn-sm';
          button.addEventListener('click', retry);
          status.append(' ', button);
        }
      }
    } finally {
      if (state === view && view.abort === controller) {
        view.abort = null;
        $('hybridDeep').disabled = !view.browser;
        $('hybridCancel').hidden = true;
      }
    }
  }

  async function load(xml, config = {}) {
    const profiles = JSON.parse(JSON.stringify(config.profiles || {}));
    const scope = { ...config.scope };
    const settingsKey = JSON.stringify({ profiles, scope });
    if (!xml || (state?.xml === xml && state.settingsKey === settingsKey)) return;
    state?.abort?.abort();
    const view = { xml, profiles, scope, settingsKey };
    state = view;
    $('hybridContent').replaceChildren();
    const result = await calculate(view, { operation: 'advisor', profiles: view.profiles, scope: view.scope });
    if (result && state === view) {
      view.browser = result;
      $('hybridDeep').disabled = false;
      $('hybridStatus').textContent = '';
      render();
    }
  }

  async function deep() {
    const view = state;
    if (!view?.browser || view.abort) return;
    const request = deepRequest(browserRows(view),
      goalFor(view.browser).id, view.profiles, view.scope);
    if (!request.candidates.length) {
      $('hybridStatus').textContent = 'The browser found no eligible edits to verify.';
      return;
    }
    await showDeep(view, request);
  }

  async function showDeep(view, request) {
    const result = await calculate(view, request, true, () => showDeep(view, request));
    if (result && state === view) {
      view.native = result;
      $('hybridStatus').textContent = '';
      render();
    }
  }

  async function submit(event) {
    const view = state;
    if (!view?.browser || !['hybridItemForm', 'hybridSkillForm', 'hybridPairForm'].includes(event.target.id)) return;
    event.preventDefault();
    if (view.abort) return;
    if (event.target.id === 'hybridPairForm') {
      const first = Number($('hybridPairFirst').value), second = Number($('hybridPairSecond').value);
      const candidates = [first, second].map((index) => view.pairPicks[index].edits[0]);
      if (target(candidates[0]) === target(candidates[1])) {
        $('hybridStatus').textContent = 'Choose upgrades for two different gear slots or skill groups.';
        return;
      }
      view.pairSelection = [identity(view.pairPicks[first]), identity(view.pairPicks[second])];
      await showDeep(view, { operation: 'advisor', profiles: view.profiles, scope: view.scope, candidates, pairs: [[1, 2]], limit: 2 });
      return;
    }
    const request = { operation: 'advisor', profiles: view.profiles, scope: view.scope };
    const isItem = event.target.id === 'hybridItemForm';
    if (isItem) request.candidates = [{ kind: 'gear', slot: $('hybridItemSlot').value, raw: $('hybridItemText').value }];
    else {
      request.group = view.group = Number($('hybridSkill').value);
      request.position = view.position = Number($('hybridSocket').value);
    }
    const result = await calculate(view, request);
    if (result && state === view) {
      view[isItem ? 'supplied' : 'targeted'] = result;
      view.native = null;
      $('hybridStatus').textContent = '';
      render();
    }
  }

  async function action(event) {
    const view = state;
    const button = event.target.closest('button');
    if (!button) return;
    try {
      if (button.dataset.hybridItem != null) {
        await navigator.clipboard.writeText(view.exports[button.dataset.hybridItem].row.items['1']);
        $('hybridStatus').textContent = 'Replacement item copied.';
      } else if (button.dataset.hybridExport != null) {
        const { row, result } = view.exports[button.dataset.hybridExport];
        const response = await calculate(view, { operation: 'advisor_export', candidates: row.edits,
          profile: 'boss', profiles: view.profiles, scope: view.scope }, result.engine === 'native-luajit');
        if (!response || view !== state) return;
        if (!response.xml) throw new Error(response.error || 'PoB2 could not export this change.');
        const url = URL.createObjectURL(new Blob([response.xml], { type: 'application/xml' }));
        const link = Object.assign(document.createElement('a'), { href: url, download: 'pob2-sustained-boss.xml' });
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        $('hybridStatus').textContent = 'Saved the build XML for PoB2 reimport.';
      }
    } catch (error) {
      if (view === state) $('hybridStatus').textContent = error.message;
    }
  }

  if (typeof module !== 'undefined') module.exports = { deficits, automaticGoal, score, ranked, distinct, deepRequest };
  if (typeof document !== 'undefined') {
    $('hybridDeep').disabled = true;
    $('hybridDeep').addEventListener('click', deep);
    $('hybridCancel').addEventListener('click', () => {
      state?.abort?.abort();
      $('hybridStatus').textContent = 'Stopped waiting. Browser results are still available.';
    });
    $('hybridGoal').addEventListener('change', render);
    $('hybridContent').addEventListener('submit', submit);
    $('hybridContent').addEventListener('click', action);
    $('hybridContent').addEventListener('change', (event) => {
      if (event.target.id === 'hybridSkill') {
        state.group = Number(event.target.value);
        state.position = null;
        render();
      }
    });
    global.PoB2HybridAdvisor = { load };
  }
})(globalThis);
