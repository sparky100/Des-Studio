// ui/execute/executeHelpers.js — Pure helper constants and functions (no React dependency)

import { TOKEN_COLORS } from "../shared/tokens.js";
import { slugifyResultName, timestampForFilename, csvEscape, downloadTextFile } from "../shared/utils.js";
import { buildWaitDistEntry, finalizeWeightedStats, SUMMARY_METRICS } from "../../engine/statistics.js";
import { downloadWorkbook } from "../shared/workbook.js";
import { buildGoalGapsFromResults } from "../../llm/prompts.js";
export { downloadTextFile };

export const tokenColor = (id) => TOKEN_COLORS[(id - 1) % TOKEN_COLORS.length];
// Re-exported from the engine so this list and the one sweeps use
// (engine/sweep-runner.js) can't drift apart the way they once did.
export const CI_METRICS = SUMMARY_METRICS;
export const METRIC_LABELS = {
  "summary.total": "Arrived",
  "summary.avgWait": "Avg wait",
  "summary.avgSvc": "Avg service",
  "summary.avgSojourn": "Avg sojourn",
  "summary.avgTimeInSystem": "Avg time in system",
  "summary.served": "Served",
  "summary.reneged": "Reneged",
  "summary.balked": "Balked",
  "summary.servedRatio": "Completion rate",
  "summary.totalCost": "Total cost",
  "summary.costPerServed": "Cost / served",
  "summary.servedQuantity": "Quantity served",
  "summary.avgWIP": "Avg in system (WIP)",
  "summary.maxSojourn": "Longest sojourn",
};

// Resolve a display label for a sweep KPI metric key — either a fixed
// dot-path (METRIC_LABELS) or a goal-derived "goal:<index>" key (see
// SweepViews.jsx / execute/index.jsx), which takes its label from the
// model's own goal instead.
export const metricLabel = (metric, goals = []) => {
  if (typeof metric === "string" && metric.startsWith("goal:")) {
    const idx = parseInt(metric.slice(5), 10);
    return goals[idx]?.label || `Goal ${idx + 1}`;
  }
  return METRIC_LABELS[metric] || metric;
};

// Goal-derived options for the sweep KPI dropdown (execute/index.jsx) — lets a
// sweep be read directly against what the model's own goals measure, not just
// the fixed CI_METRICS list. Percentile-operator goals are excluded: sweep
// points don't retain each replication's raw wait sample, so they aren't
// resolvable (see engine/sweep-runner.js / SweepViews.jsx's sweepMetricStats).
export function sweepGoalKpiOptions(goals = []) {
  return goals
    .map((g, i) => ({ value: `goal:${i}`, label: g.label || `Goal ${i + 1}`, g }))
    .filter(({ g }) => g.metric && g.target != null && !(typeof g.operator === "string" && g.operator.startsWith("p")));
}

export const fmt = (value, digits = 0) => Number.isFinite(value) ? value.toFixed(digits) : "—";

// Per-resource diagnostics carried into batch results as per-replication means.
const RESOURCE_MEAN_FIELDS = ["starvationTime", "starvationPct", "maxStarvationDuration", "maxSustainedHighUtil", "maxSustainedZeroUtil", "meanDowntimePerFailure"];
const NULL_IS_ZERO = new Set(["maxStarvationDuration", "maxSustainedHighUtil", "maxSustainedZeroUtil"]);

export const COUNT_METRICS = new Set(["summary.total", "summary.served", "summary.reneged", "summary.balked"]);

export const fmtMetric = (metric, value) => {
  if (!Number.isFinite(value)) return "—";
  if (metric === "summary.servedRatio") return `${Math.round(value * 100)}%`;
  if (COUNT_METRICS.has(metric)) return String(Math.round(value));
  return value.toFixed(1);
};
export const makeBatchId = () => {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
};

export function makeBatchRuntimeMetrics(replicationPayloads, replications, wallClockMs = null) {
  const runtimeRows = replicationPayloads
    .map(payload => payload?.result?.runtimeMetrics)
    .filter(Boolean);
  const maxQueueLengthByQueue = {};

  for (const row of runtimeRows) {
    for (const [queueName, depth] of Object.entries(row.max_queue_length_by_queue || {})) {
      const numericDepth = Number(depth);
      if (!Number.isFinite(numericDepth)) continue;
      maxQueueLengthByQueue[queueName] = Math.max(maxQueueLengthByQueue[queueName] || 0, numericDepth);
    }
  }

  return {
    wall_clock_ms: wallClockMs,
    replications: replications ?? runtimeRows.length,
    events_processed: runtimeRows.reduce((sum, row) => sum + (Number(row.events_processed) || 0), 0),
    c_event_scans: runtimeRows.reduce((sum, row) => sum + (Number(row.c_event_scans) || 0), 0),
    c_events_fired: runtimeRows.reduce((sum, row) => sum + (Number(row.c_events_fired) || 0), 0),
    entities_created: runtimeRows.reduce((sum, row) => sum + (Number(row.entities_created) || 0), 0),
    entities_completed: runtimeRows.reduce((sum, row) => sum + (Number(row.entities_completed) || 0), 0),
    max_queue_length_by_queue: Object.keys(maxQueueLengthByQueue).length ? maxQueueLengthByQueue : undefined,
  };
}

// The model snapshot stored with a run: the simulated model (overrides
// applied) with experimentDefaults replaced by the settings this run actually
// used — otherwise a snapshot read on its own shows the model's default
// replications/run length/seed rather than the run's. The live model is not
// touched; this is a copy.
export function buildRunModelSnapshot(model, runConfig = {}) {
  if (!model) return model;
  const pick = (k) => (runConfig[k] !== undefined ? { [k]: runConfig[k] } : {});
  return {
    ...model,
    experimentDefaults: {
      ...(model.experimentDefaults || {}),
      ...pick("replications"),
      ...pick("maxSimTime"),
      ...pick("warmupPeriod"),
      ...pick("seed"),
      ...pick("terminationMode"),
      ...pick("terminationCondition"),
    },
  };
}

// Goal outcomes for a finished run — the same evaluation the Results view and
// AI analysis use (buildGoalGapsFromResults), stored on the results so a
// results file carries its own pass/fail record. `status` distinguishes a
// goal that couldn't be evaluated from one that failed.
export function buildGoalOutcomes(gaps) {
  if (!Array.isArray(gaps) || !gaps.length) return undefined;
  return gaps.map(g => ({ ...g, status: g.current == null ? "no-data" : g.met ? "met" : "not-met" }));
}

// The parameter values a run actually used when they differ from the saved
// model — from a loaded experiment and/or the Run tab's ad-hoc "Adjust
// parameters". Stored on results._experiment_config.parameterOverrides (and
// the saved run record) so a results file never reads as a baseline run when
// it wasn't. `baseValue` is the model's own value; `value` is what ran.
// `adhocPaths` marks which overrides came from the Run tab rather than an
// experiment.
export function buildParameterOverrideRecord(effectiveOverrides = [], adhocPaths = new Set()) {
  const finiteOrNull = v => (Number.isFinite(v) ? v : null);
  return effectiveOverrides.map(({ paramConfig = {}, value }) => ({
    path: paramConfig.path ?? null,
    label: paramConfig.label ?? paramConfig.path ?? null,
    type: paramConfig.type ?? null,
    targetId: paramConfig.targetId ?? null,
    baseValue: finiteOrNull(paramConfig.currentValue),
    value: finiteOrNull(value),
    source: adhocPaths.has(paramConfig.path) ? "adhoc" : "experiment",
  }));
}

// Streaming accumulator: processes each replication's time series as it arrives
// (O(M) per rep) and accumulates sums into TypedArrays, so the raw per-rep
// series can be freed immediately rather than held until all reps finish.
//
// knownMaxTime (when the run uses time-based termination) seeds the grid as
// maxPoints evenly spaced points over [0, knownMaxTime] up front, instead of
// deriving it from whichever replication's addSeries() call happens to land
// first. Replications complete in non-deterministic worker order, and an
// individual replication's own clock can stop short of knownMaxTime (e.g. its
// event list empties early) — anchoring the grid to that one replication would
// silently truncate every other (correctly longer-running) replication's data
// past that point. With no knownMaxTime (condition-based termination, no
// a-priori run length), fall back to deriving the grid from the first series.
// Batch charts: every replication's series is resampled onto this many equal
// points. Batch runs pass the same number to the engine (timeSeriesGridPoints)
// so workers keep only the samples the accumulator reads.
export const TIME_SERIES_GRID_POINTS = 150;

