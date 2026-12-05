/**
 * PoB2 Workbench Diagnostics, Mapping vs. Bossing Optimizer & Markdown Report Generator
 * Enforces PoB2 Workbench rules:
 *  - Sustained vs. One-Use Finisher support rule (never recommend Culmination / Rageforged on spammed skills)
 *  - Mapping vs. Bossing support split (Lineage supports excluded by default)
 *  - Resistance/OverCap, Chaos Res, Attribute, Hit Chance, Spirit, and Max Hit diagnostics
 *  - Slot-by-slot Rare Prefix/Suffix dead-mod audit
 */

(function (global) {
  'use strict';

  const LINEAGE_SUPPORTS = [
    "Rakiata's Flow",
    "Garukhan's Resolve",
    "Zerphi's Infamy",
    "Dialla's Desire",
    "Atziri's Acuity",
    "Kulemak's Dominion",
  ];

  // One-use big-hit payoff / finisher skills where Combo/Rage-consuming supports are valid
  const FINISHER_SKILLS = [
    'Falling Thunder',
    'Hollow Resonance',
    'Hammer of the Gods',
    'Sunder',
    'Supercharged Slam',
    'Plasma Blast',
    'Snipe',
    'Comet',
    'Flameblast',
    'Detonate Dead',
    'Flicker Strike',
  ];

  // Combo/Rage-consuming supports strictly reserved for one-use finisher skills
  const FINISHER_ONLY_SUPPORTS = [
    'Culmination',
    'Culmination I',
    'Culmination II',
    'Rageforged',
    'Rageforged I',
    'Rageforged II',
  ];

  // Pure clear / AoE coverage supports preserved in Mapping mode, swappable in Bossing mode
  const CLEAR_SUPPORTS = [
    'Branching Fissures',
    'Branching Fissures II',
    'Magnified Area',
    'Magnified Area II',
    'Longshot',
    'Longshot II',
    'Ancestral Call',
    'Ancestral Call II',
    'Fork',
    'Chain',
    'Scattershot',
    'Pierce',
    'Impact Shockwave',
  ];

  // Weak/suboptimal damage links commonly flagged for replacement
  const WEAK_DAMAGE_SUPPORTS = [
    'Pinpoint Critical',
    'Heavy Swing',
    'Blazing Critical',
    'Martial Tempo',
    'Primal Armament',
    'Execute',
    'Inspiration',
  ];

  const SUSTAINED_BOSS_SUPPORTS = [
    { name: 'Concentrated Area', role: 'Sustained Single-Target Area Multiplier', manaNote: 'Neutral cost, high more area damage' },
    { name: 'Hit and Run', role: 'Sustained Hit Multiplier', manaNote: 'Reliable on-hit scaling without combo reset' },
    { name: 'Elemental Focus', role: 'Sustained Elemental More Damage', manaNote: 'Best when ailment shock/chill comes from secondary skills' },
    { name: 'Close Combat II', role: 'Sustained Melee Bossing Multiplier', manaNote: 'Strongest point-blank sustained multiplier' },
    { name: 'Rapid Attacks II', role: 'Sustained Attack Speed', manaNote: 'Smooths DPS and leech/proc cadence' },
    { name: 'Supercritical', role: 'Sustained Crit Damage Bonus', manaNote: 'High return on 65%+ crit builds' },
    { name: 'Heft', role: 'Sustained Maximum Physical Hit', manaNote: 'Top multiplier for pure phys/conversion attacks' },
    { name: 'Overextend', role: 'Sustained Spell / Attack Crit', manaNote: 'Pair with high accuracy or Resolute setups' },
  ];

  const SUSTAINED_MAP_SUPPORTS = [
    { name: 'Rapid Attacks II', role: 'Sustained Clear Speed & Responsiveness', manaNote: 'Improves attack cadence while keeping clear links' },
    { name: 'Hit and Run', role: 'Sustained Mobile Damage', manaNote: 'Rewards pack-to-pack movement' },
    { name: 'Lightning Infusion', role: 'Sustained Elemental Gain', manaNote: 'Consistent clear damage without combo drain' },
    { name: 'Close Combat II', role: 'Sustained Close-Range Damage', manaNote: 'Zero combo/rage penalty on spam' },
    { name: 'Supercritical', role: 'Sustained Crit Scaling', manaNote: 'Outperforms Pinpoint Critical on high base crit' },
    { name: 'Deliberation', role: 'Sustained Spell Multiplier', manaNote: 'Reliable spell damage without charge reset' },
  ];

  function toNum(v, fallback = 0) {
    if (v === undefined || v === null || v === '') return fallback;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmtNum(val, decimals = 1) {
    if (val === undefined || val === null || val === '') return '-';
    const num = parseFloat(val);
    if (!Number.isFinite(num)) return String(val);
    if (Math.abs(num) < 1e-9) return '0';
    if (Math.abs(num - Math.round(num)) < 1e-6) {
      return Math.round(num).toLocaleString('en-US');
    }
    return num.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function fmtCompact(val) {
    const n = toNum(val, NaN);
    if (!Number.isFinite(n)) return '-';
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return Math.round(n).toLocaleString('en-US');
  }

  function fmtPctMult(val, decimals = 1) {
    const n = toNum(val, NaN);
    if (!Number.isFinite(n)) return '-';
    return (n * 100).toFixed(decimals) + '%';
  }

  function isFinisherSkill(skillName) {
    const lower = (skillName || '').toLowerCase();
    return FINISHER_SKILLS.some((f) => lower.includes(f.toLowerCase()));
  }

  function isFinisherOnlySupport(gemName) {
    const lower = (gemName || '').toLowerCase();
    return FINISHER_ONLY_SUPPORTS.some((s) => lower === s.toLowerCase() || lower.startsWith(s.toLowerCase()));
  }

  function isClearSupport(gemName) {
    const lower = (gemName || '').toLowerCase();
    return CLEAR_SUPPORTS.some((s) => lower.includes(s.toLowerCase()));
  }

  function isLineageSupport(gemName) {
    const lower = (gemName || '').toLowerCase();
    return LINEAGE_SUPPORTS.some((s) => lower.includes(s.toLowerCase()));
  }

  /**
   * Run DPS & EHP bottleneck diagnostics on decoded build data.
   */
  function runDiagnostics(data) {
    const st = data.stats || {};
    const alerts = [];

    const fireRes = toNum(st.FireResist, 0);
    const coldRes = toNum(st.ColdResist, 0);
    const lightRes = toNum(st.LightningResist, 0);
    const chaosRes = toNum(st.ChaosResist, 0);

    const fireOver = toNum(st.FireResistOverCap, 0);
    const coldOver = toNum(st.ColdResistOverCap, 0);
    const lightOver = toNum(st.LightningResistOverCap, 0);

    [
      ['Fire', fireRes, fireOver],
      ['Cold', coldRes, coldOver],
      ['Lightning', lightRes, lightOver],
    ].forEach(([elem, res, over]) => {
      if (res < 75) {
        alerts.push({
          severity: 'critical',
          category: 'Resistances',
          title: `${elem} Resistance uncapped (${fmtNum(res, 0)}%)`,
          detail: `Missing ${fmtNum(75 - res, 0)}% ${elem} Resistance to reach the 75% baseline cap.`,
        });
      } else if (over < 15) {
        alerts.push({
          severity: 'warning',
          category: 'OverCap',
          title: `Tight ${elem} OverCap (+${fmtNum(over, 0)}%)`,
          detail: `Under +15% OverCap leaves ${elem} Resistance exposed to Elemental Weakness or Exposure debuffs.`,
        });
      }
    });

    if (chaosRes < 50) {
      const dmgRatio = ((100 - chaosRes) / 25).toFixed(2);
      alerts.push({
        severity: chaosRes <= 0 ? 'critical' : 'warning',
        category: 'Chaos Res',
        title: `Low Chaos Resistance (${fmtNum(chaosRes, 0)}%)`,
        detail: `Taking ${dmgRatio}x more Chaos damage than a 75%-capped character. Prioritize Chaos Res suffixes on rings, belt, or boots.`,
      });
    } else if (chaosRes < 75) {
      alerts.push({
        severity: 'info',
        category: 'Chaos Res',
        title: `Chaos Resistance below cap (${fmtNum(chaosRes, 0)}%)`,
        detail: `Need +${fmtNum(75 - chaosRes, 0)}% Chaos Resistance to hit 75% cap for T15+ rituals and Pinnacle bosses.`,
      });
    }

    // Attributes
    [
      ['Strength', toNum(st.Str), toNum(st.ReqStr)],
      ['Dexterity', toNum(st.Dex), toNum(st.ReqDex)],
      ['Intelligence', toNum(st.Int), toNum(st.ReqInt)],
    ].forEach(([attr, cur, req]) => {
      if (req > 0 && cur < req) {
        alerts.push({
          severity: 'critical',
          category: 'Attributes',
          title: `${attr} shortfall (${fmtNum(cur, 0)} / ${fmtNum(req, 0)})`,
          detail: `Short by ${fmtNum(req - cur, 0)} ${attr}; some gems or gear pieces cannot be equipped.`,
        });
      }
    });

    // Hit Chance
    const hitChance = toNum(st.HitChance, 100);
    if (hitChance > 0 && hitChance < 95) {
      alerts.push({
        severity: 'warning',
        category: 'Accuracy',
        title: `Hit Chance below 95% (${fmtNum(hitChance, 1)}%)`,
        detail: `Low accuracy directly penalizes both hit DPS and effective crit rate. Add flat Accuracy on gloves, rings, or weapon.`,
      });
    }

    // Unreserved Spirit
    const spiritFree = toNum(st.SpiritUnreserved, 0);
    if (spiritFree >= 30) {
      alerts.push({
        severity: 'info',
        category: 'Spirit',
        title: `${fmtNum(spiritFree, 0)} Unreserved Spirit available`,
        detail: `Enough free Spirit to slot an extra persistent buff or meta-gem (e.g., Wind Dancer, Ghost Dance, Herald, or Clarity/Vitality support).`,
      });
    }

    // Max Hit Taken
    const physMax = toNum(st.PhysicalMaximumHitTaken, 0);
    const chaosMax = toNum(st.ChaosMaximumHitTaken, 0);
    if (physMax > 0 && physMax < 8000) {
      alerts.push({
        severity: 'warning',
        category: 'Survivability',
        title: `Low Physical Max Hit (${fmtNum(physMax, 0)})`,
        detail: `Vulnerable to Pinnacle physical slams. Scale Energy Shield / Life pool, Physical-taken-as-Elemental, or Armour/Evasion layers.`,
      });
    }
    if (chaosMax > 0 && chaosMax < 6000) {
      alerts.push({
        severity: 'warning',
        category: 'Survivability',
        title: `Low Chaos Max Hit (${fmtNum(chaosMax, 0)})`,
        detail: `Chaos hits above ${fmtNum(chaosMax, 0)} will one-shot. Raising Chaos Res toward 75% yields the highest EHP return per suffix.`,
      });
    }

    // Check for Culmination / Rageforged misuse on spammed skills
    (data.skills || []).forEach((sk) => {
      if (!sk.enabled || !sk.gems.length) return;
      const finisher = isFinisherSkill(sk.active_skill);
      if (!finisher) {
        const badSups = sk.gems.filter((g) => g.is_support && g.enabled && isFinisherOnlySupport(g.name));
        if (badSups.length) {
          alerts.push({
            severity: 'warning',
            category: 'Support Mechanics',
            title: `Combo/Rage-draining support on spammed skill (${sk.active_skill})`,
            detail: `${badSups.map((g) => g.name).join(', ')} consumes all Combo/Rage on a single use and does not sustain back-to-back casts. Reserve it for one-use payoff skills like Falling Thunder.`,
          });
        }
      }
    });

    return alerts;
  }

  /**
   * Generate Mapping vs. Bossing support recommendations per active damaging skill group.
   */
  function buildSupportRecommendations(data, mode = 'mapping', includeLineage = false) {
    const recs = [];
    const skills = (data.skills || []).filter((sk) => sk.enabled && sk.gems.length > 0);

    skills.forEach((sk) => {
      const supports = sk.gems.filter((g) => g.is_support && g.enabled);
      const supportNames = supports.map((g) => g.name);
      const supportLower = supportNames.map((n) => n.toLowerCase());
      const finisher = isFinisherSkill(sk.active_skill);

      // Only generate optimization cards for main skill, FullDPS skills, or 3+ link active groups
      if (!sk.is_main && !sk.include_in_full_dps && supports.length < 2) return;

      const flags = [];
      const swaps = [];

      // Check Sustained vs Finisher violation
      const comboConsuming = supports.filter((g) => isFinisherOnlySupport(g.name));
      if (!finisher && comboConsuming.length) {
        comboConsuming.forEach((bad) => {
          const replacement = mode === 'bossing' ? 'Concentrated Area' : 'Hit and Run';
          swaps.push({
            remove: bad.name,
            add: replacement,
            reason: `Sustained-skill rule: ${bad.name} consumes all Combo/Rage on 1 hit and collapses on repeated ${sk.active_skill} spam.`,
            priority: 'High',
          });
        });
      }

      if (finisher) {
        flags.push('One-Use Payoff / Finisher Skill — Culmination & Rageforged valid');
        if (!supportLower.some((n) => n.includes('culmination'))) {
          swaps.push({
            remove: supports.find((g) => WEAK_DAMAGE_SUPPORTS.some((w) => g.name.includes(w)))?.name || '(open / weakest link)',
            add: 'Culmination II',
            reason: `Payoff skill: ${sk.active_skill} spends accumulated Combo on a single high-multiplier hit.`,
            priority: 'High',
          });
        }
      } else {
        flags.push('Spammed Multi-Use Skill — Culmination & Rageforged filtered out');
      }

      if (mode === 'mapping') {
        const preservedClear = supports.filter((g) => isClearSupport(g.name));
        if (preservedClear.length) {
          flags.push(`Preserving clear links: ${preservedClear.map((g) => g.name).join(', ')}`);
        }
        // Replace weak damage supports with sustained mapping supports
        supports.forEach((g) => {
          if (swaps.some((sw) => sw.remove === g.name)) return;
          if (WEAK_DAMAGE_SUPPORTS.some((w) => g.name.toLowerCase().includes(w.toLowerCase()))) {
            const candidate = SUSTAINED_MAP_SUPPORTS.find((c) => !supportLower.some((s) => s.includes(c.name.toLowerCase())));
            if (candidate) {
              swaps.push({
                remove: g.name,
                add: candidate.name,
                reason: `${candidate.role} — ${candidate.manaNote}. Keeps pack clear links intact.`,
                priority: 'Medium',
              });
            }
          }
        });
      } else {
        // Bossing mode: allow swapping pure clear supports for sustained single-target multipliers
        const clearLinks = supports.filter((g) => isClearSupport(g.name));
        clearLinks.forEach((cl, idx) => {
          const candidate = SUSTAINED_BOSS_SUPPORTS.find(
            (c) => !supportLower.some((s) => s.includes(c.name.toLowerCase())) &&
              !swaps.some((sw) => sw.add === c.name)
          );
          if (candidate) {
            swaps.push({
              remove: cl.name,
              add: candidate.name,
              reason: `Bossing swap #${idx + 1}: trade pure clear coverage for ${candidate.role.toLowerCase()} (${candidate.manaNote}).`,
              priority: 'High',
            });
          }
        });
        supports.forEach((g) => {
          if (swaps.some((sw) => sw.remove === g.name)) return;
          if (WEAK_DAMAGE_SUPPORTS.some((w) => g.name.toLowerCase().includes(w.toLowerCase()))) {
            const candidate = SUSTAINED_BOSS_SUPPORTS.find(
              (c) => !supportLower.some((s) => s.includes(c.name.toLowerCase())) &&
                !swaps.some((sw) => sw.add === c.name)
            );
            if (candidate) {
              swaps.push({
                remove: g.name,
                add: candidate.name,
                reason: `Upgrade weak damage link to ${candidate.role.toLowerCase()}.`,
                priority: 'Medium',
              });
            }
          }
        });
      }

      if (includeLineage && sk.is_main) {
        flags.push('Lineage supports enabled (e.g., Rakiata\'s Flow / Garukhan\'s Resolve)');
      } else {
        const equippedLineage = supports.filter((g) => isLineageSupport(g.name));
        if (equippedLineage.length) {
          flags.push(`Equipped Lineage gem detected: ${equippedLineage.map((g) => g.name).join(', ')}`);
        }
      }

      recs.push({
        group: sk.group,
        skill: sk.active_skill,
        isMain: sk.is_main,
        isFinisher: finisher,
        currentSupports: supportNames,
        flags,
        swaps,
      });
    });

    return recs;
  }

  /**
   * Audit equipped rare items for dead/redundant affixes and suggest slot-by-slot upgrades.
   */
  function auditGearAffixes(data) {
    const st = data.stats || {};
    const isAttackBuild = toNum(st.MainHandAccuracy, 0) > 0 || (data.skills || []).some((s) =>
      s.is_main && /wave|strike|slam|arrow|shot|thunder|bell|spear/i.test(s.active_skill)
    );
    const chaosRes = toNum(st.ChaosResist, 0);
    const fireOver = toNum(st.FireResistOverCap, 0);
    const coldOver = toNum(st.ColdResistOverCap, 0);
    const lightOver = toNum(st.LightningResistOverCap, 0);

    const audits = [];
    const targetGroups = ['Weapons & Offhand', 'Armour', 'Jewellery & Belt'];

    targetGroups.forEach((gname) => {
      const items = (data.equipment_grouped || {})[gname] || [];
      items.forEach((it) => {
        const issues = [];
        const targets = [];

        if (it.rarity === 'UNIQUE') {
          audits.push({
            slot: it.display_slot,
            name: it.name,
            base: it.base,
            rarity: it.rarity,
            issues: [],
            targets: ['Unique slot — check resistance OverCap before swapping to a high-tier Rare.'],
            status: 'unique',
          });
          return;
        }

        const mods = it.mods || [];
        mods.forEach((m) => {
          const ml = m.toLowerCase();
          if (isAttackBuild && /cast speed|spell damage|\+\d+ to level of all spell/.test(ml)) {
            issues.push(`Dead caster mod on attack build: "${m}"`);
          }
          if (/stun threshold|light radius|reduced attribute requirements|thorns|reflects/.test(ml)) {
            issues.push(`Low-value utility suffix/prefix: "${m}"`);
          }
          if (/gain \d+ mana per enemy killed/.test(ml)) {
            issues.push(`Redundant on-kill mana sustain (weak on bosses): "${m}"`);
          }
          if (/fire resistance/.test(ml) && fireOver > 35) {
            issues.push(`Excess Fire OverCap (+${fmtNum(fireOver, 0)}%): could convert to Chaos Res or Crit.`);
          }
          if (/cold resistance/.test(ml) && coldOver > 35) {
            issues.push(`Excess Cold OverCap (+${fmtNum(coldOver, 0)}%): could convert to Chaos Res or Crit.`);
          }
          if (/lightning resistance/.test(ml) && lightOver > 35) {
            issues.push(`Excess Lightning OverCap (+${fmtNum(lightOver, 0)}%): could convert to Chaos Res or Crit.`);
          }
        });

        // Slot-specific upgrade targets
        const slot = it.display_slot;
        if (slot.startsWith('Weapon')) {
          targets.push('Prioritize high flat Physical/Elemental damage, % Physical, Attack Speed, and +Levels to Melee/Attack Skills.');
        } else if (slot === 'Helmet' || slot === 'Body Armour') {
          targets.push('Maximize flat + % Energy Shield / Evasion prefixes and Spirit (Body/Amulet).');
        } else if (slot === 'Gloves') {
          targets.push('Target flat Added Damage, Attack Speed, Crit Damage Bonus, and Accuracy/Chaos Res.');
        } else if (slot === 'Boots') {
          targets.push('Lock 30–35% Movement Speed prefix + Life/ES + Chaos Resistance suffix.');
        } else if (slot === 'Amulet') {
          targets.push('Seek +2/+3 to Skill Levels, Spirit, Crit Chance/Multi, and high ES/Life.');
        } else if (slot.startsWith('Ring') || slot === 'Belt') {
          if (chaosRes < 75) {
            targets.push('Prime Chaos Resistance (+25–35%) suffix slot alongside flat Added Damage & Life/ES.');
          } else {
            targets.push('Push flat Added Damage prefixes, Crit/Attack Speed, and Intelligence/Strength as needed.');
          }
        }

        audits.push({
          slot,
          name: it.name,
          base: it.base,
          rarity: it.rarity,
          issues,
          targets,
          status: issues.length >= 2 ? 'priority' : issues.length === 1 ? 'tweak' : 'solid',
        });
      });
    });

    return audits;
  }

  /**
   * Generate a downloadable Markdown report matching the PoB2 Workbench schema.
   */
  function generateMarkdownReport(data, mode = 'mapping', includeLineage = false) {
    const ch = data.character || {};
    const st = data.stats || {};
    const alerts = runDiagnostics(data);
    const recs = buildSupportRecommendations(data, mode, includeLineage);
    const audits = auditGearAffixes(data);
    const lines = [];

    (data.warnings || []).forEach((w) => {
      lines.push(`> **Warning:** ${w}`, '');
    });

    let title = `Level ${ch.level || '?'} ${ch.ascendancy || ch.class || 'Unknown'}`;
    if (ch.ascendancy && ch.class) title += ` (${ch.class})`;
    lines.push(`# ${title} — PoB2 Workbench Report`, '');

    lines.push('## Character Overview');
    lines.push(`- **Attributes:** Str ${fmtNum(st.Str, 0)} (Req ${fmtNum(st.ReqStr, 0)}) | Dex ${fmtNum(st.Dex, 0)} (Req ${fmtNum(st.ReqDex, 0)}) | Int ${fmtNum(st.Int, 0)} (Req ${fmtNum(st.ReqInt, 0)})`);
    lines.push(`- **Spirit:** ${fmtNum(st.Spirit, 0)} total (${fmtNum(st.SpiritUnreserved, 0)} unreserved)`);
    lines.push(`- **Movement Speed:** ${fmtPctMult(st.EffectiveMovementSpeedMod)} (While Using Skill: ${fmtPctMult(st.MovementSpeedWhileUsingSkill)})`);
    lines.push(`- **Charges:** Power ${fmtNum(st.PowerCharges, 0)}/${fmtNum(st.PowerChargesMax, 0)} | Frenzy ${fmtNum(st.FrenzyCharges, 0)}/${fmtNum(st.FrenzyChargesMax, 0)} | Endurance ${fmtNum(st.EnduranceCharges, 0)}/${fmtNum(st.EnduranceChargesMax, 0)}`);
    if (toNum(st.Rage) > 0) {
      lines.push(`- **Rage:** ${fmtNum(st.Rage, 0)} (Regen: ${fmtNum(st.RageRegenRecovery)}/s)`);
    }
    if (data.buffs && data.buffs.buffs) lines.push(`- **Active Buffs:** ${data.buffs.buffs}`);
    if (data.buffs && data.buffs.curses) lines.push(`- **Active Curses:** ${data.buffs.curses}`);
    lines.push('');

    lines.push('## Damage & Offense');
    lines.push(`- **Full DPS:** ${fmtNum(st.FullDPS)} (DoT: ${fmtNum(st.FullDotDPS)})`);
    lines.push(`- **Main Skill Combined DPS:** ${fmtNum(st.CombinedDPS)} (Hit DPS: ${fmtNum(st.TotalDPS)}, Ignite DPS: ${fmtNum(st.IgniteDPS)})`);
    lines.push(`- **Average Hit:** ${fmtNum(st.AverageDamage)} | **Speed:** ${fmtNum(st.Speed, 2)}/s`);
    lines.push(`- **Crit:** ${fmtNum(st.CritChance, 2)}% chance | ${fmtPctMult(st.CritMultiplier, 0)} multiplier`);
    lines.push(`- **Hit Chance:** ${fmtNum(st.HitChance)}% | **Mana Cost:** ${fmtNum(st.ManaCost)} (${fmtNum(st.ManaPerSecondCost)}/s)`);
    lines.push('');

    lines.push('## Defences & Survivability');
    lines.push(`- **Total EHP:** ${fmtNum(st.TotalEHP)}`);
    lines.push(`- **Life:** ${fmtNum(st.Life, 0)} (${fmtNum(st.LifeUnreserved, 0)} unreserved) | **Energy Shield:** ${fmtNum(st.EnergyShield, 0)} | **Mana:** ${fmtNum(st.Mana, 0)}`);
    lines.push(`- **Evasion:** ${fmtNum(st.Evasion, 0)} (${fmtNum(st.EvadeChance)}%) | **Armour:** ${fmtNum(st.Armour, 0)} (${fmtNum(st.PhysicalDamageReduction)}% DR) | **Block:** ${fmtNum(st.EffectiveBlockChance)}%`);
    lines.push(`- **Resistances:** Fire ${fmtNum(st.FireResist, 0)}% (+${fmtNum(st.FireResistOverCap, 0)}%) | Cold ${fmtNum(st.ColdResist, 0)}% (+${fmtNum(st.ColdResistOverCap, 0)}%) | Lightning ${fmtNum(st.LightningResist, 0)}% (+${fmtNum(st.LightningResistOverCap, 0)}%) | Chaos ${fmtNum(st.ChaosResist, 0)}%`);
    lines.push(`- **Max Hit Taken:** Phys ${fmtNum(st.PhysicalMaximumHitTaken, 0)} | Fire ${fmtNum(st.FireMaximumHitTaken, 0)} | Cold ${fmtNum(st.ColdMaximumHitTaken, 0)} | Lightning ${fmtNum(st.LightningMaximumHitTaken, 0)} | Chaos ${fmtNum(st.ChaosMaximumHitTaken, 0)}`);
    lines.push('');

    if (alerts.length) {
      lines.push('## Workbench Diagnostics');
      alerts.forEach((a) => {
        lines.push(`- **[${a.severity.toUpperCase()}] ${a.title}:** ${a.detail}`);
      });
      lines.push('');
    }

    lines.push(`## Support Gem Recommendations (${mode === 'bossing' ? 'Bossing' : 'Mapping'} Mode)`);
    recs.forEach((r) => {
      lines.push(`### ${r.skill}${r.isMain ? ' (MAIN)' : ''}`);
      lines.push(`- *Current Supports:* ${r.currentSupports.join(', ') || 'None'}`);
      r.flags.forEach((f) => lines.push(`- *Rule:* ${f}`));
      if (r.swaps.length) {
        r.swaps.forEach((sw) => {
          lines.push(`- **Swap:** Remove \`${sw.remove}\` -> Add \`${sw.add}\` (${sw.reason})`);
        });
      } else {
        lines.push('- *Status:* Current support links already align cleanly with this mode.');
      }
      lines.push('');
    });

    lines.push('## Slot-by-Slot Gear Audit');
    audits.forEach((a) => {
      lines.push(`- **${a.slot} — ${a.name}** (${a.rarity})`);
      a.issues.forEach((iss) => lines.push(`  - *Issue:* ${iss}`));
      a.targets.forEach((t) => lines.push(`  - *Target:* ${t}`));
    });
    lines.push('');

    lines.push('## Equipment (Grouped)');
    Object.entries(data.equipment_grouped || {}).forEach(([gname, items]) => {
      lines.push(`### ${gname}`);
      items.forEach((it) => {
        lines.push(`- **${it.display_slot}:** ${it.name}${it.base && it.base !== it.name ? ` (${it.base})` : ''} — *${it.rarity}*`);
        if (it.mods.length) lines.push(`  - ${it.mods.join(' ; ')}`);
      });
      lines.push('');
    });

    if (data.notes) {
      lines.push('## Build Notes', data.notes, '');
    }

    return lines.join('\n');
  }

  global.PoB2Optimizer = {
    toNum,
    fmtNum,
    fmtCompact,
    fmtPctMult,
    isFinisherSkill,
    isFinisherOnlySupport,
    isClearSupport,
    isLineageSupport,
    runDiagnostics,
    buildSupportRecommendations,
    auditGearAffixes,
    generateMarkdownReport,
  };
})(typeof window !== 'undefined' ? window : globalThis);
