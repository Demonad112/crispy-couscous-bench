/**
 * PoB2 Build Studio Application Controller
 * Handles Single Build Codex, Side-by-Side Build Diff (Compare VS), URL Hash Sharing (#build= / #compare=),
 * pobb.in link resolution, drag-and-drop / file upload, Mapping vs. Bossing optimizer, and exports.
 */

(function () {
  'use strict';

  const RECENT_KEY = 'pob2_workbench_recent_v1';
  let currentBuild = null;
  // Bumped whenever currentBuild is replaced; async results captured under an older value are dropped.
  let buildGeneration = 0;
  let compareBuildA = null;
  let compareBuildB = null;
  let currentMode = 'mapping';
  let currentStudioView = 'single'; // 'single' | 'compare'
  let includeLineage = false;
  let activeGearFilter = 'All';
  let maxHitChart = null;
  let compareRadarChart = null;
  let currentBossPreset = 'pinnacle';
  let customBossThresholds = null;
  let bossStressUnbuffed = false;
  let timelineSnapshots = [];
  let timelineDpsEhpChart = null;
  let timelinePoolChaosChart = null;

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showError(msg) {
    const el = $('uploadError');
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.hidden = false;
      el.textContent = msg;
    }
  }

  function showCompareError(msg) {
    const el = $('compareError');
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.hidden = false;
      el.textContent = msg;
    }
  }

  function getRecentBuilds() {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    } catch (_) {
      return [];
    }
  }

  function saveRecentBuild(data, rawInput) {
    try {
      const ch = data.character || {};
      const label = `Lv ${ch.level || '?'} ${ch.ascendancy || ch.class || 'Build'}`;
      const existing = getRecentBuilds();
      const code = data.normalized_code || rawInput;
      if (!code || code.length > 90000) return;
      const filtered = existing.filter((x) => x.code !== code);
      filtered.unshift({
        label,
        dps: PoB2Optimizer.fmtCompact(data.stats?.CombinedDPS || data.stats?.FullDPS),
        ehp: PoB2Optimizer.fmtCompact(data.stats?.TotalEHP),
        savedAt: new Date().toLocaleDateString(),
        code,
      });
      localStorage.setItem(RECENT_KEY, JSON.stringify(filtered.slice(0, 6)));
      renderRecentBuilds();
      populateCompareRecentSelects();
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function renderRecentBuilds() {
    const box = $('recentBuildsBox');
    const list = $('recentBuildsList');
    const items = getRecentBuilds();
    if (!items.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    list.innerHTML = items
      .map(
        (it, idx) => `
      <button type="button" class="recent-item" data-recent-idx="${idx}">
        <span>${escapeHtml(it.label)}</span>
        <span class="recent-meta">${escapeHtml(it.dps)} DPS / ${escapeHtml(it.ehp)} EHP</span>
      </button>`
      )
      .join('');

    list.querySelectorAll('.recent-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.recentIdx, 10);
        if (items[idx]) loadBuildFromText(items[idx].code);
      });
    });
  }

  function populateCompareRecentSelects() {
    const items = getRecentBuilds();
    ['recentSelectA', 'recentSelectB'].forEach((selId) => {
      const sel = $(selId);
      if (!sel) return;
      sel.innerHTML =
        '<option value="">Recent builds...</option>' +
        items
          .map(
            (it, idx) =>
              `<option value="${idx}">${escapeHtml(it.label)} (${escapeHtml(it.dps)} DPS)</option>`
          )
          .join('');
    });
    if ($('btnUseCurrentA')) $('btnUseCurrentA').hidden = !currentBuild;
    if ($('btnUseCurrentB')) $('btnUseCurrentB').hidden = !currentBuild;
  }

  async function loadBuildFromText(rawText) {
    showError('');
    try {
      const resolved = await PoB2Decoder.resolvePobInput(rawText);
      const data = PoB2Decoder.decodeAndParse(resolved);
      currentBuild = data;
      buildGeneration++;
      PoB2Workbench.load(data, (workingBuild) => {
        currentBuild = workingBuild;
        buildGeneration++;
        renderAll();
      });
      activeGearFilter = 'All';
      saveRecentBuild(data, resolved);
      switchStudioView('single');
      showCodexView();
      renderAll();
    } catch (err) {
      showError(err.message || String(err));
    }
  }

  function switchStudioView(view) {
    currentStudioView = view;
    const isCompare = view === 'compare';
    $('navModeSingle').classList.toggle('is-active', !isCompare);
    $('navModeCompare').classList.toggle('is-active', isCompare);

    $('compareView').hidden = !isCompare;
    if (isCompare) {
      $('uploadView').hidden = true;
      $('codexView').hidden = true;
      $('codexHeaderControls').hidden = true;
      $('landingHeaderControls').hidden = true;
      populateCompareRecentSelects();
    } else if (currentBuild) {
      showCodexView();
    } else {
      showUploadView();
    }
  }

  function showUploadView() {
    $('uploadView').hidden = false;
    $('codexView').hidden = true;
    $('compareView').hidden = true;
    $('codexHeaderControls').hidden = true;
    $('landingHeaderControls').hidden = false;
  }

  function showCodexView() {
    $('uploadView').hidden = true;
    $('codexView').hidden = false;
    $('compareView').hidden = true;
    $('codexHeaderControls').hidden = false;
    $('landingHeaderControls').hidden = true;
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderSegmentedBarHtml(ratio, color, segments = 15) {
    const filled = Math.max(0, Math.min(segments, Math.round(ratio * segments)));
    let html = '<div class="seg-track">';
    for (let i = 0; i < segments; i++) {
      const style = i < filled ? ` style="background:${color}"` : '';
      html += `<span class="seg-cell${i < filled ? ' is-filled' : ''}"${style}></span>`;
    }
    html += '</div>';
    return html;
  }

  function renderAll() {
    if (!currentBuild) return;
    renderWarnings();
    renderHeaderAndKpis();
    renderDiagnostics();
    renderResistancesAndChart();
    renderBossReadiness();
    renderDamagePipeline();
    renderDefencesAndAttrs();
    renderSkillsAndOptimizer();
    renderGearWorkbench();
    renderTreeConfigNotes();
    renderExportPanel();
    renderTimeline();
    if (globalThis.PoB2ProgressionAdvisor) PoB2ProgressionAdvisor.onBuildLoaded(currentBuild);
    if (globalThis.PoB2AutoConfigUI) PoB2AutoConfigUI.onBuildLoaded(currentBuild);
    if (globalThis.PoB2Levels) PoB2Levels.renderInsights(currentBuild);
    if (globalThis.PoB2GoDeeper) PoB2GoDeeper.onBuildLoaded(currentBuild);
    if (globalThis.PoB2HybridAdvisor) PoB2HybridAdvisor.load(currentBuild.raw_xml, PoB2Workbench.advisorConfig());
  }

  function renderWarnings() {
    const wrap = $('warningContainer');
    const warns = currentBuild.warnings || [];
    if (!warns.length) {
      wrap.hidden = true;
      wrap.innerHTML = '';
      return;
    }
    wrap.hidden = false;
    wrap.innerHTML = warns.map((w) => `<div class="warning-banner"><strong>Notice:</strong> ${escapeHtml(w)}</div>`).join('');
  }

  function renderHeaderAndKpis() {
    const ch = currentBuild.character || {};
    const st = currentBuild.stats || {};
    const { fmtNum, fmtCompact, fmtPctMult, toNum } = PoB2Optimizer;

    if ($('charCrest') && globalThis.PoB2Diff) {
      $('charCrest').innerHTML = PoB2Diff.getClassCrestSvg(ch.class, ch.ascendancy);
    }

    let title = `Level ${ch.level || '?'} ${ch.ascendancy || ch.class || 'Unknown Character'}`;
    if (ch.ascendancy && ch.class) title += ` (${ch.class})`;
    $('charTitle').textContent = title;

    const verEl = $('charVersionBadge');
    if (ch.target_version) {
      verEl.textContent = `PoE2 ${ch.target_version.replace(/_/g, '.')}`;
      verEl.hidden = false;
    } else {
      verEl.hidden = true;
    }

    $('modeBadge').textContent = currentMode === 'bossing' ? 'Bossing Mode' : 'Mapping Mode';

    const mainSkill = (currentBuild.skills || []).find((s) => s.is_main);
    const metaParts = [];
    if (mainSkill) metaParts.push(`Main Skill: ${mainSkill.active_skill}`);
    if (currentBuild.tree?.allocated_node_count) metaParts.push(`${currentBuild.tree.allocated_node_count} Passives`);
    metaParts.push(`${(currentBuild.skills || []).length} Skill Groups`);
    metaParts.push(`${(currentBuild.items || []).length} Items`);
    $('charMetaRow').innerHTML = metaParts.map((m) => `<span>${escapeHtml(m)}</span>`).join('');

    const life = toNum(st.Life, 0);
    const es = toNum(st.EnergyShield, 0);
    const kpis = [
      {
        label: 'Main Skill Combined DPS',
        val: fmtCompact(st.CombinedDPS || st.TotalDPS),
        sub: `Hit DPS: ${fmtCompact(st.TotalDPS)}`,
      },
      {
        label: 'Full DPS',
        val: fmtCompact(st.FullDPS || st.CombinedDPS),
        sub: toNum(st.FullDotDPS) > 0 ? `DoT: ${fmtCompact(st.FullDotDPS)}` : 'Sustained total',
      },
      {
        label: 'Total EHP',
        val: fmtCompact(st.TotalEHP),
        sub: `Phys Max: ${fmtCompact(st.PhysicalMaximumHitTaken)}`,
      },
      {
        label: 'Life + Energy Shield',
        val: fmtNum(life + es, 0),
        sub: `${fmtNum(life, 0)} Life / ${fmtNum(es, 0)} ES`,
      },
      {
        label: 'Spirit',
        val: fmtNum(st.Spirit, 0),
        sub: `${fmtNum(st.SpiritUnreserved, 0)} unreserved`,
      },
      {
        label: 'Movement Speed',
        val: fmtPctMult(st.EffectiveMovementSpeedMod, 0),
        sub: `Hit Chance: ${fmtNum(st.HitChance, 0)}%`,
      },
    ];

    $('kpiStrip').innerHTML = kpis
      .map(
        (k) => `
      <div class="kpi-cell">
        <div class="kpi-label">${escapeHtml(k.label)}</div>
        <div class="kpi-val">${escapeHtml(k.val)}</div>
        <div class="kpi-sub">${escapeHtml(k.sub)}</div>
      </div>`
      )
      .join('');
  }

  function renderDiagnostics() {
    const alerts = PoB2Optimizer.runDiagnostics(currentBuild);
    const badge = $('alertCountBadge');
    const critCount = alerts.filter((a) => a.severity === 'critical').length;
    const warnCount = alerts.filter((a) => a.severity === 'warning').length;

    if (!alerts.length) {
      badge.className = 'tag-chip tag-safe';
      badge.textContent = 'All checks clear';
      $('diagnosticsList').innerHTML = `
        <div class="diag-item sev-ok">
          <div class="diag-title">No major bottlenecks detected</div>
          <div class="diag-detail">Elemental &amp; Chaos resistances, OverCap buffer, attributes, hit chance, and support link rules look clean.</div>
        </div>`;
      return;
    }

    badge.className = critCount ? 'tag-chip tag-crit' : 'tag-chip tag-warn';
    badge.textContent = `${critCount} critical, ${warnCount} warnings`;

    $('diagnosticsList').innerHTML = alerts
      .map(
        (a) => `
      <div class="diag-item sev-${escapeHtml(a.severity)}">
        <div class="diag-title">${escapeHtml(a.title)}</div>
        <div class="diag-detail">${escapeHtml(a.detail)}</div>
      </div>`
      )
      .join('');
  }

  function renderResistancesAndChart() {
    const st = currentBuild.stats || {};
    const { toNum, fmtNum } = PoB2Optimizer;

    const resData = [
      { name: 'Fire', val: toNum(st.FireResist, 0), over: toNum(st.FireResistOverCap, 0), color: '#DF7438' },
      { name: 'Cold', val: toNum(st.ColdResist, 0), over: toNum(st.ColdResistOverCap, 0), color: '#5AA3CF' },
      { name: 'Lightning', val: toNum(st.LightningResist, 0), over: toNum(st.LightningResistOverCap, 0), color: '#E0BE42' },
      { name: 'Chaos', val: toNum(st.ChaosResist, 0), over: null, color: '#B46AB8' },
    ];

    $('resGauges').innerHTML = resData
      .map((r) => {
        const ratio = Math.max(0, Math.min(1, r.val / 75));
        const overText =
          r.over !== null
            ? `OverCap: +${fmtNum(r.over, 0)}%${r.over < 15 ? ' (tight)' : ''}`
            : r.val >= 75
              ? 'Capped at 75%'
              : `${fmtNum(75 - r.val, 0)}% below cap`;
        return `
        <div class="res-card">
          <div class="res-row">
            <span>${r.name}</span>
            <span class="res-val" style="color:${r.color}">${fmtNum(r.val, 0)}%</span>
          </div>
          ${renderSegmentedBarHtml(ratio, r.color, 15)}
          <div class="res-overcap">${escapeHtml(overText)}</div>
        </div>`;
      })
      .join('');

    const ctx = $('maxHitChart');
    if (typeof Chart === 'undefined' || !ctx) return;

    const values = [
      toNum(st.PhysicalMaximumHitTaken, 0),
      toNum(st.FireMaximumHitTaken, 0),
      toNum(st.ColdMaximumHitTaken, 0),
      toNum(st.LightningMaximumHitTaken, 0),
      toNum(st.ChaosMaximumHitTaken, 0),
    ];

    if (maxHitChart) {
      maxHitChart.destroy();
    }

    maxHitChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: ['Physical', 'Fire', 'Cold', 'Lightning', 'Chaos'],
        datasets: [
          {
            label: 'Max Hit Taken',
            data: values,
            backgroundColor: ['#9c9689', '#DF7438', '#5AA3CF', '#E0BE42', '#B46AB8'],
            borderRadius: 3,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (item) => ` ${Math.round(item.raw).toLocaleString('en-US')} max hit`,
            },
          },
        },
        scales: {
          x: {
            ticks: { color: '#9c9689', font: { size: 12 } },
            grid: { display: false },
          },
          y: {
            ticks: {
              color: '#9c9689',
              callback: (v) => (v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v),
            },
            grid: { color: 'rgba(255,255,255,0.06)' },
          },
        },
      },
    });
  }

  function renderDamagePipeline() {
    const st = currentBuild.stats || {};
    const { fmtNum, fmtCompact, fmtPctMult, toNum } = PoB2Optimizer;
    const mainSkill = (currentBuild.skills || []).find((s) => s.is_main);
    $('mainSkillNameBadge').textContent = mainSkill ? mainSkill.active_skill : 'Main Skill';

    const steps = [
      { label: 'Average Hit', num: fmtNum(st.AverageDamage, 0) },
      { label: 'Speed', num: `${fmtNum(st.Speed, 2)}/s` },
      { label: 'Crit Chance', num: `${fmtNum(st.CritChance, 1)}%` },
      { label: 'Crit Multi', num: fmtPctMult(st.CritMultiplier, 0) },
      { label: 'Hit Chance', num: `${fmtNum(st.HitChance, 1)}%` },
      { label: 'Mana / Use', num: `${fmtNum(st.ManaCost, 0)} (${fmtNum(st.ManaPerSecondCost, 1)}/s)` },
      { label: 'Hit DPS', num: fmtCompact(st.TotalDPS) },
      { label: 'Combined DPS', num: fmtCompact(st.CombinedDPS) },
    ];

    $('damagePipeline').innerHTML = steps
      .map(
        (s) => `
      <div class="pipe-step">
        <div class="pipe-label">${escapeHtml(s.label)}</div>
        <div class="pipe-num">${escapeHtml(s.num)}</div>
      </div>`
      )
      .join('');

    const fdWrap = $('fullDpsBreakdownWrap');
    const fdSkills = currentBuild.full_dps_skills || [];
    if (!fdSkills.length) {
      fdWrap.hidden = true;
      return;
    }
    fdWrap.hidden = false;
    const totalFull = fdSkills.reduce((acc, x) => acc + toNum(x.dps, 0), 0) || 1;
    $('fullDpsTable').querySelector('tbody').innerHTML = fdSkills
      .map((f) => {
        const val = toNum(f.dps, 0);
        const share = ((val / totalFull) * 100).toFixed(1) + '%';
        return `
        <tr>
          <td><strong>${escapeHtml(f.skill)}</strong></td>
          <td>${escapeHtml(f.part || f.source || '-')}</td>
          <td class="num">${escapeHtml(fmtNum(val, 0))}</td>
          <td class="num">${share}</td>
        </tr>`;
      })
      .join('');
  }

  function renderDefencesAndAttrs() {
    const st = currentBuild.stats || {};
    const { fmtNum, toNum } = PoB2Optimizer;

    const boxes = [
      {
        k: 'Life',
        v: fmtNum(st.Life, 0),
        s: `Regen ${fmtNum(st.LifeRegenRecovery, 0)}/s | Leech ${fmtNum(st.LifeLeechGainRate, 0)}/s`,
      },
      {
        k: 'Energy Shield',
        v: fmtNum(st.EnergyShield, 0),
        s: `Regen ${fmtNum(st.EnergyShieldRegenRecovery, 0)}/s | Leech ${fmtNum(st.EnergyShieldLeechGainRate, 0)}/s`,
      },
      {
        k: 'Mana',
        v: fmtNum(st.Mana, 0),
        s: `Unreserved ${fmtNum(st.ManaUnreserved, 0)} | Regen ${fmtNum(st.ManaRegenRecovery, 0)}/s`,
      },
      {
        k: 'Evasion & Deflection',
        v: `${fmtNum(st.Evasion, 0)} (${fmtNum(st.EvadeChance, 0)}%)`,
        s: `Deflect ${fmtNum(st.DeflectChance, 0)}% (${fmtNum(st.DeflectionRating, 0)})`,
      },
      {
        k: 'Armour & Block',
        v: `${fmtNum(st.Armour, 0)} (${fmtNum(st.PhysicalDamageReduction, 0)}% DR)`,
        s: `Block ${fmtNum(st.EffectiveBlockChance, 0)}%`,
      },
      {
        k: 'AoE Radius',
        v: st.AreaOfEffectRadiusMetres ? `${fmtNum(st.AreaOfEffectRadiusMetres, 1)}m` : '-',
        s: `Accuracy ${fmtNum(st.MainHandAccuracy, 0)}`,
      },
    ];

    $('defenceMetrics').innerHTML = boxes
      .map(
        (b) => `
      <div class="metric-box">
        <div class="k">${escapeHtml(b.k)}</div>
        <div class="v">${escapeHtml(b.v)}</div>
        <div class="s">${escapeHtml(b.s)}</div>
      </div>`
      )
      .join('');

    const attrLines = [
      `<div><strong>Attributes:</strong> Str ${fmtNum(st.Str, 0)}/${fmtNum(st.ReqStr, 0)} · Dex ${fmtNum(st.Dex, 0)}/${fmtNum(st.ReqDex, 0)} · Int ${fmtNum(st.Int, 0)}/${fmtNum(st.ReqInt, 0)}</div>`,
      `<div><strong>Charges:</strong> Power ${fmtNum(st.PowerCharges, 0)}/${fmtNum(st.PowerChargesMax, 0)} · Frenzy ${fmtNum(st.FrenzyCharges, 0)}/${fmtNum(st.FrenzyChargesMax, 0)} · Endurance ${fmtNum(st.EnduranceCharges, 0)}/${fmtNum(st.EnduranceChargesMax, 0)}${toNum(st.Rage) > 0 ? ` · Rage ${fmtNum(st.Rage, 0)}` : ''}</div>`,
    ];
    if (currentBuild.buffs?.buffs) {
      attrLines.push(`<div><strong>Active Buffs:</strong> ${escapeHtml(currentBuild.buffs.buffs)}</div>`);
    }
    if (currentBuild.buffs?.curses) {
      attrLines.push(`<div><strong>Active Curses:</strong> ${escapeHtml(currentBuild.buffs.curses)}</div>`);
    }
    $('attrBuffsGrid').innerHTML = attrLines.join('');
  }

  function renderSkillsAndOptimizer() {
    $('optModeHeading').textContent = currentMode === 'bossing' ? 'Bossing Mode' : 'Mapping Mode';
    $('optModeDesc').textContent =
      currentMode === 'bossing'
        ? 'Allows swapping pure clear/AoE coverage supports for top sustained single-target multipliers. Still reserves Culmination and Rageforged strictly for one-use payoff skills.'
        : 'Preserves clear and AoE coverage supports while flagging weak damage links and filtering out combo/rage-consuming supports on spammed skills.';

    const recs = PoB2Optimizer.buildSupportRecommendations(currentBuild, currentMode, includeLineage);
    $('optimizerCards').innerHTML = recs.length
      ? recs
          .map(
            (r) => `
        <div class="opt-card">
          <div class="opt-card-head">
            <h3>${escapeHtml(r.skill)}</h3>
            <span class="tag-chip ${r.isFinisher ? 'tag-mode' : 'tag-safe'}">
              ${r.isFinisher ? 'One-Use Payoff' : 'Sustained Skill'}
            </span>
          </div>
          <div class="opt-flags">
            ${r.flags.map((f) => `<div>• ${escapeHtml(f)}</div>`).join('')}
          </div>
          <div class="swap-list">
            ${
              r.swaps.length
                ? r.swaps
                    .map(
                      (sw) => `
                  <div class="swap-row">
                    <div class="swap-pair">
                      <span class="swap-rem">− ${escapeHtml(sw.remove)}</span>
                      <span> &rarr; </span>
                      <span class="swap-add">+ ${escapeHtml(sw.add)}</span>
                    </div>
                    <div>${escapeHtml(sw.reason)}</div>
                  </div>`
                    )
                    .join('')
                : `<div class="swap-row">Current support links align cleanly for ${currentMode === 'bossing' ? 'Bossing' : 'Mapping'}.</div>`
            }
          </div>
        </div>`
          )
          .join('')
      : '<div class="forge-panel">No multi-link active skill groups detected in this export.</div>';

    const skills = currentBuild.skills || [];
    $('skillCountBadge').textContent = `${skills.length} groups`;
    $('skillsTable').querySelector('tbody').innerHTML = skills
      .map((sk) => {
        const tags = [];
        if (sk.is_main) tags.push('<span class="tag-chip tag-main">MAIN</span>');
        if (sk.include_in_full_dps) tags.push('<span class="tag-chip">FullDPS</span>');
        if (!sk.enabled) tags.push('<span class="tag-chip tag-crit">Disabled</span>');
        if (sk.slot) tags.push(`<span class="tag-chip">${escapeHtml(sk.slot)}</span>`);

        const gemsHtml = (sk.gems || [])
          .map((g) => {
            const q = g.quality && g.quality !== '0' ? ` ${g.quality}q` : '';
            const cls = [
              'gem-pill',
              !g.is_support ? 'is-active-gem' : '',
              !g.enabled ? 'is-disabled' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return `<span class="${cls}">${escapeHtml(g.name)} (${escapeHtml(g.level || '?')}${escapeHtml(q)})</span>`;
          })
          .join('');

        return `
        <tr>
          <td class="num">${sk.group}</td>
          <td><strong>${escapeHtml(sk.active_skill)}</strong></td>
          <td><div class="gem-list">${tags.join('')}</div></td>
          <td><div class="gem-list">${gemsHtml || '-'}</div></td>
        </tr>`;
      })
      .join('');
  }

  function renderGearWorkbench() {
    const audits = PoB2Optimizer.auditGearAffixes(currentBuild);
    $('gearAuditGrid').innerHTML = audits.length
      ? audits
          .map(
            (a) => `
        <div class="audit-card st-${escapeHtml(a.status)}">
          <div class="audit-head">
            <span>${escapeHtml(a.slot)}: ${escapeHtml(a.name)}</span>
            <span class="tag-chip">${escapeHtml(a.rarity)}</span>
          </div>
          <ul class="audit-list">
            ${a.issues.map((i) => `<li class="is-issue">${escapeHtml(i)}</li>`).join('')}
            ${a.targets.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}
          </ul>
        </div>`
          )
          .join('')
      : '<p class="panel-desc">No equipped rare or unique items found to audit.</p>';

    const grouped = currentBuild.equipment_grouped || {};
    const groupNames = ['All', ...Object.keys(grouped)];
    $('gearGroupFilters').innerHTML = groupNames
      .map(
        (g) =>
          `<button type="button" class="filter-pill ${activeGearFilter === g ? 'is-active' : ''}" data-gear-filter="${escapeHtml(g)}">${escapeHtml(g)}</button>`
      )
      .join('');

    $('gearGroupFilters').querySelectorAll('.filter-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeGearFilter = btn.dataset.gearFilter;
        renderGearWorkbench();
      });
    });

    const entries = Object.entries(grouped).filter(([g]) => activeGearFilter === 'All' || activeGearFilter === g);
    $('gearGroupsContainer').innerHTML = entries
      .map(([gname, items]) => {
        const cardsHtml = items
          .map((it) => {
            const rarCls = `rar-${String(it.rarity || 'normal').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'normal'}`;
            const meta = [];
            if (it.item_level) meta.push(`iLvl ${it.item_level}`);
            if (it.quality) meta.push(`Q${it.quality}%`);
            if (it.sockets) meta.push(`Sockets: ${it.sockets}`);
            if (it.corrupted) meta.push('Corrupted');
            if (it.active === true) meta.push('Active');
            if (it.active === false) meta.push('Inactive');

            const modLines = [
              ...(it.defences || []).map((d) => `<li class="is-implicit">${escapeHtml(d)}</li>`),
              ...(it.runes || []).map((r) => `<li class="is-rune">Rune: ${escapeHtml(r)}</li>`),
              ...(it.implicits || []).map((m) => `<li class="is-implicit">${escapeHtml(m)}</li>`),
              ...(it.mods || []).map((m) => `<li>${escapeHtml(m)}</li>`),
            ].join('');

            return `
            <article class="item-card ${rarCls}">
              <div class="item-slot">${escapeHtml(it.display_slot)}</div>
              <div class="item-name">${escapeHtml(it.name)}</div>
              ${it.base && it.base !== it.name ? `<div class="item-base">${escapeHtml(it.base)}</div>` : ''}
              ${meta.length ? `<div class="item-meta">${escapeHtml(meta.join(' | '))}</div>` : ''}
              ${modLines ? `<ul class="item-mods">${modLines}</ul>` : ''}
            </article>`;
          })
          .join('');

        return `
        <div>
          <h3 class="gear-group-title">${escapeHtml(gname)}</h3>
          <div class="item-grid">${cardsHtml}</div>
        </div>`;
      })
      .join('');
  }

  function renderTreeConfigNotes() {
    const tr = currentBuild.tree || {};
    $('treeSummary').innerHTML = [
      { k: 'Tree Version', v: tr.tree_version || '-' },
      { k: 'Active Spec', v: tr.spec_title || 'Default' },
      { k: 'Allocated Nodes', v: tr.allocated_node_count ?? '-' },
      { k: 'Socketed Jewels', v: tr.socketed_jewels ?? 0 },
      { k: 'Node Overrides', v: tr.overrides ?? 0 },
      { k: 'Total Specs', v: tr.spec_count ?? 1 },
    ]
      .map(
        (m) => `
      <div class="metric-box">
        <div class="k">${escapeHtml(m.k)}</div>
        <div class="v">${escapeHtml(m.v)}</div>
      </div>`
      )
      .join('');

    const cfg = currentBuild.config || {};
    const sections = [];
    if (cfg.combat_conditions?.length) {
      sections.push(`<div><strong>Combat &amp; Charge Toggles:</strong> ${cfg.combat_conditions.map((c) => `${escapeHtml(c.name)}=${escapeHtml(c.value)}`).join(', ')}</div>`);
    }
    if (cfg.multipliers?.length) {
      sections.push(`<div><strong>Multipliers:</strong> ${cfg.multipliers.map((m) => `${escapeHtml(m.name)}=${escapeHtml(m.value)}`).join(', ')}</div>`);
    }
    if (cfg.quest_rewards?.length) {
      const qRows = cfg.quest_rewards.map((q) => `<li>${escapeHtml(q.quest)}: <strong>${escapeHtml(q.reward)}</strong></li>`).join('');
      sections.push(`<div><strong>Campaign Quest Rewards:</strong><ul>${qRows}</ul></div>`);
    }
    if (cfg.other?.length) {
      sections.push(`<div><strong>Other Settings:</strong> ${cfg.other.map((o) => `${escapeHtml(o.name)}=${escapeHtml(o.value)}`).join(', ')}</div>`);
    }
    $('configSummary').innerHTML = sections.length ? sections.join('') : '<span class="panel-desc">No custom PoB2 configuration toggles found in this export.</span>';
    $('buildNotes').textContent = currentBuild.notes || 'No build notes included in this export.';
  }

  function getActiveBossThresholds() {
    if (!customBossThresholds && globalThis.PoB2BossMatrix) {
      customBossThresholds = { ...PoB2BossMatrix.BOSS_PRESETS[currentBossPreset].thresholds };
    }
    return customBossThresholds || { physical: 12000, fire: 32000, cold: 32000, lightning: 32000, chaos: 18000 };
  }

  function renderBossReadiness() {
    if (!currentBuild || !globalThis.PoB2BossMatrix || !$('bossChannelGrid')) return;
    const preset = PoB2BossMatrix.BOSS_PRESETS[currentBossPreset];
    const thresholds = getActiveBossThresholds();
    const result = PoB2BossMatrix.evaluateBossReadiness(
      currentBuild,
      thresholds,
      bossStressUnbuffed,
      currentBuild._wasmFlasksOffDefences || null
    );
    const stressBadge = $('bossStressSourceBadge');
    if (stressBadge) {
      if (!bossStressUnbuffed) {
        stressBadge.hidden = true;
      } else {
        stressBadge.hidden = false;
        stressBadge.textContent = result.stressSource === 'wasm' ? 'Live WASM Recalc' : 'Static Estimate';
        stressBadge.className = `tag-chip ${result.stressSource === 'wasm' ? 'tag-safe' : 'tag-mode'}`;
      }
    }
    const { fmtNum } = PoB2Optimizer;

    if ($('bossPresetDesc') && preset) {
      $('bossPresetDesc').textContent = `${preset.label}: ${preset.subtitle}`;
    }

    // Verdict banner
    const vEl = $('bossVerdictBanner');
    vEl.className = `forge-panel forge-chamfer boss-verdict-banner verdict-${result.verdict}`;
    const verdictTitle =
      result.verdict === 'ready'
        ? `READY FOR ${preset.label.toUpperCase()}`
        : result.verdict === 'caution'
          ? `BORDERLINE FOR ${preset.label.toUpperCase()}`
          : `ONE-SHOT RISK ON ${preset.label.toUpperCase()}`;
    const badgeCls = result.verdict === 'ready' ? 'tag-safe' : result.verdict === 'caution' ? 'tag-warn' : 'tag-crit';
    vEl.innerHTML = `
      <div>
        <div class="boss-verdict-title">${escapeHtml(verdictTitle)}</div>
        <div class="boss-verdict-sub">${result.passCount} of ${result.totalCount} damage channels clear threshold${bossStressUnbuffed ? ' (Flasks & Charms OFF stress-test active)' : ''}.</div>
      </div>
      <span class="tag-chip ${badgeCls}">${result.passCount}/${result.totalCount} Safe</span>`;

    // Editable threshold inputs
    $('bossThresholdInputs').innerHTML = PoB2BossMatrix.CHANNELS.map(
      (ch) => `
      <div class="boss-input-field">
        <label for="bossThr-${ch.key}" style="color:${ch.color}">${escapeHtml(ch.label)} Hit Target</label>
        <input type="number" id="bossThr-${ch.key}" data-boss-thr="${ch.key}" min="1000" step="500" value="${Math.round(thresholds[ch.key])}" />
      </div>`
    ).join('');

    $('bossThresholdInputs').querySelectorAll('input[data-boss-thr]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const key = inp.dataset.bossThr;
        const val = Math.max(1000, parseInt(inp.value, 10) || 1000);
        customBossThresholds = { ...getActiveBossThresholds(), [key]: val };
        renderBossReadiness();
      });
    });

    // Channel rows (threshold marker sits at 66.66% of track = 1.0x target, max bar = 1.5x target)
    $('bossChannelGrid').innerHTML = result.rows
      .map((r) => {
        const fillPct = Math.max(3, Math.min(100, Math.round((r.ratio / 1.5) * 100)));
        const sign = r.headroom >= 0 ? '+' : '';
        const statusWord = r.status === 'safe' ? 'SAFE' : r.status === 'caution' ? 'TIGHT' : 'DANGER';
        const resSummary =
          r.overVal !== null
            ? `${r.resLabel} ${fmtNum(r.resVal, 0)}% (+${fmtNum(r.overVal, 0)} OC)`
            : `${r.resLabel} ${fmtNum(r.resVal, 0)}%`;
        const unbuffedTag = r.unbuffedDrop > 0 ? ` (−${fmtNum(r.unbuffedDrop, 0)} unbuffed)` : '';
        return `
        <div class="boss-channel-row">
          <div>${PoB2BossMatrix.getShieldEmblemSvg(r.key, r.color)}</div>
          <div>
            <div class="boss-channel-name" style="color:${r.color}">${escapeHtml(r.label)}</div>
            <div class="boss-channel-res">${escapeHtml(resSummary)}</div>
          </div>
          <div class="boss-meter-wrap">
            <div class="boss-meter-track">
              <div class="boss-meter-fill st-${r.status}" style="width:${fillPct}%"></div>
              <div class="boss-meter-marker" title="Boss Threshold: ${fmtNum(r.target, 0)}"></div>
            </div>
            <div class="boss-meter-legend">
              <span>Max Hit: ${fmtNum(r.effectiveMaxHit, 0)}${escapeHtml(unbuffedTag)}</span>
              <span>Target: ${fmtNum(r.target, 0)} (${Math.round(r.ratio * 100)}%)</span>
            </div>
          </div>
          <div class="boss-channel-outcome">
            <div class="boss-outcome-num">${statusWord}</div>
            <div class="boss-outcome-delta st-${r.status}">${sign}${fmtNum(r.headroom, 0)}</div>
          </div>
        </div>`;
      })
      .join('');

    // Bottleneck callout
    const bn = result.bottleneck;
    const bnBox = $('bossBottleneckBox');
    bnBox.className = `boss-bottleneck-box${bn.headroom >= 0 ? ' is-clear' : ''}`;
    bnBox.innerHTML = `
      <div class="diag-title">${escapeHtml(bn.label)} is the tightest channel (${Math.round(bn.ratio * 100)}% of target)</div>
      <div class="diag-detail">${escapeHtml(bn.hint)}</div>`;

    // Flask & Charm audit
    const fc = result.flasksAndCharms;
    $('bossFlaskCountBadge').textContent = `${fc.flaskCount} Flasks · ${fc.charmCount} Charms (${fc.activeCount} Active)`;
    $('bossFlaskAudit').innerHTML = fc.notes.length
      ? fc.notes
          .map(
            (n) => `
          <div class="diag-item sev-${bossStressUnbuffed ? 'warning' : 'info'}">
            <div class="diag-detail" style="margin-top:0;color:var(--ink-vellum)">${escapeHtml(n)}</div>
          </div>`
          )
          .join('')
      : `<div class="diag-item sev-ok"><div class="diag-detail" style="margin-top:0">No defensive flask or charm uptime dependency detected in this export.</div></div>`;
  }

  function renderExportPanel() {
    const code = currentBuild.normalized_code || '';
    $('exportCodeBox').value = code;
    $('copyStatus').textContent = '';

    const shareInfo = PoB2Decoder.createShareUrl(window.location.href, code);
    $('shareLinkBox').value = shareInfo.url;
    $('shareLinkStatus').textContent = '';

    const warnEl = $('shareLinkWarn');
    if (shareInfo.exceedsLimit) {
      warnEl.hidden = false;
      warnEl.textContent = `This share link is ${shareInfo.length.toLocaleString()} characters (above ${shareInfo.limit.toLocaleString()}). Some chat apps truncate very long URLs — if it gets cut off, share the raw PoB2 code below or export Markdown.`;
    } else {
      warnEl.hidden = true;
      warnEl.textContent = '';
    }
    if ($('buildCardPreview') && globalThis.PoB2CardExporter && currentBuild) {
      PoB2CardExporter.renderBuildCardToCanvas($('buildCardPreview'), currentBuild, currentMode);
    }
  }

  /* === PROGRESSION TIMELINE (RANK #6) === */
  function showTimelineError(msg) {
    const el = $('timelineError');
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || '';
  }

  function renderTimeline() {
    if (!globalThis.PoB2Timeline || !$('timelineChips')) return;
    $('timelineCountLabel').textContent = `${timelineSnapshots.length} / ${PoB2Timeline.MAX_SNAPSHOTS}`;

    $('timelineChips').innerHTML = timelineSnapshots
      .map(
        (snap, idx) => `
      <div class="timeline-chip">
        <span class="tag-chip tag-mode" style="padding:0.05rem 0.35rem">#${idx + 1}</span>
        <input type="text" data-snap-label-idx="${idx}" value="${escapeHtml(snap.label)}" aria-label="Milestone ${idx + 1} label" />
        <button type="button" class="timeline-chip-remove" data-snap-rem-idx="${idx}" title="Remove snapshot">&times;</button>
      </div>`
      )
      .join('');

    $('timelineChips').querySelectorAll('input[data-snap-label-idx]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = parseInt(inp.dataset.snapLabelIdx, 10);
        if (timelineSnapshots[idx]) {
          timelineSnapshots[idx].label = inp.value.trim() || `Stage ${idx + 1}`;
          if (timelineSnapshots[idx].metrics) {
            timelineSnapshots[idx].metrics.label = timelineSnapshots[idx].label;
          }
          renderTimeline();
        }
      });
    });

    $('timelineChips').querySelectorAll('button[data-snap-rem-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.snapRemIdx, 10);
        timelineSnapshots.splice(idx, 1);
        renderTimeline();
      });
    });

    const wrap = $('timelineChartsWrap');
    if (timelineSnapshots.length < 2) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;

    const analysis = PoB2Timeline.analyzeTimeline(timelineSnapshots);
    const { fmtCompact, fmtNum } = PoB2Optimizer;

    if (typeof Chart !== 'undefined') {
      const ctx1 = $('timelineDpsEhpChart');
      if (ctx1) {
        if (timelineDpsEhpChart) timelineDpsEhpChart.destroy();
        timelineDpsEhpChart = new Chart(ctx1, {
          type: 'line',
          data: {
            labels: analysis.labels,
            datasets: [
              {
                label: 'Full DPS',
                data: analysis.series.dps,
                borderColor: '#C89B53',
                backgroundColor: 'rgba(200, 155, 83, 0.14)',
                yAxisID: 'yDps',
                tension: 0.25,
                fill: true,
              },
              {
                label: 'Total EHP',
                data: analysis.series.ehp,
                borderColor: '#52B788',
                backgroundColor: 'rgba(82, 183, 136, 0.1)',
                yAxisID: 'yEhp',
                tension: 0.25,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { labels: { color: '#ebe5d8', boxWidth: 12 } } },
            scales: {
              x: { ticks: { color: '#9c9689' }, grid: { color: 'rgba(255,255,255,0.05)' } },
              yDps: {
                type: 'linear',
                position: 'left',
                ticks: { color: '#C89B53', callback: (v) => fmtCompact(v) },
                grid: { color: 'rgba(255,255,255,0.06)' },
              },
              yEhp: {
                type: 'linear',
                position: 'right',
                ticks: { color: '#52B788', callback: (v) => fmtCompact(v) },
                grid: { drawOnChartArea: false },
              },
            },
          },
        });
      }

      const ctx2 = $('timelinePoolChaosChart');
      if (ctx2) {
        if (timelinePoolChaosChart) timelinePoolChaosChart.destroy();
        timelinePoolChaosChart = new Chart(ctx2, {
          type: 'line',
          data: {
            labels: analysis.labels,
            datasets: [
              {
                label: 'Life + ES',
                data: analysis.series.pool,
                borderColor: '#5AA3CF',
                backgroundColor: 'rgba(90, 163, 207, 0.14)',
                yAxisID: 'yPool',
                tension: 0.25,
                fill: true,
              },
              {
                label: 'Chaos Res %',
                data: analysis.series.chaosRes,
                borderColor: '#B46AB8',
                yAxisID: 'yChaos',
                tension: 0.25,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { labels: { color: '#ebe5d8', boxWidth: 12 } } },
            scales: {
              x: { ticks: { color: '#9c9689' }, grid: { color: 'rgba(255,255,255,0.05)' } },
              yPool: {
                type: 'linear',
                position: 'left',
                ticks: { color: '#5AA3CF', callback: (v) => fmtNum(v, 0) },
                grid: { color: 'rgba(255,255,255,0.06)' },
              },
              yChaos: {
                type: 'linear',
                position: 'right',
                suggestedMin: -60,
                suggestedMax: 75,
                ticks: { color: '#B46AB8', callback: (v) => `${v}%` },
                grid: { drawOnChartArea: false },
              },
            },
          },
        });
      }
    }

    const fmtDelta = (d, fmtFn) => {
      if (!d) return '';
      const sign = d > 0 ? '+' : '';
      return ` <span style="font-size:0.75rem;color:${d > 0 ? '#8ee0b2' : '#f4a4a1'}">(${sign}${fmtFn(d)})</span>`;
    };

    $('timelineTable').querySelector('tbody').innerHTML = analysis.rows
      .map(
        (r) => `
      <tr>
        <td class="num">${r.index + 1}</td>
        <td><strong>${escapeHtml(r.label)}</strong></td>
        <td class="num">${r.level || '-'}</td>
        <td class="num ${analysis.biggest.dpsIdx === r.index ? 'cell-biggest-jump' : ''}">${fmtCompact(r.dps)}${fmtDelta(r.dpsDelta, fmtCompact)}</td>
        <td class="num ${analysis.biggest.ehpIdx === r.index ? 'cell-biggest-jump' : ''}">${fmtCompact(r.ehp)}${fmtDelta(r.ehpDelta, fmtCompact)}</td>
        <td class="num ${analysis.biggest.poolIdx === r.index ? 'cell-biggest-jump' : ''}">${fmtNum(r.pool, 0)}${fmtDelta(r.poolDelta, (v) => fmtNum(v, 0))}</td>
        <td class="num ${analysis.biggest.chaosIdx === r.index ? 'cell-biggest-jump' : ''}">${fmtNum(r.chaosRes, 0)}%${fmtDelta(r.chaosDelta, (v) => `${Math.round(v)}%`)}</td>
        <td class="num">${fmtCompact(r.physMax)}</td>
      </tr>`
      )
      .join('');
  }

  /* === SIDE-BY-SIDE COMPARE (VS) ENGINE === */
  async function runCompareFromInputs() {
    showCompareError('');
    const rawA = $('codeInputA').value.trim();
    const rawB = $('codeInputB').value.trim();
    if (!rawA || !rawB) {
      showCompareError('Provide both Build A (Baseline) and Build B (Variant/Upgrade) to run a comparison.');
      return;
    }

    try {
      const [resA, resB] = await Promise.all([
        PoB2Decoder.resolvePobInput(rawA),
        PoB2Decoder.resolvePobInput(rawB),
      ]);
      compareBuildA = PoB2Decoder.decodeAndParse(resA);
      compareBuildB = PoB2Decoder.decodeAndParse(resB);
      renderCompareArena();
    } catch (err) {
      showCompareError(err.message || String(err));
    }
  }

  function renderCompareArena() {
    if (!compareBuildA || !compareBuildB) return;
    const diff = PoB2Diff.computeBuildDiff(compareBuildA, compareBuildB);
    const { fmtCompact, fmtNum } = PoB2Optimizer;

    $('compareArena').hidden = false;
    $('btnCopyCompareLink').hidden = false;

    const renderSideBanner = (b, badgeText, badgeCls) => {
      const ch = b.character || {};
      const mainSkill = (b.skills || []).find((s) => s.is_main);
      const crest = PoB2Diff.getClassCrestSvg(ch.class, ch.ascendancy);
      const title = `Lv ${ch.level || '?'} ${ch.ascendancy || ch.class || 'Build'}`;
      const meta = [
        mainSkill ? mainSkill.active_skill : null,
        b.tree?.allocated_node_count ? `${b.tree.allocated_node_count} passives` : null,
        `${(b.items || []).length} items`,
      ]
        .filter(Boolean)
        .join(' · ');

      return `
        <div class="char-crest-frame">${crest}</div>
        <div>
          <span class="slot-tag ${badgeCls}" style="margin-left:0;margin-bottom:0.25rem">${badgeText}</span>
          <div class="vs-side-title">${escapeHtml(title)}</div>
          <div class="vs-side-meta">${escapeHtml(meta)}</div>
        </div>`;
    };

    $('vsBannerA').innerHTML = renderSideBanner(compareBuildA, 'BUILD A · BASELINE', 'slot-tag-a');
    $('vsBannerB').innerHTML = renderSideBanner(compareBuildB, 'BUILD B · VARIANT', 'slot-tag-b');

    // Delta Bars
    $('compareDeltaBars').innerHTML = diff.kpis
      .map((k) => {
        const maxVal = Math.max(k.valA, k.valB, 1);
        const wA = Math.max(4, Math.round((k.valA / maxVal) * 100));
        const wB = Math.max(4, Math.round((k.valB / maxVal) * 100));
        const fmt = (v) => (k.fmt === 'int' ? fmtNum(v, 0) : fmtCompact(v));
        const arrow = k.direction === 'up' ? '▲' : k.direction === 'down' ? '▼' : '•';
        const sign = k.pctDelta > 0 ? '+' : '';
        const badgeText = k.direction === 'flat' ? '0.0%' : `${arrow} ${sign}${k.pctDelta.toFixed(1)}%`;
        const fillCls = k.direction === 'up' ? 'is-up' : k.direction === 'down' ? 'is-down' : '';
        return `
        <div class="delta-card">
          <div class="delta-head">
            <span class="delta-label">${escapeHtml(k.label)}</span>
            <span class="delta-badge dir-${k.direction}">${escapeHtml(badgeText)}</span>
          </div>
          <div class="delta-bar-row">
            <span class="delta-bar-tag">A</span>
            <div class="delta-bar-track"><div class="delta-bar-fill-a" style="width:${wA}%"></div></div>
            <span class="delta-bar-num">${escapeHtml(fmt(k.valA))}</span>
          </div>
          <div class="delta-bar-row">
            <span class="delta-bar-tag">B</span>
            <div class="delta-bar-track"><div class="delta-bar-fill-b ${fillCls}" style="width:${wB}%"></div></div>
            <span class="delta-bar-num">${escapeHtml(fmt(k.valB))}</span>
          </div>
        </div>`;
      })
      .join('');

    // 6-Axis Radar Chart
    const radarCtx = $('compareRadarChart');
    if (typeof Chart !== 'undefined' && radarCtx) {
      if (compareRadarChart) compareRadarChart.destroy();
      compareRadarChart = new Chart(radarCtx, {
        type: 'radar',
        data: {
          labels: diff.radarA.labels,
          datasets: [
            {
              label: 'Build A (Baseline)',
              data: diff.radarA.scores,
              borderColor: '#5AA3CF',
              backgroundColor: 'rgba(90, 163, 207, 0.16)',
              pointBackgroundColor: '#5AA3CF',
              borderWidth: 2,
            },
            {
              label: 'Build B (Variant)',
              data: diff.radarB.scores,
              borderColor: '#C89B53',
              backgroundColor: 'rgba(200, 155, 83, 0.22)',
              pointBackgroundColor: '#C89B53',
              borderWidth: 2,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            r: {
              min: 0,
              max: 100,
              ticks: { display: false, stepSize: 25 },
              grid: { color: 'rgba(255,255,255,0.08)' },
              angleLines: { color: 'rgba(255,255,255,0.08)' },
              pointLabels: { color: '#ebe5d8', font: { size: 11 } },
            },
          },
          plugins: {
            legend: {
              labels: { color: '#ebe5d8', boxWidth: 12, font: { size: 11 } },
            },
          },
        },
      });
    }

    $('compareRadarTable').innerHTML = diff.radarA.labels
      .map((lbl, idx) => {
        const a = diff.radarA.scores[idx];
        const b = diff.radarB.scores[idx];
        const d = b - a;
        const dColor = d > 0 ? '#8ee0b2' : d < 0 ? '#f4a4a1' : '#9c9689';
        const dText = d > 0 ? `+${d}` : `${d}`;
        return `
        <div class="radar-mini-cell">
          <div class="k">${escapeHtml(lbl)}</div>
          <div class="v">${a} → ${b} <span style="color:${dColor}">(${dText})</span></div>
        </div>`;
      })
      .join('');

    // Segmented Resistance Comparison
    $('compareResBars').innerHTML = diff.resistances
      .map((r) => {
        const overA = r.overA !== null ? ` (+${r.overA})` : '';
        const overB = r.overB !== null ? ` (+${r.overB})` : '';
        const delta = r.b - r.a;
        const dSpan =
          delta !== 0
            ? `<span style="color:${delta > 0 ? '#8ee0b2' : '#f4a4a1'}">${delta > 0 ? '+' : ''}${delta}%</span>`
            : '<span style="color:#9c9689">0%</span>';
        return `
        <div class="seg-compare-row">
          <div class="seg-compare-head">
            <strong style="color:${r.color}">${escapeHtml(r.name)} Res</strong>
            <span class="seg-compare-nums">A: ${r.a}%${overA} &nbsp;|&nbsp; B: ${r.b}%${overB} &nbsp;${dSpan}</span>
          </div>
          ${renderSegmentedBarHtml(r.a / 75, '#5AA3CF', 15)}
          ${renderSegmentedBarHtml(r.b / 75, r.color, 15)}
        </div>`;
      })
      .join('');

    // Segmented Attribute Comparison
    const maxAttr = Math.max(
      100,
      ...diff.attributes.flatMap((a) => [a.a, a.b])
    );
    $('compareAttrBars').innerHTML = diff.attributes
      .map((a) => {
        const d = a.b - a.a;
        const dSpan =
          d !== 0
            ? `<span style="color:${d > 0 ? '#8ee0b2' : '#f4a4a1'}">${d > 0 ? '+' : ''}${d}</span>`
            : '<span style="color:#9c9689">0</span>';
        return `
        <div class="seg-compare-row">
          <div class="seg-compare-head">
            <strong>${escapeHtml(a.name)}</strong>
            <span class="seg-compare-nums">A: ${fmtNum(a.a, 0)} &nbsp;|&nbsp; B: ${fmtNum(a.b, 0)} &nbsp;${dSpan}</span>
          </div>
          ${renderSegmentedBarHtml(a.a / maxAttr, '#5AA3CF', 15)}
          ${renderSegmentedBarHtml(a.b / maxAttr, a.color, 15)}
        </div>`;
      })
      .join('');

    // Skill / Support Gem Diff
    $('compareSkillDiffCount').textContent = `${diff.skillDiffs.length} changed`;
    $('compareSkillDiff').innerHTML = diff.skillDiffs.length
      ? diff.skillDiffs
          .map(
            (s) => `
        <div class="diff-card">
          <div class="diff-card-head">
            <span>${escapeHtml(s.skill)}</span>
            <span class="tag-chip ${s.is_main ? 'tag-main' : ''}">${escapeHtml(s.status)}</span>
          </div>
          <div class="diff-pills">
            ${s.removed.map((g) => `<span class="diff-pill-rem">− ${escapeHtml(g)}</span>`).join('')}
            ${s.added.map((g) => `<span class="diff-pill-add">+ ${escapeHtml(g)}</span>`).join('')}
          </div>
        </div>`
          )
          .join('')
      : '<p class="panel-desc">No support gem link changes detected between Build A and Build B.</p>';

    // Gear Slot Diff
    $('compareGearDiffCount').textContent = `${diff.gearDiffs.length} changed`;
    $('compareGearDiff').innerHTML = diff.gearDiffs.length
      ? diff.gearDiffs
          .map(
            (g) => `
        <div class="diff-card">
          <div class="diff-card-head">
            <span>${escapeHtml(g.slot)}</span>
            <span class="tag-chip tag-mode">${escapeHtml(g.status)}</span>
          </div>
          <div style="font-size:0.83rem;color:var(--ink-muted)">
            <span>${escapeHtml(g.nameA)}</span> &rarr; <strong style="color:var(--ink-vellum)">${escapeHtml(g.nameB)}</strong>
          </div>
          ${
            g.addedMods.length || g.removedMods.length
              ? `<ul class="diff-mod-list">
                  ${g.removedMods.slice(0, 5).map((m) => `<li class="diff-mod-rem">− ${escapeHtml(m)}</li>`).join('')}
                  ${g.addedMods.slice(0, 5).map((m) => `<li class="diff-mod-add">+ ${escapeHtml(m)}</li>`).join('')}
                </ul>`
              : ''
          }
        </div>`
          )
          .join('')
      : '<p class="panel-desc">No equipped item differences detected between Build A and Build B.</p>';
  }

  function loadSampleCompare() {
    const codeA = PoB2SampleBuild.getShareCode();
    const codeB = PoB2SampleBuild.getUpgradedShareCode();
    $('codeInputA').value = codeA;
    $('codeInputB').value = codeB;
    switchStudioView('compare');
    runCompareFromInputs();
  }

  async function copyTextToClipboard(text, statusEl, warnExcess) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    if (statusEl) {
      statusEl.textContent = warnExcess
        ? `Copied (${text.length.toLocaleString()} chars — long URL)`
        : 'Copied to clipboard';
    }
  }

  function downloadTextFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handleExportMarkdown() {
    if (!currentBuild) return;
    const md = PoB2Optimizer.generateMarkdownReport(currentBuild, currentMode, includeLineage);
    downloadTextFile('pob2_decoded_report.md', md, 'text/markdown;charset=utf-8');
  }

  function handleFileObject(file, targetTextareaId, autoDecode) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      if (targetTextareaId && $(targetTextareaId)) {
        $(targetTextareaId).value = text;
      }
      if (autoDecode) loadBuildFromText(text);
    };
    reader.onerror = () => showError('Could not read the selected file.');
    reader.readAsText(file);
  }

  function wireDropZone(zoneId, inputId, textareaId, autoDecode) {
    const zone = $(zoneId);
    const input = $(inputId);
    if (!zone || !input) return;

    zone.addEventListener('click', () => input.click());
    zone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        input.click();
      }
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('is-dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('is-dragover'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('is-dragover');
      if (e.dataTransfer?.files?.length) {
        handleFileObject(e.dataTransfer.files[0], textareaId, autoDecode);
      }
    });
    input.addEventListener('change', (e) => {
      if (e.target.files?.length) handleFileObject(e.target.files[0], textareaId, autoDecode);
      e.target.value = '';
    });
  }

  async function handleHashNavigation() {
    let payload;
    try {
      // decodeURIComponent throws URIError on a malformed % escape in a pasted link.
      payload = PoB2Decoder.parseHashPayload(window.location.hash);
    } catch (err) {
      showError('This share link is malformed. Copy the full link or paste the PoB2 code directly.');
      return false;
    }
    if (!payload) return false;
    if (payload.type === 'build') {
      $('codeInput').value = payload.code;
      await loadBuildFromText(payload.code);
      return true;
    }
    if (payload.type === 'compare') {
      $('codeInputA').value = payload.codeA;
      $('codeInputB').value = payload.codeB;
      switchStudioView('compare');
      await runCompareFromInputs();
      return true;
    }
    return false;
  }

  function bindEvents() {
    wireDropZone('dropZone', 'fileInput', 'codeInput', true);
    wireDropZone('dropZoneA', 'fileInputA', 'codeInputA', false);
    wireDropZone('dropZoneB', 'fileInputB', 'codeInputB', false);

    // Top studio mode nav
    $('navModeSingle').addEventListener('click', () => switchStudioView('single'));
    $('navModeCompare').addEventListener('click', () => switchStudioView('compare'));

    $('btnDecode').addEventListener('click', () => loadBuildFromText($('codeInput').value));

    const loadSample = () => {
      const sampleCode = PoB2SampleBuild.getShareCode();
      $('codeInput').value = sampleCode;
      loadBuildFromText(sampleCode);
    };
    $('btnLoadSample').addEventListener('click', loadSample);
    $('btnLoadSampleTop').addEventListener('click', loadSample);

    $('btnLoadSampleCompareTop').addEventListener('click', loadSampleCompare);
    $('btnOpenCompareFromLanding').addEventListener('click', () => switchStudioView('compare'));
    $('btnLoadSampleCompare').addEventListener('click', loadSampleCompare);

    $('btnRunCompare').addEventListener('click', runCompareFromInputs);
    $('btnSwapCompare').addEventListener('click', () => {
      const a = $('codeInputA').value;
      $('codeInputA').value = $('codeInputB').value;
      $('codeInputB').value = a;
      if ($('codeInputA').value.trim() && $('codeInputB').value.trim()) {
        runCompareFromInputs();
      }
    });

    ['A', 'B'].forEach((slot) => {
      const sel = $(`recentSelect${slot}`);
      if (sel) {
        sel.addEventListener('change', () => {
          const items = getRecentBuilds();
          const idx = parseInt(sel.value, 10);
          if (!Number.isNaN(idx) && items[idx]) {
            $(`codeInput${slot}`).value = items[idx].code;
          }
        });
      }
      const useBtn = $(`btnUseCurrent${slot}`);
      if (useBtn) {
        useBtn.addEventListener('click', () => {
          if (currentBuild?.normalized_code) {
            $(`codeInput${slot}`).value = currentBuild.normalized_code;
          }
        });
      }
    });

    $('btnCopyCompareLink').addEventListener('click', () => {
      if (!compareBuildA?.normalized_code || !compareBuildB?.normalized_code) return;
      const info = PoB2Decoder.createShareUrl(
        window.location.href,
        compareBuildA.normalized_code,
        compareBuildB.normalized_code
      );
      copyTextToClipboard(info.url, $('compareLinkStatus'), info.exceedsLimit);
    });

    $('btnNewBuild').addEventListener('click', () => {
      showUploadView();
    });

    // Share link from topbar or Export tab
    const copySingleShare = () => {
      if (!currentBuild?.normalized_code) return;
      const info = PoB2Decoder.createShareUrl(window.location.href, currentBuild.normalized_code);
      copyTextToClipboard(info.url, $('shareLinkStatus'), info.exceedsLimit);
      const topBtn = $('btnShareLinkTop');
      if (topBtn) {
        const orig = topBtn.textContent;
        topBtn.textContent = 'Link Copied';
        setTimeout(() => { topBtn.textContent = orig; }, 1800);
      }
    };
    $('btnShareLinkTop').addEventListener('click', copySingleShare);
    $('btnCopyShareLink').addEventListener('click', copySingleShare);

    // Mode toggle (Mapping vs Bossing)
    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentMode = btn.dataset.mode;
        document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
        if (currentBuild) {
          $('modeBadge').textContent = currentMode === 'bossing' ? 'Bossing Mode' : 'Mapping Mode';
          renderSkillsAndOptimizer();
        }
      });
    });

    // Boss Readiness presets & Flask/Charm stress test toggle
    document.querySelectorAll('.boss-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentBossPreset = btn.dataset.bossPreset;
        if (globalThis.PoB2BossMatrix) {
          customBossThresholds = { ...PoB2BossMatrix.BOSS_PRESETS[currentBossPreset].thresholds };
        }
        document.querySelectorAll('.boss-preset-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderBossReadiness();
      });
    });

    if ($('toggleBossUnbuffed')) {
      $('toggleBossUnbuffed').addEventListener('change', async (e) => {
        bossStressUnbuffed = Boolean(e.target.checked);
        renderBossReadiness();
        if (
          bossStressUnbuffed &&
          currentBuild &&
          currentBuild.raw_xml &&
          !currentBuild._wasmFlasksOffDefences &&
          globalThis.PoB2LiveEngine &&
          PoB2LiveEngine.getMode() === 'wasm' &&
          PoB2LiveEngine.isWasmReady()
        ) {
          const badge = $('bossStressSourceBadge');
          if (badge) {
            badge.hidden = false;
            badge.textContent = 'Recalculating via WASM…';
            badge.className = 'tag-chip tag-mode';
          }
          const generation = buildGeneration;
          try {
            const data = await PoB2LiveEngine.runLiveCalculation(currentBuild.raw_xml, {
              includeGroups: false,
              includeFlasksOff: true,
            });
            // Only attach the result to the build it was calculated for.
            if (generation === buildGeneration && data && data.flasks_off_defences) {
              currentBuild._wasmFlasksOffDefences = data.flasks_off_defences;
            }
          } catch (_) {
            // Fall back cleanly to static heuristic estimate
          }
          renderBossReadiness();
        }
      });
    }

    $('toggleLineage').addEventListener('change', (e) => {
      includeLineage = e.target.checked;
      if (currentBuild) renderSkillsAndOptimizer();
    });

    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        if ((target === 'workbench' || target === 'autoconfig') && globalThis.PoB2LiveEngine?.warmUp) {
          PoB2LiveEngine.warmUp();
        }
        document.querySelectorAll('.tab-btn').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-selected', String(active));
        });
        document.querySelectorAll('.tab-panel').forEach((panel) => {
          const active = panel.id === `tab-${target}`;
          panel.hidden = !active;
          panel.classList.toggle('is-active', active);
        });
      });
    });

    // Exports
    $('btnDownloadMd').addEventListener('click', handleExportMarkdown);
    $('btnExportMdPanel').addEventListener('click', handleExportMarkdown);
    $('btnExportXml').addEventListener('click', () => {
      if (!currentBuild) return;
      downloadTextFile('pob2_build.xml', currentBuild.raw_xml || '', 'application/xml;charset=utf-8');
    });
    $('btnExportJson').addEventListener('click', () => {
      if (!currentBuild) return;
      const clean = { ...currentBuild };
      delete clean.raw_xml;
      downloadTextFile('pob2_build.json', JSON.stringify(clean, null, 2), 'application/json;charset=utf-8');
    });
    $('btnCopyCode').addEventListener('click', () => {
      copyTextToClipboard($('exportCodeBox').value, $('copyStatus'), false);
    });

    // Build Card PNG download (topbar & Export tab)
    const triggerCardDownload = () => {
      if (!currentBuild || !globalThis.PoB2CardExporter) return;
      PoB2CardExporter.downloadBuildCardPng(currentBuild, currentMode);
    };
    if ($('btnCardPngTop')) $('btnCardPngTop').addEventListener('click', triggerCardDownload);
    if ($('btnDownloadCardPng')) $('btnDownloadCardPng').addEventListener('click', triggerCardDownload);

    // Progression Timeline controls
    if ($('btnLoadSampleTimeline')) {
      $('btnLoadSampleTimeline').addEventListener('click', () => {
        showTimelineError('');
        timelineSnapshots = PoB2Timeline.getSampleProgressionSnapshots();
        renderTimeline();
      });
    }
    if ($('btnAddCurrentSnapshot')) {
      $('btnAddCurrentSnapshot').addEventListener('click', () => {
        showTimelineError('');
        if (!currentBuild) return;
        if (timelineSnapshots.length >= PoB2Timeline.MAX_SNAPSHOTS) {
          showTimelineError(`Maximum ${PoB2Timeline.MAX_SNAPSHOTS} snapshots reached. Remove one first.`);
          return;
        }
        const customLabel = ($('timelineLabelInput')?.value || '').trim();
        const metrics = PoB2Timeline.extractSnapshotMetrics(currentBuild, customLabel || undefined);
        timelineSnapshots.push({ id: `snap_${Date.now()}`, label: metrics.label, metrics, build: currentBuild });
        if ($('timelineLabelInput')) $('timelineLabelInput').value = '';
        renderTimeline();
      });
    }
    if ($('btnClearTimeline')) {
      $('btnClearTimeline').addEventListener('click', () => {
        showTimelineError('');
        timelineSnapshots = [];
        renderTimeline();
      });
    }
    if ($('btnTimelineUpload') && $('timelineFileInput')) {
      $('btnTimelineUpload').addEventListener('click', () => $('timelineFileInput').click());
      $('timelineFileInput').addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          $('timelineCodeInput').value = String(reader.result || '');
          if (!$('timelineLabelInput').value.trim()) {
            $('timelineLabelInput').value = file.name.replace(/\.[^.]+$/, '');
          }
        };
        reader.readAsText(file);
        e.target.value = '';
      });
    }
    if ($('btnTimelineAdd')) {
      $('btnTimelineAdd').addEventListener('click', async () => {
        showTimelineError('');
        if (timelineSnapshots.length >= PoB2Timeline.MAX_SNAPSHOTS) {
          showTimelineError(`Maximum ${PoB2Timeline.MAX_SNAPSHOTS} snapshots reached. Remove one first.`);
          return;
        }
        const raw = ($('timelineCodeInput')?.value || '').trim();
        if (!raw) {
          showTimelineError('Paste a PoB2 share code / XML or upload a file first.');
          return;
        }
        try {
          const resolved = await PoB2Decoder.resolvePobInput(raw);
          const parsed = PoB2Decoder.decodeAndParse(resolved);
          const lbl = ($('timelineLabelInput')?.value || '').trim();
          const metrics = PoB2Timeline.extractSnapshotMetrics(parsed, lbl || undefined);
          timelineSnapshots.push({ id: `snap_${Date.now()}`, label: metrics.label, metrics, build: parsed });
          $('timelineCodeInput').value = '';
          $('timelineLabelInput').value = '';
          renderTimeline();
        } catch (err) {
          showTimelineError(err.message || String(err));
        }
      });
    }

    // Live Headless PoB2 Engine Bridge (In-Browser WASM Default + Optional HTTP Override)
    function updateLiveProgress(evt) {
      const wrap = $('liveEngineProgress');
      const msgEl = $('liveEngineProgressMsg');
      const pctEl = $('liveEngineProgressPct');
      const fillEl = $('liveEngineProgressFill');
      if (!wrap) return;
      if (!evt) {
        wrap.hidden = true;
        return;
      }
      wrap.hidden = false;
      const pct = Math.max(0, Math.min(100, Number(evt.percent) || 0));
      if (msgEl && evt.message) msgEl.textContent = evt.message;
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (fillEl) fillEl.style.width = `${pct}%`;
    }

    function refreshEngineStatusUi() {
      if (!globalThis.PoB2LiveEngine) return;
      const cfg = PoB2LiveEngine.getConfig();
      const mode = PoB2LiveEngine.getMode();
      const wasmReady = PoB2LiveEngine.isWasmReady();
      const dot = $('engineStatusDot');
      if (dot) dot.classList.toggle('is-connected', mode === 'http' || wasmReady || mode === 'wasm');

      const renderBadge = $('renderModalBadge');
      const hasHostedWorker = Boolean(PoB2LiveEngine.HOSTED_AWS_ENDPOINT);
      const isRenderActive = hasHostedWorker && cfg.endpoint === PoB2LiveEngine.HOSTED_AWS_ENDPOINT;
      if (renderBadge) {
        renderBadge.textContent = isRenderActive ? 'Active' : hasHostedWorker ? 'Standby' : 'Unavailable';
        renderBadge.className = isRenderActive ? 'tag-chip tag-safe' : 'tag-chip';
      }
      if ($('btnUseRenderWorker')) $('btnUseRenderWorker').disabled = isRenderActive || !hasHostedWorker;
      if ($('btnTestRenderQuick')) $('btnTestRenderQuick').disabled = !hasHostedWorker;
      if ($('btnSwitchToWasmQuick')) $('btnSwitchToWasmQuick').hidden = !isRenderActive;
      const badge = $('wasmModalBadge');
      if (badge) {
        if (mode === 'http') {
          badge.textContent = 'Overridden by HTTP';
          badge.className = 'tag-chip tag-mode';
        } else if (wasmReady) {
          badge.textContent = 'Loaded & Ready';
          badge.className = 'tag-chip tag-safe';
        } else {
          badge.textContent = 'Default (Ready on Click)';
          badge.className = 'tag-chip tag-safe';
        }
      }

      const desc = $('liveEngineStatusDesc');
      if (desc) {
        if (mode === 'http') {
          desc.innerHTML = `External HTTP worker active: <code>${escapeHtml(cfg.endpoint)}</code>. Click <strong>Run Live Calc</strong> to fetch per-skill <code>--groups</code> DPS and What-If gains.`;
        } else if (wasmReady) {
          desc.innerHTML = '<strong>In-Browser PoB2 WASM Engine loaded</strong> (cached locally). Click <strong>Run Live Calc</strong> for instant per-skill <code>--groups</code> TotalDPS vs. CombinedDPS, live-vs-XML deltas, and What-If simulations.';
        } else {
          desc.innerHTML = 'In-Browser WASM Engine ready (zero server, zero config). Click <strong>Run Live Calc</strong> to run real <code>PathOfBuilding-PoE2</code> calculations locally (~4.7 MB download, cached after first run).';
        }
      }
    }

    function openEngineModal() {
      if (!globalThis.PoB2LiveEngine || !$('engineSettingsModal')) return;
      const cfg = PoB2LiveEngine.getConfig();
      $('engineEndpointInput').value = cfg.endpoint;
      $('engineTokenInput').value = cfg.token;
      $('engineTestResult').textContent = '';
      if ($('engineAdvancedDetails')) {
        $('engineAdvancedDetails').open = Boolean(cfg.endpoint);
      }
      refreshEngineStatusUi();
      $('engineSettingsModal').hidden = false;
    }

    function closeEngineModal() {
      if ($('engineSettingsModal')) $('engineSettingsModal').hidden = true;
    }

    if ($('btnOpenEngineSettings')) $('btnOpenEngineSettings').addEventListener('click', openEngineModal);
    if ($('btnConfigureLiveFromTab')) $('btnConfigureLiveFromTab').addEventListener('click', openEngineModal);
    if ($('btnCloseEngineModal')) $('btnCloseEngineModal').addEventListener('click', closeEngineModal);
    if ($('engineSettingsModal')) {
      $('engineSettingsModal').addEventListener('click', (e) => {
        if (e.target === $('engineSettingsModal')) closeEngineModal();
      });
    }

    if ($('btnPreloadWasm')) {
      $('btnPreloadWasm').addEventListener('click', async () => {
        const resEl = $('engineTestResult');
        const btn = $('btnPreloadWasm');
        btn.disabled = true;
        resEl.style.color = '#9c9689';
        resEl.textContent = 'Initializing PoB2 WASM Engine…';
        try {
          const info = await PoB2LiveEngine.initWasm((evt) => {
            resEl.textContent = `${evt.message} (${evt.percent}%)`;
            updateLiveProgress(evt);
          });
          resEl.style.color = '#8ee0b2';
          resEl.textContent = `PoB2 WASM Engine ready (${(info.bootMs / 1000).toFixed(1)}s${info.cached ? ', from browser cache' : ', cached for future visits'}).`;
          refreshEngineStatusUi();
          setTimeout(() => updateLiveProgress(null), 1500);
        } catch (err) {
          resEl.style.color = '#f4a4a1';
          resEl.textContent = err.message || String(err);
        } finally {
          btn.disabled = false;
        }
      });
    }

    if ($('btnClearWasmCache')) {
      $('btnClearWasmCache').addEventListener('click', async () => {
        const resEl = $('engineTestResult');
        await PoB2LiveEngine.clearWasmCache();
        refreshEngineStatusUi();
        resEl.style.color = '#9c9689';
        resEl.textContent = 'Local WASM cache cleared. The data pack will re-download on next Live Calc.';
      });
    }

    if ($('btnUseRenderWorker')) {
      $('btnUseRenderWorker').addEventListener('click', () => {
        const url = PoB2LiveEngine.HOSTED_AWS_ENDPOINT;
        PoB2LiveEngine.saveConfig(url, '');
        if (PoB2LiveEngine.warmUp) PoB2LiveEngine.warmUp(url);
        if ($('engineEndpointInput')) $('engineEndpointInput').value = url;
        if ($('engineTokenInput')) $('engineTokenInput').value = '';
        refreshEngineStatusUi();
        const resEl = $('engineTestResult');
        resEl.style.color = '#8ee0b2';
        resEl.textContent = 'Switched to Hosted AWS LuaJIT Server. The first calculation may take longer while PoB starts.';
      });
    }

    if ($('btnSwitchToWasmQuick')) {
      $('btnSwitchToWasmQuick').addEventListener('click', () => {
        PoB2LiveEngine.saveConfig('', '');
        if ($('engineEndpointInput')) $('engineEndpointInput').value = '';
        if ($('engineTokenInput')) $('engineTokenInput').value = '';
        refreshEngineStatusUi();
        const resEl = $('engineTestResult');
        resEl.style.color = '#8ee0b2';
        resEl.textContent = 'Switched back to 100% local In-Browser WASM Engine (Default).';
      });
    }

    if ($('btnTestRenderQuick')) {
      $('btnTestRenderQuick').addEventListener('click', async () => {
        const resEl = $('engineTestResult');
        resEl.style.color = '#9c9689';
        resEl.textContent = 'Checking the AWS worker /health…';
        const res = await PoB2LiveEngine.testConnection(PoB2LiveEngine.HOSTED_AWS_ENDPOINT, '');
        if (res.ok) {
          resEl.style.color = '#8ee0b2';
          const d = res.data || {};
          const commits = [d.pob2_commit_short && `calc:${d.pob2_commit_short}`, d.workbench_pob2_commit && `wb:${String(d.workbench_pob2_commit).slice(0, 7)}`].filter(Boolean).join(' · ');
          const warm = d.daemon_alive || d.workbench_daemon_alive ? 'warm' : 'idle';
          const hits = Number.isFinite(d.cache_hits) ? ` (${d.cache_hits} hits)` : '';
          const up = Number.isFinite(d.uptime_sec) ? ` · up ${Math.floor(d.uptime_sec / 60)}m` : '';
          const wu = d.warmup && d.warmup.state ? ` · warmup ${d.warmup.state}` : '';
          resEl.textContent = `AWS LuaJIT Online: ${d.engine || 'PathOfBuilding-PoE2'} (${commits || 'ok'} · daemon ${warm}${wu} · cache ${d.cached_builds ?? 0}${hits}${up})`;
        } else {
          resEl.style.color = '#f4a4a1';
          resEl.textContent = res.error;
        }
      });
    }

    if ($('btnSaveEngineSettings')) {
      $('btnSaveEngineSettings').addEventListener('click', () => {
        PoB2LiveEngine.saveConfig($('engineEndpointInput').value, $('engineTokenInput').value);
        refreshEngineStatusUi();
        $('engineTestResult').style.color = '#8ee0b2';
        $('engineTestResult').textContent = 'External worker override saved in this browser.';
      });
    }

    if ($('btnClearEngineSettings')) {
      $('btnClearEngineSettings').addEventListener('click', () => {
        PoB2LiveEngine.saveConfig('', '');
        $('engineEndpointInput').value = '';
        $('engineTokenInput').value = '';
        refreshEngineStatusUi();
        $('engineTestResult').style.color = '#8ee0b2';
        $('engineTestResult').textContent = 'Switched back to zero-config In-Browser WASM Engine.';
      });
    }

    if ($('btnTestEngineConn')) {
      $('btnTestEngineConn').addEventListener('click', async () => {
        const resEl = $('engineTestResult');
        resEl.style.color = '#9c9689';
        resEl.textContent = 'Testing /health...';
        const res = await PoB2LiveEngine.testConnection($('engineEndpointInput').value, $('engineTokenInput').value);
        if (res.ok) {
          resEl.style.color = '#8ee0b2';
          const d = res.data || {};
          const commits = [d.pob2_commit_short && `calc:${d.pob2_commit_short}`, d.workbench_pob2_commit && `wb:${String(d.workbench_pob2_commit).slice(0, 7)}`].filter(Boolean).join(' · ');
          resEl.textContent = `Connected: ${d.engine || 'PoB2 Worker'} (${commits || d.status || 'ok'} · cache ${d.cached_builds ?? 0})`;
        } else {
          resEl.style.color = '#f4a4a1';
          resEl.textContent = res.error;
        }
      });
    }

    let lastLiveCalcData = null;

    if ($('btnRunLiveCalc')) {
      $('btnRunLiveCalc').addEventListener('click', async () => {
        const errEl = $('liveEngineError');
        const resWrap = $('liveEngineResults');
        errEl.hidden = true;
        errEl.textContent = '';

        if (!currentBuild?.raw_xml) {
          errEl.hidden = false;
          errEl.textContent = 'Decode a build first before running Live Calc.';
          return;
        }

        const btn = $('btnRunLiveCalc');
        const origLabel = btn.textContent;
        btn.disabled = true;
        btn.textContent = PoB2LiveEngine.getMode() === 'wasm' && !PoB2LiveEngine.isWasmReady()
          ? 'Loading WASM…'
          : 'Calculating…';

        const generation = buildGeneration;
        try {
          const whatIfMods = ($('whatIfInput')?.value || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);

          const data = await PoB2LiveEngine.runLiveCalculation(currentBuild.raw_xml, {
            mode: currentMode,
            whatIfMods,
            includeGroups: true,
            includeFlasksOff: true,
            onProgress: (evt) => {
              updateLiveProgress(evt);
              if (evt.stage === 'boot') btn.textContent = 'Booting PoB2…';
            },
          });

          refreshEngineStatusUi();
          if (generation !== buildGeneration) {
            // A different build was loaded while this one calculated; don't render its numbers.
            updateLiveProgress(null);
            return;
          }
          if (data.flasks_off_defences) {
            currentBuild._wasmFlasksOffDefences = data.flasks_off_defences;
            renderBossReadiness();
          }

          const { fmtCompact, fmtNum } = PoB2Optimizer;
          resWrap.hidden = false;

          // Render --groups table
          const groups = data.groups || [];
          $('liveGroupsTable').querySelector('tbody').innerHTML = groups.length
            ? groups
                .map(
                  (g) => `
                <tr>
                  <td class="num">${escapeHtml(g.sub_count > 1 && g.active ? `${g.xml_index ?? g.group}.${g.active}` : (g.xml_index ?? g.group))}</td>
                  <td><strong>${escapeHtml(g.skill)}</strong></td>
                  <td><span class="tag-chip ${g.show_average ? 'tag-mode' : 'tag-safe'}">${g.show_average ? 'Per-Use (showAverage)' : 'Sustained'}</span></td>
                  <td class="num">${fmtCompact(g.total_dps)}</td>
                  <td class="num">${fmtCompact(g.combined_dps)}</td>
                  <td class="num">${fmtNum(g.average_damage, 0)}</td>
                  <td class="num">${fmtNum(g.speed, 2)}/s</td>
                </tr>`
                )
                .join('')
            : '<tr><td colspan="7">No active skill groups returned by engine.</td></tr>';

          // Render live-vs-XML defence deltas
          const deltas = PoB2LiveEngine.computeLiveVsXmlDeltas(currentBuild.stats, data.defences_live || {});
          $('liveDefenceDeltas').innerHTML = deltas
            .map((d) => {
              const sign = d.delta > 0 ? '+' : '';
              const color = d.delta > 0 ? '#8ee0b2' : d.delta < 0 ? '#f4a4a1' : '#9c9689';
              return `
              <div class="metric-box">
                <div class="k">${escapeHtml(d.label)}</div>
                <div class="v">${fmtCompact(d.liveVal)}</div>
                <div class="s" style="color:${color}">vs XML: ${sign}${d.pct.toFixed(1)}%</div>
              </div>`;
            })
            .join('');

          // Render What-If results
          const whatIfs = data.what_if_results || [];
          $('liveWhatIfList').innerHTML = whatIfs.length
            ? whatIfs
                .map(
                  (w) => `
                <div class="diag-item sev-${w.dps_delta_pct >= 0 ? 'ok' : 'warning'}">
                  <div class="diag-title">${w.combined ? '<span class="tag-chip tag-mode" style="margin-right:0.4rem">Combined</span>' : ''}${escapeHtml(w.label)}</div>
                  <div class="diag-detail">DPS: ${w.dps_delta_pct >= 0 ? '+' : ''}${Number(w.dps_delta_pct).toFixed(2)}% (${fmtCompact(w.new_dps)}) · EHP: ${w.ehp_delta_pct >= 0 ? '+' : ''}${Number(w.ehp_delta_pct).toFixed(2)}% (${fmtCompact(w.new_ehp)})${Number.isFinite(w.phys_max_hit_delta_pct) ? ` · Phys Max: ${w.phys_max_hit_delta_pct >= 0 ? '+' : ''}${Number(w.phys_max_hit_delta_pct).toFixed(2)}%` : ''}${Number.isFinite(w.chaos_max_hit_delta_pct) ? ` · Chaos Max: ${w.chaos_max_hit_delta_pct >= 0 ? '+' : ''}${Number(w.chaos_max_hit_delta_pct).toFixed(2)}%` : ''}</div>
                </div>`
                )
                .join('')
            : '<div class="diag-item sev-info"><div class="diag-detail" style="margin-top:0">Add custom modifier lines above and click Run Live Calc to test exact PoB2 What-If gains.</div></div>';

          lastLiveCalcData = data;
          if ($('liveCalcMeta')) {
            const modeLabel = PoB2LiveEngine.getMode() === 'http' ? 'Native LuaJIT HTTP Worker' : 'In-Browser WASM Engine';
            $('liveCalcMeta').textContent = `Calculated via ${modeLabel} · ${groups.length} skill row${groups.length === 1 ? '' : 's'}${whatIfs.length ? ` · ${whatIfs.length} What-If result${whatIfs.length === 1 ? '' : 's'}` : ''}`;
          }

          // Render Flasks & Charms OFF stress-test strip
          const foWrap = $('liveFlasksOffWrap');
          const foGrid = $('liveFlasksOffGrid');
          if (foWrap && foGrid) {
            const fo = data.flasks_off_defences;
            const liveDef = data.defences_live || {};
            if (fo && Object.keys(fo).length) {
              foWrap.hidden = false;
              const foKeys = [
                { key: 'TotalEHP', label: 'Total EHP (Off)' },
                { key: 'PhysicalMaximumHitTaken', label: 'Phys Max (Off)' },
                { key: 'FireMaximumHitTaken', label: 'Fire Max (Off)' },
                { key: 'ColdMaximumHitTaken', label: 'Cold Max (Off)' },
                { key: 'LightningMaximumHitTaken', label: 'Light Max (Off)' },
                { key: 'ChaosMaximumHitTaken', label: 'Chaos Max (Off)' },
              ];
              foGrid.innerHTML = foKeys
                .map(({ key, label }) => {
                  const onVal = Number(liveDef[key] || 0);
                  const offVal = Number(fo[key] || 0);
                  const pct = onVal > 0 ? ((offVal - onVal) / onVal) * 100 : 0;
                  const sign = pct > 0 ? '+' : '';
                  const color = pct <= -20 ? '#f4a4a1' : pct < -2 ? '#f0cf7b' : '#8ee0b2';
                  return `
                  <div class="metric-box">
                    <div class="k">${escapeHtml(label)}</div>
                    <div class="v">${fmtCompact(offVal)}</div>
                    <div class="s" style="color:${color}">vs On: ${sign}${pct.toFixed(1)}%</div>
                  </div>`;
                })
                .join('');
            } else {
              foWrap.hidden = true;
            }
          }

          setTimeout(() => updateLiveProgress(null), 1200);
        } catch (err) {
          updateLiveProgress(null);
          if (generation !== buildGeneration) return;
          errEl.hidden = false;
          errEl.textContent = err.message || String(err);
        } finally {
          btn.disabled = false;
          btn.textContent = origLabel;
        }
      });
    }

    if ($('whatIfInput')) {
      try {
        const savedWhatIf = localStorage.getItem('pob2_studio_whatif_v1');
        if (savedWhatIf) $('whatIfInput').value = savedWhatIf;
      } catch (_) {}
      $('whatIfInput').addEventListener('input', (e) => {
        try {
          localStorage.setItem('pob2_studio_whatif_v1', e.target.value);
        } catch (_) {}
      });
    }

    if ($('whatIfPresets') && $('whatIfInput')) {
      $('whatIfPresets').addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        const input = $('whatIfInput');
        if (btn.id === 'btnClearWhatIf') {
          input.value = '';
          input.dispatchEvent(new Event('input'));
          input.focus();
          return;
        }
        const mod = btn.dataset.whatif;
        if (!mod) return;
        const lines = input.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (!lines.includes(mod)) {
          lines.push(mod);
          input.value = lines.join('\n');
          input.dispatchEvent(new Event('input'));
        }
        input.focus();
      });
    }

    if ($('btnCopyLiveMd')) {
      $('btnCopyLiveMd').addEventListener('click', async () => {
        if (!lastLiveCalcData || !currentBuild) return;
        const { fmtCompact, fmtNum } = PoB2Optimizer;
        const lines = [
          `## Live PoB2 Calculation — ${[currentBuild.character?.ascendancy || currentBuild.character?.class, currentBuild.character?.level && 'Lv ' + currentBuild.character.level].filter(Boolean).join(' ') || 'Build'}`,
          '',
          '### Per-Skill `--groups` Breakdown',
          '| Grp | Skill | Type | TotalDPS | CombinedDPS | Avg Hit | Speed |',
          '| --- | --- | --- | ---: | ---: | ---: | ---: |',
          ...(lastLiveCalcData.groups || []).map((g) => {
            const grp = g.sub_count > 1 && g.active ? `${g.xml_index ?? g.group}.${g.active}` : String(g.xml_index ?? g.group);
            const typ = g.show_average ? 'Per-Use' : 'Sustained';
            return `| ${grp} | ${g.skill} | ${typ} | ${fmtCompact(g.total_dps)} | ${fmtCompact(g.combined_dps)} | ${fmtNum(g.average_damage, 0)} | ${fmtNum(g.speed, 2)}/s |`;
          }),
        ];
        if (lastLiveCalcData.defences_live) {
          const deltas = PoB2LiveEngine.computeLiveVsXmlDeltas(currentBuild.stats, lastLiveCalcData.defences_live);
          lines.push('', '### Live vs. XML Defences', ...deltas.map((d) => `- **${d.label}**: ${fmtCompact(d.liveVal)} (${d.delta >= 0 ? '+' : ''}${d.pct.toFixed(1)}% vs XML)`));
        }
        if (lastLiveCalcData.flasks_off_defences && lastLiveCalcData.defences_live) {
          const fo = lastLiveCalcData.flasks_off_defences;
          const on = lastLiveCalcData.defences_live;
          const pct = (k) => (Number(on[k]) > 0 ? `${(((Number(fo[k]) - Number(on[k])) / Number(on[k])) * 100).toFixed(1)}%` : '0.0%');
          lines.push(
            '',
            '### Flasks & Charms OFF Stress-Test',
            `- **Total EHP**: ${fmtCompact(fo.TotalEHP)} (${pct('TotalEHP')} vs On)`,
            `- **Phys Max Hit**: ${fmtCompact(fo.PhysicalMaximumHitTaken)} (${pct('PhysicalMaximumHitTaken')} vs On)`,
            `- **Chaos Max Hit**: ${fmtCompact(fo.ChaosMaximumHitTaken)} (${pct('ChaosMaximumHitTaken')} vs On)`
          );
        }
        if ((lastLiveCalcData.what_if_results || []).length) {
          lines.push(
            '',
            '### What-If Modifier Gains',
            ...lastLiveCalcData.what_if_results.map(
              (w) => `- **${w.combined ? '[Combined] ' : ''}${w.label}**: DPS ${w.dps_delta_pct >= 0 ? '+' : ''}${Number(w.dps_delta_pct).toFixed(2)}% (${fmtCompact(w.new_dps)}) · EHP ${w.ehp_delta_pct >= 0 ? '+' : ''}${Number(w.ehp_delta_pct).toFixed(2)}% (${fmtCompact(w.new_ehp)})`
            )
          );
        }
        try {
          await navigator.clipboard.writeText(lines.join('\n') + '\n');
          if ($('liveCopyStatus')) {
            $('liveCopyStatus').textContent = 'Copied Markdown!';
            setTimeout(() => { if ($('liveCopyStatus')) $('liveCopyStatus').textContent = ''; }, 2200);
          }
        } catch (err) {
          if ($('liveCopyStatus')) $('liveCopyStatus').textContent = 'Copy failed';
        }
      });
    }

    refreshEngineStatusUi();

    window.addEventListener('hashchange', handleHashNavigation);
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    renderRecentBuilds();
    populateCompareRecentSelects();

    try {
      const loadedFromHash = await handleHashNavigation();
      if (loadedFromHash) return;

      const params = new URLSearchParams(window.location.search);
      if (params.get('compare') === 'sample') {
        loadSampleCompare();
        return;
      }
      if (params.get('sample') === '1') {
        const code = PoB2SampleBuild.getShareCode();
        await loadBuildFromText(code);
        const tab = params.get('tab');
        if (tab) {
          const btn = document.querySelector(`.tab-btn[data-tab="${CSS.escape(tab)}"]`);
          if (btn) btn.click();
        }
      }
    } catch (err) {
      // A malformed #hash or ?tab= must not leave the page half-initialised.
      console.warn('Startup link handling failed:', err);
      showError('Could not open the build from this link. Paste the PoB2 code directly.');
    }
  });
})();