// "Let in-flight entities complete": the engine option for a run of this
// length. The model saves only whether it is on.
export function purgePeriodOption(enabled, maxSimTime) {
  return { enabled: !!enabled, maxPurgeTime: Math.min(2 * (maxSimTime || 500), 5000) };
}

export function makeTimeSeriesAccumulator(maxPoints = TIME_SERIES_GRID_POINTS, knownMaxTime = null) {
  let grid = Number.isFinite(knownMaxTime) && knownMaxTime > 0
    ? Array.from({ length: maxPoints }, (_, i) => (i / (maxPoints - 1)) * knownMaxTime)
    : null;
  let queueSums = grid ? {} : null;
  let typeSums = grid ? {} : null;
  // Container levels: summed per grid point, divided by the number of
  // replications that reported the container at that point (a level, like
  // queue waiting — not a delta counter).
  let containerSums = grid ? {} : null;
  let wipSums = grid ? new Float64Array(grid.length) : null;
  // Quantity (B1): quantity in system, and per-queue quantity waiting — levels,
  // averaged like wip / queue waiting. Null until a series reports them.
  let qtySums = null;
  let completedSums = grid ? new Float64Array(grid.length) : null;
  let count = 0;

  // Queues/types that haven't received any entities yet are simply absent
  // from a sample's byQueue/byType map (sparse representation), so a key
  // can legitimately first appear well after t=0 or in a later replication.
  // Keys are therefore created lazily, on first sight, rather than only
  // being seeded from the first sample of the first replication — otherwise
  // any queue/type that was empty at t=0 would be silently dropped from
  // every subsequent average forever.
  function ensureQueueKey(k) {
    if (!queueSums[k]) queueSums[k] = {
      waiting: new Float64Array(grid.length),
      quantityWaiting: new Float64Array(grid.length),
      hasQuantity: false,
      total: new Float64Array(grid.length),
      // avgWait is weighted by waitN (entities that cleared the queue in this
      // bucket), not by replication count — a rep with no completions in a
      // bucket contributes nothing rather than diluting the average toward 0.
      waitSum: new Float64Array(grid.length),
      waitN: new Float64Array(grid.length),
    };
    return queueSums[k];
  }
  function ensureContainerKey(k) {
    if (!containerSums[k]) containerSums[k] = { sum: new Float64Array(grid.length), n: new Float64Array(grid.length) };
    return containerSums[k];
  }
  function ensureTypeKey(k) {
    if (!typeSums[k]) typeSums[k] = { waiting: new Float64Array(grid.length), busy: new Float64Array(grid.length), idle: new Float64Array(grid.length), total: new Float64Array(grid.length) };
    return typeSums[k];
  }

  function addSeries(ts) {
    if (!Array.isArray(ts) || ts.length === 0) return;
    if (!grid) {
      const times = ts.map(pt => pt.t);
      grid = times.length > maxPoints
        ? Array.from({ length: maxPoints }, (_, i) => times[Math.round(i * (times.length - 1) / (maxPoints - 1))])
        : times.slice();
      queueSums = {};
      typeSums = {};
      containerSums = {};
      wipSums = new Float64Array(grid.length);
      completedSums = new Float64Array(grid.length);
    }
    let j = 0;
    let waitConsumedIdx = -1; // highest raw-sample index whose waitN/waitSum has already been folded in
    for (let gi = 0; gi < grid.length; gi++) {
      const t = grid[gi];
      while (j < ts.length - 1 && ts[j + 1].t <= t) j++;
      const pt = ts[j]?.t <= t ? ts[j] : null;
      if (!pt) continue;
      // A coarse grid point can skip over several raw samples (the engine records one
      // per event, far denser than maxPoints) — fold in every raw sample's waitN/waitSum
      // since the last grid point that consumed one, not just the last sample reached,
      // or completions recorded in the skipped samples are silently lost.
      for (let k = waitConsumedIdx + 1; k <= j; k++) {
        for (const [qName, q] of Object.entries(ts[k].byQueue || {})) {
          if (!q.waitN) continue;
          const s = ensureQueueKey(qName);
          s.waitSum[gi] += q.avgWait * q.waitN;
          s.waitN[gi] += q.waitN;
        }
        // completed is a delta-since-last-sample counter (like waitN above),
        // not a level — fold in every skipped raw sample's count, or
        // completions recorded between grid points are silently lost.
        if (typeof ts[k].completed === "number") completedSums[gi] += ts[k].completed;
      }
      waitConsumedIdx = j;
      for (const [k, q] of Object.entries(pt.byQueue || {})) {
        const s = ensureQueueKey(k);
        s.waiting[gi] += q.waiting ?? 0;
        s.total[gi] += q.total ?? 0;
        if (typeof q.quantityWaiting === "number") { s.quantityWaiting[gi] += q.quantityWaiting; s.hasQuantity = true; }
      }
      if (typeof pt.quantityInSystem === "number") {
        if (!qtySums) qtySums = new Float64Array(grid.length);
        qtySums[gi] += pt.quantityInSystem;
      }
      for (const [k, ty] of Object.entries(pt.byType || {})) {
        const s = ensureTypeKey(k);
        s.waiting[gi] += ty.waiting ?? 0;
        s.busy[gi] += ty.busy ?? 0;
        s.idle[gi] += ty.idle ?? 0;
        s.total[gi] += ty.total ?? 0;
      }
      for (const [k, level] of Object.entries(pt.byContainer || {})) {
        if (!Number.isFinite(level)) continue;
        const s = ensureContainerKey(k);
        s.sum[gi] += level;
        s.n[gi]++;
      }
      if (typeof pt.wip === "number") wipSums[gi] += pt.wip;
    }
    count++;
  }

  function getResult() {
    if (!grid || count === 0) return undefined;
    return grid.map((t, gi) => {
      const byQueue = {}, byType = {};
      for (const [k, s] of Object.entries(queueSums))
        byQueue[k] = {
          waiting: s.waiting[gi] / count,
          total: s.total[gi] / count,
          avgWait: s.waitN[gi] > 0 ? s.waitSum[gi] / s.waitN[gi] : null,
          waitN: s.waitN[gi],
          ...(s.hasQuantity ? { quantityWaiting: s.quantityWaiting[gi] / count } : {}),
        };
      for (const [k, s] of Object.entries(typeSums))
        byType[k] = { waiting: s.waiting[gi] / count, busy: s.busy[gi] / count, idle: s.idle[gi] / count, total: s.total[gi] / count };
      const containerKeys = Object.keys(containerSums);
      let byContainer;
      if (containerKeys.length) {
        byContainer = {};
        for (const k of containerKeys) {
          const s = containerSums[k];
          if (s.n[gi] > 0) byContainer[k] = s.sum[gi] / s.n[gi];
        }
      }
      return { t, byQueue, byType, ...(byContainer ? { byContainer } : {}), ...(qtySums ? { quantityInSystem: qtySums[gi] / count } : {}), wip: wipSums[gi] / count, completed: completedSums[gi] / count };
    });
  }

  return { addSeries, getResult };
}

