/**
 * PoB2 Build Studio — Progression Advisor UI Controller
 *
 * Powers the 4 beginner-friendly, 1-click Endgame Progression & Diagnostics tools
 * directly on top of PoB2LiveEngine's 100% client-side In-Browser WASM Lua Engine
 * and reuses PoB2Optimizer's canonical PoB2 Workbench rules (Sustained vs. Finisher
 * support filtering, Lineage-off default, and dead-affix gear auditing):
 *   1. Stat Weight & Bottleneck Finder ("Why did my damage hit a wall?")
 *   2. Next-Point Passive Heatmap / Top-5 Nodes & Weakest Leaves
 *   3. Live Support Gem Auto-Ranker (with Mana, showAverage, & Sustained/Finisher rules)
 *   4. Paste-an-Item Tester + Smart Upgrade Suggester (with OverCap & dead-mod audit)
 */

(function (global) {
  'use strict';

  const SAMPLE_TEST_RING = `Item Class: Rings
Rarity: Rare
Storm Band
Prismatic Ring
--------
Requirements:
Level: 65
--------
+10% to all Elemental Resistances (implicit)
--------
+120 to maximum Life
Adds 15 to 30 Lightning Damage to Attacks
+35% to Lightning Resistance
+30% to Chaos Resistance
+25 to Dexterity`;

  const cacheByBuild = new Map();
  let activeTool = 'weights';
  let activeBuildRef = null;
  // Bumped on every build load so a tool finishing for an earlier build never renders over the new one.
  let buildGeneration = 0;
  let running = false;
  let showLineageInRanker = false; // Lineage supports excluded by default per PoB2 Workbench rules
  let pinnacleStatWeights = false;
  let lastSuggestedText = '';
  let lastSuggestedSlot = '';

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtNum(v, decimals = 0) {
    const n = Number(v) || 0;
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(1) + 'K';
    return n.toLocaleString(undefined, { maximumFractionDigits: decimals, minimumFractionDigits: decimals });
  }

  function fmtSignedPct(v) {
    const n = Number(v) || 0;
    const sign = n > 0 ? '+' : '';
    return `${sign}${n.toFixed(2)}%`;
  }

  function fmtSignedNum(v, decimals = 0) {
    const n = Number(v) || 0;
    const sign = n > 0 ? '+' : '';
    return `${sign}${fmtNum(n, decimals)}`;
  }

  function deltaClass(v) {
    const n = Number(v) || 0;
    if (n > 0.05) return 'delta-pos';
    if (n < -0.05) return 'delta-neg';
    return 'delta-flat';
  }

  function isFinisherSkill(skillName, showAverage) {
    if (showAverage) return true;
    if (global.PoB2Optimizer && typeof global.PoB2Optimizer.isFinisherSkill === 'function') {
      return global.PoB2Optimizer.isFinisherSkill(skillName);
    }
    return /falling thunder|hollow resonance|hammer of the gods|sunder|supercharged slam|plasma blast|snipe|comet|flameblast/i.test(skillName || '');
  }

  function isFinisherOnlySupport(gemName) {
    if (global.PoB2Optimizer && typeof global.PoB2Optimizer.isFinisherOnlySupport === 'function') {
      return global.PoB2Optimizer.isFinisherOnlySupport(gemName);
    }
    return /^(culmination|rageforged)/i.test(gemName || '');
  }

  function buildCacheKey(build) {
    if (!build || !build.raw_xml) return '';
    const xml = build.raw_xml;
    let h = 2166136261;
    for (let i = 0; i < xml.length; i++) {
      h ^= xml.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function getBuildCache(build) {
    const key = buildCacheKey(build);
    if (!key) return {};
    if (!cacheByBuild.has(key)) cacheByBuild.set(key, {});
    return cacheByBuild.get(key);
  }

  function setProgress(evt) {
    const wrap = $('advisorProgressWrap');
    const msg = $('advisorProgressMsg');
    const pct = $('advisorProgressPct');
    const fill = $('advisorProgressFill');
    if (!wrap) return;
    if (!evt) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const p = Math.max(0, Math.min(100, Math.round(Number(evt.percent) || 0)));
    if (msg && evt.message) msg.textContent = evt.message;
    if (pct) pct.textContent = `${p}%`;
    if (fill) fill.style.width = `${p}%`;
  }

  function setError(message) {
    const el = $('advisorError');
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.hidden = false;
    el.textContent = message;
  }

  function setBusy(isBusy) {
    running = isBusy;
    document.querySelectorAll('.advisor-tool-card, .advisor-run-btn').forEach((btn) => {
      btn.disabled = isBusy;
    });
  }

  function selectTool(toolId, autoRun = false) {
    activeTool = toolId;
    document.querySelectorAll('.advisor-tool-card').forEach((btn) => {
      const isAct = btn.dataset.advisorTool === toolId;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-pressed', String(isAct));
    });
    document.querySelectorAll('.advisor-subpanel').forEach((panel) => {
      const isAct = panel.id === `advisor-panel-${toolId}`;
      panel.hidden = !isAct;
    });
    setError('');
    if (autoRun && activeBuildRef && !running) {
      const cache = getBuildCache(activeBuildRef);
      if (toolId === 'weights') {
        const wKey = pinnacleStatWeights ? 'weights_pinnacle' : 'weights_current';
        if (cache[wKey]) renderStatWeights(cache[wKey]);
        else runStatWeightsTool();
      } else if (toolId === 'passives') {
        if (cache.passives) renderPassiveNodes(cache.passives);
        else runPassiveNodesTool();
      } else if (toolId === 'supports') {
        const sgIdx = Number($('advisorSupportGroupSelect')?.value || 0);
        const sKey = `supports_${sgIdx}`;
        if (cache[sKey]) renderSupportRanker(cache[sKey]);
        else runSupportRankerTool();
      } else if (toolId === 'items') {
        if (cache.lastItemTest) renderItemTestResult(cache.lastItemTest);
      }
    }
  }

  function buildBottleneckDiagnosis(data) {
    const off = (data.probes || [])
      .filter((p) => p.category === 'offense')
      .sort((a, b) => b.dps_delta_pct - a.dps_delta_pct);
    const def = (data.probes || [])
      .filter((p) => p.category === 'defense')
      .sort((a, b) => b.ehp_delta_pct - a.ehp_delta_pct);

    const skill = data.skill || 'your main skill';
    if (!off.length || off[0].dps_delta_pct <= 0.05) {
      return `No significant offensive scaling detected on ${skill}. Make sure an active damage skill is selected as your main socket group.`;
    }
    const top1 = off[0];
    const top2 = off[1];
    const incProbe = off.find((p) => p.id === 'inc_dmg');
    let line1 = `${top1.short} (${fmtSignedPct(top1.dps_delta_pct)} DPS)`;
    if (top2 && top2.dps_delta_pct > 0.5) {
      line1 += ` and ${top2.short} (${fmtSignedPct(top2.dps_delta_pct)} DPS)`;
    }
    line1 += ` scale ${skill} hardest${data.pinnacle_boss ? ' against a Pinnacle Boss' : ' right now'}`;
    if (incProbe && top1.id !== 'inc_dmg' && incProbe.dps_delta_pct > 0.1) {
      const ratio = top1.dps_delta_pct / incProbe.dps_delta_pct;
      if (ratio >= 1.3) {
        line1 += ` — ${ratio.toFixed(1)}× stronger per unit than generic +50% increased damage.`;
      } else {
        line1 += '.';
      }
    } else if (top1.id === 'inc_dmg') {
      line1 += ' — your build is starved for % increased damage multipliers.';
    } else {
      line1 += '.';
    }

    let line2 = '';
    if (def.length && def[0].ehp_delta_pct > 0.1) {
      line2 = ` For survivability, ${def[0].short} delivers the largest EHP jump (${fmtSignedPct(def[0].ehp_delta_pct)} EHP).`;
    }
    return line1 + line2;
  }

  function renderStatWeights(data) {
    const out = $('advisorWeightsOutput');
    if (!out) return;
    const off = (data.probes || [])
      .filter((p) => p.category === 'offense')
      .sort((a, b) => b.dps_delta_pct - a.dps_delta_pct);
    const def = (data.probes || [])
      .filter((p) => p.category === 'defense')
      .sort((a, b) => b.ehp_delta_pct - a.ehp_delta_pct);

    const maxOff = Math.max(1, ...off.map((p) => Math.abs(p.dps_delta_pct)));
    const maxDef = Math.max(1, ...def.map((p) => Math.abs(p.ehp_delta_pct)));
    const diag = buildBottleneckDiagnosis(data);

    const renderBars = (list, key, maxVal, colorVar) =>
      list
        .map((p, idx) => {
          const val = Number(p[key]) || 0;
          const width = Math.max(2, Math.min(100, (Math.abs(val) / maxVal) * 100));
          const flat = key === 'dps_delta_pct' ? p.dps_delta_flat : p.ehp_delta_flat;
          return `
            <div class="sw-row${idx === 0 && val > 0 ? ' is-top' : ''}">
              <div class="sw-row-head">
                <span class="sw-label">${escapeHtml(p.short)}</span>
                <span class="sw-val ${deltaClass(val)}">${fmtSignedPct(val)} <small>(${fmtSignedNum(flat)})</small></span>
              </div>
              <div class="sw-bar-track">
                <div class="sw-bar-fill" style="width:${width.toFixed(1)}%;background:${val >= 0 ? colorVar : 'var(--signal-ember)'}"></div>
              </div>
            </div>`;
        })
        .join('');

    const modeTag = data.pinnacle_boss ? 'Pinnacle Boss Calibrated (on-kill stripped)' : 'Current Build Config';
    out.innerHTML = `
      <div class="advisor-diagnosis-box">
        <div class="advisor-diag-kicker">Bottleneck Diagnosis · ${escapeHtml(data.skill || 'Main Skill')} · ${modeTag} · Base ${fmtNum(data.base_dps)} DPS / ${fmtNum(data.base_ehp)} EHP</div>
        <p class="advisor-diag-text">${escapeHtml(diag)}</p>
      </div>
      <div class="two-col advisor-split">
        <div class="advisor-subcard">
          <h4>Offensive Stat Scalers <span class="panel-note">Ranked by % DPS gain</span></h4>
          <div class="sw-bars">${renderBars(off, 'dps_delta_pct', maxOff, 'var(--accent-gold)')}</div>
        </div>
        <div class="advisor-subcard">
          <h4>Defensive Stat Scalers <span class="panel-note">Ranked by % EHP gain</span></h4>
          <div class="sw-bars">${renderBars(def, 'ehp_delta_pct', maxDef, 'var(--signal-safe)')}</div>
        </div>
      </div>
      <div class="advisor-meta-foot">Calculated live in PoB2 WASM (${data.calc_ms || 0} ms) · ${(data.probes || []).length} standardized unit probes · Build config cleanly restored.</div>
    `;
  }

  function renderPassiveNodes(data) {
    const out = $('advisorPassivesOutput');
    if (!out) return;

    const renderNodeRows = (list, primaryKey) => {
      if (!list || !list.length) {
        return `<tr><td colspan="5" class="muted-cell">No positive ${primaryKey === 'dps_per_point' ? 'DPS' : 'EHP'} nodes found within range.</td></tr>`;
      }
      return list
        .map(
          (n, i) => `
          <tr>
            <td>
              <div class="node-name-cell">
                <strong>#${i + 1} ${escapeHtml(n.name)}</strong>
                <span class="tag-chip">${escapeHtml(n.node_type)}</span>
              </div>
              ${n.stats ? `<div class="node-stats-sub">${escapeHtml(n.stats)}</div>` : ''}
            </td>
            <td class="num">${n.cost} pt${n.cost === 1 ? '' : 's'}</td>
            <td class="num ${deltaClass(n.dps_delta_pct)}">${fmtSignedPct(n.dps_delta_pct)}</td>
            <td class="num ${deltaClass(primaryKey === 'dps_per_point' ? n.dps_per_point : n.ehp_per_point)}"><strong>${fmtSignedPct(primaryKey === 'dps_per_point' ? n.dps_per_point : n.ehp_per_point)}/pt</strong></td>
            <td class="num ${deltaClass(n.ehp_delta_pct)}">${fmtSignedPct(n.ehp_delta_pct)}</td>
          </tr>`
        )
        .join('');
    };

    const leavesHtml =
      data.weakest_leaves && data.weakest_leaves.length
        ? `<div class="table-scroll"><table class="data-table">
            <thead><tr><th>Allocated Leaf Node</th><th class="num">DPS if Refunded</th><th class="num">EHP if Refunded</th></tr></thead>
            <tbody>${data.weakest_leaves
              .map((l) => {
                const zeroImpact = Math.abs(l.dps_delta_pct) < 0.05 && Math.abs(l.ehp_delta_pct) < 0.05;
                return `<tr>
                  <td>
                    <strong>${escapeHtml(l.name)}</strong>
                    <span class="tag-chip">${escapeHtml(l.node_type)}</span>
                    ${zeroImpact ? '<span class="tag-chip tag-safe">0% Impact — Free Respec</span>' : ''}
                    ${l.stats ? `<div class="node-stats-sub">${escapeHtml(l.stats)}</div>` : ''}
                  </td>
                  <td class="num ${deltaClass(l.dps_delta_pct)}">${fmtSignedPct(l.dps_delta_pct)}</td>
                  <td class="num ${deltaClass(l.ehp_delta_pct)}">${fmtSignedPct(l.ehp_delta_pct)}</td>
                </tr>`;
              })
              .join('')}</tbody>
          </table></div>`
        : `<p class="panel-note">No safe single-point leaf nodes available to refund on this tree snapshot (${data.allocated_count || 0} allocated nodes).</p>`;

    out.innerHTML = `
      <div class="advisor-meta-bar">
        <span>Skill: <strong>${escapeHtml(data.skill || 'Main Skill')}</strong></span>
        <span>Evaluated <strong>${data.evaluated_candidates || 0}</strong> reachable nodes &amp; <strong>${data.evaluated_leaves || 0}</strong> leaf nodes</span>
        <span>${data.calc_ms || 0} ms in WASM</span>
      </div>
      <div class="two-col advisor-split">
        <div class="advisor-subcard">
          <h4>Top 5 DPS-per-Point Nodes</h4>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Node</th><th class="num">Cost</th><th class="num">Total DPS</th><th class="num">DPS / Pt</th><th class="num">EHP</th></tr></thead>
              <tbody>${renderNodeRows(data.top_dps, 'dps_per_point')}</tbody>
            </table>
          </div>
        </div>
        <div class="advisor-subcard">
          <h4>Top 5 EHP-per-Point Nodes</h4>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Node</th><th class="num">Cost</th><th class="num">DPS</th><th class="num">EHP / Pt</th><th class="num">Total EHP</th></tr></thead>
              <tbody>${renderNodeRows(data.top_ehp, 'ehp_per_point')}</tbody>
            </table>
          </div>
        </div>
      </div>
      <div class="advisor-subcard" style="margin-top:0.9rem;">
        <h4>Top 3 Weakest Allocated Leaf Nodes <span class="panel-note">Safe 1-point refund candidates</span></h4>
        ${leavesHtml}
      </div>
    `;
  }

  function renderSupportRanker(data) {
    const out = $('advisorSupportsOutput');
    if (!out) return;

    const rawList = (showLineageInRanker ? data.top_supports : data.standard_supports) || [];
    const finisherSkill = isFinisherSkill(data.skill, data.show_average);

    // Enforce PoB2 Workbench Sustained vs. Finisher Rule:
    // Never recommend Culmination / Rageforged inside the main table for spammed multi-use skills.
    const excludedFinisherSups = [];
    const eligible = [];
    for (const s of rawList) {
      if (!finisherSkill && isFinisherOnlySupport(s.name)) {
        excludedFinisherSups.push(s);
      } else {
        eligible.push(s);
      }
    }
    const top8 = eligible.slice(0, 8);

    // Flag any currently socketed finisher-only gem on a spammed skill
    const badSocketed = !finisherSkill
      ? (data.current_supports || []).filter((nm) => isFinisherOnlySupport(nm))
      : [];

    const curSups = (data.current_supports || []).length
      ? data.current_supports
          .map((s) => {
            const cls = !finisherSkill && isFinisherOnlySupport(s) ? 'tag-chip tag-danger' : 'tag-chip';
            return `<span class="${cls}">${escapeHtml(s)}</span>`;
          })
          .join(' ')
      : '<span class="panel-note">None socketed</span>';

    const dpsLabel = data.show_average ? 'Combined DPS (per use)' : 'Combined DPS';

    const rows = top8.length
      ? top8
          .map((s, idx) => {
            const badges = [];
            if (s.is_lineage) badges.push('<span class="tag-chip tag-mode">Lineage</span>');
            if (finisherSkill && isFinisherOnlySupport(s.name)) {
              badges.push('<span class="tag-chip tag-safe">Valid Payoff Support</span>');
            } else if (s.is_burst) {
              badges.push('<span class="tag-chip tag-warn">Conditional / Bossing</span>');
            } else if (!s.is_lineage) {
              badges.push('<span class="tag-chip tag-safe">Sustained (Map &amp; Boss)</span>');
            }
            const manaBadge = s.mana_warning
              ? `<span class="tag-chip tag-danger" title="Significant mana cost increase">Mana ${fmtSignedNum(s.mana_delta, 1)}</span>`
              : `<span class="${s.mana_delta > 0 ? 'delta-neg' : 'delta-pos'}">${fmtSignedNum(s.mana_delta, 1)}</span>`;
            return `
              <tr>
                <td class="num"><strong>#${idx + 1}</strong></td>
                <td>
                  <strong>${escapeHtml(s.name)}</strong>
                  <div class="sup-badges">${badges.join(' ')}</div>
                </td>
                <td class="num ${deltaClass(s.dps_delta_pct)}"><strong>${fmtSignedPct(s.dps_delta_pct)}</strong></td>
                <td class="num">${fmtSignedNum(s.combined_delta_flat)} <small class="muted-sub">(${fmtSignedNum(s.total_delta_flat)} Total)</small></td>
                <td class="num">${manaBadge} <small class="muted-sub">→ ${fmtNum(s.mana_cost_new, 1)}</small></td>
              </tr>`;
          })
          .join('')
      : `<tr><td colspan="5" class="muted-cell">No positive sustained DPS support upgrades found for this skill.</td></tr>`;

    const socketedWarnHtml = badSocketed.length
      ? `<div class="advisor-alert-box"><strong>Sustained-Skill Warning:</strong> <code>${escapeHtml(badSocketed.join(', '))}</code> is currently socketed on a spammed skill (<strong>${escapeHtml(data.skill)}</strong>). Combo/Rage-consuming supports reset on every cast — move them to a one-use payoff skill like Falling Thunder.</div>`
      : '';

    const excludedHtml = excludedFinisherSups.length
      ? `<div class="advisor-meta-foot" style="margin-top:0.65rem;">
          <strong>Filtered out (Payoff-Only — do not use on spammed ${escapeHtml(data.skill)}):</strong>
          ${excludedFinisherSups.map((s) => `${escapeHtml(s.name)} (${fmtSignedPct(s.dps_delta_pct)} burst)`).join(' · ')}
        </div>`
      : '';

    out.innerHTML = `
      <div class="advisor-meta-bar">
        <span>Skill: <strong>${escapeHtml(data.skill || 'Main Skill')}</strong> <span class="tag-chip">${finisherSkill ? 'One-Use Payoff / Finisher' : 'Spammed Multi-Use'}</span></span>
        <span>Base: <strong>${fmtNum(data.base_combined_dps)}</strong> ${dpsLabel} · <strong>${fmtNum(data.base_total_dps)}</strong> TotalDPS · Mana <strong>${fmtNum(data.base_mana_cost, 1)}</strong></span>
        <span>Tested <strong>${data.compatible_count || 0}</strong> compatible supports (${data.calc_ms || 0} ms)</span>
      </div>
      ${socketedWarnHtml}
      <div class="advisor-current-sups">
        <span class="panel-note">Currently socketed:</span> ${curSups}
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th class="num">#</th>
              <th>Support Gem &amp; Role</th>
              <th class="num">% DPS Gain</th>
              <th class="num">Flat DPS (${data.show_average ? 'Per Use / Total' : 'Combined / Total'})</th>
              <th class="num">Mana Cost Delta</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${excludedHtml}
    `;
    // Batch 6 (D13): offer the Lua ranking check on the picks shown above.
    if (global.PoB2GoDeeper && global.PoB2GoDeeper.offerRankCheck) global.PoB2GoDeeper.offerRankCheck(data, top8);
  }

  function renderItemTestResult(data, suggestionMeta = null) {
    const out = $('advisorItemOutput');
    if (!out) return;

    if (Array.isArray(data.equipped_slots) && data.equipped_slots.length) {
      populateSlotSelects(data.equipped_slots);
    }

    const res = data.resists || {};
    const sp = data.spirit || {};
    const attr = data.attributes || {};
    const warnings = data.warnings || [];

    const warnHtml = warnings.length
      ? `<div class="advisor-alert-box">
          <strong>Equipment, OverCap &amp; Requirement Warnings:</strong>
          <ul>${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>
        </div>`
      : `<div class="advisor-safe-box">No attribute, Spirit, resistance-cap, or tight OverCap (&lt;15%) regressions detected.</div>`;

    // Cross-reference repo PoB2Optimizer.auditGearAffixes for the targeted slot
    let slotAuditHtml = '';
    if (suggestionMeta && activeBuildRef && global.PoB2Optimizer && typeof global.PoB2Optimizer.auditGearAffixes === 'function') {
      const audits = global.PoB2Optimizer.auditGearAffixes(activeBuildRef) || [];
      const match = audits.find((a) => (a.slot || '').toLowerCase() === (suggestionMeta.target_slot || '').toLowerCase());
      if (match && match.issues && match.issues.length) {
        slotAuditHtml = `<div class="node-stats-sub" style="margin-top:0.35rem;"><strong>Current slot audit:</strong> ${escapeHtml(match.issues.join(' · '))}</div>`;
      }
    }

    const suggestHeader = suggestionMeta
      ? `<div class="advisor-suggest-banner">
          <div>
            <strong>Suggested Rare Upgrade for ${escapeHtml(suggestionMeta.target_slot)}</strong>
            <p class="panel-note" style="margin:0.2rem 0 0;">${escapeHtml(suggestionMeta.reason || '')}</p>
            ${slotAuditHtml}
          </div>
          <div class="advisor-suggest-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="btnLoadSuggestedIntoTester">Load into Tester</button>
            <button type="button" class="btn btn-primary btn-sm" id="btnCopySuggestedItem">Copy PoB2 Item Text</button>
          </div>
          <pre class="advisor-item-code">${escapeHtml(suggestionMeta.suggested_item_text || '')}</pre>
        </div>`
      : '';

    const attrChip = (label, a) => {
      if (!a) return '';
      const short = a.new < a.req;
      return `<span class="tag-chip ${short ? 'tag-danger' : 'tag-safe'}">${label}: ${a.new} / ${a.req} req</span>`;
    };

    out.innerHTML = `
      ${suggestHeader}
      <div class="advisor-item-header">
        <div>
          <strong>${escapeHtml(data.item_name)}</strong>
          <span class="panel-note">(${escapeHtml(data.item_base)})</span>
        </div>
        <div class="panel-note">
          Slot: <strong>${escapeHtml(data.target_slot)}</strong> · Replacing: <strong>${escapeHtml(data.replaced_item)}</strong>
        </div>
      </div>
      ${warnHtml}
      <div class="advisor-delta-grid">
        <div class="advisor-delta-card">
          <span class="delta-kicker">Combined DPS</span>
          <strong class="${deltaClass(data.dps_delta_pct)}">${fmtSignedPct(data.dps_delta_pct)}</strong>
          <small>${fmtSignedNum(data.dps_delta_flat)} (${fmtNum(data.base_dps)} → ${fmtNum(data.new_dps)})</small>
        </div>
        <div class="advisor-delta-card">
          <span class="delta-kicker">Total EHP</span>
          <strong class="${deltaClass(data.ehp_delta_pct)}">${fmtSignedPct(data.ehp_delta_pct)}</strong>
          <small>${fmtSignedNum(data.ehp_delta_flat)} (${fmtNum(data.base_ehp)} → ${fmtNum(data.new_ehp)})</small>
        </div>
        <div class="advisor-delta-card">
          <span class="delta-kicker">Life / ES Pool</span>
          <strong class="${deltaClass((data.life_delta || 0) + (data.es_delta || 0))}">${fmtSignedNum(data.life_delta)} Life</strong>
          <small>${fmtSignedNum(data.es_delta)} Energy Shield</small>
        </div>
        <div class="advisor-delta-card">
          <span class="delta-kicker">Spirit (Unreserved)</span>
          <strong class="${deltaClass(sp.unreserved_delta)}">${fmtSignedNum(sp.unreserved_delta)}</strong>
          <small>${sp.unreserved_base ?? 0} → ${sp.unreserved_new ?? 0} (Total ${sp.new ?? 0})</small>
        </div>
      </div>
      <div class="two-col advisor-split" style="margin-top:0.85rem;">
        <div class="advisor-subcard">
          <h4>Resistance Deltas</h4>
          <div class="res-delta-list">
            <div>Fire: <strong>${res.fire?.base ?? 0}% → ${res.fire?.new ?? 0}%</strong> <span class="${deltaClass(res.fire?.delta)}">(${fmtSignedNum(res.fire?.delta)}%)</span></div>
            <div>Cold: <strong>${res.cold?.base ?? 0}% → ${res.cold?.new ?? 0}%</strong> <span class="${deltaClass(res.cold?.delta)}">(${fmtSignedNum(res.cold?.delta)}%)</span></div>
            <div>Lightning: <strong>${res.lightning?.base ?? 0}% → ${res.lightning?.new ?? 0}%</strong> <span class="${deltaClass(res.lightning?.delta)}">(${fmtSignedNum(res.lightning?.delta)}%)</span></div>
            <div>Chaos: <strong>${res.chaos?.base ?? 0}% → ${res.chaos?.new ?? 0}%</strong> <span class="${deltaClass(res.chaos?.delta)}">(${fmtSignedNum(res.chaos?.delta)}%)</span></div>
          </div>
        </div>
        <div class="advisor-subcard">
          <h4>Max Hit &amp; Attributes</h4>
          <div class="res-delta-list">
            <div>Phys Max Hit: <span class="${deltaClass(data.phys_max_hit_delta)}"><strong>${fmtSignedNum(data.phys_max_hit_delta)}</strong></span> · Chaos: <span class="${deltaClass(data.chaos_max_hit_delta)}"><strong>${fmtSignedNum(data.chaos_max_hit_delta)}</strong></span></div>
            <div>Ele Max Hit: Fire <span class="${deltaClass(data.fire_max_hit_delta)}">${fmtSignedNum(data.fire_max_hit_delta)}</span> · Cold <span class="${deltaClass(data.cold_max_hit_delta)}">${fmtSignedNum(data.cold_max_hit_delta)}</span> · Light <span class="${deltaClass(data.lightning_max_hit_delta)}">${fmtSignedNum(data.lightning_max_hit_delta)}</span></div>
            <div style="margin-top:0.4rem;display:flex;flex-wrap:wrap;gap:0.35rem;">
              ${attrChip('Str', attr.str)}
              ${attrChip('Dex', attr.dex)}
              ${attrChip('Int', attr.int)}
            </div>
          </div>
        </div>
      </div>
    `;

    const btnLoad = $('btnLoadSuggestedIntoTester');
    if (btnLoad) {
      btnLoad.addEventListener('click', () => {
        if ($('advisorItemInput')) $('advisorItemInput').value = lastSuggestedText;
        if ($('advisorItemSlotSelect') && lastSuggestedSlot) {
          $('advisorItemSlotSelect').value = lastSuggestedSlot;
        }
        $('advisorItemInput')?.focus();
      });
    }
    const btnCopy = $('btnCopySuggestedItem');
    if (btnCopy) {
      btnCopy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(lastSuggestedText);
          btnCopy.textContent = 'Copied!';
          setTimeout(() => {
            btnCopy.textContent = 'Copy PoB2 Item Text';
          }, 1600);
        } catch (_) {
          btnCopy.textContent = 'Select & Copy Above';
        }
      });
    }
  }

  function populateSlotSelects(equippedSlots) {
    const testSel = $('advisorItemSlotSelect');
    const sugSel = $('advisorSuggestSlotSelect');
    if (testSel && testSel.options.length <= 1) {
      for (const s of equippedSlots) {
        const opt = document.createElement('option');
        opt.value = s.slot;
        opt.textContent = `${s.slot} (${s.name})`;
        testSel.appendChild(opt);
      }
    }
    if (sugSel && sugSel.options.length <= 1) {
      for (const s of equippedSlots) {
        const opt = document.createElement('option');
        opt.value = s.slot;
        opt.textContent = `${s.slot} (${s.name})`;
        sugSel.appendChild(opt);
      }
    }
  }

  function populateSkillGroupSelect(build) {
    const sel = $('advisorSupportGroupSelect');
    if (!sel) return;
    sel.innerHTML = '<option value="0">Main Active Skill</option>';
    const skills = (build && Array.isArray(build.skills)) ? build.skills : [];
    skills.forEach((sg, idx) => {
      if (sg.enabled === false) return;
      const groupNum = sg.group_index || sg.index || (idx + 1);
      const label = sg.active_skill || sg.label || `Group ${groupNum}`;
      const opt = document.createElement('option');
      opt.value = String(groupNum);
      opt.textContent = `${sg.is_main ? '★ ' : ''}#${groupNum} ${label}`;
      sel.appendChild(opt);
    });
  }

  async function runStatWeightsTool() {
    if (!activeBuildRef?.raw_xml || !global.PoB2LiveEngine || running) return;
    setError('');
    setBusy(true);
    const build = activeBuildRef;
    const generation = buildGeneration;
    try {
      const data = await PoB2LiveEngine.runStatWeights(build.raw_xml, {
        pinnacleBoss: pinnacleStatWeights,
        onProgress: setProgress,
      });
      const wKey = pinnacleStatWeights ? 'weights_pinnacle' : 'weights_current';
      getBuildCache(build)[wKey] = data;
      if (generation === buildGeneration) renderStatWeights(data);
    } catch (err) {
      if (generation === buildGeneration) setError(err.message || String(err));
    } finally {
      setBusy(false);
      setTimeout(() => setProgress(null), 900);
    }
  }

  async function runPassiveNodesTool() {
    if (!activeBuildRef?.raw_xml || !global.PoB2LiveEngine || running) return;
    setError('');
    setBusy(true);
    const build = activeBuildRef;
    const generation = buildGeneration;
    try {
      const maxDist = Number($('advisorPassiveDistSelect')?.value || 5);
      const data = await PoB2LiveEngine.runPassiveTopNodes(build.raw_xml, {
        maxDist,
        onProgress: setProgress,
      });
      getBuildCache(build).passives = data;
      if (generation === buildGeneration) renderPassiveNodes(data);
    } catch (err) {
      if (generation === buildGeneration) setError(err.message || String(err));
    } finally {
      setBusy(false);
      setTimeout(() => setProgress(null), 900);
    }
  }

  async function runSupportRankerTool() {
    if (!activeBuildRef?.raw_xml || !global.PoB2LiveEngine || running) return;
    setError('');
    setBusy(true);
    const build = activeBuildRef;
    const generation = buildGeneration;
    try {
      const sgIdx = Number($('advisorSupportGroupSelect')?.value || 0);
      const data = await PoB2LiveEngine.runSupportRanker(build.raw_xml, {
        socketGroup: sgIdx,
        onProgress: setProgress,
      });
      getBuildCache(build)[`supports_${sgIdx}`] = data;
      if (generation === buildGeneration) renderSupportRanker(data);
    } catch (err) {
      if (generation === buildGeneration) setError(err.message || String(err));
    } finally {
      setBusy(false);
      setTimeout(() => setProgress(null), 900);
    }
  }

  async function runItemTestTool() {
    if (!activeBuildRef?.raw_xml || !global.PoB2LiveEngine || running) return;
    const raw = ($('advisorItemInput')?.value || '').trim();
    if (!raw) {
      setError('Paste a PoE2 item tooltip (Ctrl+C from game or Trade) first, or click "Load Sample Ring".');
      return;
    }
    setError('');
    setBusy(true);
    const build = activeBuildRef;
    const generation = buildGeneration;
    try {
      const slot = $('advisorItemSlotSelect')?.value || '';
      const data = await PoB2LiveEngine.runItemTest(build.raw_xml, raw, {
        slot,
        onProgress: setProgress,
      });
      getBuildCache(build).lastItemTest = data;
      if (generation === buildGeneration) renderItemTestResult(data);
    } catch (err) {
      if (generation === buildGeneration) setError(err.message || String(err));
    } finally {
      setBusy(false);
      setTimeout(() => setProgress(null), 900);
    }
  }

  async function runSuggestUpgradeTool() {
    if (!activeBuildRef?.raw_xml || !global.PoB2LiveEngine || running) return;
    setError('');
    setBusy(true);
    const build = activeBuildRef;
    const generation = buildGeneration;
    try {
      const slot = $('advisorSuggestSlotSelect')?.value || 'auto';
      const data = await PoB2LiveEngine.runSuggestUpgrade(build.raw_xml, {
        slot,
        onProgress: setProgress,
      });
      getBuildCache(build).lastItemTest = data.evaluation;
      if (generation !== buildGeneration) return;
      lastSuggestedText = data.suggested_item_text || '';
      lastSuggestedSlot = data.target_slot || '';
      renderItemTestResult(data.evaluation, data);
    } catch (err) {
      if (generation === buildGeneration) setError(err.message || String(err));
    } finally {
      setBusy(false);
      setTimeout(() => setProgress(null), 900);
    }
  }

  function openAdvisorTabAndRun(toolId) {
    const tabBtn = document.querySelector('.tab-btn[data-tab="advisor"]');
    if (tabBtn) tabBtn.click();
    selectTool(toolId, true);
  }

  function onBuildLoaded(build) {
    if (build !== activeBuildRef) buildGeneration++;
    activeBuildRef = build;
    setError('');
    setProgress(null);

    const testSel = $('advisorItemSlotSelect');
    const sugSel = $('advisorSuggestSlotSelect');
    if (testSel) testSel.innerHTML = '<option value="">Auto-Detect from Base Type</option>';
    if (sugSel) sugSel.innerHTML = '<option value="auto">Auto-Pick Weakest Rare Slot</option>';

    if (build && Array.isArray(build.items)) {
      const seen = new Set();
      const slots = [];
      for (const it of build.items) {
        if (it.slot && !seen.has(it.slot) && !/^Flask|^Charm|Swap/i.test(it.slot)) {
          seen.add(it.slot);
          slots.push({ slot: it.slot, name: it.name || it.base || 'Equipped' });
        }
      }
      populateSlotSelects(slots);
    }
    populateSkillGroupSelect(build);

    const cache = getBuildCache(build);
    const wKey = pinnacleStatWeights ? 'weights_pinnacle' : 'weights_current';
    if ($('advisorWeightsOutput')) {
      if (cache[wKey]) renderStatWeights(cache[wKey]);
      else $('advisorWeightsOutput').innerHTML = '<p class="panel-note">Click <strong>Run Stat Weights</strong> to probe 12 offensive &amp; defensive scalers live in PoB2 WASM.</p>';
    }
    if ($('advisorPassivesOutput')) {
      if (cache.passives) renderPassiveNodes(cache.passives);
      else $('advisorPassivesOutput').innerHTML = '<p class="panel-note">Click <strong>Find Top 5 Nodes</strong> to scan reachable passives (1–5 pts) and safe leaf refunds.</p>';
    }
    if ($('advisorSupportsOutput')) {
      if (cache.supports_0) renderSupportRanker(cache.supports_0);
      else $('advisorSupportsOutput').innerHTML = '<p class="panel-note">Click <strong>Rank Support Gems</strong> to simulate every compatible PoB2 support gem (sustained-safe by default; Lineage excluded unless toggled).</p>';
    }
    if ($('advisorItemOutput')) {
      if (cache.lastItemTest) renderItemTestResult(cache.lastItemTest);
      else $('advisorItemOutput').innerHTML = '<p class="panel-note">Paste any PoE2 item above and click <strong>Test Item</strong>, or click <strong>Auto-Suggest &amp; Prove Upgrade</strong>.</p>';
    }
  }

  function bindEvents() {
    document.querySelectorAll('.advisor-tool-card').forEach((btn) => {
      btn.addEventListener('click', () => selectTool(btn.dataset.advisorTool, true));
    });
    document.querySelectorAll('.advisor-quick-btn').forEach((btn) => {
      btn.addEventListener('click', () => openAdvisorTabAndRun(btn.dataset.advisorTool));
    });

    $('btnRunStatWeights')?.addEventListener('click', runStatWeightsTool);
    $('btnRunPassiveNodes')?.addEventListener('click', runPassiveNodesTool);
    $('btnRunSupportRanker')?.addEventListener('click', runSupportRankerTool);
    $('btnRunItemTest')?.addEventListener('click', runItemTestTool);
    $('btnRunSuggestUpgrade')?.addEventListener('click', runSuggestUpgradeTool);
    $('btnLoadSampleItem')?.addEventListener('click', () => {
      if ($('advisorItemInput')) $('advisorItemInput').value = SAMPLE_TEST_RING;
      if ($('advisorItemSlotSelect')) $('advisorItemSlotSelect').value = '';
    });
    $('toggleAdvisorPinnacle')?.addEventListener('change', (e) => {
      pinnacleStatWeights = Boolean(e.target.checked);
      if (activeBuildRef && !running) {
        const wKey = pinnacleStatWeights ? 'weights_pinnacle' : 'weights_current';
        const cached = getBuildCache(activeBuildRef)[wKey];
        if (cached) renderStatWeights(cached);
        else runStatWeightsTool();
      }
    });
    $('toggleAdvisorLineage')?.addEventListener('change', (e) => {
      showLineageInRanker = Boolean(e.target.checked);
      const sgIdx = Number($('advisorSupportGroupSelect')?.value || 0);
      const cached = activeBuildRef && getBuildCache(activeBuildRef)[`supports_${sgIdx}`];
      if (cached) renderSupportRanker(cached);
    });
    $('advisorSupportGroupSelect')?.addEventListener('change', () => {
      const sgIdx = Number($('advisorSupportGroupSelect')?.value || 0);
      const cached = activeBuildRef && getBuildCache(activeBuildRef)[`supports_${sgIdx}`];
      if (cached) renderSupportRanker(cached);
    });
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', bindEvents);
  }

  global.PoB2ProgressionAdvisor = {
    onBuildLoaded,
    openAdvisorTabAndRun,
    selectTool,
  };
})(typeof window !== 'undefined' ? window : globalThis);
