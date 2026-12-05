/**
 * PoB2 Multi-Snapshot Progression Timeline (Rank #6)
 * Tracks 2–6 character progression snapshots (e.g. Act 6 -> Early Maps -> T15 Farm -> Bossing)
 * with customizable milestone labels, step-over-step deltas, and biggest-jump highlights.
 */

(function (global) {
  'use strict';

  const MAX_SNAPSHOTS = 6;

  function toNum(v, fallback = 0) {
    if (v === undefined || v === null || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function extractSnapshotMetrics(build, label) {
    const ch = (build && build.character) || {};
    const st = (build && build.stats) || {};
    const mainSkill = ((build && build.skills) || []).find((s) => s.is_main);
    const life = toNum(st.Life, 0);
    const es = toNum(st.EnergyShield, 0);

    return {
      label: label || `Lv ${ch.level || '?'} ${ch.ascendancy || ch.class || 'Snapshot'}`,
      level: toNum(ch.level, 0),
      ascendancy: ch.ascendancy || ch.class || 'Unknown',
      mainSkill: mainSkill ? mainSkill.active_skill : '-',
      dps: toNum(st.FullDPS || st.CombinedDPS || st.TotalDPS, 0),
      ehp: toNum(st.TotalEHP, 0),
      pool: life + es,
      life,
      es,
      chaosRes: toNum(st.ChaosResist, 0),
      physMax: toNum(st.PhysicalMaximumHitTaken, 0),
      passives: (build && build.tree && build.tree.allocated_node_count) || 0,
    };
  }

  /**
   * Compute step-by-step progression deltas and identify the biggest jump per metric.
   */
  function analyzeTimeline(snapshots) {
    const rows = (snapshots || []).map((snap, idx) => {
      const m = snap.metrics || extractSnapshotMetrics(snap.build, snap.label);
      const prev = idx > 0 ? (snapshots[idx - 1].metrics || extractSnapshotMetrics(snapshots[idx - 1].build, snapshots[idx - 1].label)) : null;

      const dpsDelta = prev ? m.dps - prev.dps : 0;
      const ehpDelta = prev ? m.ehp - prev.ehp : 0;
      const poolDelta = prev ? m.pool - prev.pool : 0;
      const chaosDelta = prev ? m.chaosRes - prev.chaosRes : 0;

      const dpsPct = prev && prev.dps > 0 ? (dpsDelta / prev.dps) * 100 : 0;
      const ehpPct = prev && prev.ehp > 0 ? (ehpDelta / prev.ehp) * 100 : 0;

      return {
        index: idx,
        id: snap.id || `snap_${idx}`,
        ...m,
        dpsDelta,
        dpsPct,
        ehpDelta,
        ehpPct,
        poolDelta,
        chaosDelta,
      };
    });

    const findBiggestIdx = (field) => {
      if (rows.length < 2) return -1;
      let bestIdx = -1;
      let bestVal = 0;
      for (let i = 1; i < rows.length; i++) {
        if (rows[i][field] > bestVal) {
          bestVal = rows[i][field];
          bestIdx = i;
        }
      }
      return bestIdx;
    };

    const biggest = {
      dpsIdx: findBiggestIdx('dpsDelta'),
      ehpIdx: findBiggestIdx('ehpDelta'),
      poolIdx: findBiggestIdx('poolDelta'),
      chaosIdx: findBiggestIdx('chaosDelta'),
    };

    return {
      rows,
      biggest,
      labels: rows.map((r) => r.label),
      series: {
        dps: rows.map((r) => Math.round(r.dps)),
        ehp: rows.map((r) => Math.round(r.ehp)),
        pool: rows.map((r) => Math.round(r.pool)),
        chaosRes: rows.map((r) => Math.round(r.chaosRes)),
      },
    };
  }

  /**
   * Built-in 4-stage sample progression (Act 6 -> Early Maps -> T15 Farm -> Pinnacle Bossing)
   * so users can preview the timeline in one click.
   */
  function getSampleProgressionSnapshots() {
    const sampleA = global.PoB2SampleBuild && global.PoB2Decoder
      ? global.PoB2Decoder.decodeAndParse(global.PoB2SampleBuild.xml)
      : null;
    const sampleB = global.PoB2SampleBuild && global.PoB2Decoder
      ? global.PoB2Decoder.decodeAndParse(global.PoB2SampleBuild.xmlUpgraded)
      : null;

    const act6Metrics = {
      label: 'Act 6 Campaign',
      level: 64,
      ascendancy: 'Invoker',
      mainSkill: 'Storm Wave',
      dps: 48200,
      ehp: 14600,
      pool: 2450,
      life: 1420,
      es: 1030,
      chaosRes: -18,
      physMax: 2950,
      passives: 72,
    };

    const earlyMapsMetrics = {
      label: 'Early Maps (T5)',
      level: 82,
      ascendancy: 'Invoker',
      mainSkill: 'Storm Wave',
      dps: 174500,
      ehp: 36800,
      pool: 4380,
      life: 1680,
      es: 2700,
      chaosRes: 14,
      physMax: 5120,
      passives: 98,
    };

    const t15Metrics = sampleA
      ? extractSnapshotMetrics(sampleA, 'T15 Farm (Baseline)')
      : {
          label: 'T15 Farm (Baseline)',
          level: 94,
          ascendancy: 'Invoker',
          mainSkill: 'Storm Wave',
          dps: 412680,
          ehp: 64820,
          pool: 6460,
          life: 1840,
          es: 4620,
          chaosRes: 38,
          physMax: 7480,
          passives: 115,
        };

    const bossMetrics = sampleB
      ? extractSnapshotMetrics(sampleB, 'Pinnacle Bossing')
      : {
          label: 'Pinnacle Bossing',
          level: 96,
          ascendancy: 'Invoker',
          mainSkill: 'Storm Wave',
          dps: 548920,
          ehp: 92450,
          pool: 7860,
          life: 2020,
          es: 5840,
          chaosRes: 75,
          physMax: 11420,
          passives: 117,
        };

    return [
      { id: 'sample_1', label: act6Metrics.label, metrics: act6Metrics },
      { id: 'sample_2', label: earlyMapsMetrics.label, metrics: earlyMapsMetrics },
      { id: 'sample_3', label: t15Metrics.label, metrics: t15Metrics },
      { id: 'sample_4', label: bossMetrics.label, metrics: bossMetrics },
    ];
  }

  global.PoB2Timeline = {
    MAX_SNAPSHOTS,
    extractSnapshotMetrics,
    analyzeTimeline,
    getSampleProgressionSnapshots,
  };
})(typeof window !== 'undefined' ? window : globalThis);
