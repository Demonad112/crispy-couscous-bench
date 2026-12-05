/* Shared working build, Lua profiles, swap trials, and PoB2 snapshots. */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const labels = { imported: 'As Imported', mapping: 'Mapping', boss: 'Sustained Boss' };
  const metrics = {
    FullDPS: 'Full DPS',
    TotalEHP: 'Effective hit pool',
    PhysicalMaximumHitTaken: 'Physical max hit',
    FireMaximumHitTaken: 'Fire max hit',
    ColdMaximumHitTaken: 'Cold max hit',
    LightningMaximumHitTaken: 'Lightning max hit',
    ChaosMaximumHitTaken: 'Chaos max hit',
    ManaCost: 'Mana cost per use',
    SpiritUnreserved: 'Unreserved Spirit',
  };
  const parityMetrics = {
    FullDPS: 'Full DPS', TotalDPS: 'Selected skill DPS', CombinedDPS: 'Selected skill combined DPS',
    AverageDamage: 'Selected skill average damage', TotalEHP: metrics.TotalEHP,
    ...Object.fromEntries(Object.entries(metrics).filter(([key]) => key.endsWith('MaximumHitTaken'))),
  };
  const contextKeys = ['config_set', 'skill_set', 'item_set', 'tree_set', 'main_group'];
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const fmt = (value) => value == null || value === '' ? '—' : Number.isFinite(Number(value)) ? number.format(value) : escape(value);
  const signed = (value) => Number.isFinite(value) ? (value > 0 ? '+' : '') + fmt(value) : '—';
  const selection = (value, text, current) => `<option value="${escape(value)}"${value === current ? ' selected' : ''}>${escape(text)}</option>`;
  const displaySetting = (value) => typeof value === 'boolean' ? (value ? 'On' : 'Off') : value;
  let state;
  let job;
  let snapshot;

  function load(build, onWorkingBuild) {
    job?.abort();
    job = null;
    state = {
      original: build, xml: build.raw_xml, saved: build, onWorkingBuild, scenario: 'imported',
      scope: {}, manual: {}, result: null, stale: false, scan: null, history: [],
      group: null, position: null, slot: '', gearText: '', includeTarget: true,
      rankScenario: 'boss', metric: 'FullDPS', rankings: {}, rankFilter: { support: '', gear: '' }, upgradesOnly: { support: false, gear: false }, parity: null, evidence: null, swapTrace: null, message: '', error: '',
    };
    render();
  }

  function profile() {
    return state.result?.profiles[state.scenario] || state.result?.baseline;
  }

  function currentOverlay() {
    if (state.scenario === 'imported') return {};
    const defaults = Object.fromEntries(profile().decisions.map((decision) => [decision.key, decision.suggested]));
    return { ...defaults, ...state.manual[state.scenario] };
  }

  function provenance(result) {
    // Headless PoB reports '?' when it cannot read its manifest.
    const version = result.pob_version && result.pob_version !== '?' ? result.pob_version : 'version unavailable';
    return `Native Lua · PoB2 ${version}${result.pob_commit ? ' · ' + result.pob_commit.slice(0, 7) : ''}`;
  }

  function renderStatus() {
    const disabled = Boolean(job);
    $('wbScope').inert = disabled;
    $('wbParity').disabled = disabled;
    $('wbEvidence').disabled = disabled || !state.result || state.stale;
    $('wbReview').inert = disabled;
    $('wbScenario').value = state.scenario;
    $('wbScenario').disabled = disabled;
    for (const option of $('wbScenario').options) option.disabled = option.value !== 'imported' && !state.result;
    $('wbCalculate').disabled = disabled;
    $('wbSave').disabled = disabled;
    $('wbCalculate').textContent = state.result ? 'Recalculate with Lua' : 'Calculate with Lua';
    $('wbUndo').hidden = !state.history.length;
    $('wbUndo').disabled = disabled;
    if (state.history.length) {
      const lastSwap = state.history[state.history.length - 1];
      const shortName = String(lastSwap.name || 'swap').slice(0, 28);
      $('wbUndo').textContent = state.history.length > 1 ? `Undo: ${shortName} (${state.history.length})` : `Undo: ${shortName}`;
    } else {
      $('wbUndo').textContent = 'Undo';
    }
    $('wbCancel').hidden = !disabled;
    $('wbScan').disabled = disabled || !state.result || state.stale;
    for (const kind of ['gear', 'support']) {
      $('wb' + (kind === 'gear' ? 'Gear' : 'Support') + 'Progress').textContent =
        job && state.runningRank === kind ? state.message : '';
    }
    $('wbStatus').textContent = state.message || (state.stale ? 'Settings changed. Recalculate to refresh comparisons.'
      : state.result ? provenance(state.result) : 'Showing saved PoB values. Calculate with Lua to generate both profiles.');
    $('wbError').hidden = !state.error;
    $('wbError').textContent = state.error;
  }

  function table(headers, rows, name) {
    if (!rows.length) return '';
    return `<div class="wb-table-wrap" tabindex="0" role="region" aria-label="${escape(name)}"><table class="wb-table">
      <thead><tr>${headers.map((header) => `<th scope="col">${escape(header)}</th>`).join('')}</tr></thead>
      <tbody>${rows.join('')}</tbody></table></div>`;
  }

  function metricChanges(stats) {
    return [
      ['Full DPS', stats?.FullDPS],
      ['EHP', stats?.TotalEHP],
      ['Physical max hit', stats?.PhysicalMaximumHitTaken],
    ].filter(([, value]) => Number.isFinite(value)).map(([label, value]) => `${label} ${signed(value)}`).join(' · ') || 'Unavailable';
  }

  // PoB exports FullDPSSkill as stat="3x Name" with value = dps * count; split it like native rows.
  function savedContribution(row) {
    const match = /^(\d+(?:\.\d+)?)x (.+)$/.exec(row.skill || '');
    const count = match ? Number(match[1]) : 1;
    const total = Number(row.dps);
    return { ...row, name: match ? match[2] : row.skill, count, total, dps: Number.isFinite(total) && count ? total / count : row.dps };
  }

  function renderDps() {
    const output = profile();
    const isImported = state.scenario === 'imported';
    const saved = state.saved;
    const originalDps = state.original.stats.FullDPS;
    const shownDps = isImported ? saved.stats.FullDPS : output?.stats.FullDPS;
    const source = isImported
      ? (saved === state.original ? 'As Imported · Saved in PoB export' : 'Working build · Imported combat settings')
      : labels[state.scenario] + ' · Calculated Full DPS';
    const contributions = isImported ? saved.full_dps_skills.map(savedContribution) : output?.contributions || [];
    const baseline = state.result?.baseline;
    const rows = contributions.map((row) => `<tr><th scope="row">${escape(row.name)}</th><td>${escape(row.part || row.source || '—')}</td><td>${fmt(row.count)}</td><td>${fmt(row.total)}</td></tr>`);
    $('wbDps').innerHTML = `<div class="wb-dps-summary">
      <div><strong>${fmt(shownDps)}</strong><span>${escape(source)}</span></div>
      ${!isImported || saved !== state.original ? `<div><strong>${fmt(originalDps)}</strong><span>Original import</span></div>` : ''}
      ${baseline ? `<div><strong>${fmt(baseline.stats.FullDPS)}</strong><span>Lua baseline · current Full DPS selection</span></div>` : ''}
    </div>
    ${state.stale ? '<p class="wb-stale">Calculated values reflect the previous settings.</p>' : ''}
    ${table(['Contribution', 'Part or source', 'Count', 'DPS'], rows, 'Full DPS contributions') || '<p class="panel-desc">This snapshot has no Full DPS contribution rows.</p>'}
    ${output ? renderSnapshotStats(output) : ''}`;
    const groups = state.result?.groups || [];
    $('wbScope').innerHTML = groups.length ? `<details id="wbScopeDetails"${$('wbScopeDetails')?.open ? ' open' : ''}><summary>Edit Full DPS selection</summary>
      <p class="panel-desc">The selection applies to both profiles and every swap. Recalculate to update totals.</p>
      <div class="wb-scope-list">${groups.map((row) => {
        const included = state.scope[row.xml_index] ?? row.included;
        const canEdit = row.xml_index && row.group && row.enabled && row.active_count > 0;
        return `<label class="wb-check"><input type="checkbox" data-wb-scope="${escape(row.xml_index || '')}"${included ? ' checked' : ''}${canEdit ? '' : ' disabled'}>
          <span>${escape(row.skill)} <small>Group ${fmt(row.xml_index || row.group)} · ×${fmt(row.count || 1)}${row.reason ? ' · ' + escape(row.reason) : row.enabled ? '' : ' · Disabled'}</small></span></label>`;
      }).join('')}</div>
    </details>` : '';
  }

  function renderSnapshotStats(output) {
    const stats = Object.entries(metrics).map(([key, label]) => `<tr><th scope="row">${escape(label)}</th><td>${fmt(state.saved.stats[key])}</td><td>${fmt(output.stats[key])}</td></tr>`);
    const hand = (values) => values ? ['Physical', 'Fire', 'Cold', 'Lightning', 'Chaos'].map((type) =>
      `<tr><th scope="row">${type}</th><td>${fmt(values[type + 'HitAverage'])}</td></tr>`) : [];
    const full = (values) => Object.entries(values || {}).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) =>
      `<tr><th scope="row">${escape(key)}</th><td>${fmt(value)}</td></tr>`);
    return `<details id="wbStatsDetails"${$('wbStatsDetails')?.open ? ' open' : ''}><summary>Live stats and damage split</summary>
      <p class="panel-desc">${escape(output.main_skill || 'Main skill')}${output.show_average ? ' · Average damage per use' : ''}</p>
      ${table(['Metric', 'Saved in PoB', 'Native Lua'], stats, 'Live stats')}
      ${table(['Main hand damage type', 'Average hit'], hand(output.main_hand), 'Main hand damage split')}
      ${table(['Off hand damage type', 'Average hit'], hand(output.off_hand), 'Off hand damage split')}
      <details><summary>All live player stats</summary>${table(['Player stat', 'Value'], full(output.stats), 'All live player stats')}</details>
      ${output.minion ? `<details><summary>Live minion stats</summary>${table(['Minion stat', 'Value'], full(output.minion), 'Live minion stats')}</details>` : ''}
    </details>`;
  }

  // inf == inf, 0.1 abs / 0.01% rel tolerance; see js/parity-compare.js.
  const equivalent = global.PoB2ParityCompare.equivalent;

  function sameContext(a, b) {
    return Boolean(a && b && contextKeys.every((key) => a[key] != null && a[key] === b[key])
      && Array.isArray(a.groups) && Array.isArray(b.groups) && a.groups.join(',') === b.groups.join(','));
  }

  function sameConfig(a, b) {
    return Boolean(a && b && Object.keys(a).length === Object.keys(b).length
      && Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && b[key] === value));
  }

  function metricCoverage(a, b, keys) {
    return keys.filter((key) => (a[key] !== undefined || b[key] !== undefined) && !equivalent(a[key], b[key]));
  }

  function renderParity() {
    const result = state.parity;
    if (!result) {
      $('wbParityResults').replaceChildren();
    } else {
      const { native, wasm, errors } = result;
      const baseline = native?.baseline;
      const revision = native?.pob_commit;
      const sameRevision = /^[0-9a-f]{40}$/i.test(revision || '') && wasm?.pob2_commit === revision;
      const a = baseline?.stats || {};
      const b = wasm?.stats || {};
      const aligned = sameRevision && sameContext(baseline?.context, wasm?.context)
        && sameConfig(baseline.context.config, wasm.context.config)
        && Boolean(baseline.show_average) === wasm.show_average;
      const keys = Object.keys(parityMetrics);
      const requiredKeys = keys.filter((key) => !['CombinedDPS', 'TotalDPS', 'AverageDamage'].includes(key));
      requiredKeys.push(baseline?.show_average ? 'AverageDamage' : 'TotalDPS');
      const complete = requiredKeys.every((key) => a[key] !== undefined && b[key] !== undefined);
      const mismatches = aligned ? metricCoverage(a, b, keys) : [];
      const verdict = !native || !wasm ? 'Parity unavailable'
        : !sameRevision ? 'Different engine revisions'
        : !aligned ? 'Different active settings or skill scope'
        : mismatches.length ? 'Engine results differ'
        : !complete ? 'Insufficient metric coverage'
        : 'Parity verified';
      const rows = Object.entries(parityMetrics).map(([key, label]) => `<tr><th scope="row">${escape(label)}</th>
        <td>${fmt(state.saved.stats[key])}</td><td>${fmt(a[key])}</td><td>${fmt(b[key])}</td>
        <td>${aligned && (a[key] !== undefined || b[key] !== undefined) ? mismatches.includes(key) ? 'Differs' : 'Agrees' : '—'}</td></tr>`);
      const describe = (label, commit, ctx, enemy) => {
        const detail = ctx ? ` · Config ${ctx.config_set} · Skills ${ctx.skill_set} · Gear ${ctx.item_set} · Tree ${ctx.tree_set} · Main group ${ctx.main_group} · Enemy ${enemy || 'PoB default'} · Full DPS groups ${ctx.groups?.join(', ') || 'none'}` : '';
        return `<p class="panel-desc">${escape(label + ' · ' + (commit || 'revision unavailable') + detail)}</p>`;
      };
      $('wbParityResults').innerHTML = `<p><strong>${verdict}</strong></p>
        ${errors.map((error) => `<p class="panel-desc">${escape(error)}</p>`).join('')}
        ${describe('Native Lua', revision, baseline?.context, baseline?.context?.config?.enemyIsBoss)}
        ${describe('Browser WASM', wasm?.pob2_commit, wasm?.context, wasm?.context?.config?.enemyIsBoss)}
        <p class="panel-desc">Tolerance is 0.1 absolute or 0.01% relative, whichever is larger. Saved stats reflect the export's original scope.</p>
        ${state.result?.pob_commit && revision && state.result.pob_commit !== revision
          ? `<p class="panel-desc">Combat profiles use a separate native revision · ${escape(state.result.pob_commit)}</p>` : ''}
        ${table(['Metric', 'Saved Export', 'Native Lua', 'Browser WASM', 'Parity'], rows, 'Engine parity')}`;
    }
    const swap = state.swapTrace;
    $('wbSwapTrace').innerHTML = swap ? `<h3>Applied swap · ${escape(swap.name)}</h3>${swap.verified
      ? table(['Profile', 'Ranked Full DPS', 'Applied Full DPS', 'Effective hit pool Δ', 'Assumption changes'], swap.rows.map((row) =>
        `<tr><th scope="row">${escape(row.label)}</th><td>${fmt(row.ranked)}</td><td>${fmt(row.applied)}</td><td>${signed(row.ehpDelta)}</td>
          <td>${escape(row.changes.join(' · ') || 'No changes')}</td></tr>`), 'Applied swap comparison')
      : '<p class="panel-desc">The worker revision changed during the swap. Recalculate before comparing results.</p>'}` : '';
  }

  async function compareEngines(signal) {
    const xml = snapshotXml({ scopeOnly: true });
    state.message = 'Comparing native Lua and browser WASM…';
    render();
    const results = await Promise.allSettled([
      PoB2LiveEngine.runWorkbench(xml, { operation: 'parity' }, signal),
      PoB2LiveEngine.runWasmParity(xml, signal),
    ]);
    ensureCurrent(signal);
    const [native, wasm] = results.map((result) => result.value);
    const errors = results.flatMap((result, index) => result.status === 'rejected'
      ? [(index === 0 ? 'Native Lua: ' : 'Browser WASM: ') + result.reason.message] : []);
    state.parity = { native, wasm, errors };
    state.message = '';
  }

  async function traceEvidence(signal) {
    state.message = 'Tracing active build mechanics…';
    render();
    const result = await request('evidence', {}, signal);
    ensureCurrent(signal);
    if (result.pob_commit !== state.result.pob_commit) throw new Error('The PoB data revision changed. Recalculate both profiles and retry.');
    state.evidence = result;
    state.message = 'Combat condition evidence is available in Configuration Review.';
  }

  function renderReview() {
    const data = state.result?.profiles;
    if (!data) {
      $('wbReview').innerHTML = '<p class="panel-desc">Calculate with Lua to review missing and unrealistic combat settings for each profile.</p>';
      return;
    }
    $('wbReview').innerHTML = ['mapping', 'boss'].map((name) => {
      const scenario = data[name];
      const rows = scenario.decisions.map((row) => {
        const manual = state.manual[name]?.[row.key];
        const value = manual ?? row.suggested;
        const status = manual !== undefined ? 'Manual' : row.borderline ? 'Borderline'
          : row.imported === value ? 'Kept' : value === true ? 'Added' : value === false ? 'Removed' : 'Adjusted';
        const planKey = name === 'boss' ? 'sustained_boss' : name;
        const finding = state.evidence?.profiles[planKey]?.[row.key];
        const facts = Array.isArray(finding?.evidence) ? finding.evidence : [];
        const selected = typeof value === 'boolean'
          ? selection('true', 'On', String(value)) + selection('false', 'Off', String(value))
          : (state.result.enemy_types || []).map((option) => selection(option.val, option.label, value)).join('');
        return `<tr><th scope="row">${escape(row.label)} <small>${status}</small></th>
          <td>${escape(displaySetting(row.imported) ?? 'Unset')}${row.imported_default ? ' (PoB default)' : ''}</td>
          <td><select aria-label="${escape(labels[name] + ' ' + row.label)}" data-wb-profile="${name}" data-wb-condition="${escape(row.key)}">${selected}</select>
          ${manual !== undefined ? `<button type="button" class="btn btn-ghost btn-sm" data-wb-reset="${escape(row.key)}" data-wb-profile="${name}">Reset</button>` : ''}</td>
          <td>${escape(row.reason)}${finding ? `<details><summary>AutoConfig evidence</summary>
            <small>${escape([finding.confidence, finding.reason].filter(Boolean).join(' · '))}</small>${facts.map((fact) => `<small>${escape([fact.role, fact.origin, fact.detail].filter(Boolean).join(' · '))}</small>`).join('')}</details>` : ''}</td>
          <td>${escape(metricChanges(row.diff))}
          ${row.on_minus_off ? `<small>On vs. off · ${escape(metricChanges(row.on_minus_off))}</small>` : ''}</td></tr>`;
      });
      return `<section class="wb-review-profile"><h3>${labels[name]}</h3>
        <p class="panel-desc">Combined change from Lua baseline · ${escape(metricChanges(scenario.delta))}. Individual effects can interact.</p>
        ${table(['Setting', 'Imported', 'Profile', 'Reason', 'Measured difference'], rows, labels[name] + ' configuration review')}
      </section>`;
    }).join('');
  }

  function renderScan() {
    const scan = state.scan;
    $('wbSkillRows').innerHTML = scan ? table(['Group', 'Active skill', 'Combined DPS / average use', 'Uses/s', 'Crit %', 'Mana/use'], scan.groups
      .map((row) => `<tr><td>${fmt(row.group)}.${fmt(row.active)}</td><th scope="row">${escape(row.skill)}</th><td>${fmt(row.show_average ? row.average_damage : row.combined_dps)}${row.show_average ? ' per use' : ''}</td>
        <td>${fmt(row.speed)}</td><td>${fmt(row.stats?.CritChance)}</td><td>${fmt(row.stats?.ManaCost)}</td></tr>`), 'Calculated skill rows') : '';
  }

  function supportGroups() {
    return (state.result?.groups || []).filter((group) => group.group && group.enabled && group.active_count && group.supports?.length);
  }

  function rankSettings(kind) {
    return `<div class="wb-fields">
      <label>Rank by scenario<select data-wb-rank-scenario="${kind}">${['mapping', 'boss'].map((name) => selection(name, labels[name], state.rankScenario)).join('')}</select></label>
      <label>Optimize for<select data-wb-metric="${kind}">${Object.entries(metrics).map(([key, label]) => selection(key, label, state.metric)).join('')}</select></label>
    </div>`;
  }

  function warnings(stats) {
    const result = [];
    for (const type of ['Fire', 'Cold', 'Lightning']) {
      if (Number.isFinite(stats[type + 'Resist']) && stats[type + 'Resist'] < 75) result.push(type + ' resistance below 75%');
    }
    for (const [key, label] of [['Str', 'Strength'], ['Dex', 'Dexterity'], ['Int', 'Intelligence']]) {
      if (stats[key] < stats['Req' + key]) result.push(label + ' requirement unmet');
    }
    if (stats.SpiritUnreserved < 0) result.push('Spirit over-reserved');
    return result;
  }

  function rankResults(kind) {
    const ranking = state.rankings[kind];
    if (!ranking) return '';
    const score = (row) => row.profiles?.[state.rankScenario]?.stats[state.metric];
    const scale = state.metric === 'ManaCost' ? -1 : 1;
    const query = String(state.rankFilter[kind] || '').trim().toLowerCase();
    const onlyUpgrades = Boolean(state.upgradesOnly[kind]);
    const sorted = [...ranking.rows].sort((a, b) => {
      const av = score(a), bv = score(b);
      return Number.isFinite(av) && Number.isFinite(bv) ? scale * (bv - av)
        : Number.isFinite(bv) ? 1 : Number.isFinite(av) ? -1 : a.index - b.index;
    });
    const filtered = sorted.filter((row) => {
      if (query) {
        const hay = `${row.name || ''} ${row.label || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      if (onlyUpgrades) {
        const d = row.profiles?.[state.rankScenario]?.delta?.[state.metric];
        if (!Number.isFinite(d) || scale * d <= 0) return false;
      }
      return true;
    });
    const baselines = ranking.engine?.baselines || {};
    const cell = (trial, scenarioKey) => {
      const extras = warnings(trial.stats);
      const deltaVal = trial.delta[state.metric];
      const baseVal = baselines?.[scenarioKey]?.[state.metric];
      const pct = Number.isFinite(deltaVal) && Number.isFinite(baseVal) && Math.abs(baseVal) > 0
        ? ` · ${(deltaVal > 0 ? '+' : '')}${(deltaVal / Math.abs(baseVal) * 100).toFixed(1)}%`
        : '';
      const deltaClass = Number.isFinite(deltaVal) && deltaVal !== 0
        ? (scale * deltaVal > 0 ? 'wb-delta wb-delta-pos' : 'wb-delta wb-delta-neg')
        : 'wb-delta';
      return `<td><strong>${fmt(trial.stats[state.metric])}</strong> <span class="${deltaClass}">(${signed(deltaVal)}${pct})</span>
        <small>${escape(metricChanges(trial.delta))} · Mana/use ${signed(trial.delta.ManaCost)} · Spirit ${signed(trial.delta.SpiritUnreserved)}</small>
        ${extras.length ? `<small class="wb-stale">${escape(extras.join(' · '))}</small>` : ''}</td>`;
    };
    const rows = filtered.map((row) => `<tr>
      <th scope="row">${escape(row.name || row.label)}<small>${escape(row.label)}</small></th>
      ${row.profiles ? cell(row.profiles.mapping, 'mapping') + cell(row.profiles.boss, 'boss') : `<td colspan="2">${escape(row.error)}</td>`}
      <td>${row.profiles ? `<button type="button" class="btn btn-secondary btn-sm" data-wb-apply="${kind}" data-wb-index="${row.index}"${job || state.stale ? ' disabled' : ''}>Apply swap</button>` : ''}</td></tr>`);
    const filterBar = `<div class="wb-filter-bar">
      <input type="search" class="wb-filter-input" data-wb-rank-filter="${kind}" value="${escape(state.rankFilter[kind] || '')}" placeholder="Filter ${kind === 'support' ? 'supports' : 'items'} by name…" aria-label="Filter ${kind} candidates">
      <label class="wb-check"><input type="checkbox" data-wb-upgrades-only="${kind}"${onlyUpgrades ? ' checked' : ''}> Upgrades only (${labels[state.rankScenario]})</label>
    </div>`;
    return `<p class="panel-desc">Showing ${filtered.length} of ${ranking.rows.length} tested (${ranking.total} total) under fixed assumptions · ${escape(provenance(ranking.engine))}</p>
      ${filterBar}
      ${rows.length ? table(['Candidate', 'Mapping', 'Sustained Boss', 'Working build'], rows, kind + ' swap results') : '<p class="panel-desc">No candidates match the current filter.</p>'}`;
  }

  function renderRankers() {
    const groups = supportGroups();
    if (!groups.some((group) => group.group === state.group)) {
      state.group = groups.find((group) => group.group === state.result?.baseline.main_group)?.group ?? groups[0]?.group;
      state.position = null;
    }
    const group = groups.find((entry) => entry.group === state.group);
    if (!group?.supports.some((gem) => gem.id === state.position)) state.position = group?.supports[0]?.id;
    const slots = state.result?.slots || [];
    if (!slots.includes(state.slot)) state.slot = slots[0] || '';
    const rankingReady = Boolean(state.result && !state.stale);
    const off = job || !rankingReady ? ' disabled' : '';
    const instruction = state.stale ? 'Recalculate with Lua to use the changed settings.'
      : 'Calculate with Lua to generate the Mapping and Sustained Boss baselines.';
    $('wbSupport').inert = Boolean(job);
    $('wbGear').inert = Boolean(job);
    $('wbSupport').innerHTML = !rankingReady ? `<p class="panel-desc">${instruction}</p>`
      : !group ? '<p class="panel-desc">No enabled skill group has an existing support to replace.</p>'
        : `<div class="wb-fields">
          <label>Skill group<select id="wbSupportGroup">${groups.map((entry) => selection(entry.group, `Group ${entry.group} · ${entry.skill}`, state.group)).join('')}</select></label>
          <label>Replace support<select id="wbSupportPosition">${group.supports.map((gem) => selection(gem.id, gem.name + (gem.enabled ? '' : ' (disabled)'), state.position)).join('')}</select></label>
        </div>${rankSettings('support')}
        <div class="wb-actions"><button type="button" class="btn btn-primary btn-sm" id="wbRunSupport"${off}>Rank compatible replacements</button></div>
        ${rankResults('support')}`;
    $('wbGear').innerHTML = !rankingReady ? `<p class="panel-desc">${instruction}</p>` : `
      <div class="wb-fields"><label>Equipment slot<select id="wbGearSlot">${slots.map((slot) => selection(slot, slot, state.slot)).join('')}</select></label></div>
      <label class="wb-item-label" for="wbGearItems">Item tooltips</label>
      <textarea id="wbGearItems" rows="5" maxlength="100000" placeholder="Paste item tooltips. Separate items with a line containing three equals signs.">${escape(state.gearText)}</textarea>
      <label class="wb-check"><input type="checkbox" id="wbGearTarget"${state.includeTarget ? ' checked' : ''}> Include an upgrade target for the equipped rare</label>
      ${rankSettings('gear')}<div class="wb-actions"><button type="button" class="btn btn-primary btn-sm" id="wbRunGear"${!slots.length ? ' disabled' : off}>Compare gear</button></div>
      <div id="wbGearResults">${rankResults('gear')}</div>`;
  }

  function render() {
    renderStatus();
    renderDps();
    renderReview();
    renderParity();
    renderScan();
    renderRankers();
  }

  function invalidate() {
    state.stale = Boolean(state.result);
    state.parity = null;
    state.evidence = null;
    state.swapTrace = null;
    state.scan = null;
    state.rankings = {};
    state.message = '';
    state.error = '';
    renderStatus();
    renderDps();
    renderReview();
    renderParity();
    renderScan();
    renderRankers();
  }

  async function run(task) {
    if (job) return;
    const controller = new AbortController();
    const target = state;
    job = controller;
    state.error = '';
    const wakeTimer = setTimeout(() => {
      if (state === target && job === controller && state.message && !state.message.includes('initializing')) {
        state.message += ' (The native worker may still be initializing)';
        renderStatus();
      }
    }, 8000);
    try {
      await task(controller.signal);
    } catch (error) {
      if (state === target && job === controller && error.name !== 'AbortError') {
        state.error = error.message;
        state.message = '';
      }
    } finally {
      clearTimeout(wakeTimer);
      if (state === target && job === controller) {
        job = null;
        state.runningRank = null;
        render();
      }
    }
  }

  function request(operation, extra, signal) {
    return PoB2LiveEngine.runWorkbench(state.xml, { operation, scope: state.scope, ...extra }, signal);
  }

  function ensureCurrent(signal) {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  }

  async function calculate(signal, showResults = false) {
    state.message = 'Calculating the Lua baseline and both combat profiles…';
    render();
    const previous = state.result;
    const result = await request('review', { manual: state.manual }, signal);
    ensureCurrent(signal);
    state.result = result;
    state.stale = false;
    state.scan = null;
    state.rankings = {};
    if (!previous && state.scenario === 'imported') state.scenario = 'mapping';
    state.message = '';
    if (showResults && document.querySelector('.tab-btn[data-tab="overview"].is-active')) {
      document.querySelector('.tab-btn[data-tab="workbench"]').click();
    }
  }

  async function scan(signal) {
    state.message = 'Analyzing active skills under ' + labels[state.scenario] + '…';
    render();
    const result = await request('scan', { overlay: profile().overlay || {} }, signal);
    ensureCurrent(signal);
    if (result.pob_commit !== state.result.pob_commit) throw new Error('The PoB data version changed. Recalculate both profiles and retry.');
    state.scan = result;
    state.message = '';
  }

  async function rank(kind, signal) {
    state.runningRank = kind;
    state.message = kind === 'gear' ? 'Comparing gear in both profiles…' : 'Finding compatible support replacements…';
    delete state.rankings[kind];
    render();
    let candidates;
    if (kind === 'support') {
      const { group, position } = state;
      const result = await request('support_options', { group, position }, signal);
      ensureCurrent(signal);
      if (result.pob_commit !== state.result.pob_commit) throw new Error('The PoB data version changed. Recalculate both profiles and retry.');
      candidates = result.candidates.map(({ id, name }) => ({ edit: { kind, group, position, id }, label: name }));
    } else {
      const slot = state.slot;
      candidates = state.gearText.trim().split(/^\s*===\s*$/m).map((raw) => raw.trim()).filter(Boolean)
        .map((raw, index) => ({ edit: { kind, slot, raw }, label: 'Pasted item ' + (index + 1) }));
      if (state.includeTarget) candidates.push({ edit: { kind, slot, target: true }, label: 'Upgrade target' });
      if (candidates.length > 12) throw new Error('Compare up to 12 gear candidates per run, including the upgrade target.');
    }
    if (!candidates.length) throw new Error(kind === 'gear'
      ? 'Paste at least one item or include the upgrade target.' : 'PoB found no compatible replacements for this support.');
    const profiles = Object.fromEntries(['mapping', 'boss'].map((name) => [name, state.result.profiles[name].overlay]));
    for (let start = 0; start < candidates.length; start += 12) {
      state.message = `Testing ${start + 1}–${Math.min(start + 12, candidates.length)} of ${candidates.length} candidates in both profiles…`;
      renderStatus();
      const batch = candidates.slice(start, start + 12);
      const result = await request('compare', { profiles, candidates: batch.map((candidate) => candidate.edit) }, signal);
      ensureCurrent(signal);
      if (result.pob_commit !== state.result.pob_commit) throw new Error('The PoB data version changed. Recalculate both profiles and retry.');
      state.rankings[kind] ||= { rows: [], total: candidates.length, engine: result };
      state.rankings[kind].rows.push(...result.results.map((row) => ({
        ...batch[row.index - 1], ...row, index: start + row.index,
      })));
      renderRankers();
    }
    state.message = '';
  }

  function activeSet(parent, tag, attribute) {
    const sets = [...parent.children].filter((node) => node.tagName === tag);
    return sets.find((node) => node.getAttribute('id') === parent.getAttribute(attribute)) || sets[0] || parent;
  }

  function snapshotXml({ scopeOnly = false } = {}) {
    const overlay = scopeOnly ? {} : currentOverlay();
    if (!Object.keys(overlay).length && !Object.keys(state.scope).length) return state.xml;
    // PoB's XML parser keeps literal attribute whitespace and ignores numeric entities.
    // Hide it from DOMParser's XML normalization and restore it in the serialized text.
    let marker = '__POB_ATTRIBUTE_WHITESPACE__';
    while (state.xml.includes(marker)) marker += '_';
    const whitespace = ['\t', '\n', '\r', '\r\n'];
    const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[A-Za-z][\w:.-]*(?:[^'"<>]|"[^"]*"|'[^']*')*>/g;
    const xml = state.xml.replace(tags, (tag) => tag.startsWith('<!') ? tag : tag.replace(/"[^"]*"|'[^']*'/g,
      (attribute) => attribute.replace(/\r\n|[\t\n\r]/g, (value) => marker + whitespace.indexOf(value))));
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('The build XML could not be prepared for export.');
    const root = doc.documentElement;
    if (Object.keys(overlay).length) {
      let config = root.querySelector(':scope > Config');
      if (!config) {
        config = doc.createElement('Config');
        root.append(config);
      }
      const active = activeSet(config, 'ConfigSet', 'activeConfigSet');
      for (const [key, value] of Object.entries(overlay)) {
        let input = [...active.children].find((node) => node.tagName === 'Input' && node.getAttribute('name') === key);
        if (!input) {
          input = doc.createElement('Input');
          input.setAttribute('name', key);
          active.append(input);
        }
        for (const kind of ['number', 'boolean', 'string']) input.removeAttribute(kind);
        input.setAttribute(typeof value, String(value));
      }
    }
    const skills = root.querySelector(':scope > Skills');
    if (skills && Object.keys(state.scope).length) {
      const active = activeSet(skills, 'SkillSet', 'activeSkillSet');
      const groups = [...active.children].filter((node) => node.tagName === 'Skill');
      for (const [key, value] of Object.entries(state.scope)) {
        if (!groups[key - 1]) throw new Error('The Full DPS selection no longer matches the working build.');
        groups[key - 1].setAttribute('includeInFullDPS', String(value));
      }
    }
    const build = root.querySelector(':scope > Build');
    if (build) {
      for (const node of build.querySelectorAll(':scope > :is(PlayerStat, MinionStat, FullDPSSkill, Buffs)')) node.remove();
      if (!scopeOnly && !state.stale) {
        for (const row of profile()?.export_stats || []) {
          if (!['PlayerStat', 'MinionStat', 'FullDPSSkill', 'Buffs'].includes(row.tag)) continue;
          const node = doc.createElement(row.tag);
          for (const [key, value] of Object.entries(row.attributes)) node.setAttribute(key, value);
          build.append(node);
        }
      }
    }
    return new XMLSerializer().serializeToString(doc).replace(new RegExp(marker + '([0-3])', 'g'), (_, index) => whitespace[index]);
  }

  async function applyRow(kind, index, signal) {
    const row = state.rankings[kind]?.rows.find((candidate) => candidate.index === index);
    if (!row?.edit || state.stale) return;
    state.message = 'Applying swap to the working build…';
    render();
    const rankedProfiles = state.result.profiles;
    const xml = snapshotXml({ scopeOnly: true });
    const result = await PoB2LiveEngine.runWorkbench(xml, { operation: 'apply', edit: row.edit }, signal);
    ensureCurrent(signal);
    if (result.pob_commit !== state.result.pob_commit) throw new Error('The PoB data version changed. Recalculate both profiles and retry.');
    const saved = PoB2Decoder.decodeAndParse(result.xml);
    state.history.push({ xml: state.xml, saved: state.saved, scope: state.scope, name: result.name, note: row.label });
    state.xml = result.xml;
    state.saved = saved;
    state.scope = {};
    state.onWorkingBuild?.(saved);
    invalidate();
    await calculate(signal);
    state.swapTrace = {
      name: result.name, verified: result.pob_commit === state.result.pob_commit,
      rows: ['mapping', 'boss'].map((name) => {
        const ranked = row.profiles[name].stats;
        const applied = state.result.profiles[name];
        const original = rankedProfiles[name].overlay;
        const keys = new Set([...Object.keys(original), ...Object.keys(applied.overlay)]);
        const changes = [...keys].filter((key) => original[key] !== applied.overlay[key]).map((key) =>
          `${applied.decisions.find((decision) => decision.key === key)?.label || key}: ${displaySetting(original[key]) ?? 'Inherited'} → ${displaySetting(applied.overlay[key]) ?? 'Inherited'}`);
        return { label: labels[name], ranked: ranked.FullDPS, applied: applied.stats.FullDPS,
          ehpDelta: applied.stats.TotalEHP - ranked.TotalEHP, changes };
      }),
    };
    state.message = 'Profiles recalculated after the swap. See Evidence & Parity for the comparison.';
  }

  function undo() {
    if (job) return;
    const previous = state.history.pop();
    if (!previous) return;
    state.xml = previous.xml;
    state.saved = previous.saved;
    state.scope = previous.scope;
    state.onWorkingBuild?.(state.saved);
    invalidate();
    run(calculate);
  }

  function openSnapshot() {
    try {
      const xml = snapshotXml();
      const imported = state.scenario === 'imported' && !Object.keys(state.scope).length;
      snapshot = {
        xml, scenario: labels[state.scenario], stale: state.stale,
        stats: PoB2Decoder.decodeAndParse(xml).stats, overlay: currentOverlay(),
        engine: imported ? null : state.result, expected: profile()?.context,
        revision: state.result?.pob_commit, verification: null, history: state.history.map((edit) => edit.name),
        originalDps: state.original.stats.FullDPS,
      };
      $('wbSnapshotState').textContent = `${snapshot.scenario} · ${snapshot.history.length} applied swaps`;
      $('wbSnapshotStatus').textContent = '';
      $('wbVerifySnapshot').disabled = snapshot.stale || !snapshot.expected;
      $('wbSnapshot').showModal();
    } catch (error) {
      state.error = error.message;
      renderStatus();
    }
  }

  async function verifySnapshot() {
    const current = snapshot;
    const button = $('wbVerifySnapshot');
    const status = $('wbSnapshotStatus');
    button.disabled = true;
    status.textContent = 'Reimporting the generated PoB2 code in a fresh native session…';
    try {
      const code = PoB2Decoder.encodePobCode(current.xml);
      const reimport = PoB2Decoder.decodeAndParse(code);
      if (reimport.raw_xml !== current.xml) throw new Error('Share code did not decode to the exported XML.');
      const result = await PoB2LiveEngine.runWorkbench(reimport.raw_xml, { operation: 'verify' });
      if (snapshot !== current) return;
      if (result.pob_commit !== current.revision) throw new Error('The calculation engine revision changed.');
      const actual = result.baseline;
      if (!sameContext(current.expected, actual.context) || !sameConfig(current.expected.config, actual.context.config)) {
        throw new Error('The reimport changed an active set, configuration input, or included Full DPS group.');
      }
      const expected = {};
      for (const key of Object.keys(parityMetrics)) {
        const value = current.stats[key];
        if (value != null && value !== '') expected[key] = Number.isFinite(Number(value)) ? Number(value) : value;
      }
      if (expected.FullDPS === undefined || expected.TotalEHP === undefined) {
        throw new Error('Full DPS and effective hit pool are required in the export to verify its reported metrics.');
      }
      const differences = metricCoverage(expected, actual.stats, Object.keys(expected));
      if (differences.length) throw new Error('Reported metrics differ after reimport: ' + differences.map((key) => parityMetrics[key]).join(', ') + '.');
      current.verification = 'Verified native reimport · ' + result.pob_commit;
      status.textContent = current.verification;
    } catch (error) {
      if (snapshot === current) status.textContent = 'Unverified. ' + error.message;
    } finally {
      if (snapshot === current) button.disabled = false;
    }
  }

  async function save(format) {
    const current = snapshot;
    let content, MIME;
    try {
      if (format === 'xml') {
        content = current.xml;
        MIME = 'application/xml';
      } else {
        const code = PoB2Decoder.encodePobCode(current.xml);
        if (format === 'copy') {
          await navigator.clipboard.writeText(code);
          $('wbSnapshotStatus').textContent = 'PoB2 code copied.';
          return;
        }
        content = code + '\n';
        MIME = 'text/plain';
        if (format === 'md') {
          const dps = current.stats?.FullDPS;
          const previous = Number(current.originalDps);
          const delta = current.originalDps && Number.isFinite(previous) && Number.isFinite(dps) ? signed(dps - previous) : '—';
          const changes = current.history.map((name) => '- ' + String(name).replace(/[\r\n]/g, ' '));
          const lines = ['# PoB2 Workbench Snapshot', '', current.scenario, '', ...changes, '',
            current.stale ? 'Calculated results are stale.' : current.engine ? provenance(current.engine) : 'Saved PoB export.',
            `Full DPS ${fmt(dps)} (change from original ${delta})`,
            current.verification || 'Native reimport verification not run or not passed.',
            '', ...Object.entries(current.overlay).map(([key, value]) => `- ${key}: ${displaySetting(value)}`),
            '', '```text', code, '```', ''];
          content = lines.join('\n');
          MIME = 'text/markdown';
        }
      }
      const url = URL.createObjectURL(new Blob([content], { type: MIME + ';charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'pob2-workbench-snapshot.' + format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      $('wbSnapshotStatus').textContent = 'Snapshot saved.';
    } catch (error) {
      $('wbSnapshotStatus').textContent = error.message || 'Could not save the snapshot.';
    }
  }

  $('wbCalculate').addEventListener('click', () => run((signal) => calculate(signal, true)));
  $('wbParity').addEventListener('click', () => run(compareEngines));
  $('wbEvidence').addEventListener('click', () => run(traceEvidence));
  $('wbVerifySnapshot').addEventListener('click', verifySnapshot);
  $('wbScan').addEventListener('click', () => run(scan));
  $('wbSave').addEventListener('click', openSnapshot);
  $('wbUndo').addEventListener('click', undo);
  $('wbCancel').addEventListener('click', () => {
    job?.abort();
    job = null;
    // run()'s finally only resets state for the job it still owns, so clear it here.
    state.runningRank = null;
    state.message = 'Stopped waiting. The worker may still be finishing the request.';
    render();
  });
  $('codexView').addEventListener('input', (event) => {
    if (!state) return;
    if (event.target.id === 'wbGearItems') {
      state.gearText = event.target.value;
      if (state.rankings.gear) {
        delete state.rankings.gear;
        $('wbGearResults').replaceChildren();
      }
      return;
    }
    const kind = event.target.dataset?.wbRankFilter;
    if (kind) {
      const pos = event.target.selectionStart;
      state.rankFilter[kind] = event.target.value;
      renderRankers();
      const restored = document.querySelector(`[data-wb-rank-filter="${kind}"]`);
      if (restored) {
        restored.focus();
        if (typeof pos === 'number') restored.setSelectionRange(pos, pos);
      }
    }
  });
  $('codexView').addEventListener('change', (event) => {
    if (!state) return;
    const control = event.target, data = control.dataset;
    if (control.id === 'wbScenario') {
      state.scenario = control.value;
      state.scan = null;
      renderStatus();
      renderDps();
      renderScan();
    } else if (data.wbScope) {
      state.scope[data.wbScope] = control.checked;
      global.PoB2HybridAdvisor?.load(state.xml, advisorConfig());
      invalidate();
      [...$('wbScope').querySelectorAll('input')].find((input) => input.dataset.wbScope === data.wbScope)?.focus();
    } else if (data.wbCondition) {
      const value = control.value === 'true' ? true : control.value === 'false' ? false : control.value;
      (state.manual[data.wbProfile] ||= {})[data.wbCondition] = value;
      global.PoB2HybridAdvisor?.load(state.xml, advisorConfig());
      invalidate();
      renderReview();
      [...$('wbReview').querySelectorAll('select')].find((select) => select.dataset.wbCondition === data.wbCondition &&
        select.dataset.wbProfile === data.wbProfile)?.focus();
    } else if (data.wbUpgradesOnly) {
      state.upgradesOnly[data.wbUpgradesOnly] = control.checked;
      renderRankers();
      document.querySelector(`[data-wb-upgrades-only="${data.wbUpgradesOnly}"]`)?.focus();
    } else if (data.wbMetric || data.wbRankScenario) {
      if (data.wbMetric) state.metric = control.value;
      else state.rankScenario = control.value;
      renderRankers();
      document.querySelector(`[data-wb-${data.wbMetric ? 'metric' : 'rank-scenario'}="${data.wbMetric || data.wbRankScenario}"]`)?.focus();
    } else if (control.id === 'wbSupportGroup' || control.id === 'wbSupportPosition') {
      if (control.id === 'wbSupportGroup') {
        state.group = Number(control.value);
        state.position = null;
      } else {
        state.position = Number(control.value);
      }
      delete state.rankings.support;
      renderRankers();
      $(control.id)?.focus();
    } else if (control.id === 'wbGearSlot' || control.id === 'wbGearTarget') {
      if (control.id === 'wbGearSlot') state.slot = control.value;
      else state.includeTarget = control.checked;
      delete state.rankings.gear;
      renderRankers();
      $(control.id)?.focus();
    }
  });
  $('codexView').addEventListener('click', (event) => {
    if (!state || job) return;
    const button = event.target.closest('button');
    if (!button) return;
    if (button.id === 'wbRunGear') run((signal) => rank('gear', signal));
    else if (button.id === 'wbRunSupport') run((signal) => rank('support', signal));
    else if (button.dataset.wbApply) run((signal) => applyRow(button.dataset.wbApply, Number(button.dataset.wbIndex), signal));
    else if (button.dataset.wbReset) {
      delete state.manual[button.dataset.wbProfile][button.dataset.wbReset];
      global.PoB2HybridAdvisor?.load(state.xml, advisorConfig());
      invalidate();
      renderReview();
    }
  });
  $('wbSnapshot').addEventListener('click', (event) => {
    const format = event.target.closest('button')?.dataset.wbSave;
    if (format) save(format);
  });
  function advisorConfig() {
    return { profiles: state?.manual || {}, scope: state?.scope || {} };
  }

  global.PoB2Workbench = { load, advisorConfig };
})(window);