// Quantity results (B1) across replications: every quantity is the MEAN per
// replication (labelled via quantityAggregation), unlike entity counts such as
// served, which batch results sum. A replication that never recorded a key
// (e.g. no lots took a journey) contributes 0 to that key's mean.
function aggregateBatchQuantities(summaries) {
  const withQty = summaries.filter(s => s && s.servedQuantity !== undefined);
  if (!withQty.length) return null;
  const n = summaries.length;
  const mean = (get) => +(summaries.reduce((sum, s) => sum + (Number(get(s)) || 0), 0) / n).toFixed(4);
  const meanMap = (field) => {
    const keys = new Set(summaries.flatMap(s => Object.keys(s?.[field] || {})));
    if (!keys.size) return undefined;
    return Object.fromEntries([...keys].map(k => [k, mean(s => s?.[field]?.[k])]));
  };
  return {
    servedQuantity: mean(s => s.servedQuantity),
    quantityInSystem: mean(s => s.quantityInSystem),
    renegedQuantity: mean(s => s.renegedQuantity),
    balkedQuantity: mean(s => s.balkedQuantity),
    quantityThroughByQueue: meanMap("quantityThroughByQueue") || {},
    ...(meanMap("journeyQuantities") ? { journeyQuantities: meanMap("journeyQuantities") } : {}),
    ...(meanMap("queueJourneyQuantities") ? { queueJourneyQuantities: meanMap("queueJourneyQuantities") } : {}),
    quantityAttrs: withQty[0].quantityAttrs,
    quantityAggregation: "mean-of-replications",
    _meanQty: mean,
  };
}

