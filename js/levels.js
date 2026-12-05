/* Level toggle + layered cards (outline §6, D17-D19). Beginner / Intermediate / Advanced lives in the header.
   Each card gets three layers: Insight (always shown), Why? (open from Intermediate), The math (open at Advanced).
   A closed layer can always be opened by hand. Glossary chips come from GLOSSARY below: [[Term]] in layer text.
   Batch 5: the Insight layer is computed from the loaded build (renderInsights): a ranked #1 insight, one
   recommendation, and a before/after or ranked Δ visual. The math layer ends with a "Where this lives in PoB" line. */
(function (global) {
  'use strict';

  const KEY = 'pob2_studio_level_v1';
  const LEVELS = ['beginner', 'intermediate', 'advanced'];
  const LABELS = { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced' };
  const OPEN_WHY = { beginner: false, intermediate: true, advanced: true };
  const OPEN_MATH = { beginner: false, intermediate: false, advanced: true };

  const GLOSSARY = {
    EHP: 'Effective hit points: how much damage you can take once life, ES, armour, evasion and block are counted.',
    'Max Hit': 'The biggest single hit of one damage type you survive from full life and ES.',
    'Combined DPS': "Damage per second of the main skill's hit, ailments and other sources added together.",
    OverCap: 'Resistance above the 75% cap. It does nothing now but protects you from curses and exposure.',
    Pool: 'A resource that absorbs damage before you die: life, energy shield or mana.',
  };

  // Keyed by the card's <h2> text. insight: plain answer; why: the mechanic in simple words; math: PoB names + location.
  const CARDS = {
    'Survivability & Bottleneck Diagnostics': {
      insight: 'These are the weak spots most likely to get you killed. Fix the red ones first.',
      why: 'A build dies through its weakest layer, so one missing resistance or a tiny pool matters more than a lot of extra armour. [[Pool]] size and [[OverCap]] are checked first.',
      math: 'Reads Fire/Cold/Lightning/ChaosResist vs. their caps, Life, EnergyShield and the *MaximumHitTaken stats. PoB: Calcs tab → Defence.',
    },
    'Resistances & OverCap': {
      insight: 'Every resistance should sit at the 75% cap. Anything under it is damage you take for free.',
      why: 'Resistances cut elemental and chaos damage, but only up to a cap. Extra beyond it is [[OverCap]], a buffer against curses. [[Max Hit]] shows what one big hit does.',
      math: 'Stats: FireResist, ColdResist, LightningResist, ChaosResist, *ResistOverCap, *MaximumHitTaken. PoB: Calcs tab → Defence → Resists; Sidebar resist block.',
    },
    'Main Skill Damage Pipeline': {
      insight: 'This is where your damage comes from, step by step. The biggest step is your best lever.',
      why: 'Damage is built in stages: base hit, increases, more multipliers, then speed and crit. [[Combined DPS]] adds everything up so builds can be compared.',
      math: 'Stats: CombinedDPS, TotalDPS, AverageHit, Speed, CritChance, CritMultiplier, HitChance. PoB: Calcs tab → main skill section; Sidebar → Full DPS.',
    },
    'Pools, Avoidance & Recovery': {
      insight: 'How much you can take, how often hits miss you, and how fast you heal back.',
      why: 'Your [[Pool]]s absorb damage, avoidance stops some of it, and recovery refills what you lost. [[EHP]] folds them into one comparable number.',
      math: 'Stats: Life, EnergyShield, Mana, Armour, Evasion, BlockChance, TotalEHP, LifeRegen. PoB: Calcs tab → Defence; Sidebar defence block.',
    },
  };

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Escape, then turn [[Term]] into a glossary chip (hover/focus shows the definition).
  function withChips(text) {
    return esc(text).replace(/\[\[([^\]]+)\]\]/g, (m, term) => {
      const def = GLOSSARY[term];
      return def ? `<abbr class="gloss-chip" tabindex="0" title="${esc(def)}">${esc(term)}</abbr>` : esc(term);
    });
  }

  function load() {
    try {
      const v = localStorage.getItem(KEY);
      return LEVELS.includes(v) ? v : 'beginner';
    } catch (_) {
      return 'beginner';
    }
  }

  function save(level) {
    try {
      localStorage.setItem(KEY, level);
    } catch (_) { /* storage blocked: the level just won't persist */ }
  }

  let current = 'beginner';

  function apply() {
    document.documentElement.dataset.level = current;
    document.querySelectorAll('[data-level-btn]').forEach((b) => {
      const on = b.dataset.levelBtn === current;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('details[data-layer]').forEach((d) => {
      d.open = (d.dataset.layer === 'why' ? OPEN_WHY : OPEN_MATH)[current];
    });
    document.dispatchEvent(new CustomEvent('pob2:level', { detail: { level: current } }));
  }

  function set(level) {
    if (!LEVELS.includes(level)) return;
    current = level;
    save(level);
    apply();
  }

  function buildToggle() {
    const inner = document.querySelector('.topbar-inner');
    if (!inner || inner.querySelector('.level-switch')) return;
    const wrap = document.createElement('div');
    wrap.className = 'mode-switch level-switch';
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Detail level');
    wrap.innerHTML = LEVELS.map((l) => `<button type="button" class="mode-btn" data-level-btn="${l}">${LABELS[l]}</button>`).join('');
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-level-btn]');
      if (b) set(b.dataset.levelBtn);
    });
    inner.appendChild(wrap);
  }

  function buildLayers() {
    document.querySelectorAll('.forge-panel').forEach((panel) => {
      const h2 = panel.querySelector('.panel-head h2');
      const spec = h2 && CARDS[h2.textContent.trim()];
      if (!spec || panel.querySelector('[data-card-layers]')) return;
      const layers = document.createElement('div');
      layers.className = 'card-layers';
      layers.dataset.cardLayers = '';
      const [mathText, pobWhere] = spec.math.split(' PoB: ');
      layers.innerHTML = `
        <div class="layer-insight" data-layer-insight><p class="insight-lead">${withChips(spec.insight)}</p></div>
        <details class="layer" data-layer="why"><summary>Why?</summary><p>${withChips(spec.why)}</p></details>
        <details class="layer" data-layer="math"><summary>The math</summary><p>${withChips(mathText)}</p>${pobWhere
          ? `<p class="pob-bridge" data-pob-bridge><strong>Where this lives in PoB:</strong> ${esc(pobWhere)}</p>` : ''}</details>`;
      panel.querySelector('.panel-head').insertAdjacentElement('afterend', layers);
    });
  }


  // ---------- Batch 5: ranked insight + recommendation + visual per card, from the loaded build ----------

  const RES_CAP = 75;
  const OVERCAP_TARGET = 15;

  function n(v, d = 0) {
    const x = Number(v);
    return Number.isFinite(x) ? x : d;
  }

  function compact(v) {
    const a = Math.abs(v);
    if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (a >= 1e4) return `${(v / 1e3).toFixed(1)}k`;
    return Math.round(v).toLocaleString('en-US');
  }

  function signedPct(frac) {
    const p = Math.round(frac * 1000) / 10;
    return `${p > 0 ? '+' : p < 0 ? '−' : '±'}${Math.abs(p).toFixed(Math.abs(p) < 10 ? 1 : 0)}%`;
  }

  // Ranked horizontal bars: rows = [{ label, value, text, tone }], widths relative to the largest value.
  function barsHtml(rows, caption) {
    const top = Math.max(...rows.map((r) => Math.abs(r.value)), 1e-9);
    return `<figure class="insight-visual"><ol class="insight-bars">${rows.map((r, i) => `
      <li class="${i === 0 ? 'is-top' : ''}"><span class="ib-label">${esc(r.label)}</span>
        <span class="ib-track"><span class="ib-fill ${r.tone || ''}" style="width:${Math.max(2, Math.round((Math.abs(r.value) / top) * 100))}%"></span></span>
        <span class="ib-val">${esc(r.text)}</span></li>`).join('')}</ol>${caption ? `<figcaption>${esc(caption)}</figcaption>` : ''}</figure>`;
  }

  // Before/after pair with a Δ chip. good = the change is an improvement (colours the Δ).
  function beforeAfterHtml(label, before, after, beforeText, afterText, delta, good) {
    const top = Math.max(Math.abs(before), Math.abs(after), 1e-9);
    const w = (v) => Math.max(2, Math.round((Math.abs(v) / top) * 100));
    return `<figure class="insight-visual insight-ba" data-insight-ba>
      <figcaption>${esc(label)} <span class="ba-delta ${good ? 'is-good' : 'is-bad'}">${esc(delta)}</span></figcaption>
      <div class="ba-row"><span class="ba-k">Now</span><span class="ib-track"><span class="ib-fill is-before" style="width:${w(before)}%"></span></span><span class="ib-val">${esc(beforeText)}</span></div>
      <div class="ba-row"><span class="ba-k">After</span><span class="ib-track"><span class="ib-fill is-after" style="width:${w(after)}%"></span></span><span class="ib-val">${esc(afterText)}</span></div>
    </figure>`;
  }

  const SEVERITY = { critical: 0, warning: 1, info: 2 };

  function survivabilityInsight(build) {
    const opt = global.PoB2Optimizer;
    if (!opt || !opt.runDiagnostics) return null;
    // Worst first: severity, then the size of the gap a title like "Cold Resistance uncapped (-3%)" names.
    const gap = (a) => {
      const m = /Resist/.test(a.category + a.title) && /\((-?\d+(?:\.\d+)?)%\)/.exec(a.title);
      return m ? RES_CAP - Number(m[1]) : 0;
    };
    const alerts = opt.runDiagnostics(build).slice()
      .sort((a, b) => (SEVERITY[a.severity] ?? 3) - (SEVERITY[b.severity] ?? 3) || gap(b) - gap(a));
    if (!alerts.length) {
      return {
        lead: 'No weak spots found: resistances, attributes, accuracy and links all pass.',
        rec: 'Next step: grow your biggest [[Pool]] or add another defence layer.',
        visual: barsHtml([{ label: 'Critical', value: 0, text: '0' }, { label: 'Warnings', value: 0, text: '0' }]),
      };
    }
    const crit = alerts.filter((a) => a.severity === 'critical').length;
    const rest = alerts.length - 1;
    return {
      lead: `Fix first: ${alerts[0].title}.${rest ? ` ${rest} more after it.` : ''}`,
      rec: alerts[0].detail,
      visual: barsHtml(alerts.slice(0, 3).map((a, i) => ({
        label: `#${i + 1}`, value: 3 - (SEVERITY[a.severity] ?? 2), text: a.title,
        tone: a.severity === 'critical' ? 'is-bad' : a.severity === 'warning' ? 'is-warn' : '',
      })), `${crit} critical of ${alerts.length}, worst first`),
    };
  }

  function resistanceInsight(build) {
    const st = build.stats || {};
    const res = ['Fire', 'Cold', 'Lightning', 'Chaos'].map((name) => {
      const val = n(st[`${name}Resist`]);
      const taken = (100 - val) / 100; // share of each hit you take
      const cut = val < RES_CAP ? 1 - (100 - RES_CAP) / 100 / taken : 0; // damage-taken cut from capping it
      return { name, val, taken, cut, over: name === 'Chaos' ? null : n(st[`${name}ResistOverCap`]) };
    });
    const gaps = res.filter((r) => r.val < RES_CAP).sort((a, b) => b.cut - a.cut);
    if (gaps.length) {
      const g = gaps[0];
      return {
        lead: `Biggest gap: ${g.name} at ${Math.round(g.val)}%, ${Math.round(RES_CAP - g.val)} points under the cap.`,
        rec: `Cap ${g.name} first: it cuts ${g.name} damage taken by ${Math.round(g.cut * 100)}%.${gaps.length > 1 ? ` Then ${gaps.slice(1).map((r) => r.name).join(', ')}.` : ''}`,
        visual: beforeAfterHtml(`${g.name} damage you take per hit`, g.taken, 0.25,
          `${Math.round(g.taken * 100)}%`, `${100 - RES_CAP}%`, signedPct(-g.cut), true),
      };
    }
    const thin = res.filter((r) => r.over !== null).sort((a, b) => a.over - b.over)[0];
    if (thin.over < OVERCAP_TARGET) {
      return {
        lead: `All resistances are capped. Thinnest buffer: ${thin.name} [[OverCap]] +${Math.round(thin.over)}%.`,
        rec: `Add ${Math.round(OVERCAP_TARGET - thin.over)}% more ${thin.name} resistance so curses and exposure can't pull you under 75%.`,
        visual: beforeAfterHtml(`${thin.name} OverCap buffer`, thin.over, OVERCAP_TARGET,
          `+${Math.round(thin.over)}%`, `+${OVERCAP_TARGET}%`, `+${Math.round(OVERCAP_TARGET - thin.over)} pts`, true),
      };
    }
    return {
      lead: 'Every resistance is capped with a safe [[OverCap]] buffer. Nothing to fix here.',
      rec: 'Spend gear suffixes on life, damage or other defences instead of more resistance.',
      visual: barsHtml(res.map((r) => ({ label: r.name, value: r.val, text: `${Math.round(r.val)}%`, tone: 'is-good' }))),
    };
  }

  // Damage levers, each with an exact multiplier on the current numbers (PoB stats: HitChance, CritChance, CritMultiplier).
  function damageLevers(st) {
    const levers = [];
    const hit = n(st.HitChance, 100);
    if (hit > 0 && hit < 100) levers.push({ label: `Hit chance ${Math.round(hit)}% → 100%`, short: 'Hit chance', gain: 100 / hit - 1 });
    const c = Math.min(1, n(st.CritChance) / 100);
    let m = n(st.CritMultiplier, 1);
    if (m > 10) m /= 100; // tolerate a percent-encoded multiplier
    const critFactor = (cc, mm) => 1 + cc * (mm - 1);
    if (c < 1 && m > 1) {
      const nc = Math.min(1, c + 0.1);
      levers.push({ label: `+10% crit chance (${Math.round(c * 100)}% → ${Math.round(nc * 100)}%)`, short: 'Crit chance', gain: critFactor(nc, m) / critFactor(c, m) - 1 });
    }
    if (c > 0) levers.push({ label: '+50% crit damage bonus', short: 'Crit damage', gain: critFactor(c, m + 0.5) / critFactor(c, m) - 1 });
    levers.push({ label: '+10% attack or cast speed', short: 'Speed', gain: 0.1 });
    return levers.sort((a, b) => b.gain - a.gain);
  }

  function damageInsight(build) {
    const st = build.stats || {};
    const dps = n(st.CombinedDPS) || n(st.TotalDPS);
    if (!(dps > 0)) return null;
    const levers = damageLevers(st);
    const top = levers[0];
    const low = levers[levers.length - 1];
    const barely = levers.length > 1 && low.gain < top.gain / 2;
    return {
      lead: `Biggest win: ${top.label}, ${signedPct(top.gain)} [[Combined DPS]].`,
      rec: barely ? `${low.short} barely matters here (${signedPct(low.gain)}). Look for ${top.short.toLowerCase()} on gear, passives or supports first.`
        : `Look for ${top.short.toLowerCase()} on gear, passives or supports first; the next levers are close behind.`,
      visual: beforeAfterHtml(`Combined DPS with ${top.short.toLowerCase()}`, dps, dps * (1 + top.gain), compact(dps), compact(dps * (1 + top.gain)), signedPct(top.gain), true)
        + barsHtml(levers.map((l) => ({ label: l.short, value: l.gain, text: signedPct(l.gain), tone: 'is-good' })), 'DPS gain per lever, biggest first'),
    };
  }

  function poolsInsight(build) {
    const st = build.stats || {};
    const hits = ['Physical', 'Fire', 'Cold', 'Lightning', 'Chaos']
      .map((type) => ({ type, v: n(st[`${type}MaximumHitTaken`]) }))
      .filter((h) => h.v > 0)
      .sort((a, b) => a.v - b.v);
    const pool = n(st.Life) + n(st.EnergyShield);
    if (!hits.length) {
      if (!(pool > 0)) return null;
      return { lead: `Your [[Pool]] is ${compact(pool)} life and energy shield.`, rec: 'Load a build with max-hit stats to see your weakest damage type.', visual: '' };
    }
    const weak = hits[0];
    const strong = hits[hits.length - 1];
    const resist = weak.type !== 'Physical' ? n(st[`${weak.type}Resist`], RES_CAP) : null;
    const rec = resist !== null && resist < RES_CAP
      ? `Cap ${weak.type} resistance first: it's the cheapest way to survive bigger ${weak.type.toLowerCase()} hits.`
      : weak.type === 'Physical'
        ? 'Add armour, block or more life/ES: physical hits are only cut by those.'
        : `Add more life or energy shield; your ${weak.type} resistance is already capped.`;
    return {
      lead: `Weakest spot: ${weak.type} hits. The biggest one you survive is ${compact(weak.v)}${hits.length > 1 ? `, vs ${compact(strong.v)} for ${strong.type}` : ''}.`,
      rec,
      visual: barsHtml(hits.map((h, i) => ({ label: h.type, value: h.v, text: compact(h.v), tone: i === 0 ? 'is-bad' : '' })), 'Max hit by damage type, weakest first'),
    };
  }

  const INSIGHTS = {
    'Survivability & Bottleneck Diagnostics': survivabilityInsight,
    'Resistances & OverCap': resistanceInsight,
    'Main Skill Damage Pipeline': damageInsight,
    'Pools, Avoidance & Recovery': poolsInsight,
  };

  // Fill each card's Insight layer from the build; a card with nothing to say keeps its static line.
  function renderInsights(build) {
    document.querySelectorAll('.forge-panel').forEach((panel) => {
      const h2 = panel.querySelector('.panel-head h2');
      const name = h2 && h2.textContent.trim();
      const box = panel.querySelector('[data-layer-insight]');
      if (!box || !INSIGHTS[name]) return;
      let out = null;
      try {
        out = build ? INSIGHTS[name](build) : null;
      } catch (_) { /* a broken stat block falls back to the static line */ }
      box.dataset.insightReady = out ? 'true' : 'false';
      box.innerHTML = out
        ? `<p class="insight-lead" data-insight-lead><span class="insight-rank">#1</span> ${withChips(out.lead)}</p>
           <p class="insight-rec" data-insight-rec><strong>Do this:</strong> ${withChips(out.rec)}</p>${out.visual || ''}`
        : `<p class="insight-lead">${withChips(CARDS[name].insight)}</p>`;
    });
  }

  function init() {
    buildToggle();
    buildLayers();
    current = load();
    apply();
  }

  global.PoB2Levels = { set, get: () => current, GLOSSARY, renderInsights, _damageLevers: damageLevers };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
