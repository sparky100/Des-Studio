// ui/public/publicOutcomes.js — outcome-first cards and attempt comparison
// for the published simulator (ADR-027, Phase 1). Plain-English labels lead;
// confidence intervals are support detail.

function replicationsOf(batch, fallback = 1) {
  const n = Number(batch?.summary?.numReplications)
    || Number(batch?._experiment_config?.replications)
    || Number(fallback);
  return Math.max(1, Number.isFinite(n) ? n : 1);
}

function ciFor(batch, path) {
  const ci = batch?.aggregateStats?.[path];
  return ci && Number.isFinite(Number(ci.mean)) ? ci : null;
}

function countMean(batch, path, total, fallbackReps) {
  const reps = replicationsOf(batch, fallbackReps);
  const ci = ciFor(batch, path);
  if (ci && Number(ci.n) >= 2) return ci.mean;
  return (Number(total) || 0) / reps;
}

function meanOf(batch, summaryKey, path) {
  const summary = batch?.summary || {};
  const value = summary[summaryKey];
  if (Number.isFinite(Number(value))) return Number(value);
  const ci = ciFor(batch, path);
  return ci ? Number(ci.mean) : null;
}

function fmt(value, digits = 1) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "—";
}

/**
 * A plain-English summary of the run's headline outcomes.
 * @param {Record<string, any>} batch
 * @param {number} [replicationsFallback]
 * @returns {Array<{ key: string, label: string, display: string, ci: number|null }>}
 */
export function buildHeadlineCards(batch, replicationsFallback = 1) {
  const summary = batch?.summary || {};
  const reps = replicationsOf(batch, replicationsFallback);
  const cards = [];

  const served = countMean(batch, "summary.served", summary.served, reps);
  cards.push({
    key: "served",
    metric: "summary.served",
    label: "People served (per run)",
    display: Number.isFinite(served) ? Math.round(served).toLocaleString() : "—",
    ci: ciFor(batch, "summary.served")?.halfWidth ?? null,
  });

  const avgWait = meanOf(batch, "avgWait", "summary.avgWait");
  cards.push({
    key: "avgWait",
    metric: "summary.avgWait",
    label: "Average wait",
    display: fmt(avgWait),
    ci: ciFor(batch, "summary.avgWait")?.halfWidth ?? null,
  });

  const timeInSystem = meanOf(batch, "avgTimeInSystem", "summary.avgTimeInSystem");
  if (timeInSystem != null) {
    cards.push({
      key: "avgTimeInSystem",
      metric: "summary.avgTimeInSystem",
      label: "Average time in system",
      display: fmt(timeInSystem),
      ci: ciFor(batch, "summary.avgTimeInSystem")?.halfWidth ?? null,
    });
  }

  const completion = Number.isFinite(Number(summary.servedRatio)) ? Number(summary.servedRatio) * 100 : null;
  cards.push({
    key: "completionRate",
    metric: "summary.servedRatio",
    label: "Completion rate",
    display: completion != null ? `${Math.round(completion)}%` : "—",
    ci: null,
  });

  const leftTotal = (Number(summary.reneged) || 0) + (Number(summary.balked) || 0);
  if (leftTotal > 0) {
    cards.push({
      key: "left",
      metric: null,
      label: "Left without being served (per run)",
      display: Math.round(leftTotal / reps).toLocaleString(),
      ci: null,
    });
  }

  const totalCost = Number(summary.totalCost);
  if (Number.isFinite(totalCost) && totalCost > 0) {
    cards.push({
      key: "totalCost",
      metric: "summary.totalCost",
      label: "Total cost (per run)",
      display: fmt(totalCost, 1),
      ci: ciFor(batch, "summary.totalCost")?.halfWidth ?? null,
    });
  }

  return cards;
}

/**
 * Order outcome cards so the author's chosen headline metrics lead (ADR-027
 * Phase 3). Cards not named in the preference list keep their relative order
 * after the preferred ones.
 * @param {Array<{ metric?: string|null }>} cards
 * @param {string[]} preferredMetrics
 */
export function orderHeadlineCards(cards = [], preferredMetrics = []) {
  if (!Array.isArray(preferredMetrics) || preferredMetrics.length === 0) return cards;
  const rank = new Map(preferredMetrics.map((key, index) => [key, index]));
  return [...cards].sort((a, b) => {
    const ra = a?.metric && rank.has(a.metric) ? rank.get(a.metric) : Infinity;
    const rb = b?.metric && rank.has(b.metric) ? rank.get(b.metric) : Infinity;
    if (ra === rb) return 0;
    return ra - rb;
  });
}

function metricValue(batch, key, reps) {
  const summary = batch?.summary || {};
  switch (key) {
    case "served": return countMean(batch, "summary.served", summary.served, reps);
    case "avgWait": return meanOf(batch, "avgWait", "summary.avgWait");
    case "avgTimeInSystem": return meanOf(batch, "avgTimeInSystem", "summary.avgTimeInSystem");
    case "completionRate": return Number.isFinite(Number(summary.servedRatio)) ? Number(summary.servedRatio) * 100 : null;
    case "left": {
      const repsN = replicationsOf(batch, reps);
      return ((Number(summary.reneged) || 0) + (Number(summary.balked) || 0)) / repsN;
    }
    case "totalCost": {
      const cost = Number(summary.totalCost);
      return Number.isFinite(cost) && cost > 0 ? cost : null;
    }
    default: return null;
  }
}