export function makeBatchResult(replicationPayloads, aggregateStats, maxTime, warmupPeriod, precomputedTimeSeries) {
  const summaries = replicationPayloads.map(payload => payload.result?.summary || {});
  const total = summaries.reduce((sum, summary) => sum + (summary.total || 0), 0);
  const served = summaries.reduce((sum, summary) => sum + (summary.served || 0), 0);
  const reneged = summaries.reduce((sum, summary) => sum + (summary.reneged || 0), 0);
  const balked = summaries.reduce((sum, summary) => sum + (summary.balked || 0), 0);
  const finalTime = Math.max(...replicationPayloads.map(payload => payload.result?.finalTime || 0), 0);

  const lastResult = replicationPayloads.filter(Boolean).pop()?.result;

  const outcomeAcc = {};
  for (const summary of summaries) {
    for (const [routeId, outcome] of Object.entries(summary.outcomes || {})) {
      if (!outcomeAcc[routeId]) {
        outcomeAcc[routeId] = {
          routeId,
          routeLabel: outcome.routeLabel || routeId,
          status: outcome.status || "completed",
          endedBy: outcome.endedBy || "unknown",
          count: 0,
          _waitSum: 0, _waitN: 0,
          _sojournSum: 0, _sojournN: 0,
        };
      }
      const n = Number(outcome.count) || 0;
      outcomeAcc[routeId].count += n;
      // Weighted accumulation so the batch average reflects entity counts not rep counts
      if (Number.isFinite(outcome.avgWait))    { outcomeAcc[routeId]._waitSum    += outcome.avgWait    * n; outcomeAcc[routeId]._waitN    += n; }
      if (Number.isFinite(outcome.avgSojourn)) { outcomeAcc[routeId]._sojournSum += outcome.avgSojourn * n; outcomeAcc[routeId]._sojournN += n; }
    }
  }
  for (const o of Object.values(outcomeAcc)) finalizeWeightedStats(o);
  const batchQuantities = aggregateBatchQuantities(summaries);
  if (batchQuantities) {
    // Outcome counts are summed across replications; their quantity is the
    // mean per replication (see aggregateBatchQuantities).
    for (const [routeId, o] of Object.entries(outcomeAcc)) {
      o.quantity = batchQuantities._meanQty(s => s.outcomes?.[routeId]?.quantity);
    }
  }

  // Average perResource utilisation across replications
  const meanOfValues = (vs) => (vs.length ? +(vs.reduce((a, b) => a + b, 0) / vs.length).toFixed(4) : null);
  const summaryMean = (f) => meanOfValues(summaries.map(s => Number(s[f])).filter((v, i) => summaries[i][f] != null && Number.isFinite(v)));
  const perResourceAcc = {};
  for (const s of summaries) {
    if (!s.perResource) continue;
    for (const [type, stats] of Object.entries(s.perResource)) {
      if (!perResourceAcc[type]) perResourceAcc[type] = { utilSum: 0, calUtilSum: 0, calUtilCount: 0, availSum: 0, failureSum: 0, downtimeSum: 0, adherenceSum: 0, adherenceCount: 0, count: 0, total: stats.total };
      perResourceAcc[type].utilSum     += stats.utilisation   ?? 0;
      perResourceAcc[type].availSum    += stats.availability  ?? 1;
      perResourceAcc[type].failureSum  += stats.failureCount  ?? 0;
      perResourceAcc[type].downtimeSum += stats.totalDowntime ?? 0;
      // Turnaround (B4) — only present for server types that define one.
      if (stats.turnaroundFraction != null) {
        const a = perResourceAcc[type];
        a.turnaroundFractionSum = (a.turnaroundFractionSum || 0) + stats.turnaroundFraction;
        a.turnaroundTimeSum = (a.turnaroundTimeSum || 0) + (stats.turnaroundTime ?? 0);
        a.busyUtilSum = (a.busyUtilSum || 0) + (stats.busyUtilisation ?? 0);
        a.turnaroundCountSum = (a.turnaroundCountSum || 0) + (stats.turnaroundCount ?? 0);
        a.turnaroundN = (a.turnaroundN || 0) + 1;
      }
      if (stats.calendarUtilisation != null) {
        perResourceAcc[type].calUtilSum += stats.calendarUtilisation;
        perResourceAcc[type].calUtilCount++;
      }
      // Per-skill utilisation (only present for resource types with skills defined)
      if (stats.skillUtil) {
        if (!perResourceAcc[type].skillUtilSum) perResourceAcc[type].skillUtilSum = {};
        for (const [skill, util] of Object.entries(stats.skillUtil)) {
          perResourceAcc[type].skillUtilSum[skill] = (perResourceAcc[type].skillUtilSum[skill] || 0) + util;
        }
      }
      // Starvation and sustained-utilisation stretches feed the Key Findings
      // health flags (H5–H7); report each as its per-replication mean.
      for (const f of RESOURCE_MEAN_FIELDS) {
        // The engine reports "no such stretch" as null — that is a zero, not
        // a missing replication, so it pulls the mean down.
        const raw = stats[f] == null && NULL_IS_ZERO.has(f) && f in stats ? 0 : stats[f];
        const v = Number(raw);
        if (raw == null || !Number.isFinite(v)) continue;
        const m = (perResourceAcc[type].means ||= {});
        (m[f] ||= []).push(v);
      }
      // Per-shift utilisation (F86.4). The shift timeline comes from the
      // model's schedule, so every replication has the same periods; pool
      // them by start time + capacity (ratio of summed busy time to summed
      // open capacity-time) rather than averaging per-replication ratios.
      if (stats.perShiftUtil?.length) {
        const shifts = (perResourceAcc[type].shifts ||= new Map());
        for (const p of stats.perShiftUtil) {
          const key = `${p.startTime}|${p.plannedCapacity}`;
          const a = shifts.get(key) || { label: p.label, startTime: p.startTime, endTime: p.endTime, plannedCapacity: p.plannedCapacity, busy: 0, elapsed: 0, completions: 0, n: 0 };
          a.busy += p.busyTimeSum || 0;
          a.elapsed += p.elapsed || 0;
          a.completions += p.completions || 0;
          a.n++;
          shifts.set(key, a);
        }
      }
      // Schedule adherence (only present for resource types on a weekly schedule)
      if (stats.scheduleAdherence != null) {
        perResourceAcc[type].adherenceSum += stats.scheduleAdherence;
        perResourceAcc[type].adherenceCount++;
      }
      perResourceAcc[type].count++;
    }
  }
  const perResource = Object.keys(perResourceAcc).length
    ? Object.fromEntries(
        Object.entries(perResourceAcc).map(([type, acc]) => [
          type,
          {
            total: acc.total,
            utilisation:  acc.count ? +(acc.utilSum / acc.count).toFixed(4) : 0,
            calendarUtilisation: acc.calUtilCount ? +(acc.calUtilSum / acc.calUtilCount).toFixed(4) : undefined,
            availability: acc.count ? +(acc.availSum / acc.count).toFixed(4) : 1,
            failureCount: acc.count ? +(acc.failureSum / acc.count).toFixed(2) : 0,
            totalDowntime: acc.count ? +(acc.downtimeSum / acc.count).toFixed(4) : 0,
            skillUtil: acc.skillUtilSum
              ? Object.fromEntries(Object.entries(acc.skillUtilSum).map(([skill, sum]) => [skill, +(sum / acc.count).toFixed(4)]))
              : undefined,
            ...Object.fromEntries(Object.entries(acc.means || {}).map(([f, vs]) => [f, meanOfValues(vs)])),
            scheduleAdherence: acc.adherenceCount ? +(acc.adherenceSum / acc.adherenceCount).toFixed(4) : undefined,
            perShiftUtil: acc.shifts
              ? [...acc.shifts.values()].sort((x, y) => x.startTime - y.startTime).map(a => {
                  const denom = a.elapsed * a.plannedCapacity;
                  return {
                    label: a.label, startTime: a.startTime, endTime: a.endTime, plannedCapacity: a.plannedCapacity,
                    busyTimeSum: +(a.busy / a.n).toFixed(4),
                    elapsed: +(a.elapsed / a.n).toFixed(4),
                    utilisation: denom > 0 ? +(a.busy / denom).toFixed(4) : 0,
                    completions: +(a.completions / a.n).toFixed(2),
                  };
                })
              : undefined,
            ...(acc.turnaroundN ? {
              turnaroundFraction: +(acc.turnaroundFractionSum / acc.turnaroundN).toFixed(4),
              turnaroundTime: +(acc.turnaroundTimeSum / acc.turnaroundN).toFixed(4),
              busyUtilisation: +(acc.busyUtilSum / acc.turnaroundN).toFixed(4),
              turnaroundCount: +(acc.turnaroundCountSum / acc.turnaroundN).toFixed(2),
            } : {}),
            ...(batchQuantities ? { quantityProcessed: batchQuantities._meanQty(s => s.perResource?.[type]?.quantityProcessed) } : {}),
          },
        ])
      )
    : undefined;

  // Aggregate per-section stats across replications (weighted by entity count)
  const sectionAcc = {};
  const journeyAcc = {};
  for (const s of summaries) {
    for (const [secId, sec] of Object.entries(s.sections || {})) {
      if (!sectionAcc[secId]) sectionAcc[secId] = { count: 0, _sojournSum: 0 };
      sectionAcc[secId].count      += sec.count      || 0;
      sectionAcc[secId]._sojournSum += (sec.avgSojourn || 0) * (sec.count || 0);
    }
    for (const [key, count] of Object.entries(s.journeys || {})) {
      journeyAcc[key] = (journeyAcc[key] || 0) + count;
    }
  }
  const sections = Object.keys(sectionAcc).length
    ? Object.fromEntries(Object.entries(sectionAcc).map(([id, acc]) => {
        const { _sojournSum, ...rest } = acc;
        return [id, { ...rest, avgSojourn: acc.count > 0 ? +(_sojournSum / acc.count).toFixed(4) : null }];
      }))
    : undefined;
  const journeys = Object.keys(journeyAcc).length ? journeyAcc : undefined;

  const queueJourneyAcc = {};
  for (const s of summaries) {
    for (const [key, count] of Object.entries(s.queueJourneys || {})) {
      queueJourneyAcc[key] = (queueJourneyAcc[key] || 0) + count;
    }
  }
  const queueJourneys = Object.keys(queueJourneyAcc).length ? queueJourneyAcc : undefined;

  // Aggregate per-queue balk/block counts across all replications (F11.2/F11.1/F11.3)
  const perQueueAcc = {};
  for (const payload of replicationPayloads) {
    const pq = payload?.result?.perQueue;
    if (!pq) continue;
    for (const [qName, counts] of Object.entries(pq)) {
      if (!perQueueAcc[qName]) perQueueAcc[qName] = { blockingCount: 0, balkCount: 0 };
      perQueueAcc[qName].blockingCount += counts.blockingCount || 0;
      perQueueAcc[qName].balkCount     += counts.balkCount || 0;
    }
  }
  const perQueue = Object.keys(perQueueAcc).length ? perQueueAcc : undefined;

  // Aggregate container levels across replications. One rule for the four
  // headline fields: min, max, avg and final are each the MEAN across
  // replications (the typical replication), matching every other batch
  // summary figure and what container goals are judged against. The
  // extremes any single replication reached are kept separately and named
  // as such — lowestMin / highestMax — for capacity planning.
  const containerAcc = {};
  for (const s of summaries) {
    if (!s.containerLevels) continue;
    for (const [id, lvl] of Object.entries(s.containerLevels)) {
      if (!containerAcc[id]) containerAcc[id] = { minSum: 0, maxSum: 0, avgSum: 0, finalSum: 0, lowestMin: Infinity, highestMax: -Infinity, count: 0 };
      const acc = containerAcc[id];
      acc.minSum += lvl.min ?? 0;
      acc.maxSum += lvl.max ?? 0;
      acc.avgSum += lvl.avg ?? 0;
      acc.finalSum += lvl.final ?? 0;
      acc.lowestMin = Math.min(acc.lowestMin, lvl.min ?? Infinity);
      acc.highestMax = Math.max(acc.highestMax, lvl.max ?? -Infinity);
      acc.count++;
    }
  }
  const meanOf = (sum, count) => (count ? +(sum / count).toFixed(4) : 0);
  const containerLevels = Object.keys(containerAcc).length
    ? Object.fromEntries(Object.entries(containerAcc).map(([id, acc]) => [id, {
        min: meanOf(acc.minSum, acc.count),
        max: meanOf(acc.maxSum, acc.count),
        avg: meanOf(acc.avgSum, acc.count),
        final: meanOf(acc.finalSum, acc.count),
        lowestMin: Number.isFinite(acc.lowestMin) ? +acc.lowestMin.toFixed(4) : null,
        highestMax: Number.isFinite(acc.highestMax) ? +acc.highestMax.toFixed(4) : null,
        aggregation: "mean-of-replications",
        replications: acc.count,
      }]))
    : undefined;

  // Aggregate preemption counts across replications, summed (not averaged) —
  // same convention as served/reneged/balked above, keyed by entity type.
  const preemptAcc = {};
  for (const s of summaries) {
    if (!s.preemptCounts) continue;
    for (const [type, acc] of Object.entries(s.preemptCounts)) {
      if (!preemptAcc[type]) preemptAcc[type] = { total: 0, byReason: {} };
      preemptAcc[type].total += acc.total || 0;
      for (const [reason, n] of Object.entries(acc.byReason || {})) {
        preemptAcc[type].byReason[reason] = (preemptAcc[type].byReason[reason] || 0) + n;
      }
    }
  }
  const preemptCounts = Object.keys(preemptAcc).length ? preemptAcc : undefined;

  // Aggregate activity throughput (entities started per C-event, plus raw
  // firings) across replications, summed like served/reneged/balked. Labels
  // are static per model, so the first replication to report one wins.
  const activityAcc = {};
  for (const s of summaries) {
    if (!s.activityCounts) continue;
    for (const [id, entry] of Object.entries(s.activityCounts)) {
      if (!activityAcc[id]) activityAcc[id] = { name: entry.name, count: 0, firings: 0 };
      activityAcc[id].count += entry.count || 0;
      activityAcc[id].firings += entry.firings ?? entry.count ?? 0;
    }
  }
  const activityCounts = Object.keys(activityAcc).length ? activityAcc : undefined;

  // Aggregate waitDist across all replications by pooling raw values per queue
  const waitDistAcc = {};
  // Per-replication figures (queue length, counts) are averaged, not pooled:
  // goals are judged against a typical replication.
  const queuePerRep = {};
  for (const payload of replicationPayloads) {
    const wd = payload?.result?.waitDist;
    if (!wd) continue;
    for (const [qName, qDist] of Object.entries(wd)) {
      const acc = (queuePerRep[qName] ||= { avgDepth: 0, reneged: 0, n: 0, hasDepth: false });
      if (qDist.avgDepth != null) { acc.avgDepth += qDist.avgDepth; acc.hasDepth = true; }
      acc.reneged += qDist.reneged || 0;
      acc.n += qDist.n || 0;
      if (!Array.isArray(qDist.values)) continue;
      if (!waitDistAcc[qName]) waitDistAcc[qName] = [];
      for (const v of qDist.values) waitDistAcc[qName].push(v);
    }
  }
  const waitDist = Object.keys(waitDistAcc).length
    ? Object.fromEntries(Object.entries(waitDistAcc).map(([qName, vals]) => {
        const sorted = [...vals].sort((a, b) => a - b);
        const acc = queuePerRep[qName];
        const reps = replicationPayloads.length;
        return [qName, {
          ...buildWaitDistEntry(sorted),
          perReplicationN: +(acc.n / reps).toFixed(4),
          ...(acc.hasDepth ? { avgDepth: +(acc.avgDepth / reps).toFixed(4), reneged: +(acc.reneged / reps).toFixed(4) } : {}),
        }];
      }))
    : lastResult?.waitDist;

  // Aggregate sojournDist across all replications by pooling raw values
  const sojournDistAcc = [];
  for (const payload of replicationPayloads) {
    const sd = payload?.result?.sojournDist;
    if (!sd || !Array.isArray(sd.values)) continue;
    for (const v of sd.values) sojournDistAcc.push(v);
  }
  const sojournDist = sojournDistAcc.length
    ? buildWaitDistEntry([...sojournDistAcc].sort((a, b) => a - b))
    : lastResult?.sojournDist;

  // Aggregate waitByArrival across all replications by pooling raw
  // [arrivalTime, totalWait] points — global, not per-queue or per-attribute,
  // so just concatenate rather than re-deriving distributions.
  const waitByArrivalAcc = [];
  for (const payload of replicationPayloads) {
    const points = payload?.result?.waitByArrival;
    if (!Array.isArray(points)) continue;
    for (const pt of points) waitByArrivalAcc.push(pt);
  }
  const waitByArrival = waitByArrivalAcc.length ? waitByArrivalAcc : lastResult?.waitByArrival;

// Compute an ensemble-average time series from all replication time series.
// For each time grid point we take the last-known snapshot per replication
// (step interpolation — correct for discrete queue counts) and average across reps.
function averageBatchTimeSeries(replicationPayloads, maxPoints = 150) {
  const allSeries = replicationPayloads
    .map(p => p?.result?.timeSeries)
    .filter(ts => Array.isArray(ts) && ts.length > 0);

  if (allSeries.length === 0) return undefined;
  if (allSeries.length === 1) return allSeries[0];

  // Union of all time points, then sample evenly if too many
  const allTimes = new Set();
  for (const ts of allSeries) for (const pt of ts) allTimes.add(pt.t);
  let timeGrid = Array.from(allTimes).sort((a, b) => a - b);
  if (timeGrid.length > maxPoints) {
    const step = (timeGrid.length - 1) / (maxPoints - 1);
    timeGrid = Array.from({ length: maxPoints }, (_, i) => timeGrid[Math.round(i * step)]);
  }

  // Collect all key names across all reps
  const queueNames = new Set();
  const typeNames = new Set();
  const containerNames = new Set();
  for (const ts of allSeries) {
    for (const pt of ts) {
      for (const k of Object.keys(pt.byQueue || {})) queueNames.add(k);
      for (const k of Object.keys(pt.byType || {})) typeNames.add(k);
      for (const k of Object.keys(pt.byContainer || {})) containerNames.add(k);
    }
  }

  // For each replication, do a single O(M) forward pass to find the last-known
  // snapshot at each grid time — avoids O(M×N) nested scan
  const repSnapshots = allSeries.map(ts => {
    const snaps = [];
    let j = 0;
    for (const gridT of timeGrid) {
      while (j < ts.length - 1 && ts[j + 1].t <= gridT) j++;
      snaps.push(ts[j].t <= gridT ? ts[j] : null);
    }
    return snaps;
  });

  // Average across replications at each grid point
  return timeGrid.map((t, gi) => {
    const byQueue = {};
    const byType = {};
    let sumWip = 0, sumCompleted = 0, wipCount = 0, completedCount = 0, sumQty = 0, qtyCount = 0;
    for (const snaps of repSnapshots) {
      const pt = snaps[gi];
      if (pt == null) continue;
      if (typeof pt.wip === "number") { sumWip += pt.wip; wipCount++; }
      if (typeof pt.quantityInSystem === "number") { sumQty += pt.quantityInSystem; qtyCount++; }
      if (typeof pt.completed === "number") { sumCompleted += pt.completed; completedCount++; }
    }
    const wip = wipCount > 0 ? sumWip / wipCount : undefined;
    const completed = completedCount > 0 ? sumCompleted / completedCount : undefined;

    for (const qName of queueNames) {
      let sumWaiting = 0, sumTotal = 0, count = 0, waitSum = 0, waitN = 0, sumQtyW = 0, qtyW = 0;
      for (const snaps of repSnapshots) {
        const q = snaps[gi]?.byQueue?.[qName];
        if (q != null) {
          sumWaiting += q.waiting ?? 0; sumTotal += q.total ?? 0; count++;
          if (q.waitN) { waitSum += q.avgWait * q.waitN; waitN += q.waitN; }
          if (typeof q.quantityWaiting === "number") { sumQtyW += q.quantityWaiting; qtyW++; }
        }
      }
      if (count > 0) byQueue[qName] = {
        waiting: sumWaiting / count,
        total: sumTotal / count,
        avgWait: waitN > 0 ? waitSum / waitN : null,
        waitN,
        ...(qtyW > 0 ? { quantityWaiting: sumQtyW / qtyW } : {}),
      };
    }

    for (const tName of typeNames) {
      let sumWaiting = 0, sumBusy = 0, sumIdle = 0, sumTotal = 0, count = 0;
      for (const snaps of repSnapshots) {
        const ty = snaps[gi]?.byType?.[tName];
        if (ty != null) { sumWaiting += ty.waiting ?? 0; sumBusy += ty.busy ?? 0; sumIdle += ty.idle ?? 0; sumTotal += ty.total ?? 0; count++; }
      }
      if (count > 0) byType[tName] = { waiting: sumWaiting / count, busy: sumBusy / count, idle: sumIdle / count, total: sumTotal / count };
    }

    let byContainer;
    if (containerNames.size) {
      byContainer = {};
      for (const cName of containerNames) {
        let sum = 0, count = 0;
        for (const snaps of repSnapshots) {
          const level = snaps[gi]?.byContainer?.[cName];
          if (Number.isFinite(level)) { sum += level; count++; }
        }
        if (count > 0) byContainer[cName] = sum / count;
      }
    }

    return { t, byQueue, byType, ...(byContainer ? { byContainer } : {}), ...(qtyCount > 0 ? { quantityInSystem: sumQty / qtyCount } : {}), ...(wip !== undefined ? { wip } : {}), ...(completed !== undefined ? { completed } : {}) };
  });
}

  // Count, not just a boolean — "1 of 20 replications hit the pass limit" and
  // "11 of 20 did" are very different severities for whether the batch's
  // aggregate stats (CIs pooled across replications) can still be trusted.
  const truncatedReplicationCount = replicationPayloads.filter(p => p?.result?.phaseCTruncated || p?.result?.summary?.phaseCTruncated).length;
  const phaseCTruncated = truncatedReplicationCount > 0;
  const cycleLimitReached = replicationPayloads.some(p => p?.result?.cycleLimitReached || p?.result?.summary?.cycleLimitReached);
  const scanLimitReplicationCount = replicationPayloads.filter(p => p?.result?.scanLimitReached || p?.result?.summary?.scanLimitReached).length;
  const scanLimitReached = scanLimitReplicationCount > 0;

  return {
    snap: { clock: finalTime },
    timeSeries: precomputedTimeSeries !== undefined ? precomputedTimeSeries : averageBatchTimeSeries(replicationPayloads),
    waitDist,
    sojournDist,
    waitByArrival,
    perQueue,
    phaseCTruncated,
    truncatedReplicationCount,
    cycleLimitReached,
    scanLimitReached,
    scanLimitReplicationCount,
    runtimeMetrics: {
      replications: replicationPayloads.length,
    },
    summary: {
      total,
      served,
      reneged,
      balked,
      phaseCTruncated,
      truncatedReplicationCount,
      cycleLimitReached,
      scanLimitReached,
      scanLimitReplicationCount,
      servedRatio: served > 0 && total > 0 ? +(served / total).toFixed(4) : null,
      numReplications: replicationPayloads.length,
      // Per-replication means of single-run diagnostics that Key Findings,
      // the report and the AI export read (Little's-Law check H8, plan
      // adherence, entities excluded at warm-up).
      waitDiscrepancy: summaryMean("waitDiscrepancy"),
      avgPlanDeviation: summaryMean("avgPlanDeviation"),
      excludedCount: summaryMean("excludedCount") != null ? Math.round(summaryMean("excludedCount")) : null,
      avgWait: aggregateStats["summary.avgWait"]?.mean ?? null,
      avgSvc: aggregateStats["summary.avgSvc"]?.mean ?? null,
      avgSojourn: aggregateStats["summary.avgSojourn"]?.mean ?? null,
      avgTimeInSystem: aggregateStats["summary.avgTimeInSystem"]?.mean ?? null,
      avgWIP: aggregateStats["summary.avgWIP"]?.mean ?? null,
      maxSojourn: aggregateStats["summary.maxSojourn"]?.mean ?? null,
      totalCost: aggregateStats["summary.totalCost"]?.mean ?? null,
      costPerServed: aggregateStats["summary.costPerServed"]?.mean ?? null,
      avgTimeInSystemByLittle: summaryMean("avgTimeInSystemByLittle"),
      warmupPeriod,
      maxSimTime: maxTime,
      outcomes: Object.keys(outcomeAcc).length ? outcomeAcc : undefined,
      perResource,
      containerLevels,
      preemptCounts,
      activityCounts,
      sections,
      journeys,
      queueJourneys,
      ...(batchQuantities ? (({ _meanQty, ...q }) => q)(batchQuantities) : {}),
      waitSamplesBreakdown: {
        served: summaries.reduce((s, sm) => s + (sm.waitSamplesBreakdown?.served || 0), 0),
        reneged: summaries.reduce((s, sm) => s + (sm.waitSamplesBreakdown?.reneged || 0), 0),
        inProgress: summaries.reduce((s, sm) => s + (sm.waitSamplesBreakdown?.inProgress || 0), 0),
      },
      terminatingState: (() => {
        const n = summaries.length || 1;
        const totalWaiting = summaries.reduce((s, sm) => s + (sm.terminatingState?.waitingAtEnd || 0), 0);
        const totalServing = summaries.reduce((s, sm) => s + (sm.terminatingState?.servingAtEnd || 0), 0);
        return {
          waitingAtEnd: Math.round(totalWaiting / n),
          servingAtEnd: Math.round(totalServing / n),
          wipPct: total > 0 ? Math.round(((totalWaiting + totalServing) / total) * 100) : 0,
        };
      })(),
    },
  };
}

