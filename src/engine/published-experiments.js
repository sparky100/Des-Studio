// @ts-check
// engine/published-experiments.js — planning helpers for the public
// experiments menu (ADR-027 Phase 2). Pure JS, no React, no DOM.
//
// The public page offers a fixed menu of experiments over the author's
// exposed settings, using the release's locked run settings. These helpers
// turn an exposed parameter into a sweep grid/bounds, map result points onto
// a chosen headline outcome, and name/link an experiment without ever
// encoding the grid in a URL.
import { isIntegerParamType } from "./sweep-params.js";
import { clampExposedValue } from "./exposed-params.js";

export const PUBLIC_OUTCOME_METRICS = Object.freeze([
  Object.freeze({ key: "summary.avgWait", label: "Average wait" }),
  Object.freeze({ key: "summary.avgTimeInSystem", label: "Average time in system" }),
  Object.freeze({ key: "summary.served", label: "People served (per run)" }),
  Object.freeze({ key: "summary.servedRatio", label: "Completion rate" }),
  Object.freeze({ key: "summary.totalCost", label: "Total cost (per run)" }),
]);

export const MAX_SENSITIVITY_PARAMS = 8;

/** @param {string} key */
export function outcomeLabel(key) {
  return PUBLIC_OUTCOME_METRICS.find(metric => metric.key === key)?.label || key;
}

/**
 * @param {string} key
 * @param {number} value
 */
