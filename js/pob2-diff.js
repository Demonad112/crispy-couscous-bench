/**
 * PoB2 Side-by-Side Build Diff Engine & Dark-Fantasy Class Emblems
 * Computes metric deltas, 6-axis radar profiles, segmented resistance/attribute comparisons,
 * support gem diffs, and slot-by-slot gear diffs between Build A and Build B.
 */

(function (global) {
  'use strict';

  function toNum(v, fallback = 0) {
    if (v === undefined || v === null || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function computeDelta(valA, valB) {
    const a = toNum(valA, 0);
    const b = toNum(valB, 0);
    const delta = b - a;
    let pctDelta = 0;
    if (Math.abs(a) > 1e-6) {
      pctDelta = (delta / Math.abs(a)) * 100;
    } else if (Math.abs(b) > 1e-6) {
      pctDelta = b > 0 ? 100 : -100;
    }
    const direction = Math.abs(delta) < 1e-6 ? 'flat' : delta > 0 ? 'up' : 'down';
    return { valA: a, valB: b, delta, pctDelta, direction };
  }

  function computeRadarProfile(build) {
    const st = (build && build.stats) || {};
    const dps = Math.max(toNum(st.FullDPS), toNum(st.CombinedDPS), toNum(st.TotalDPS), 0);
    const physMax = toNum(st.PhysicalMaximumHitTaken, 0);
    const eleMax = Math.min(
      toNum(st.FireMaximumHitTaken, 0) || Infinity,
      toNum(st.ColdMaximumHitTaken, 0) || Infinity,
      toNum(st.LightningMaximumHitTaken, 0) || Infinity
    );
    const safeEleMax = Number.isFinite(eleMax) ? eleMax : 0;
    const chaosMax = toNum(st.ChaosMaximumHitTaken, 0);
    const chaosRes = toNum(st.ChaosResist, 0);
    const fireRes = toNum(st.FireResist, 0);
    const coldRes = toNum(st.ColdResist, 0);
    const lightRes = toNum(st.LightningResist, 0);
    const minEleRes = Math.min(fireRes, coldRes, lightRes);

    const life = toNum(st.Life, 0);
    const es = toNum(st.EnergyShield, 0);
    const pool = Math.max(1, life + es);
    const totalRecovery =
      toNum(st.LifeRegenRecovery, 0) +
      toNum(st.LifeLeechGainRate, 0) +
      toNum(st.EnergyShieldRegenRecovery, 0) +
      toNum(st.EnergyShieldLeechGainRate, 0);

    const ms = toNum(st.EffectiveMovementSpeedMod, 1);
    const speed = toNum(st.Speed, 1);

    // Normalized 0..100 scores calibrated to PoE2 endgame benchmarks
    const offense = dps > 0 ? clamp(Math.round((Math.log10(Math.max(1000, dps)) - 3) * 32), 8, 100) : 0;
    const physTank = clamp(Math.round((physMax / 16000) * 100), 5, 100);
    const eleTank = clamp(
      Math.round((safeEleMax / 42000) * 75 + clamp(minEleRes / 75, 0, 1) * 25),
      5,
      100
    );
    const chaosTank = clamp(
      Math.round((chaosMax / 26000) * 65 + clamp((chaosRes + 60) / 135, 0, 1) * 35),
      5,
      100
    );
    const recovery = clamp(Math.round(((totalRecovery / pool) / 0.30) * 100), 5, 100);
    const mobility = clamp(Math.round(((ms - 0.9) / 0.7) * 65 + clamp(speed / 5, 0, 1) * 35), 10, 100);

    return {
      labels: ['Offense', 'Phys Mitigation', 'Ele Mitigation', 'Chaos Mitigation', 'Recovery', 'Mobility'],
      scores: [offense, physTank, eleTank, chaosTank, recovery, mobility],
    };
  }

  function diffSkills(buildA, buildB) {
    const mapByActive = (build) => {
      const m = new Map();
      for (const sk of (build && build.skills) || []) {
        const key = (sk.active_skill || '').trim();
        if (!key || key === '(empty)') continue;
        if (!m.has(key)) {
          m.set(key, {
            active_skill: key,
            is_main: Boolean(sk.is_main),
            slot: sk.slot || '',
            supports: (sk.gems || [])
              .filter((g) => g.is_support && g.enabled)
              .map((g) => g.name),
          });
        }
      }
      return m;
    };

    const mapA = mapByActive(buildA);
    const mapB = mapByActive(buildB);
    const allSkills = new Set([...mapA.keys(), ...mapB.keys()]);
    const changes = [];

    for (const name of allSkills) {
      const a = mapA.get(name);
      const b = mapB.get(name);
      if (a && !b) {
        changes.push({
          skill: name,
          status: 'removed',
          added: [],
          removed: a.supports,
          unchanged: [],
        });
      } else if (!a && b) {
        changes.push({
          skill: name,
          status: 'added',
          added: b.supports,
          removed: [],
          unchanged: [],
        });
      } else {
        const setA = new Set(a.supports);
        const setB = new Set(b.supports);
        const added = b.supports.filter((s) => !setA.has(s));
        const removed = a.supports.filter((s) => !setB.has(s));
        const unchanged = b.supports.filter((s) => setA.has(s));
        if (added.length || removed.length) {
          changes.push({
            skill: name,
            status: 'changed',
            is_main: a.is_main || b.is_main,
            added,
            removed,
            unchanged,
          });
        }
      }
    }

    // Main skill first, then changed, added, removed
    changes.sort((x, y) => {
      if (x.is_main && !y.is_main) return -1;
      if (!x.is_main && y.is_main) return 1;
      return x.skill.localeCompare(y.skill);
    });

    return changes;
  }

  function diffGear(buildA, buildB) {
    const SLOTS = [
      'Weapon 1', 'Weapon 2', 'Helmet', 'Body Armour', 'Gloves', 'Boots',
      'Amulet', 'Ring 1', 'Ring 2', 'Ring 3', 'Belt',
      'Flask 1', 'Flask 2', 'Flask 3', 'Flask 4', 'Flask 5',
      'Charm 1', 'Charm 2', 'Charm 3',
    ];

    const indexBySlot = (build) => {
      const map = new Map();
      const grouped = (build && build.equipment_grouped) || {};
      for (const items of Object.values(grouped)) {
        for (const it of items) {
          const slot = it.display_slot;
          if (slot && !map.has(slot)) map.set(slot, it);
        }
      }
      return map;
    };

    const mapA = indexBySlot(buildA);
    const mapB = indexBySlot(buildB);
    const diffs = [];

    for (const slot of SLOTS) {
      const a = mapA.get(slot);
      const b = mapB.get(slot);
      if (!a && !b) continue;

      const nameA = a ? a.name : '(Empty)';
      const nameB = b ? b.name : '(Empty)';
      const modsA = a ? [...(a.implicits || []), ...(a.mods || [])] : [];
      const modsB = b ? [...(b.implicits || []), ...(b.mods || [])] : [];
      const setA = new Set(modsA);
      const setB = new Set(modsB);
      const addedMods = modsB.filter((m) => !setA.has(m));
      const removedMods = modsA.filter((m) => !setB.has(m));

      const sameItem = a && b && a.name === b.name && addedMods.length === 0 && removedMods.length === 0;
      if (!sameItem) {
        diffs.push({
          slot,
          status: !a ? 'added' : !b ? 'removed' : a.name !== b.name ? 'swapped' : 'modified',
          itemA: a ? { name: a.name, base: a.base, rarity: a.rarity } : null,
          itemB: b ? { name: b.name, base: b.base, rarity: b.rarity } : null,
          nameA,
          nameB,
          addedMods,
          removedMods,
        });
      }
    }

    return diffs;
  }

  function computeBuildDiff(buildA, buildB) {
    const stA = (buildA && buildA.stats) || {};
    const stB = (buildB && buildB.stats) || {};

    const poolA = toNum(stA.Life, 0) + toNum(stA.EnergyShield, 0);
    const poolB = toNum(stB.Life, 0) + toNum(stB.EnergyShield, 0);

    const kpis = [
      { key: 'fullDps', label: 'Full DPS', fmt: 'compact', ...computeDelta(stA.FullDPS || stA.CombinedDPS, stB.FullDPS || stB.CombinedDPS) },
      { key: 'combinedDps', label: 'Combined DPS', fmt: 'compact', ...computeDelta(stA.CombinedDPS || stA.TotalDPS, stB.CombinedDPS || stB.TotalDPS) },
      { key: 'totalEhp', label: 'Total EHP', fmt: 'compact', ...computeDelta(stA.TotalEHP, stB.TotalEHP) },
      { key: 'pool', label: 'Life + ES', fmt: 'int', ...computeDelta(poolA, poolB) },
      { key: 'physMax', label: 'Phys Max Hit', fmt: 'compact', ...computeDelta(stA.PhysicalMaximumHitTaken, stB.PhysicalMaximumHitTaken) },
      { key: 'chaosMax', label: 'Chaos Max Hit', fmt: 'compact', ...computeDelta(stA.ChaosMaximumHitTaken, stB.ChaosMaximumHitTaken) },
    ];

    const resistances = [
      {
        name: 'Fire',
        color: '#DF7438',
        a: toNum(stA.FireResist, 0),
        b: toNum(stB.FireResist, 0),
        overA: toNum(stA.FireResistOverCap, 0),
        overB: toNum(stB.FireResistOverCap, 0),
      },
      {
        name: 'Cold',
        color: '#5AA3CF',
        a: toNum(stA.ColdResist, 0),
        b: toNum(stB.ColdResist, 0),
        overA: toNum(stA.ColdResistOverCap, 0),
        overB: toNum(stB.ColdResistOverCap, 0),
      },
      {
        name: 'Lightning',
        color: '#E0BE42',
        a: toNum(stA.LightningResist, 0),
        b: toNum(stB.LightningResist, 0),
        overA: toNum(stA.LightningResistOverCap, 0),
        overB: toNum(stB.LightningResistOverCap, 0),
      },
      {
        name: 'Chaos',
        color: '#B46AB8',
        a: toNum(stA.ChaosResist, 0),
        b: toNum(stB.ChaosResist, 0),
        overA: null,
        overB: null,
      },
    ];

    const attributes = [
      { name: 'Strength', color: '#D9534F', a: toNum(stA.Str, 0), reqA: toNum(stA.ReqStr, 0), b: toNum(stB.Str, 0), reqB: toNum(stB.ReqStr, 0) },
      { name: 'Dexterity', color: '#52B788', a: toNum(stA.Dex, 0), reqA: toNum(stA.ReqDex, 0), b: toNum(stB.Dex, 0), reqB: toNum(stB.ReqDex, 0) },
      { name: 'Intelligence', color: '#5AA3CF', a: toNum(stA.Int, 0), reqA: toNum(stA.ReqInt, 0), b: toNum(stB.Int, 0), reqB: toNum(stB.ReqInt, 0) },
      { name: 'Spirit', color: '#C89B53', a: toNum(stA.Spirit, 0), reqA: 0, b: toNum(stB.Spirit, 0), reqB: 0 },
    ];

    return {
      kpis,
      radarA: computeRadarProfile(buildA),
      radarB: computeRadarProfile(buildB),
      resistances,
      attributes,
      skillDiffs: diffSkills(buildA, buildB),
      gearDiffs: diffGear(buildA, buildB),
    };
  }

  function getClassCrestSvg(className, ascendancy) {
    const key = `${className || ''} ${ascendancy || ''}`.toLowerCase();
    let glyphPath = '<path d="M24 8L34 24L24 40L14 24Z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="24" cy="24" r="4" fill="currentColor"/>';
    if (key.includes('monk') || key.includes('invoker') || key.includes('chayula')) {
      glyphPath =
        '<circle cx="24" cy="24" r="11" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
        '<path d="M24 9v30M13 18l22 12M35 18L13 30" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
    } else if (key.includes('sorceress') || key.includes('stormweaver') || key.includes('chronomancer')) {
      glyphPath =
        '<path d="M26 8L15 25h9l-2 15 11-17h-9l2-15z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>';
    } else if (key.includes('ranger') || key.includes('deadeye') || key.includes('pathfinder') || key.includes('huntress')) {
      glyphPath =
        '<path d="M14 34L34 14M25 14h9v9M17 22l9 9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>';
    } else if (key.includes('warrior') || key.includes('titan') || key.includes('warbringer')) {
      glyphPath =
        '<path d="M24 10l11 5v10c0 7-4.5 11.5-11 14-6.5-2.5-11-7-11-14V15l11-5z" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M24 15v18" stroke="currentColor" stroke-width="1.5"/>';
    } else if (key.includes('witch') || key.includes('infernalist') || key.includes('blood')) {
      glyphPath =
        '<path d="M24 10c4 6 9 9 9 16a9 9 0 1 1-18 0c0-7 5-10 9-16z" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="24" cy="27" r="3" fill="currentColor"/>';
    } else if (key.includes('mercenary') || key.includes('witchhunter') || key.includes('gemling')) {
      glyphPath =
        '<circle cx="24" cy="24" r="10" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
        '<path d="M24 10v6M24 32v6M10 24h6M32 24h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>';
    }

    return `<svg class="crest-svg" viewBox="0 0 48 48" width="44" height="44" aria-hidden="true">
      <polygon points="24,2 44,12 44,36 24,46 4,36 4,12" fill="rgba(200,155,83,0.07)" stroke="currentColor" stroke-width="1.4"/>
      ${glyphPath}
    </svg>`;
  }

  global.PoB2Diff = {
    computeDelta,
    computeRadarProfile,
    diffSkills,
    diffGear,
    computeBuildDiff,
    getClassCrestSvg,
  };
})(typeof window !== 'undefined' ? window : globalThis);