export function buildEntityJourneys(entitySummary) {
  if (!Array.isArray(entitySummary) || !entitySummary.length) return [];
  return entitySummary
    .filter(e => e && e.role !== "server")
    .map(entity => ({
      entityId: entity.id ?? null,
      type: entity.type ?? null,
      arrivedAt: entity.arrivalTime ?? null,
      completedAt: entity.completedAt ?? null,
      status: entity.status ?? null,
      stages: Array.isArray(entity.stages)
        ? entity.stages.map(stage => ({
            queue: stage.queueName ?? null,
            wait: Number.isFinite(stage.stageWait) ? stage.stageWait : null,
            server: stage.serverType ?? null,
            service: Number.isFinite(stage.stageService) ? stage.stageService : null,
            // Service cut short by PREEMPT/FAIL/a breakdown/a shift close (Sprint 99).
            ...(stage.interruptions ? { interruptions: stage.interruptions } : {}),
          }))
        : [],
      outcome: entity.outcome
        ? {
            routeId: entity.outcome.routeId ?? null,
            routeLabel: entity.outcome.routeLabel ?? null,
            status: entity.outcome.status ?? null,
            endedBy: entity.outcome.endedBy ?? null,
          }
        : null,
    }));
}

export function buildResultsExportPayload({
  model,
  results,
  replicationResults = [],
  aggregateStats = {},
  config = {},
  batchStatus = "idle",
  metricsOnly = false,
  exportedAt = new Date().toISOString(),
} = {}) {
  function stripResults(r) {
    if (!r) return null;
    // Always drop the event log — too large, not useful outside the app.
    const { log, ...rest } = r;
    if (!metricsOnly) return rest;
    // Metrics-only: keep just summary KPIs; drop time series, distributions, entity details, and snapshot.
    const { summary, phaseCTruncated, cycleLimitReached, scanLimitReached, runtimeMetrics, goalOutcomes } = rest;
    return { summary, phaseCTruncated, cycleLimitReached, scanLimitReached, runtimeMetrics, goalOutcomes };
  }

  const stripped = stripResults(results);
  // Goal pass/fail — recorded at run time; evaluated here for results saved
  // before that (against the run's own snapshot when it has one).
  if (stripped && !stripped.goalOutcomes) {
    const goalOutcomes = buildGoalOutcomes(buildGoalGapsFromResults(results._model_snapshot ?? model ?? {}, results));
    if (goalOutcomes) stripped.goalOutcomes = goalOutcomes;
  }
  const entityJourneys = !metricsOnly && stripped ? buildEntityJourneys(stripped.entitySummary) : undefined;
  const resultData = { ...stripped };
  if (entityJourneys !== undefined) resultData.entityJourneys = entityJourneys;

  return {
    schema: "simmodlr.results.v1",
    exportedAt,
    status: results ? "complete" : "partial",
    batchStatus,
    metricsOnly,
    model: {
      id: config.modelId ?? null,
      name: model?.name ?? "Untitled model",
    },
    experiment: {
      runLabel: config.runLabel ?? null,
      seed: config.seed ?? null,
      replications: config.replications ?? Math.max(replicationResults.length, results ? 1 : 0),
      warmupPeriod: config.warmupPeriod ?? 0,
      maxSimTime: config.maxSimTime ?? null,
      terminationMode: config.terminationMode ?? "time",
      terminationCondition: config.terminationCondition ?? null,
      // Parameter values the run used that differ from the model as saved —
      // empty for a baseline run.
      parameterOverrides: results?._experiment_config?.parameterOverrides ?? config.parameterOverrides ?? [],
    },
    results: resultData,
    replications: replicationResults.map(payload => ({
      replicationIndex: payload.replicationIndex,
      seed: payload.seed,
      summary: payload.result?.summary ?? payload.summary ?? {},
      finalTime: payload.result?.finalTime ?? payload.finalTime ?? payload.result?.snap?.clock ?? null,
    })),
    aggregateStats,
  };
}