export function formatOutcomeValue(key, value) {
  if (!Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  if (key === "summary.servedRatio") return `${Math.round(n * 100)}%`;
  if (key === "summary.served") return Math.round(n).toLocaleString();
  if (key === "summary.totalCost") return n.toFixed(1);
  return n.toFixed(1);
}

/**
 * @param {string} key
 * @param {number} delta
 */
export function formatOutcomeDelta(key, delta) {
  if (!Number.isFinite(Number(delta))) return "—";
  const d = Number(delta);
  const sign = d > 0 ? "+" : d < 0 ? "-" : "";
  const abs = Math.abs(d);
  if (key === "summary.servedRatio") return `${sign}${(abs * 100).toFixed(1)} pp`;
  if (key === "summary.served") return `${sign}${Math.round(abs).toLocaleString()}`;
  return `${sign}${abs.toFixed(1)}`;
}

/** @param {any} param @param {number} value */
function clampToParam(param, value) {
  const clamped = clampExposedValue(param, value);
  return Number.isFinite(clamped) ? Number(clamped) : null;
}

/**
 * Bounds for one exposed setting. Uses the author's min/max when both are
 * present and ordered; otherwise derives a sensible range around the current
 * value (never Infinity — a setting whose value is unbounded and has no bounds
 * cannot be experimented with). Integer-valued settings are rounded.
 * @param {Record<string, any>} param
 * @returns {{ low: number, high: number, integer: boolean } | null}
 */
export function experimentBounds(param) {
  if (!param) return null;
  const integer = isIntegerParamType(param.type);
  const current = Number(param.currentValue);
  let low = Number.isFinite(Number(param.min)) ? Number(param.min) : null;
  let high = Number.isFinite(Number(param.max)) ? Number(param.max) : null;

  if ((low == null || high == null) && Number.isFinite(current)) {
    if (low == null) low = integer ? Math.max(1, Math.floor(current * 0.7)) : current * 0.8;
    if (high == null) high = integer ? Math.max((low ?? 0) + 1, Math.ceil(current * 1.3)) : current * 1.2;
  }
  if (low == null || high == null) return null;
  low = clampToParam(param, low);
  high = clampToParam(param, high);
  if (low == null || high == null) return null;
  if (integer) {
    low = Math.round(low);
    high = Math.round(high);
  }
  if (high <= low) {
    high = integer ? low + 1 : low + Math.max(Math.abs(low) * 0.25, 1);
    high = clampToParam(param, high);
    if (high == null || high <= low) return null;
    if (integer) high = Math.round(high);
    if (high <= low) return null;
  }
  return { low, high, integer };
}

/**
 * A runSweep-compatible plan over one exposed setting: `min`, `max`, `step`.
 * @param {Record<string, any>} param
 * @param {number} [points]
 * @returns {{ min: number, max: number, step: number, integer: boolean } | null}
 */
export function experimentRange(param, points = 5) {
  const bounds = experimentBounds(param);
  if (!bounds) return null;
  const count = Math.max(2, Math.min(9, Math.round(Number(points) || 5)));
  const { low, high, integer } = bounds;
  if (integer) {
    const span = Math.max(1, high - low);
    let step = Math.max(1, Math.round(span / (count - 1)));
    let last = low + step * (count - 1);
    if (last > high) {
      step = Math.max(1, Math.floor(span / (count - 1)));
      last = low + step * (count - 1);
    }
    if (last <= low) { step = 1; last = Math.min(high, low + 1); }
    if (last <= low) return null;
    return { min: low, max: last, step, integer: true };
  }
  const step = Number(((high - low) / (count - 1)).toPrecision(6));
  if (!(step > 0)) return null;
  const max = Number((low + step * (count - 1)).toPrecision(9));
  if (!(max > low)) return null;
  return { min: low, max, step, integer: false };
}

/**
 * How many sweep values a plan covers.
 * @param {{ min: number, max: number, step: number } | null | undefined} range
 */
export function countSweepPoints(range) {
  if (!range || !(range.step > 0) || !(range.max >= range.min)) return 0;
  return Math.floor((range.max - range.min) / range.step + 1e-9) + 1;
}

/**
 * Exposed settings eligible for one-at-a-time sensitivity.
 * @param {any[]} resolvedParams
 */
export function eligibleSensitivityParams(resolvedParams = []) {
  return resolvedParams.filter(param => experimentBounds(param) != null);
}

/**
 * Map one-at-a-time parameter results onto ranked sensitivity rows (tornado).
 * @param {Array<{ path: string, label: string, low: number, high: number, lowPoint: any, highPoint: any }>} paramResults
 * @param {string} metricKey
 */
export function buildSensitivityRows(paramResults = [], metricKey = "summary.avgWait") {
  const rows = [];
  for (const entry of paramResults) {
    const lowStat = entry.lowPoint?.aggregateStats?.[metricKey] || null;
    const highStat = entry.highPoint?.aggregateStats?.[metricKey] || null;
    const lowValue = lowStat && Number.isFinite(Number(lowStat.mean)) ? Number(lowStat.mean) : null;
    const highValue = highStat && Number.isFinite(Number(highStat.mean)) ? Number(highStat.mean) : null;
    const delta = lowValue != null && highValue != null ? highValue - lowValue : null;
    rows.push({
      key: entry.path,
      label: entry.label || entry.path,
      low: entry.low,
      high: entry.high,
      lowValue,
      highValue,
      lowDisplay: lowValue != null ? formatOutcomeValue(metricKey, lowValue) : "—",
      highDisplay: highValue != null ? formatOutcomeValue(metricKey, highValue) : "—",
      delta,
      deltaDisplay: delta != null ? formatOutcomeDelta(metricKey, delta) : "—",
      absRange: delta != null ? Math.abs(delta) : -1,
    });
  }
  return rows.sort((a, b) => b.absRange - a.absRange);
}

/**
 * Total simulation runs an experiment will execute.
 * @param {{ kind?: string, replications?: number, points?: number, paramsCount?: number, gridPoints?: number }} [options]
 */
export function experimentRunCounts({ kind, replications = 1, points = 5, paramsCount = 0, gridPoints = 0 } = {}) {
  const reps = Math.max(1, Number(replications) || 1);
  switch (kind) {
    case "range": return Math.max(2, Number(points) || 5) * reps;
    case "sensitivity": return Math.max(0, Number(paramsCount) || 0) * 2 * reps;
    case "map": return Math.max(0, Number(gridPoints) || 0) * reps;
    case "scenarios": return 0;
    default: return 0;
  }
}

/**
 * Experiment ids carried in a result link. The grid is never encoded — it is
 * derived from the release's exposed settings when the link is opened.
 * @param {"range"|"sensitivity"|"scenarios"|"map"} kind
 * @param {{ path?: string, pathA?: string, pathB?: string }} [paths]
 */
export function formatExperimentId(kind, paths = {}) {
  if (kind === "range" && paths.path) return `range:${paths.path}`;
  if (kind === "map" && paths.pathA && paths.pathB) return `map:${paths.pathA}|${paths.pathB}`;
  if (kind === "sensitivity") return "sensitivity";
  if (kind === "scenarios") return "scenarios";
  return null;
}

/**
 * @param {string|null|undefined} id
 * @returns {{ kind: "range"|"sensitivity"|"scenarios"|"map", path?: string, pathA?: string, pathB?: string } | null}
 */
export function parseExperimentId(id) {
  const text = String(id || "");
  if (!text) return null;
  if (text === "sensitivity") return { kind: "sensitivity" };
  if (text === "scenarios") return { kind: "scenarios" };
  if (text.startsWith("range:")) {
    const path = text.slice("range:".length);
    return path ? { kind: "range", path } : null;
  }
  if (text.startsWith("map:")) {
    const [pathA, pathB] = text.slice("map:".length).split("|");
    return pathA && pathB ? { kind: "map", pathA, pathB } : null;
  }
  return null;
}

/**
 * CSV of a 1-D range experiment: one row per value with the chosen outcome's
 * mean and 95% confidence range.
 * @param {Array<{ value: number, aggregateStats?: Record<string, any> }>} points
 * @param {string} paramLabel
 * @param {string} metricKey
 */
export function buildRangeCsv(points = [], paramLabel = "Value", metricKey = "summary.avgWait") {
  const label = outcomeLabel(metricKey);
  const rows = [["value", label, "ci_low", "ci_high"]];
  for (const point of [...points].sort((a, b) => a.value - b.value)) {
    const stat = point.aggregateStats?.[metricKey] || {};
    rows.push([
      String(point.value),
      Number.isFinite(Number(stat.mean)) ? String(Number(stat.mean)) : "",
      Number.isFinite(Number(stat.lower)) ? String(Number(stat.lower)) : "",
      Number.isFinite(Number(stat.upper)) ? String(Number(stat.upper)) : "",
    ]);
  }
  const escape = (/** @type {string} */ value) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  return `${rows.map(row => row.map(escape).join(",")).join("\n")}\n`;
}
