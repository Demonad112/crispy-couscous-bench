/**
 * PoB2 Boss Readiness & Pinnacle Survivability Matrix (Rank #3)
 * Benchmarks Physical, Fire, Cold, Lightning, and Chaos Max Hit Taken against
 * editable T15 Map Boss, Pinnacle Boss, and Uber Pinnacle Boss presets,
 * with a Flask & Charm ON vs. OFF stress-test toggle (using real WASM
 * recalculation when available, or static heuristic fallback) and bottleneck callouts.
 */

(function (global) {
  'use strict';

  const BOSS_PRESETS = {
    t15: {
      id: 't15',
      label: 'T15 Map Boss',
      subtitle: 'Juiced Tier 15–16 Waystone bosses & map slam telegraphs',
      thresholds: {
        physical: 8000,
        fire: 20000,
        cold: 20000,
        lightning: 20000,
        chaos: 12000,
      },
    },
    pinnacle: {
      id: 'pinnacle',
      label: 'Pinnacle Boss',
      subtitle: 'Arbiter of Ash, Xesht, Olroth, King in the Mists (Standard Pinnacle)',
      thresholds: {
        physical: 12000,
        fire: 32000,
        cold: 32000,
        lightning: 32000,
        chaos: 18000,
      },
    },
    uber: {
      id: 'uber',
      label: 'Uber Pinnacle Boss',
      subtitle: 'Difficulty 4 Pinnacle / Uber slams & high-penetration mechanics',
      thresholds: {
        physical: 16500,
        fire: 45000,
        cold: 45000,
        lightning: 45000,
        chaos: 26000,
      },
    },
  };

  const CHANNELS = [
    { key: 'physical', label: 'Physical', stat: 'PhysicalMaximumHitTaken', color: '#B8B0A0', resStat: 'PhysicalDamageReduction', resLabel: 'Phys DR' },
    { key: 'fire', label: 'Fire', stat: 'FireMaximumHitTaken', color: '#DF7438', resStat: 'FireResist', overStat: 'FireResistOverCap', resLabel: 'Fire Res' },
    { key: 'cold', label: 'Cold', stat: 'ColdMaximumHitTaken', color: '#5AA3CF', resStat: 'ColdResist', overStat: 'ColdResistOverCap', resLabel: 'Cold Res' },
    { key: 'lightning', label: 'Lightning', stat: 'LightningMaximumHitTaken', color: '#E0BE42', resStat: 'LightningResist', overStat: 'LightningResistOverCap', resLabel: 'Light Res' },
    { key: 'chaos', label: 'Chaos', stat: 'ChaosMaximumHitTaken', color: '#B46AB8', resStat: 'ChaosResist', resLabel: 'Chaos Res' },
  ];

  function toNum(v, fallback = 0) {
    if (v === undefined || v === null || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  /**
   * Detect equipped & active flasks/charms and estimate their defensive impact if toggled OFF.
   */
  function analyzeFlasksAndCharms(build) {
    const grouped = (build && build.equipment_grouped) || {};
    const flasks = grouped['Flasks'] || [];
    const charms = grouped['Charms'] || [];
    const all = [...flasks, ...charms];
    const activeItems = all.filter((it) => it.active === true);

    const penalties = { physical: 1, fire: 1, cold: 1, lightning: 1, chaos: 1 };
    const notes = [];

    for (const it of all) {
      const text = `${it.name || ''} ${it.base || ''} ${(it.mods || []).join(' ')} ${(it.implicits || []).join(' ')}`.toLowerCase();
      const isCharm = (it.display_slot || '').startsWith('Charm');
      const isActive = it.active === true;

      if (text.includes('amethyst') || text.includes('chaos resistance')) {
        if (isActive || isCharm) {
          penalties.chaos = Math.min(penalties.chaos, 0.78);
          notes.push(`${it.display_slot} (${it.name}) contributes Chaos mitigation when active.`);
        }
      }
      if (text.includes('ruby') || text.includes('fire resistance')) {
        if (isActive || isCharm) {
          penalties.fire = Math.min(penalties.fire, 0.82);
          notes.push(`${it.display_slot} (${it.name}) contributes Fire mitigation when active.`);
        }
      }
      if (text.includes('sapphire') || text.includes('cold resistance')) {
        if (isActive || isCharm) {
          penalties.cold = Math.min(penalties.cold, 0.82);
          notes.push(`${it.display_slot} (${it.name}) contributes Cold mitigation when active.`);
        }
      }
      if (text.includes('topaz') || text.includes('lightning resistance')) {
        if (isActive || isCharm) {
          penalties.lightning = Math.min(penalties.lightning, 0.82);
          notes.push(`${it.display_slot} (${it.name}) contributes Lightning mitigation when active.`);
        }
      }
      if (text.includes('granite') || text.includes('iron') || text.includes('armour') || text.includes('guard')) {
        if (isActive || isCharm) {
          penalties.physical = Math.min(penalties.physical, 0.84);
          notes.push(`${it.display_slot} (${it.name}) contributes Physical mitigation when active.`);
        }
      }
      if (isActive && text.includes('life flask')) {
        notes.push(`${it.display_slot} (${it.name}) is ticked Active in PoB2 — verify recovery without panic charges.`);
      }
    }

    if (activeItems.length > 0 && notes.length === 0) {
      penalties.physical = 0.92;
      penalties.fire = 0.92;
      penalties.cold = 0.92;
      penalties.lightning = 0.92;
      penalties.chaos = 0.92;
      notes.push(`${activeItems.length} active flask/charm slot(s) ticked ON — applying 8% unbuffed stress-test margin.`);
    }

    return {
      flaskCount: flasks.length,
      charmCount: charms.length,
      activeCount: activeItems.length,
      penalties,
      notes,
    };
  }

  function buildRemediationHint(channelKey, build, deficit) {
    const st = (build && build.stats) || {};
    if (channelKey === 'chaos') {
      const cr = toNum(st.ChaosResist, 0);
      if (cr < 75) {
        return `Chaos Resistance is ${Math.round(cr)}% (${Math.round(75 - cr)}% below cap). Capping Chaos Res via Amethyst Ring, Gloves, or Boots suffix closes most of this ${Math.round(deficit).toLocaleString()} hit deficit.`;
      }
      return `Chaos Res is capped, so raise raw Life + Energy Shield pool to absorb ${Math.round(deficit).toLocaleString()} more Chaos hit.`;
    }
    if (channelKey === 'physical') {
      const pdr = toNum(st.PhysicalDamageReduction, 0);
      return `Physical Max Hit is the primary one-shot bottleneck (${Math.round(pdr)}% PDR). Add Physical-taken-as-Elemental, raise Energy Shield / Life pool, or invest in Armour / Endurance Charges.`;
    }
    const resMap = { fire: 'FireResist', cold: 'ColdResist', lightning: 'LightningResist' };
    const overMap = { fire: 'FireResistOverCap', cold: 'ColdResistOverCap', lightning: 'LightningResistOverCap' };
    const r = toNum(st[resMap[channelKey]], 0);
    const oc = toNum(st[overMap[channelKey]], 0);
    if (r < 75) {
      return `${channelKey[0].toUpperCase() + channelKey.slice(1)} Resistance is uncapped at ${Math.round(r)}%. Reach 75% cap first.`;
    }
    if (oc < 15) {
      return `OverCap is only +${Math.round(oc)}% — boss Exposure or Curse will drop effective resist. Raise OverCap >=15% and increase Max Res or ES/Life pool.`;
    }
    return `Increase Maximum ${channelKey[0].toUpperCase() + channelKey.slice(1)} Resistance (+% Max Res) or raw Life + Energy Shield pool to gain ${Math.round(deficit).toLocaleString()} more Max Hit.`;
  }

  function evaluateBossReadiness(build, thresholds, stressTestUnbuffed, liveUnbuffedDefences) {
    const st = (build && build.stats) || {};
    const fc = analyzeFlasksAndCharms(build);
    const hasWasmUnbuffed = Boolean(
      stressTestUnbuffed &&
      liveUnbuffedDefences &&
      Number(liveUnbuffedDefences.PhysicalMaximumHitTaken) > 0
    );

    const rows = CHANNELS.map((ch) => {
      const rawMaxHit = toNum(st[ch.stat], 0);
      let effectiveMaxHit;
      if (hasWasmUnbuffed) {
        effectiveMaxHit = Math.round(toNum(liveUnbuffedDefences[ch.stat], rawMaxHit));
      } else {
        const mult = stressTestUnbuffed ? fc.penalties[ch.key] : 1;
        effectiveMaxHit = Math.round(rawMaxHit * mult);
      }
      const target = Math.max(1000, toNum(thresholds[ch.key], 10000));
      const ratio = effectiveMaxHit / target;
      const headroom = effectiveMaxHit - target;

      let status = 'safe';
      if (ratio < 0.85) status = 'danger';
      else if (ratio < 1.0) status = 'caution';

      const resVal = toNum(st[ch.resStat], 0);
      const overVal = ch.overStat ? toNum(st[ch.overStat], 0) : null;

      return {
        key: ch.key,
        label: ch.label,
        color: ch.color,
        rawMaxHit,
        effectiveMaxHit,
        target,
        ratio,
        headroom,
        status,
        resLabel: ch.resLabel,
        resVal,
        overVal,
        unbuffedDrop: stressTestUnbuffed ? Math.max(0, rawMaxHit - effectiveMaxHit) : 0,
      };
    });

    const sortedByRatio = [...rows].sort((a, b) => a.ratio - b.ratio);
    const bottleneck = sortedByRatio[0];
    const passCount = rows.filter((r) => r.status === 'safe').length;
    const dangerCount = rows.filter((r) => r.status === 'danger').length;

    let verdict = 'ready';
    if (dangerCount > 0) verdict = 'risk';
    else if (passCount < rows.length) verdict = 'caution';

    return {
      verdict,
      passCount,
      totalCount: rows.length,
      rows,
      stressSource: hasWasmUnbuffed ? 'wasm' : stressTestUnbuffed ? 'heuristic' : 'xml',
      bottleneck: {
        ...bottleneck,
        hint:
          bottleneck.headroom < 0
            ? buildRemediationHint(bottleneck.key, build, Math.abs(bottleneck.headroom))
            : `All 5 damage channels clear this boss tier. Tightest margin is ${bottleneck.label} (+${Math.round(bottleneck.headroom).toLocaleString()} headroom).`,
      },
      flasksAndCharms: fc,
    };
  }

  function getShieldEmblemSvg(key, color) {
    let icon = '<path d="M16 9v14M11 16h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>';
    if (key === 'physical') {
      icon = '<path d="M11 21L21 11M16 10l5 1-1 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
    } else if (key === 'fire') {
      icon = '<path d="M16 9c2.5 3.2 5 5.2 5 8.5a5 5 0 1 1-10 0c0-3.3 2.5-5.3 5-8.5z" fill="none" stroke="currentColor" stroke-width="1.7"/>';
    } else if (key === 'cold') {
      icon = '<path d="M16 9v14M10 12.5l12 7M22 12.5l-12 7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
    } else if (key === 'lightning') {
      icon = '<path d="M17.5 9L11 17h5l-1.5 6L21 15h-5l1.5-6z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>';
    } else if (key === 'chaos') {
      icon = '<circle cx="16" cy="16" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="16" cy="16" r="2" fill="currentColor"/>';
    }
    return `<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" style="color:${color}">
      <path d="M16 2L28 7v9c0 7.2-5 11.8-12 14C9 27.8 4 23.2 4 16V7L16 2z" fill="rgba(255,255,255,0.03)" stroke="currentColor" stroke-width="1.4"/>
      ${icon}
    </svg>`;
  }

  global.PoB2BossMatrix = {
    BOSS_PRESETS,
    CHANNELS,
    analyzeFlasksAndCharms,
    evaluateBossReadiness,
    getShieldEmblemSvg,
  };
})(typeof window !== 'undefined' ? window : globalThis);