// Sum of preemptCounts[*].total — CSV is one-row-per-replication, so a full
// per-entity-type breakdown doesn't fit; that detail lives in the XLSX
// "Preemptions" sheet and the HTML/Markdown reports instead.
const preemptedTotal = (summary = {}) =>
  summary.preemptCounts
    ? Object.values(summary.preemptCounts).reduce((sum, acc) => sum + (acc.total || 0), 0)
    : 0;

export function buildResultsCsv({ results, replicationResults = [], aggregateStats = {}, config = {} } = {}) {
  const rows = [["runLabel", "replicationIndex", "seed", "arrived", "served", "reneged", "balked", "preempted", "completionRate", "avgWait", "avgSvc", "avgSojourn", "avgTimeInSystem", "totalCost", "costPerServed", "finalTime"]];

  const resultRows = replicationResults.length
    ? replicationResults.map(payload => ({
        replicationIndex: payload.replicationIndex,
        runLabel: payload.run_label || payload.label || config.runLabel || "",
        seed: payload.seed,
        summary: payload.result?.summary ?? payload.summary ?? {},
        finalTime: payload.result?.finalTime ?? payload.finalTime ?? payload.result?.snap?.clock ?? null,
      }))
    : results
      ? [{
          replicationIndex: 0,
          runLabel: config.runLabel || "",
          seed: config.seed ?? null,
          summary: results.summary ?? {},
          finalTime: results.finalTime ?? results.snap?.clock ?? null,
        }]
      : [];

  for (const row of resultRows) {
    rows.push([
      row.runLabel,
      row.replicationIndex,
      row.seed,
      row.summary.total,
      row.summary.served,
      row.summary.reneged,
      row.summary.balked,
      preemptedTotal(row.summary),
      row.summary.servedRatio != null ? Math.round(row.summary.servedRatio * 100) + "%" : "",
      row.summary.avgWait,
      row.summary.avgSvc,
      row.summary.avgSojourn,
      row.summary.avgTimeInSystem,
      row.summary.totalCost,
      row.summary.costPerServed,
      row.finalTime,
    ]);
  }

  const aggregateRows = Object.entries(aggregateStats)
    .filter(([, stat]) => stat && stat.n > 0)
    .map(([metric, stat]) => [
      metric,
      stat.n,
      stat.mean,
      stat.lower,
      stat.upper,
      stat.halfWidth,
    ]);

  if (aggregateRows.length) {
    rows.push([]);
    rows.push(["metric", "n", "mean", "lower95", "upper95", "halfWidth"]);
    rows.push(...aggregateRows);
  }

  return rows.map(row => row.map(csvEscape).join(",")).join("\n");
}

