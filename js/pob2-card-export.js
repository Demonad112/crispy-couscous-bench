/**
 * PoB2 Discord/Reddit Build Card PNG Exporter (Rank #7)
 * Renders a crisp 1200x675 dark-fantasy obsidian-and-brass Build Summary Card
 * onto an HTML5 Canvas with zero text overlap and 1-click PNG download.
 */

(function (global) {
  'use strict';

  const CARD_W = 1200;
  const CARD_H = 675;

  function toNum(v, fallback = 0) {
    if (v === undefined || v === null || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmtCompact(v) {
    const n = toNum(v, 0);
    if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(Math.round(n));
  }

  function fmtInt(v) {
    return Math.round(toNum(v, 0)).toLocaleString('en-US');
  }

  function truncate(str, maxChars) {
    const s = String(str || '');
    return s.length > maxChars ? s.slice(0, maxChars - 1) + '…' : s;
  }

  function drawChamferedRect(ctx, x, y, w, h, cut) {
    ctx.beginPath();
    ctx.moveTo(x + cut, y);
    ctx.lineTo(x + w - cut, y);
    ctx.lineTo(x + w, y + cut);
    ctx.lineTo(x + w, y + h - cut);
    ctx.lineTo(x + w - cut, y + h);
    ctx.lineTo(x + cut, y + h);
    ctx.lineTo(x, y + h - cut);
    ctx.lineTo(x, y + cut);
    ctx.closePath();
  }

  function renderBuildCardToCanvas(canvas, build, mode) {
    if (!canvas || !build) return;
    canvas.width = CARD_W;
    canvas.height = CARD_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const ch = build.character || {};
    const st = build.stats || {};
    const mainSkill = (build.skills || []).find((s) => s.is_main);
    const alerts = global.PoB2Optimizer ? global.PoB2Optimizer.runDiagnostics(build) : [];

    // 1. Deep Obsidian Background + Warm Brass Glow
    ctx.fillStyle = '#0E1013';
    ctx.fillRect(0, 0, CARD_W, CARD_H);

    const glow = ctx.createRadialGradient(600, 0, 40, 600, 60, 680);
    glow.addColorStop(0, 'rgba(200, 155, 83, 0.16)');
    glow.addColorStop(1, 'rgba(14, 16, 19, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, CARD_W, CARD_H);

    // 2. Outer Brass Frame & Corner Brackets
    ctx.strokeStyle = '#272C38';
    ctx.lineWidth = 2;
    ctx.strokeRect(20, 20, CARD_W - 40, CARD_H - 40);

    ctx.strokeStyle = '#C89B53';
    ctx.lineWidth = 3;
    const bLen = 26;
    // Top-left
    ctx.beginPath(); ctx.moveTo(20, 20 + bLen); ctx.lineTo(20, 20); ctx.lineTo(20 + bLen, 20); ctx.stroke();
    // Top-right
    ctx.beginPath(); ctx.moveTo(CARD_W - 20 - bLen, 20); ctx.lineTo(CARD_W - 20, 20); ctx.lineTo(CARD_W - 20, 20 + bLen); ctx.stroke();
    // Bottom-left
    ctx.beginPath(); ctx.moveTo(20, CARD_H - 20 - bLen); ctx.lineTo(20, CARD_H - 20); ctx.lineTo(20 + bLen, CARD_H - 20); ctx.stroke();
    // Bottom-right
    ctx.beginPath(); ctx.moveTo(CARD_W - 20 - bLen, CARD_H - 20); ctx.lineTo(CARD_W - 20, CARD_H - 20); ctx.lineTo(CARD_W - 20, CARD_H - 20 - bLen); ctx.stroke();

    // 3. Header Crest Hexagon + Title
    const cx = 84;
    const cy = 88;
    const r = 34;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      const px = cx + r * Math.cos(a);
      const py = cy + r * Math.sin(a);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(200, 155, 83, 0.12)';
    ctx.fill();
    ctx.strokeStyle = '#C89B53';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Inner diamond sigil
    ctx.fillStyle = '#C89B53';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 14);
    ctx.lineTo(cx + 12, cy);
    ctx.lineTo(cx, cy + 14);
    ctx.lineTo(cx - 12, cy);
    ctx.closePath();
    ctx.fill();

    // Character Title
    const title = `Level ${ch.level || '?'} ${ch.ascendancy || ch.class || 'Path of Exile 2 Build'}`;
    ctx.fillStyle = '#EBE5D8';
    ctx.font = '700 34px Cinzel, Georgia, serif';
    ctx.fillText(truncate(title, 36), 138, 82);

    // Subtitle line (Class, Main Skill, Passives)
    const subParts = [
      ch.class && ch.ascendancy ? ch.class : null,
      mainSkill ? `Main Skill: ${mainSkill.active_skill}` : null,
      build.tree?.allocated_node_count ? `${build.tree.allocated_node_count} Passives` : null,
    ].filter(Boolean);
    ctx.fillStyle = '#9C9689';
    ctx.font = '500 18px Inter, system-ui, sans-serif';
    ctx.fillText(truncate(subParts.join('  ·  '), 68), 138, 114);

    // Mode Badge top-right
    const modeLabel = mode === 'bossing' ? 'BOSSING MODE' : 'MAPPING MODE';
    drawChamferedRect(ctx, CARD_W - 220, 56, 172, 38, 6);
    ctx.fillStyle = 'rgba(200, 155, 83, 0.14)';
    ctx.fill();
    ctx.strokeStyle = '#C89B53';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#C89B53';
    ctx.font = '600 14px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(modeLabel, CARD_W - 134, 80);
    ctx.textAlign = 'left';

    // Header divider line
    ctx.strokeStyle = '#272C38';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(48, 144);
    ctx.lineTo(CARD_W - 48, 144);
    ctx.stroke();

    // 4. Four Hero KPI Cards
    const life = toNum(st.Life, 0);
    const es = toNum(st.EnergyShield, 0);
    const kpis = [
      {
        label: 'FULL DPS',
        val: fmtCompact(st.FullDPS || st.CombinedDPS),
        sub: `Main: ${fmtCompact(st.CombinedDPS || st.TotalDPS)}`,
        accent: '#C89B53',
      },
      {
        label: 'TOTAL EHP',
        val: fmtCompact(st.TotalEHP),
        sub: `Evade ${Math.round(toNum(st.EvadeChance, 0))}% · PDR ${Math.round(toNum(st.PhysicalDamageReduction, 0))}%`,
        accent: '#52B788',
      },
      {
        label: 'LIFE + ENERGY SHIELD',
        val: fmtInt(life + es),
        sub: `${fmtInt(life)} Life / ${fmtInt(es)} ES`,
        accent: '#5AA3CF',
      },
      {
        label: 'PHYS / CHAOS MAX HIT',
        val: `${fmtCompact(st.PhysicalMaximumHitTaken)} / ${fmtCompact(st.ChaosMaximumHitTaken)}`,
        sub: `Spirit ${fmtInt(st.Spirit)} (${fmtInt(st.SpiritUnreserved)} free)`,
        accent: '#B46AB8',
      },
    ];

    const kpiW = 262;
    const kpiH = 112;
    const kpiGap = 18;
    const startX = 48;
    const startY = 166;

    kpis.forEach((k, idx) => {
      const x = startX + idx * (kpiW + kpiGap);
      ctx.fillStyle = '#14171D';
      ctx.fillRect(x, startY, kpiW, kpiH);
      ctx.strokeStyle = '#272C38';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, startY, kpiW, kpiH);

      // Top accent bar
      ctx.fillStyle = k.accent;
      ctx.fillRect(x, startY, kpiW, 3);

      ctx.fillStyle = '#9C9689';
      ctx.font = '600 13px Inter, system-ui, sans-serif';
      ctx.fillText(k.label, x + 16, startY + 28);

      ctx.fillStyle = '#EBE5D8';
      ctx.font = '700 30px "JetBrains Mono", monospace';
      ctx.fillText(truncate(k.val, 14), x + 16, startY + 68);

      ctx.fillStyle = '#8A8479';
      ctx.font = '400 13px Inter, system-ui, sans-serif';
      ctx.fillText(truncate(k.sub, 30), x + 16, startY + 95);
    });

    // 5. Lower Left Panel: Segmented Resistances
    const panelY = 304;
    const panelH = 292;
    const leftW = 530;
    ctx.fillStyle = '#14171D';
    ctx.fillRect(48, panelY, leftW, panelH);
    ctx.strokeStyle = '#272C38';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(48, panelY, leftW, panelH);

    ctx.fillStyle = '#EBE5D8';
    ctx.font = '600 18px Cinzel, Georgia, serif';
    ctx.fillText('RESISTANCES & OVERCAP', 68, panelY + 34);

    const resRows = [
      { name: 'Fire', val: toNum(st.FireResist, 0), over: toNum(st.FireResistOverCap, 0), color: '#DF7438' },
      { name: 'Cold', val: toNum(st.ColdResist, 0), over: toNum(st.ColdResistOverCap, 0), color: '#5AA3CF' },
      { name: 'Lightning', val: toNum(st.LightningResist, 0), over: toNum(st.LightningResistOverCap, 0), color: '#E0BE42' },
      { name: 'Chaos', val: toNum(st.ChaosResist, 0), over: null, color: '#B46AB8' },
    ];

    resRows.forEach((r, idx) => {
      const ry = panelY + 68 + idx * 54;
      ctx.fillStyle = '#EBE5D8';
      ctx.font = '500 16px Inter, system-ui, sans-serif';
      ctx.fillText(r.name, 68, ry);

      ctx.fillStyle = r.color;
      ctx.font = '700 17px "JetBrains Mono", monospace';
      const valText =
        r.over !== null
          ? `${Math.round(r.val)}% (+${Math.round(r.over)} OC)`
          : `${Math.round(r.val)}%`;
      ctx.textAlign = 'right';
      ctx.fillText(valText, 48 + leftW - 20, ry);
      ctx.textAlign = 'left';

      // 15 segmented cells
      const segCount = 15;
      const segW = 29;
      const segGap = 3;
      const filled = Math.max(0, Math.min(segCount, Math.round((r.val / 75) * segCount)));
      for (let s = 0; s < segCount; s++) {
        const sx = 68 + s * (segW + segGap);
        ctx.fillStyle = s < filled ? r.color : '#1C2029';
        ctx.fillRect(sx, ry + 10, segW, 11);
      }
    });

    // 6. Lower Right Panel: Main Links & Diagnostics Status
    const rightX = 48 + leftW + 24;
    const rightW = CARD_W - 48 - rightX;
    ctx.fillStyle = '#14171D';
    ctx.fillRect(rightX, panelY, rightW, panelH);
    ctx.strokeStyle = '#272C38';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rightX, panelY, rightW, panelH);

    ctx.fillStyle = '#EBE5D8';
    ctx.font = '600 18px Cinzel, Georgia, serif';
    ctx.fillText('DIAGNOSTICS & MAIN LINKS', rightX + 20, panelY + 34);

    // Main Skill Supports summary
    const supports = mainSkill
      ? (mainSkill.gems || []).filter((g) => g.is_support && g.enabled).map((g) => g.name)
      : [];
    ctx.fillStyle = '#C89B53';
    ctx.font = '600 14px "JetBrains Mono", monospace';
    ctx.fillText(
      truncate(`${mainSkill ? mainSkill.active_skill : 'Main Skill'} (${supports.length} supports):`, 48),
      rightX + 20,
      panelY + 66
    );
    ctx.fillStyle = '#B7C6E0';
    ctx.font = '400 14px Inter, system-ui, sans-serif';
    ctx.fillText(truncate(supports.join(' · ') || 'No supports detected', 58), rightX + 20, panelY + 90);

    // Divider
    ctx.strokeStyle = '#272C38';
    ctx.beginPath();
    ctx.moveTo(rightX + 20, panelY + 110);
    ctx.lineTo(rightX + rightW - 20, panelY + 110);
    ctx.stroke();

    // Top 3 Diagnostics
    if (!alerts.length) {
      ctx.fillStyle = 'rgba(82, 183, 136, 0.14)';
      ctx.fillRect(rightX + 20, panelY + 128, rightW - 40, 62);
      ctx.fillStyle = '#52B788';
      ctx.fillRect(rightX + 20, panelY + 128, 4, 62);
      ctx.fillStyle = '#8EE0B2';
      ctx.font = '600 16px Inter, system-ui, sans-serif';
      ctx.fillText('All Diagnostics Clear', rightX + 36, panelY + 155);
      ctx.fillStyle = '#9C9689';
      ctx.font = '400 13px Inter, system-ui, sans-serif';
      ctx.fillText('Resistances, OverCap, attributes, and support rules pass.', rightX + 36, panelY + 177);
    } else {
      alerts.slice(0, 3).forEach((al, idx) => {
        const ay = panelY + 126 + idx * 50;
        const barColor =
          al.severity === 'critical' ? '#D9534F' : al.severity === 'warning' ? '#D89B3C' : '#5BA4CF';
        ctx.fillStyle = '#1A1E26';
        ctx.fillRect(rightX + 20, ay, rightW - 40, 42);
        ctx.fillStyle = barColor;
        ctx.fillRect(rightX + 20, ay, 4, 42);
        ctx.fillStyle = '#EBE5D8';
        ctx.font = '600 14px Inter, system-ui, sans-serif';
        ctx.fillText(truncate(al.title, 48), rightX + 34, ay + 26);
      });
    }

    // 7. Footer Strip
    ctx.fillStyle = '#6F6A60';
    ctx.font = '500 14px "JetBrains Mono", monospace';
    ctx.fillText('PoB2 Build Studio  ·  demonad112.github.io/POB2-workbench', 48, CARD_H - 36);
    ctx.textAlign = 'right';
    ctx.fillText(new Date().toISOString().slice(0, 10), CARD_W - 48, CARD_H - 36);
    ctx.textAlign = 'left';
  }

  function downloadBuildCardPng(build, mode) {
    const canvas = document.createElement('canvas');
    renderBuildCardToCanvas(canvas, build, mode);
    const ch = (build && build.character) || {};
    const slug = (ch.ascendancy || ch.class || 'build').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const filename = `pob2_card_${slug}_lv${ch.level || '0'}.png`;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return filename;
  }

  global.PoB2CardExporter = {
    CARD_W,
    CARD_H,
    renderBuildCardToCanvas,
    downloadBuildCardPng,
  };
})(typeof window !== 'undefined' ? window : globalThis);
