/**
 * PoB2 AutoConfig Intelligence — Review & Profile Comparison UI
 *
 * Connects to the LuaJIT AutoConfig worker (/autoconfig/{inspect,plan,apply,compare,export}),
 * renders active-scope evidence tooltips, fullDPS inflation audits, 5-profile comparisons,
 * per-setting user locks/overrides, and native ConfigSet export (XML + Base64url share code).
 */

(function (global) {
  'use strict';

  const PROFILE_LABELS = {
    baseline: 'Baseline',
    mapping: 'Mapping',
    sustained_boss: 'Sustained Boss',
    burst: 'Burst',
    defensive: 'Defensive',
  };

  let currentBuild = null;
  // Bumped on every build load (which also clears results); stale responses are dropped.
  let buildGeneration = 0;
  let inspectData = null;
  let planData = null;
  let compareData = null;
  let applyData = null;
  let exportData = null;
  let selectedProfile = 'sustained_boss';

  // Per-profile user locks & overrides: { [profileId]: { [var]: value } }
  let userLocks = {};
  let userOverrides = {};

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '—';
    if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
    if (Math.abs(v) >= 10_000) return `${(v / 1_000).toFixed(1)}k`;
    return Math.round(v).toLocaleString();
  }

  function fmtPct(p) {
    const v = Number(p);
    if (!Number.isFinite(v)) return '0.0%';
    const sign = v > 0 ? '+' : '';
    return `${sign}${v.toFixed(1)}%`;
  }

  function getBuildXmlPayload() {
    if (!currentBuild) throw new Error('Load a PoB2 build first.');
    if (currentBuild.raw_xml && currentBuild.raw_xml.includes('<PathOfBuilding')) {
      return { xml: currentBuild.raw_xml };
    }
    if (currentBuild.normalized_code) {
      return { code: currentBuild.normalized_code };
    }
    throw new Error('Current build does not contain raw XML or a share code.');
  }

  function setStatus(msg, isError) {
    const el = $('autoconfigStatus');
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || '';
    el.classList.toggle('is-error', Boolean(isError));
  }

  function setBusy(busy) {
    ['btnAutoConfigRun', 'btnAutoConfigApply', 'btnAutoConfigExport', 'btnAutoConfigResetLocks'].forEach((id) => {
      const btn = $(id);
      if (btn) btn.disabled = Boolean(busy);
    });
  }

  function statusBadgeClass(status) {
    switch (status) {
      case 'enable':
      case 'set-value':
        return 'ac-badge ac-badge-enable';
      case 'disable':
        return 'ac-badge ac-badge-disable';
      case 'already-native':
        return 'ac-badge ac-badge-native';
      case 'conditional':
        return 'ac-badge ac-badge-cond';
      case 'conflict':
        return 'ac-badge ac-badge-conflict';
      default:
        return 'ac-badge ac-badge-unknown';
    }
  }

  function formatEvidenceTooltip(evidenceList, reason) {
    const parts = [];
    if (reason) parts.push(reason);
    if (Array.isArray(evidenceList) && evidenceList.length > 0) {
      parts.push('--- Evidence ---');
      for (const item of evidenceList) {
        parts.push(`[${String(item.role || 'info').toUpperCase()}] ${item.origin || ''}: ${item.detail || ''}`);
      }
    }
    return parts.join('\n');
  }

  function renderFullDpsAudit() {
    const wrap = $('autoconfigFullDpsAudit');
    if (!wrap) return;
    const audit = (planData && planData.full_dps_audit) || (inspectData && inspectData.evidence && inspectData.evidence.full_dps_audit);
    if (!audit) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    if (audit.inflated) {
      wrap.className = 'ac-audit-banner is-warning';
      wrap.innerHTML = `
        <strong>FullDPS Inflation Warning (${escapeHtml(audit.included_count)} active groups included)</strong>
        <p>${escapeHtml(audit.warning || '')}</p>
        <div class="ac-audit-chips">
          ${(audit.competing_spammed_skills || []).length ? `<span><strong>Competing Active:</strong> ${escapeHtml(audit.competing_spammed_skills.join(', '))}</span>` : ''}
          ${(audit.finishers_and_cooldowns || []).length ? `<span><strong>Finishers/CD:</strong> ${escapeHtml(audit.finishers_and_cooldowns.join(', '))}</span>` : ''}
          ${(audit.triggered_skills || []).length ? `<span><strong>Triggered:</strong> ${escapeHtml(audit.triggered_skills.join(', '))}</span>` : ''}
          ${(audit.persistent_or_heralds || []).length ? `<span><strong>Heralds/Buffs:</strong> ${escapeHtml(audit.persistent_or_heralds.join(', '))}</span>` : ''}
        </div>
      `;
    } else {
      wrap.className = 'ac-audit-banner is-ok';
      wrap.innerHTML = `<strong>FullDPS Audit Clean:</strong> ${escapeHtml(audit.included_count)} active group(s) flagged <code>includeInFullDPS</code> with no competing spammed skills detected.`;
    }
  }

  function renderProfileComparison() {
    const tbody = $('autoconfigCompareTableBody');
    if (!tbody) return;
    if (!compareData || !Array.isArray(compareData.profiles)) {
      tbody.innerHTML = '<tr><td colspan="7" class="panel-note">Run AutoConfig Analysis to compare all 5 native ConfigSet profiles against your imported build.</td></tr>';
      return;
    }

    const imp = compareData.imported || {};
    const impDef = imp.defences || {};
    const rows = [];

    rows.push(`
      <tr class="ac-row-imported">
        <td><strong>Imported (ConfigSet #1)</strong> <span class="ac-badge ac-badge-native">Preserved</span></td>
        <td class="num">${fmtNum(imp.combined_dps)}</td>
        <td class="num">—</td>
        <td class="num">${fmtNum(impDef.TotalEHP)}</td>
        <td class="num">—</td>
        <td class="num">${fmtNum(impDef.PhysicalMaximumHitTaken)}</td>
        <td class="num">0</td>
      </tr>
    `);

    for (const pr of compareData.profiles) {
      const s = pr.summary || {};
      const d = s.defences || {};
      const vs = pr.vs_imported || {};
      const dpsPct = vs.combined_dps ? vs.combined_dps.pct : 0;
      const ehpPct = vs.total_ehp ? vs.total_ehp.pct : 0;
      const isSelected = pr.id === selectedProfile;

      rows.push(`
        <tr class="ac-profile-row ${isSelected ? 'is-selected' : ''}" data-profile-id="${escapeHtml(pr.id)}">
          <td>
            <button type="button" class="ac-profile-select-btn" data-select-profile="${escapeHtml(pr.id)}">
              ${escapeHtml(pr.title || pr.id)}
            </button>
          </td>
          <td class="num">${fmtNum(s.combined_dps)}</td>
          <td class="num ${dpsPct > 0 ? 'delta-pos' : dpsPct < 0 ? 'delta-neg' : ''}">${fmtPct(dpsPct)}</td>
          <td class="num">${fmtNum(d.TotalEHP)}</td>
          <td class="num ${ehpPct > 0 ? 'delta-pos' : ehpPct < 0 ? 'delta-neg' : ''}">${fmtPct(ehpPct)}</td>
          <td class="num">${fmtNum(d.PhysicalMaximumHitTaken)}</td>
          <td class="num">${Number(pr.conflict_count || 0)}</td>
        </tr>
      `);
    }

    tbody.innerHTML = rows.join('');
    tbody.querySelectorAll('[data-select-profile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedProfile = btn.getAttribute('data-select-profile');
        renderProfileTabs();
        renderProfileComparison();
        renderDecisionsTable();
      });
    });
  }

  function renderProfileTabs() {
    const bar = $('autoconfigProfileTabs');
    if (!bar) return;
    bar.querySelectorAll('[data-ac-profile]').forEach((btn) => {
      const pid = btn.getAttribute('data-ac-profile');
      const active = pid === selectedProfile;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderDecisionsTable() {
    const tbody = $('autoconfigDecisionsBody');
    const titleEl = $('autoconfigSelectedTitle');
    const descEl = $('autoconfigSelectedDesc');
    if (!tbody) return;

    const prof = planData && Array.isArray(planData.profiles)
      ? planData.profiles.find((p) => p.id === selectedProfile)
      : null;

    if (!prof) {
      tbody.innerHTML = '<tr><td colspan="7" class="panel-note">No plan loaded yet.</td></tr>';
      return;
    }

    if (titleEl) titleEl.textContent = prof.title || selectedProfile;
    if (descEl) descEl.textContent = prof.description || '';

    const entries = Object.values(prof.decisions || {}).sort((a, b) => {
      const aQuest = String(a.var || '').startsWith('quest') ? 1 : 0;
      const bQuest = String(b.var || '').startsWith('quest') ? 1 : 0;
      if (aQuest !== bQuest) return aQuest - bQuest;
      return String(a.var || '').localeCompare(String(b.var || ''));
    });

    const pLocks = userLocks[selectedProfile] || {};
    const rows = entries.map((d) => {
      const isQuest = String(d.var || '').startsWith('quest');
      const isLocked = Object.prototype.hasOwnProperty.call(pLocks, d.var);
      const tip = formatEvidenceTooltip(d.evidence, d.reason);
      const impDisplay = d.imported_value === undefined || d.imported_value === null
        ? `<span class="panel-note">${escapeHtml(d.imported_state || 'missing')}</span>`
        : `<code>${escapeHtml(String(d.imported_value))}</code>`;

      const valDisplay = d.value === undefined || d.value === null ? '—' : String(d.value);

      let controlHtml = `<span class="panel-note">Quest (preserved)</span>`;
      if (!isQuest) {
        if (d.type === 'check' || typeof d.value === 'boolean') {
          const checked = Boolean(isLocked ? pLocks[d.var] : d.value);
          controlHtml = `
            <label class="ac-lock-ctl" title="Lock this setting to preserve your choice during re-planning">
              <input type="checkbox" class="ac-lock-cb" data-var="${escapeHtml(d.var)}" ${isLocked ? 'checked' : ''} />
              Lock
            </label>
            <select class="ac-val-select" data-var="${escapeHtml(d.var)}" data-vtype="boolean">
              <option value="true" ${checked ? 'selected' : ''}>true</option>
              <option value="false" ${!checked ? 'selected' : ''}>false</option>
            </select>
          `;
        } else {
          const curVal = isLocked ? pLocks[d.var] : (d.value == null ? '' : d.value);
          controlHtml = `
            <label class="ac-lock-ctl" title="Lock this setting to preserve your choice during re-planning">
              <input type="checkbox" class="ac-lock-cb" data-var="${escapeHtml(d.var)}" ${isLocked ? 'checked' : ''} />
              Lock
            </label>
            <input type="text" class="ac-val-input" data-var="${escapeHtml(d.var)}" data-vtype="${escapeHtml(d.type || 'string')}" value="${escapeHtml(String(curVal))}" />
          `;
        }
      }

      const evCount = Array.isArray(d.evidence) ? d.evidence.length : 0;

      return `
        <tr class="${isLocked ? 'ac-row-locked' : ''}">
          <td>
            <div class="ac-var-label">${escapeHtml(d.label || d.var)}</div>
            <div class="ac-var-key"><code>${escapeHtml(d.var)}</code> &middot; ${escapeHtml(d.section || '')}</div>
          </td>
          <td><span class="${statusBadgeClass(d.status)}">${escapeHtml(d.status || 'unknown')}</span></td>
          <td>${impDisplay}</td>
          <td><code>${escapeHtml(valDisplay)}</code></td>
          <td><span class="ac-conf ac-conf-${escapeHtml(d.confidence || 'low')}">${escapeHtml(d.confidence || 'low')}</span></td>
          <td>
            <span class="ac-evidence-tip" title="${escapeHtml(tip)}" tabindex="0">
              ${evCount} source${evCount === 1 ? '' : 's'} &#9432;
            </span>
            <div class="ac-reason-line">${escapeHtml(d.reason || '')}</div>
          </td>
          <td class="ac-override-cell">${controlHtml}</td>
        </tr>
      `;
    });

    tbody.innerHTML = rows.join('');

    // Wire lock/override listeners
    tbody.querySelectorAll('.ac-lock-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const varName = cb.getAttribute('data-var');
        const row = cb.closest('tr');
        const valEl = row && row.querySelector('.ac-val-select, .ac-val-input');
        if (!userLocks[selectedProfile]) userLocks[selectedProfile] = {};
        if (cb.checked) {
          userLocks[selectedProfile][varName] = parseControlValue(valEl);
        } else {
          delete userLocks[selectedProfile][varName];
        }
        row && row.classList.toggle('ac-row-locked', cb.checked);
      });
    });

    tbody.querySelectorAll('.ac-val-select, .ac-val-input').forEach((el) => {
      el.addEventListener('change', () => {
        const varName = el.getAttribute('data-var');
        const row = el.closest('tr');
        const lockCb = row && row.querySelector('.ac-lock-cb');
        if (lockCb) lockCb.checked = true;
        if (!userLocks[selectedProfile]) userLocks[selectedProfile] = {};
        userLocks[selectedProfile][varName] = parseControlValue(el);
        row && row.classList.add('ac-row-locked');
      });
    });
  }

  function parseControlValue(el) {
    if (!el) return null;
    const vtype = el.getAttribute('data-vtype') || 'string';
    const raw = String(el.value || '').trim();
    if (vtype === 'boolean') return raw === 'true';
    if (vtype === 'count' || vtype === 'countAllowZero' || vtype === 'integer' || vtype === 'float') {
      const n = Number(raw);
      return Number.isFinite(n) ? n : 0;
    }
    return raw;
  }

  function renderPerSettingDeltas() {
    const tbody = $('autoconfigDeltasBody');
    if (!tbody) return;
    const deltas = compareData && Array.isArray(compareData.per_setting_deltas) ? compareData.per_setting_deltas : [];
    if (!deltas.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="panel-note">Run comparison to inspect per-setting DPS and EHP impact.</td></tr>';
      return;
    }
    tbody.innerHTML = deltas.map((d) => `
      <tr>
        <td><strong>${escapeHtml(d.label || d.var)}</strong> <code>(${escapeHtml(d.var)})</code></td>
        <td><code>${escapeHtml(String(d.value))}</code></td>
        <td class="num ${d.dps_delta_pct > 0 ? 'delta-pos' : d.dps_delta_pct < 0 ? 'delta-neg' : ''}">${fmtPct(d.dps_delta_pct)}</td>
        <td class="num ${d.ehp_delta_pct > 0 ? 'delta-pos' : d.ehp_delta_pct < 0 ? 'delta-neg' : ''}">${fmtPct(d.ehp_delta_pct)}</td>
        <td class="num">${fmtNum(d.phys_max_hit_delta)}</td>
      </tr>
    `).join('');
  }

  function renderApplyResults() {
    const wrap = $('autoconfigApplyWrap');
    const tbody = $('autoconfigApplyGroupsBody');
    if (!wrap || !tbody) return;
    if (!applyData || !Array.isArray(applyData.groups)) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    tbody.innerHTML = applyData.groups.map((g) => `
      <tr class="${g.is_main ? 'ac-row-main' : ''}">
        <td>${escapeHtml(g.xml_index ?? g.group)}</td>
        <td><strong>${escapeHtml(g.skill)}</strong>${g.is_main ? ' <span class="ac-badge ac-badge-enable">Main</span>' : ''}</td>
        <td class="num">${fmtNum(g.total_dps)}</td>
        <td class="num">${fmtNum(g.combined_dps)}</td>
        <td class="num">${fmtNum(g.average_damage)}</td>
        <td class="num">${Number(g.speed || 0).toFixed(2)}</td>
      </tr>
    `).join('');
  }

  function renderExportBox() {
    const wrap = $('autoconfigExportWrap');
    const codeEl = $('autoconfigExportCode');
    if (!wrap || !codeEl) return;
    if (!exportData || !exportData.share_code) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    codeEl.value = exportData.share_code;
  }

  async function runFullAnalysis() {
    const generation = buildGeneration;
    try {
      setBusy(true);
      setStatus('Running native LuaJIT AutoConfig inspect, 5-profile plan, and comparison...', false);
      const base = getBuildXmlPayload();
      const opts = { locks: userLocks, overrides: userOverrides, profile: selectedProfile };

      const [ins, plan, cmp] = await Promise.all([
        global.PoB2LiveEngine.runAutoConfigInspect(base),
        global.PoB2LiveEngine.runAutoConfigPlan(base, opts),
        global.PoB2LiveEngine.runAutoConfigCompare(base, opts),
      ]);
      if (generation !== buildGeneration) return;

      inspectData = ins;
      planData = plan;
      compareData = cmp;

      renderFullDpsAudit();
      renderProfileTabs();
      renderProfileComparison();
      renderDecisionsTable();
      renderPerSettingDeltas();

      const totalOpts = ins && ins.catalogue ? ins.catalogue.total_options : 0;
      const questCount = plan ? plan.quest_count : 0;
      setStatus(`AutoConfig ready: ${totalOpts} native ConfigOptions discovered, ${questCount} quest inputs preserved, 5 profiles evaluated.`, false);
    } catch (err) {
      if (generation !== buildGeneration) return;
      setStatus(`AutoConfig failed: ${err && err.message ? err.message : err}`, true);
    } finally {
      setBusy(false);
    }
  }

  async function runApplySelected() {
    const generation = buildGeneration;
    try {
      setBusy(true);
      setStatus(`Applying ${PROFILE_LABELS[selectedProfile] || selectedProfile} ConfigSet and recalculating all active socket groups...`, false);
      const base = getBuildXmlPayload();
      const applied = await global.PoB2LiveEngine.runAutoConfigApply(base, {
        profile: selectedProfile,
        locks: userLocks,
        overrides: userOverrides,
        // profile_outputs (the other four profiles' summaries) has no consumer here; computing them
        // cost 10-30% of apply time on a 0.15-CPU worker. The Compare panel uses /autoconfig/compare.
        applyAllProfiles: false,
      });
      if (generation !== buildGeneration) return;
      applyData = applied;
      renderApplyResults();
      setStatus(`Applied ${PROFILE_LABELS[selectedProfile] || selectedProfile} (ConfigSet #${applyData.active_config_set_id}; ConfigSet #1 preserved untouched).`, false);
    } catch (err) {
      if (generation !== buildGeneration) return;
      setStatus(`Apply failed: ${err && err.message ? err.message : err}`, true);
    } finally {
      setBusy(false);
    }
  }

  async function runExportProfiles() {
    const generation = buildGeneration;
    try {
      setBusy(true);
      setStatus('Serializing native PoB2 XML with untouched ConfigSet #1 + 5 AutoConfig profiles...', false);
      const base = getBuildXmlPayload();
      const exported = await global.PoB2LiveEngine.runAutoConfigExport(base, {
        activeProfile: selectedProfile,
        locks: userLocks,
        overrides: userOverrides,
      });
      if (generation !== buildGeneration) return;
      exportData = exported;
      renderExportBox();
      setStatus(`Exported valid PoB2 XML (${(exportData.xml || '').length.toLocaleString()} bytes) + Base64url share code with ${(exportData.config_sets || []).length} native ConfigSets.`, false);
    } catch (err) {
      if (generation !== buildGeneration) return;
      setStatus(`Export failed: ${err && err.message ? err.message : err}`, true);
    } finally {
      setBusy(false);
    }
  }

  function wireEvents() {
    const runBtn = $('btnAutoConfigRun');
    if (runBtn) runBtn.addEventListener('click', runFullAnalysis);

    const applyBtn = $('btnAutoConfigApply');
    if (applyBtn) applyBtn.addEventListener('click', runApplySelected);

    const expBtn = $('btnAutoConfigExport');
    if (expBtn) expBtn.addEventListener('click', runExportProfiles);

    const resetBtn = $('btnAutoConfigResetLocks');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        userLocks = {};
        userOverrides = {};
        renderDecisionsTable();
        setStatus('Cleared all user locks and overrides. Click Analyze / Re-Plan to refresh.', false);
      });
    }

    const copyBtn = $('btnAutoConfigCopyCode');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        if (!exportData || !exportData.share_code) return;
        try {
          await navigator.clipboard.writeText(exportData.share_code);
          setStatus('Copied AutoConfig PoB2 share code to clipboard.', false);
        } catch (_) {
          const el = $('autoconfigExportCode');
          if (el) {
            el.select();
            document.execCommand('copy');
          }
        }
      });
    }

    const dlBtn = $('btnAutoConfigDownloadXml');
    if (dlBtn) {
      dlBtn.addEventListener('click', () => {
        if (!exportData || !exportData.xml) return;
        const blob = new Blob([exportData.xml], { type: 'application/xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `pob2-autoconfig-${selectedProfile}.xml`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      });
    }

    const bar = $('autoconfigProfileTabs');
    if (bar) {
      bar.querySelectorAll('[data-ac-profile]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedProfile = btn.getAttribute('data-ac-profile');
          renderProfileTabs();
          renderProfileComparison();
          renderDecisionsTable();
        });
      });
    }
  }

  function onBuildLoaded(buildData) {
    currentBuild = buildData || null;
    buildGeneration++;
    inspectData = null;
    planData = null;
    compareData = null;
    applyData = null;
    exportData = null;
    userLocks = {};
    userOverrides = {};
    setStatus('', false);
    renderFullDpsAudit();
    renderProfileComparison();
    renderDecisionsTable();
    renderPerSettingDeltas();
    renderApplyResults();
    renderExportBox();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', wireEvents);
    } else {
      wireEvents();
    }
  }

  global.PoB2AutoConfigUI = {
    onBuildLoaded,
    runFullAnalysis,
    runApplySelected,
    runExportProfiles,
    getState: () => ({ selectedProfile, userLocks, userOverrides, inspectData, planData, compareData, applyData, exportData }),
  };
})(typeof window !== 'undefined' ? window : globalThis);