export async function buildResultsXlsx({ results, replicationResults = [], aggregateStats = {}, config = {}, model } = {}) {
  const modelName = model?.name || 'Untitled model';
  const sheets = [];

  // Sheet 1: Summary
  const summary = results?.summary || {};
  const summaryRows = [
    ['Metric', 'Value'],
    ['Model', modelName],
    ['Run Label', config.runLabel || ''],
    ['Seed', config.seed ?? ''],
    ['Replications', config.replications ?? ''],
    ['Warm-up Period', config.warmupPeriod ?? ''],
    ['Max Sim Time', config.maxSimTime ?? ''],
    ['Total Arrived', summary.total ?? ''],
    ['Served', summary.served ?? ''],
    ['Reneged', summary.reneged ?? ''],
    ['Balked', summary.balked ?? ''],
    ['Preempted', preemptedTotal(summary) || ''],
    ['Completion Rate', summary.servedRatio != null ? Math.round(summary.servedRatio * 100) + '%' : ''],
    ['Avg Wait', summary.avgWait ?? ''],
    ['Avg Service', summary.avgSvc ?? ''],
    ['Avg Sojourn', summary.avgSojourn ?? ''],
    ['Avg Time in System', summary.avgTimeInSystem ?? ''],
    ['Avg WIP', summary.avgWIP ?? ''],
    ['Max WIP', summary.maxWIP ?? ''],
    ['Total Cost', summary.totalCost ?? ''],
    ['Cost per Served', summary.costPerServed ?? ''],
  ];
  sheets.push({ name: 'Summary', rows: summaryRows, colWidths: [22, 18] });

  // Sheet: Parameter Overrides — the values this run used that differ from the
  // model as saved (absent for a baseline run).
  const overrides = results?._experiment_config?.parameterOverrides ?? config.parameterOverrides ?? [];
  if (overrides.length) {
    summaryRows.push(['Parameter Overrides', `${overrides.length} — see Parameter Overrides sheet`]);
    const poRows = [['Parameter', 'Path', 'Model value', 'Value used', 'Source']];
    for (const o of overrides) poRows.push([o.label ?? '', o.path ?? '', o.baseValue ?? '', o.value ?? '', o.source ?? '']);
    sheets.push({ name: 'Parameter Overrides', rows: poRows, colWidths: [32, 32, 12, 12, 12] });
  } else {
    summaryRows.push(['Parameter Overrides', 'None — model run as saved']);
  }

  // Sheet: Quantities (B1) — volume-weighted totals when an entity type sets
  // quantityAttr; batch figures are the mean per replication.
  if (summary.servedQuantity !== undefined) {
    const perRun = summary.quantityAggregation === 'mean-of-replications' ? ' (mean / replication)' : '';
    summaryRows.push([`Quantity Served${perRun}`, summary.servedQuantity ?? '']);
    summaryRows.push([`Quantity in System at End${perRun}`, summary.quantityInSystem ?? '']);
    const qRows = [['Kind', 'Name', `Quantity${perRun}`]];
    for (const [name, v] of Object.entries(summary.quantityThroughByQueue || {})) qRows.push(['Queue (through)', name, v]);
    for (const [name, r] of Object.entries(summary.perResource || {})) {
      if (r?.quantityProcessed !== undefined) qRows.push(['Resource (processed)', name, r.quantityProcessed]);
    }
    for (const [routeId, o] of Object.entries(summary.outcomes || {})) {
      if (o?.quantity !== undefined) qRows.push(['Outcome', o.routeLabel || routeId, o.quantity]);
    }
    sheets.push({ name: 'Quantities', rows: qRows, colWidths: [20, 32, 18] });
  }

  // Sheet: Goals — pass/fail per goal (recorded at run time, or evaluated now
  // for older results).
  const goalOutcomes = results?.goalOutcomes
    ?? (results ? buildGoalOutcomes(buildGoalGapsFromResults(results._model_snapshot ?? model ?? {}, results)) : undefined);
  if (goalOutcomes?.length) {
    const metCount = goalOutcomes.filter(g => g.status === 'met').length;
    summaryRows.push(['Goals met', `${metCount} of ${goalOutcomes.length} — see Goals sheet`]);
    const gRows = [['Goal', 'Metric', 'Scope', 'Operator', 'Target', 'Result', 'Gap', 'Status']];
    for (const g of goalOutcomes) {
      gRows.push([g.label ?? '', g.metric ?? '', g.scope?.name ?? g.scope?.id ?? '', g.operator ?? '', g.target ?? '', g.current ?? '', g.gap ?? '', g.status]);
    }
    sheets.push({ name: 'Goals', rows: gRows, colWidths: [40, 22, 18, 9, 9, 10, 8, 9] });
  }

  // Sheet 2: Replications
  const repRows = [['Replication', 'Seed', 'Arrived', 'Served', 'Reneged', 'Balked', 'Preempted', 'Completion Rate', 'Avg Wait', 'Avg Svc', 'Avg Sojourn', 'Avg Time in System', 'Total Cost', 'Cost per Served', 'Final Time']];
  const resultRows = replicationResults.length
    ? replicationResults.map(p => ({
        idx: p.replicationIndex, seed: p.seed,
        s: p.result?.summary ?? p.summary ?? {},
        ft: p.result?.finalTime ?? p.finalTime ?? null,
      }))
    : results ? [{ idx: 0, seed: config.seed ?? '', s: summary, ft: results.finalTime ?? null }] : [];
  for (const r of resultRows) {
    repRows.push([
      r.idx, r.seed, r.s.total ?? '', r.s.served ?? '', r.s.reneged ?? '', r.s.balked ?? '', preemptedTotal(r.s) || '',
      r.s.servedRatio != null ? Math.round(r.s.servedRatio * 100) + '%' : '',
      r.s.avgWait ?? '', r.s.avgSvc ?? '', r.s.avgSojourn ?? '',
      r.s.avgTimeInSystem ?? '', r.s.totalCost ?? '', r.s.costPerServed ?? '',
      r.ft ?? '',
    ]);
  }

  // Aggregate stats footer
  const aggEntries = Object.entries(aggregateStats).filter(([, s]) => s && s.n > 0);
  if (aggEntries.length) {
    repRows.push([]);
    repRows.push(['Metric', 'n', 'Mean', 'Lower 95%', 'Upper 95%', 'Half-Width']);
    for (const [metric, stat] of aggEntries) {
      repRows.push([metric, stat.n, stat.mean, stat.lower, stat.upper, stat.halfWidth]);
    }
  }
  sheets.push({ name: 'Replications', rows: repRows, colWidths: Array(15).fill(14) });

  // Sheet 3: Entity Journeys (when present)
  const entitySummary = results?.entitySummary;
  if (Array.isArray(entitySummary) && entitySummary.length) {
    const journeys = buildEntityJourneys(entitySummary);
    const ejRows = [['Entity ID', 'Type', 'Arrived At', 'Completed At', 'Status', 'Stage Queue', 'Stage Wait', 'Stage Server', 'Stage Service', 'Outcome Route', 'Outcome Status']];
    for (const j of journeys) {
      if (j.stages.length) {
        for (const stage of j.stages) {
          ejRows.push([
            j.entityId, j.type, j.arrivedAt, j.completedAt, j.status,
            stage.queue, stage.wait, stage.server, stage.service,
            j.outcome?.routeLabel || '', j.outcome?.status || '',
          ]);
        }
      } else {
        ejRows.push([
          j.entityId, j.type, j.arrivedAt, j.completedAt, j.status,
          '', '', '', '',
          j.outcome?.routeLabel || '', j.outcome?.status || '',
        ]);
      }
    }
    sheets.push({ name: 'Entity Journeys', rows: ejRows, colWidths: [12, 14, 12, 12, 10, 14, 10, 14, 10, 14, 10] });
  }

  // Sheet: Container Levels (when the run has container data)
  const containerLevels = summary.containerLevels || {};
  const containerIds = Object.keys(containerLevels);
  if (containerIds.length) {
    const isBatch = containerIds.some(id => containerLevels[id]?.aggregation === 'mean-of-replications');
    const clRows = isBatch
      ? [['Container', 'Min (mean of reps)', 'Avg (mean of reps)', 'Max (mean of reps)', 'Final (mean of reps)', 'Lowest in any rep', 'Highest in any rep']]
      : [['Container', 'Min', 'Avg', 'Max', 'Final']];
    for (const id of containerIds) {
      const lvl = containerLevels[id];
      clRows.push([id, lvl.min ?? '', lvl.avg ?? '', lvl.max ?? '', lvl.final ?? '',
        ...(isBatch ? [lvl.lowestMin ?? '', lvl.highestMax ?? ''] : [])]);
    }
    sheets.push({ name: 'Container Levels', rows: clRows, colWidths: isBatch ? [18, 18, 18, 18, 18, 18, 18] : [18, 10, 10, 10, 10] });
  }

  // Sheet: Container Levels Over Time — one row per time-series sample, one
  // column per container (instantaneous level; mean across replications for
  // a batch run).
  const tsForContainers = Array.isArray(results?.timeSeries) ? results.timeSeries : [];
  const containerSeriesIds = [...new Set(tsForContainers.flatMap(pt => Object.keys(pt?.byContainer || {})))];
  if (containerSeriesIds.length) {
    const ctRows = [['Time', ...containerSeriesIds]];
    for (const pt of tsForContainers) {
      if (!pt?.byContainer) continue;
      ctRows.push([pt.t, ...containerSeriesIds.map(id => pt.byContainer[id] ?? '')]);
    }
    sheets.push({ name: 'Container Levels Over Time', rows: ctRows, colWidths: [12, ...containerSeriesIds.map(() => 16)] });
  }

  // Sheet: Skill Utilisation (when at least one resource type has skillUtil)
  const perResourceForSkills = summary.perResource || {};
  const skillRows = [['Resource', 'Skill', 'Utilisation']];
  for (const [type, r] of Object.entries(perResourceForSkills)) {
    if (!r.skillUtil) continue;
    for (const [skill, util] of Object.entries(r.skillUtil)) {
      skillRows.push([type, skill, Number.isFinite(util) ? Math.round(util * 100) + '%' : '']);
    }
  }
  if (skillRows.length > 1) {
    sheets.push({ name: 'Skill Utilisation', rows: skillRows, colWidths: [18, 18, 12] });
  }

  // Sheet: Queue Rejections (balking/blocking) — perQueue is a top-level
  // sibling of `results`, not nested inside summary.
  const perQueueForXlsx = results?.perQueue || {};
  const rejectionRows = [['Queue', 'Balked', 'Blocked']];
  for (const [name, counts] of Object.entries(perQueueForXlsx)) {
    if (!(counts.balkCount || 0) && !(counts.blockingCount || 0)) continue;
    rejectionRows.push([name, counts.balkCount || 0, counts.blockingCount || 0]);
  }
  if (rejectionRows.length > 1) {
    sheets.push({ name: 'Queue Rejections', rows: rejectionRows, colWidths: [18, 10, 10] });
  }

  // Sheet: Preemptions (entities interrupted mid-service — PREEMPT/FAIL macros,
  // an automatic MTBF/MTTR breakdown, or a shift-close capacity reduction —
  // see preemptCustomer()'s `reason` tags in src/engine/entities.js)
  const preemptCounts = summary.preemptCounts || {};
  const preemptRows = [['Entity Type', 'Total', 'Reason', 'Count']];
  for (const [type, acc] of Object.entries(preemptCounts)) {
    let first = true;
    for (const [reason, n] of Object.entries(acc.byReason || {})) {
      if (!n) continue;
      preemptRows.push([first ? type : '', first ? (acc.total ?? '') : '', reason, n]);
      first = false;
    }
  }
  if (preemptRows.length > 1) {
    sheets.push({ name: 'Preemptions', rows: preemptRows, colWidths: [18, 10, 16, 10] });
  }

  // Sheet: Activity Throughput (entities each activity/C-event started, and
  // how many times it fired — one DELAY firing starts every waiting entity)
  const activityCounts = summary.activityCounts || {};
  const activityRows = [['Activity', 'Entities started', 'Firings']];
  for (const entry of Object.values(activityCounts)) {
    activityRows.push([entry.name ?? '', entry.count ?? 0, entry.firings ?? entry.count ?? 0]);
  }
  if (activityRows.length > 1) {
    sheets.push({ name: 'Activity Throughput', rows: activityRows, colWidths: [24, 16, 10] });
  }

  // Write to buffer and trigger download
  await downloadWorkbook(sheets, `flow-results-${slugifyResultName(modelName)}-${timestampForFilename()}.xlsx`);
}