const COMPARE_ROWS = [
  { key: "served", label: "People served (per run)", format: value => Math.round(value).toLocaleString(), deltaFormat: d => `${d >= 0 ? "+" : ""}${Math.round(d).toLocaleString()}` },
  { key: "avgWait", label: "Average wait", format: value => fmt(value), deltaFormat: d => `${d >= 0 ? "+" : ""}${d.toFixed(1)}` },
  { key: "avgTimeInSystem", label: "Average time in system", format: value => fmt(value), deltaFormat: d => `${d >= 0 ? "+" : ""}${d.toFixed(1)}` },
  { key: "completionRate", label: "Completion rate", format: value => `${Math.round(value)}%`, deltaFormat: d => `${d >= 0 ? "+" : ""}${d.toFixed(1)} pp` },
  { key: "left", label: "Left without being served (per run)", optional: true, format: value => Math.round(value).toLocaleString(), deltaFormat: d => `${d >= 0 ? "+" : ""}${Math.round(d)}` },
  { key: "totalCost", label: "Total cost (per run)", optional: true, format: value => fmt(value, 1), deltaFormat: d => `${d >= 0 ? "+" : ""}${d.toFixed(1)}` },
];

/**
 * Rows comparing an active attempt against the baseline attempt.
 * Optional rows appear only when either attempt has a non-zero value.
 * @param {Record<string, any>} baseline
 * @param {Record<string, any>} active
 * @param {number} [baselineReps]
 * @param {number} [activeReps]
 */
export function buildComparisonRows(baseline, active, baselineReps = 1, activeReps = 1) {
  const rows = [];
  for (const row of COMPARE_ROWS) {
    const base = metricValue(baseline, row.key, baselineReps);
    const next = metricValue(active, row.key, activeReps);
    if (row.optional && (!Number.isFinite(Number(base)) || Number(base) === 0) && (!Number.isFinite(Number(next)) || Number(next) === 0)) continue;
    if (!Number.isFinite(Number(base)) && !Number.isFinite(Number(next))) continue;
    const hasDelta = Number.isFinite(Number(base)) && Number.isFinite(Number(next));
    rows.push({
      key: row.key,
      label: row.label,
      baselineText: Number.isFinite(Number(base)) ? row.format(Number(base)) : "—",
      activeText: Number.isFinite(Number(next)) ? row.format(Number(next)) : "—",
      deltaText: hasDelta ? row.deltaFormat(Number(next) - Number(base)) : "—",
      delta: hasDelta ? Number(next) - Number(base) : null,
    });
  }
  return rows;
}

/**
 * Multi-column comparison for the "Compare scenarios" experiment: the
 * baseline plus each named scenario (ADRs: visitor-saved attempts now, author
 * presets in Phase 3). Each column carries the value and its signed change
 * from the baseline.
 * @param {Record<string, any>} baseline
 * @param {Array<{ name: string, batch: Record<string, any>, reps?: number }>} scenarios
 * @param {number} [baselineReps]
 */
export function buildScenarioComparison(baseline, scenarios = [], baselineReps = 1) {
  const rows = [];
  for (const row of COMPARE_ROWS) {
    const base = metricValue(baseline, row.key, baselineReps);
    const anyPresent = Number.isFinite(Number(base)) && Number(base) !== 0
      || scenarios.some(scenario => {
        const value = metricValue(scenario.batch, row.key, scenario.reps || 1);
        return Number.isFinite(Number(value)) && Number(value) !== 0;
      });
    if (row.optional && !anyPresent) continue;
    const columns = scenarios.map(scenario => {
      const value = metricValue(scenario.batch, row.key, scenario.reps || 1);
      const hasDelta = Number.isFinite(Number(base)) && Number.isFinite(Number(value));
      return {
        valueText: Number.isFinite(Number(value)) ? row.format(Number(value)) : "—",
        deltaText: hasDelta ? row.deltaFormat(Number(value) - Number(base)) : "—",
      };
    });
    if (row.optional && !columns.some(column => column.valueText !== "—") && base === 0) continue;
    rows.push({
      key: row.key,
      label: row.label,
      baselineText: Number.isFinite(Number(base)) ? row.format(Number(base)) : "—",
      columns,
    });
  }
  return rows;
}

/**
 * Goal pass/fail chips from a completed attempt's stored outcomes.
 * @param {Record<string, any>|null|undefined} batch
 */
export function buildGoalChips(batch) {
  const outcomes = Array.isArray(batch?.goalOutcomes) ? batch.goalOutcomes : [];
  return outcomes.map((goal, index) => {
    const status = goal.status || (goal.current == null ? "no-data" : goal.met ? "met" : "not-met");
    const label = goal.label || goal.metric || `Goal ${index + 1}`;
    const statusText = status === "met" ? "Met" : status === "not-met" ? "Not met" : "No data";
    return {
      key: `${goal.metric || "goal"}-${index}`,
      label,
      status,
      statusText,
      detail: goal.current != null && goal.target != null
        ? `${fmt(goal.current)} vs target ${goal.operator || "<"} ${goal.target}`
        : "",
    };
  });
}