export function formatRunTimestamp(date = new Date()) {
  return new Intl.DateTimeFormat(undefined, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date).replace(",", "");
}

export function makeDefaultRunLabel(type = "Batch", date = new Date()) {
  return `${type} ${formatRunTimestamp(date)}`;
}

export function makeRunLabel(payload) {
  if (!payload) return "Run";
  if (payload.run_label) return payload.run_label;
  if (payload.label) return payload.label;
  if (payload.replicationIndex != null) return `Replication ${payload.replicationIndex + 1} (seed ${payload.seed ?? "?"})`;
  return "Completed run";
}

export function makeRunPromptPayload(label, payload) {
  const summary = payload?.result?.summary || payload?.summary || payload?.results?.summary || {};
  return {
    label,
    experimentConfig: payload?.experiment || payload?.experimentConfig || {},
    kpis: {
      served: summary.served ?? null,
      reneged: summary.reneged ?? null,
      totalEntities: summary.total ?? null,
      avgWait: summary.avgWait ?? null,
      avgService: summary.avgSvc ?? null,
      avgSojourn: summary.avgSojourn ?? null,
    },
    finalTime: payload?.result?.finalTime ?? payload?.finalTime ?? payload?.results?.snap?.clock ?? null,
  };
}

export function makeSavedRunPromptPayload(row) {
  const summary = row?.results_json?.summary || {};
  return {
    label: row?.run_label || row?.label || row?.ran_at || "Saved run",
    experimentConfig: {
      warmupPeriod: row?.warmup_period ?? null,
      maxSimTime: row?.max_simulation_time ?? row?.results_json?.summary?.maxSimTime ?? null,
      replications: row?.replications ?? 1,
      seed: row?.seed ?? null,
    },
    kpis: {
      served: row?.total_served ?? summary.served ?? null,
      reneged: row?.total_reneged ?? summary.reneged ?? null,
      totalEntities: row?.total_arrived ?? summary.total ?? null,
      avgWait: row?.avg_wait_time ?? summary.avgWait ?? null,
      avgService: row?.avg_service_time ?? summary.avgSvc ?? null,
      avgSojourn: summary.avgSojourn ?? null,
      renegeRate: row?.renege_rate ?? null,
    },
    finalTime: row?.results_json?.clock ?? row?.results_json?.summary?.finalTime ?? null,
  };
}
