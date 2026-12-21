// ui/execute/SweepViews.jsx — SweepChart, WarmupChart, Sweep2DGrid, QueueHistogram, EntitySummaryTable

import { useMemo, useState } from "react";
import { alpha, lerpColor } from "../shared/tokens.js";
import { Btn } from "../shared/components.jsx";
import { fmt, fmtMetric, metricLabel, COUNT_METRICS } from "./executeHelpers.js";
import { evaluateSweepPointGoals, resolveSweepGoalCurrent, GOAL_STAT_KEY } from "../../llm/prompts.js";
import { scopedGoalKey } from "../../engine/statistics.js";

// Metrics that can never legitimately go negative (wait/sojourn/time
// durations, WIP, counts, and the served-ratio percentage) — the chart's
// y-axis must not render or pad into negative territory for these, even
// though a small-sample 95% CI lower bound can dip below 0 mathematically.
// totalCost/costPerServed are deliberately excluded: the COST macro accepts
// an arbitrary expression and can legitimately go negative (e.g. a refund).
const NON_NEGATIVE_METRICS = new Set([
  ...COUNT_METRICS,
  "summary.avgWait", "summary.avgSvc", "summary.avgSojourn",
  "summary.avgTimeInSystem", "summary.avgWIP", "summary.servedRatio",
]);
import { useTheme } from "../shared/ThemeContext.jsx";

function chipStyle(color, FONT) {
  return {
    display: "inline-block",
    background: alpha(color, 0.12), border: `1px solid ${alpha(color, 0.3)}`,
    borderRadius: 20, padding: "3px 10px",
    fontSize: 11, fontWeight: 700, color, whiteSpace: "nowrap",
    fontFamily: FONT,
  };
}

// Whether `metric` is a "goal:<index>" KPI selection (see execute/index.jsx's
// KPI dropdown, which lists the model's own goals alongside the fixed
// CI_METRICS list) rather than a plain aggregateStats dot-path.
function isGoalMetric(metric) {
  return typeof metric === "string" && metric.startsWith("goal:");
}
function goalIndexOf(metric) {
  return parseInt(metric.slice(5), 10);
}

// Resolve the full CI stats object ({mean, lower, upper, halfWidth}) a sweep
// point has for the currently selected KPI metric — either a fixed
// aggregateStats dot-path, or, for a goal-derived KPI, whichever aggregateStats
// key engine/sweep-runner.js populated for that goal (scopedGoalKey for a
// scoped goal, the goal's own metric path — or its short-name alias via
// GOAL_STAT_KEY — for an unscoped one).
function sweepMetricStats(metric, goals, aggregateStats) {
  if (!aggregateStats) return null;
  if (isGoalMetric(metric)) {
    const g = goals[goalIndexOf(metric)];
    if (!g) return null;
    if (g.scope) {
      const key = scopedGoalKey(g.metric, g.scope);
      return key ? aggregateStats[key] ?? null : null;
    }
    return aggregateStats[g.metric] ?? aggregateStats[GOAL_STAT_KEY[g.metric]] ?? null;
  }
  return aggregateStats[metric] ?? null;
}

// "Higher is better" for a metric's best-point/best-cell highlighting —
// derived from the goal's own operator for a goal-derived KPI (more
// correct than guessing from the metric name), or the prior name-based
// heuristic for a fixed metric.
function isHigherBetterFor(metric, goals) {
  if (isGoalMetric(metric)) {
    const op = goals[goalIndexOf(metric)]?.operator;
    return op === ">" || op === ">=";
  }
  return metric.includes("served");
}

export function SweepChart({ results, metric, paramLabel, goals = [] }) {
  const { C, FONT } = useTheme();
  const [tip, setTip] = useState(null);
  if (!results?.length) return null;

  const means = results.map(r => sweepMetricStats(metric, goals, r.aggregateStats)?.mean ?? null);

  const finite = means.filter(m => m != null);
  if (finite.length < 2) {
    return (
      <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, padding: 12, textAlign: "center", background: C.bg, borderRadius: 6, border: `1px solid ${C.border}` }}>
        Not enough data points to plot chart (need at least 2).
      </div>
    );
  }

  const W = 400, H = 170, PAD = { top: 16, right: 20, bottom: 28, left: 50 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const valid = results.filter((_, i) => means[i] != null);
  const vStats = valid.map(r => sweepMetricStats(metric, goals, r.aggregateStats));
  const vValues = valid.map(r => r.value);
  const vMeans = vStats.map(s => s.mean);
  const vLowers = vStats.map(s => s.lower ?? s.mean);
  const vUppers = vStats.map(s => s.upper ?? s.mean);
  const replicationCount = vStats.find(s => Number.isFinite(s?.n))?.n;
  const hasCiBand = vStats.some(s => Number.isFinite(s?.lower) && Number.isFinite(s?.upper));
  const feasibility = valid.map(r => evaluateSweepPointGoals(goals, r.aggregateStats).feasible);

  // Goal threshold line(s) that match the displayed metric: the single
  // selected goal for a "goal:<i>" KPI, or every unscoped goal whose metric
  // matches the selected fixed metric.
  const matchingGoals = isGoalMetric(metric)
    ? (goals[goalIndexOf(metric)] ? [goals[goalIndexOf(metric)]] : [])
    : goals.filter(g => !g.scope && GOAL_STAT_KEY[g.metric] === metric && g.target != null);

  const xMin = Math.min(...vValues);
  const xMax = Math.max(...vValues);
  const allY = [...vLowers, ...vUppers, ...matchingGoals.map(g => parseFloat(g.target))].filter(Number.isFinite);
  const yMin = Math.min(...allY);
  const yMax = Math.max(...allY);
  const yRange = yMax - yMin || 1;
  const yPad = yRange * 0.12;
  // Clamp the rendered floor at 0 for metrics that cannot be negative — a
  // CI lower bound (vLowers) can dip below 0 mathematically even when the
  // underlying metric (wait, sojourn, a count) never can in reality.
  const renderYMin = NON_NEGATIVE_METRICS.has(metric) ? Math.max(0, yMin - yPad) : yMin - yPad;
  const renderYMax = yMax + yPad;
  const renderYRange = renderYMax - renderYMin || 1;

  const xScale = (v) => PAD.left + (v - xMin) / (xMax - xMin || 1) * plotW;
  const yScale = (v) => PAD.top + plotH - (v - renderYMin) / renderYRange * plotH;

  const linePath = vValues.map((v, i) => `${i === 0 ? "M" : "L"}${xScale(v).toFixed(1)},${yScale(vMeans[i]).toFixed(1)}`).join(" ");
  const ciUpperPath = vValues.map((v, i) => `${i === 0 ? "M" : "L"}${xScale(v).toFixed(1)},${yScale(vUppers[i]).toFixed(1)}`).join(" ");
  const ciPolygon = ciUpperPath + " " + [...vValues].reverse().map((v, i) => {
    const idx = vValues.length - 1 - i;
    return `L${xScale(vValues[idx]).toFixed(1)},${yScale(vLowers[idx]).toFixed(1)}`;
  }).join(" ") + " Z";

  const yTicks = Array.from({ length: 5 }, (_, i) => renderYMin + (i / 4) * renderYRange);

  // Best feasible point: lowest mean among feasible points (or highest for served)
  const feasibleIndices = vValues.map((_, i) => i).filter(i => feasibility[i] === true);
  const isHigherBetter = isHigherBetterFor(metric, goals);
  const bestIdx = feasibleIndices.length
    ? feasibleIndices.reduce((best, i) =>
        isHigherBetter ? (vMeans[i] > vMeans[best] ? i : best) : (vMeans[i] < vMeans[best] ? i : best),
        feasibleIndices[0])
    : null;

  const hasGoals = goals.length > 0;
  const feasibleCount = feasibility.filter(f => f === true).length;

  return (
    <div style={{ background: C.bg, borderRadius: 6, border: `1px solid ${C.border}`, padding: 12, overflow: "hidden" }}>
      {hasGoals && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
          <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
            {feasibility.map((f, i) => (
              <div key={i} style={{
                width: 10, height: 10, borderRadius: 3,
                background: f === true ? C.green : f === false ? C.red : C.border,
              }} />
            ))}
          </div>
          <span style={{ fontSize: 13, fontWeight: 700, color: feasibleCount > 0 ? C.green : C.red, fontFamily: FONT }}>
            {feasibleCount} / {valid.length} meet all goals
          </span>
          {matchingGoals.map((g, i) => (
            <div key={i} style={chipStyle(C.amber, FONT)}>
              {g.label || g.metric} {g.operator} {fmtMetric(metric, parseFloat(g.target))}
            </div>
          ))}
        </div>
      )}
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" style={{ display: "block" }}
        onMouseLeave={() => setTip(null)}>
        {yTicks.map((tick, i) => (
          <g key={i}>
            <line x1={PAD.left} y1={yScale(tick)} x2={W - PAD.right} y2={yScale(tick)} stroke={C.chartGrid} strokeWidth={1} />
            <text x={PAD.left - 6} y={yScale(tick) + 4} textAnchor="end" fill={C.muted} fontSize={11} fontFamily="monospace">
              {fmtMetric(metric, tick)}
            </text>
          </g>
        ))}
        {/* Goal threshold lines */}
        {matchingGoals.map((g, gi) => {
          const ty = yScale(parseFloat(g.target));
          if (!Number.isFinite(ty)) return null;
          return (
            <g key={gi}>
              <line x1={PAD.left} y1={ty} x2={W - PAD.right} y2={ty}
                stroke={C.amber} strokeWidth={1.5} strokeDasharray="6,3" />
              <text x={W - PAD.right + 2} y={ty + 3} fill={C.amber} fontSize={9} fontFamily="monospace">
                {g.operator}{fmtMetric(metric, parseFloat(g.target))}
              </text>
            </g>
          );
        })}
        <path d={ciPolygon} fill={alpha(C.accent, 0.12)} />
        <path d={ciUpperPath} fill="none" stroke={alpha(C.accent, 0.35)} strokeWidth={1} strokeDasharray="4,3" />
        <path d={vValues.map((v, i) => `${i === 0 ? "M" : "L"}${xScale(v).toFixed(1)},${yScale(vLowers[i]).toFixed(1)}`).join(" ")}
          fill="none" stroke={alpha(C.accent, 0.35)} strokeWidth={1} strokeDasharray="4,3" />
        <path d={linePath} fill="none" stroke={C.accent} strokeWidth={2.5} />
        {/* Data points — coloured by feasibility */}
        {vValues.map((v, i) => {
          const f = feasibility[i];
          const isBest = i === bestIdx;
          const col = !hasGoals ? C.accent : f === true ? C.green : f === false ? C.red : C.muted;
          const cx = xScale(v), cy = yScale(vMeans[i]);
          return (
            <g key={i}
              onMouseEnter={() => setTip({ x: cx, y: cy, label: `${paramLabel || "x"} = ${v}`, value: `${metricLabel(metric, goals).slice(0,14)}: ${fmtMetric(metric, vMeans[i])}` })}
              style={{ cursor: "crosshair" }}>
              <circle cx={cx} cy={cy} r={isBest ? 5 : 3}
                fill={col} stroke={C.bg} strokeWidth={1.5} opacity={f === false ? 0.5 : 1} />
              {isBest && (
                <g>
                  <rect x={cx - 16} y={cy - 21} width={32} height={12} rx={3} fill={C.green} />
                  <text x={cx} y={cy - 12} textAnchor="middle"
                    fill="#fff" fontSize={8} fontFamily={FONT} fontWeight={900} letterSpacing="0.5">BEST</text>
                </g>
              )}
            </g>
          );
        })}
        <text x={W / 2} y={H - 2} textAnchor="middle" fill={C.muted} fontSize={11} fontFamily={FONT}>
          {paramLabel || "Parameter value"}
        </text>
        <text x={8} y={H / 2} textAnchor="middle" fill={C.muted} fontSize={11} fontFamily={FONT}
          transform={`rotate(-90, 8, ${H / 2})`}>
          {metricLabel(metric, goals)}
        </text>
        {tip && (() => {
          const TW = 140, TH = 36, TX = Math.min(Math.max(tip.x - TW/2, PAD.left), W - PAD.right - TW), TY = Math.max(tip.y - TH - 8, PAD.top);
          return (
            <g style={{ pointerEvents: "none" }}>
              <rect x={TX} y={TY} width={TW} height={TH} rx={4} fill={C.panel} stroke={C.accent} strokeWidth={1} opacity={0.97} />
              <text x={TX + TW/2} y={TY + 13} textAnchor="middle" fill={C.muted} fontSize={9} fontFamily={FONT}>{tip.label}</text>
              <text x={TX + TW/2} y={TY + 27} textAnchor="middle" fill={C.text} fontSize={10} fontFamily={FONT} fontWeight={700}>{tip.value}</text>
            </g>
          );
        })()}
      </svg>
      {bestIdx != null && (
        <div style={{ fontSize: 10, fontFamily: FONT, color: C.green, marginTop: 4 }}>
          Best feasible: {paramLabel || "param"} = <strong>{vValues[bestIdx]}</strong>,
          {" "}{metricLabel(metric, goals)} = <strong>{fmtMetric(metric, vMeans[bestIdx])}</strong>
        </div>
      )}
      {hasCiBand && (
        <div style={{ fontSize: 10, fontFamily: FONT, color: C.muted, marginTop: 4 }}>
          Shaded band = 95% CI half-width{replicationCount != null ? ` (n = ${replicationCount} replications per point)` : ""}.
        </div>
      )}
    </div>
  );
}

export function WarmupChart({ series, truncationPoint, width = 320, height = 100 }) {
  const { C, FONT } = useTheme();
  if (!series || series.length < 2) return null;
  const W = width, H = height, PAD = { top: 8, right: 8, bottom: 18, left: 36 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const values = series.map(p => p.value);
  const times = series.map(p => p.t);
  const yMin = Math.min(...values);
  const yMax = Math.max(...values);
  const yRange = yMax - yMin || 1;
  const yPad = yRange * 0.1;
  const xMin = times[0];
  const xMax = times[times.length - 1];

  const xScale = (t) => PAD.left + (t - xMin) / (xMax - xMin || 1) * plotW;
  const yScale = (v) => PAD.top + plotH - (v - (yMin - yPad)) / (yRange + 2 * yPad) * plotH;

  const linePath = series.map((p, i) =>
    `${i === 0 ? "M" : "L"}${xScale(p.t).toFixed(1)},${yScale(p.value).toFixed(1)}`
  ).join(" ");

  const kneeX = xScale(truncationPoint);

  const yTicks = Array.from({ length: 3 }, (_, i) =>
    (yMin - yPad) + (i / 2) * (yRange + 2 * yPad)
  );

  return (
    <div style={{ background: C.bg, borderRadius: 4, border: `1px solid ${C.border}`, padding: 12, overflow: "hidden" }}>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" style={{ display: "block" }}>
        {yTicks.map((tick, i) => (
          <g key={i}>
            <line x1={PAD.left} y1={yScale(tick)} x2={W - PAD.right} y2={yScale(tick)} stroke={C.chartGrid} strokeWidth={1} />
            <text x={PAD.left - 4} y={yScale(tick) + 4} textAnchor="end" fill={C.muted} fontSize={11} fontFamily="monospace">
              {tick.toFixed(1)}
            </text>
          </g>
        ))}
        <path d={linePath} fill="none" stroke={C.accent} strokeWidth={2.5} />
        {series.filter((_, i) => i % Math.max(1, Math.floor(series.length / 20)) === 0).map((p, i) => (
          <circle key={i} cx={xScale(p.t)} cy={yScale(p.value)} r={2.5} fill={C.accent} stroke={C.bg} strokeWidth={1} />
        ))}
        <line x1={kneeX} y1={PAD.top} x2={kneeX} y2={H - PAD.bottom} stroke={C.amber} strokeWidth={1.5} strokeDasharray="4,3" />
        <text x={kneeX + 4} y={PAD.top + 12} fill={C.amber} fontSize={10} fontFamily="monospace">
          knee t={Math.round(truncationPoint)}
        </text>
        <text x={W / 2} y={H - 2} textAnchor="middle" fill={C.muted} fontSize={11} fontFamily="monospace">
          Time
        </text>
      </svg>
    </div>
  );
}

export function CumulativeMeanChart({ points, warmupPeriod, width = 320, height = 100 }) {
  const { C, FONT } = useTheme();
  if (!points || points.length < 2) return null;
  const W = width, H = height, PAD = { top: 8, right: 8, bottom: 18, left: 36 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const means = points.map(p => p.mean);
  const indices = points.map(p => p.index);
  const yMin = Math.min(...means);
  const yMax = Math.max(...means);
  const yRange = yMax - yMin || 1;
  const yPad = yRange * 0.1;
  const xMin = indices[0];
  const xMax = indices[indices.length - 1];

  const xScale = (i) => PAD.left + (i - xMin) / (xMax - xMin || 1) * plotW;
  const yScale = (v) => PAD.top + plotH - (v - (yMin - yPad)) / (yRange + 2 * yPad) * plotH;

  const linePath = points.map((p, i) =>
    `${i === 0 ? "M" : "L"}${xScale(p.index).toFixed(1)},${yScale(p.mean).toFixed(1)}`
  ).join(" ");

  const yTicks = Array.from({ length: 3 }, (_, i) =>
    (yMin - yPad) + (i / 2) * (yRange + 2 * yPad)
  );

  return (
    <div style={{ background: C.bg, borderRadius: 4, border: `1px solid ${C.border}`, padding: 12, overflow: "hidden" }}>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" style={{ display: "block" }}>
        {yTicks.map((tick, i) => (
          <g key={i}>
            <line x1={PAD.left} y1={yScale(tick)} x2={W - PAD.right} y2={yScale(tick)} stroke={C.chartGrid} strokeWidth={1} />
            <text x={PAD.left - 4} y={yScale(tick) + 4} textAnchor="end" fill={C.muted} fontSize={11} fontFamily="monospace">
              {tick.toFixed(1)}
            </text>
          </g>
        ))}
        <path d={linePath} fill="none" stroke={C.accent} strokeWidth={2.5} />
        {points.filter((_, i) => i % Math.max(1, Math.floor(points.length / 20)) === 0).map((p, i) => (
          <circle key={i} cx={xScale(p.index)} cy={yScale(p.mean)} r={2.5} fill={C.accent} stroke={C.bg} strokeWidth={1} />
        ))}
        <text x={W / 2} y={H - 2} textAnchor="middle" fill={C.muted} fontSize={11} fontFamily="monospace">
          Observations
        </text>
        <text x={PAD.left - 2} y={PAD.top + 4} textAnchor="end" fill={C.muted} fontSize={11} fontFamily="monospace" transform={`rotate(-90, ${PAD.left - 14}, ${H / 2})`}>
          Cum. mean
        </text>
      </svg>
    </div>
  );
}

export function Sweep2DGrid({ results, metric, paramLabelA, paramLabelB, onCellClick, goals = [] }) {
  const { C, FONT } = useTheme();
  if (!results?.length) return null;

  const valueAs = [...new Set(results.map(r => r.valueA))].sort((a, b) => a - b);
  const valueBs = [...new Set(results.map(r => r.valueB))].sort((a, b) => a - b);

  const getCell = (va, vb) => results.find(r => r.valueA === va && r.valueB === vb);

  const means = results.map(r => sweepMetricStats(metric, goals, r.aggregateStats)?.mean).filter(Number.isFinite);
  const minMean = Math.min(...means);
  const maxMean = Math.max(...means);
  const meanRange = maxMean - minMean || 1;

  const colorFor = (mean) => {
    if (!Number.isFinite(mean)) return alpha(C.border, 0.4);
    const t = (mean - minMean) / meanRange;
    return t < 0.5
      ? lerpColor(C.accent, C.amber, t * 2)
      : lerpColor(C.amber, C.red, (t - 0.5) * 2);
  };

  const hasGoals = goals.length > 0;
  const feasibleCells = hasGoals
    ? results.filter(r => evaluateSweepPointGoals(goals, r.aggregateStats).feasible === true)
    : [];
  const feasibleCount = feasibleCells.length;

  const isHigherBetter = isHigherBetterFor(metric, goals);
  const bestCell = feasibleCells.length
    ? feasibleCells.reduce((best, r) => {
        const vm = sweepMetricStats(metric, goals, r.aggregateStats)?.mean;
        const bm = sweepMetricStats(metric, goals, best.aggregateStats)?.mean;
        return Number.isFinite(vm) && (isHigherBetter ? vm > bm : vm < bm) ? r : best;
      })
    : null;

  const orderedCells = valueAs.flatMap(va => valueBs.map(vb => getCell(va, vb)));
  const cellStats = results.map(r => sweepMetricStats(metric, goals, r.aggregateStats)).filter(Boolean);
  const hasCi = cellStats.some(ci => ci.lower != null && ci.upper != null && Number.isFinite(ci.lower) && Number.isFinite(ci.upper));
  const replicationCount = cellStats.find(ci => Number.isFinite(ci.n))?.n;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>

      {/* Summary dot strip */}
      {hasGoals && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontFamily: FONT }}>
          <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
            {orderedCells.map((cell, i) => {
              const f = cell ? evaluateSweepPointGoals(goals, cell.aggregateStats).feasible : null;
              return (
                <div key={i} title={f === true ? "Meets all goals" : f === false ? "Misses a goal" : "No data"} style={{
                  width: 10, height: 10, borderRadius: 3,
                  background: f === true ? C.green : f === false ? C.red : C.border,
                }} />
              );
            })}
          </div>
          <span style={{ fontSize: 13, fontWeight: 700, color: feasibleCount > 0 ? C.green : C.red }}>
            {feasibleCount} / {results.length} meet all goals
          </span>
          <span style={{ fontSize: 11, color: C.muted }}>· red = misses a goal</span>
        </div>
      )}

      {/* Grid */}
      <div style={{ overflowX: "auto" }}>
        <div style={{
          display: "grid",
          gridTemplateColumns: `auto ${valueBs.map(() => "minmax(76px, 1fr)").join(" ")}`,
          gap: 4,
        }}>
          {/* Corner cell */}
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", alignItems: "flex-start", padding: "4px 8px 4px 0", gap: 3, minWidth: 80 }}>
            <span style={{ fontSize: 10, color: C.amber, fontFamily: FONT, fontWeight: 600, lineHeight: 1.2 }}>{paramLabelA}</span>
            <div style={{ width: "100%", height: 1, background: C.border }} />
            <span style={{ fontSize: 10, color: C.accent, fontFamily: FONT, fontWeight: 600, lineHeight: 1.2 }}>{paramLabelB}</span>
          </div>

          {/* Column headers */}
          {valueBs.map(vb => (
            <div key={`ch-${vb}`} style={{ display: "flex", justifyContent: "center", alignItems: "flex-end", padding: "4px 2px" }}>
              <div style={chipStyle(C.accent, FONT)}>{fmt(vb)}</div>
            </div>
          ))}

          {/* Data rows */}
          {valueAs.flatMap(va => [
            /* Row header */
            <div key={`rh-${va}`} style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", padding: "2px 8px 2px 0" }}>
              <div style={chipStyle(C.amber, FONT)}>{fmt(va)}</div>
            </div>,
            /* Cells */
            ...valueBs.map(vb => {
              const cell = getCell(va, vb);
              const ci = sweepMetricStats(metric, goals, cell?.aggregateStats);
              const mean = ci?.mean;
              const halfWidth = (ci?.lower != null && ci?.upper != null && Number.isFinite(ci.lower) && Number.isFinite(ci.upper))
                ? Math.abs((ci.upper - ci.lower) / 2)
                : null;
              const feasible = hasGoals && cell ? evaluateSweepPointGoals(goals, cell.aggregateStats).feasible : null;
              const isBest = hasGoals && cell && cell === bestCell;
              const titleParts = [];
              if (hasGoals && feasible === false) titleParts.push("Infeasible - misses one or more goals");
              if (Number.isFinite(mean)) {
                titleParts.push(
                  `${metricLabel(metric, goals)}: ${fmtMetric(metric, mean)}`
                  + (halfWidth != null
                    ? ` ± ${fmtMetric(metric, halfWidth)} (95% CI${Number.isFinite(ci?.n) ? `, n=${ci.n} replications` : ""})`
                    : "")
                );
              }
              return (
                <div key={`${va}-${vb}`}
                  onClick={() => onCellClick?.(cell)}
                  title={titleParts.join(" · ") || undefined}
                  style={{
                    background: colorFor(mean),
                    borderRadius: 6,
                    minHeight: 68,
                    display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                    cursor: onCellClick ? "pointer" : "default",
                    border: isBest ? `2px solid ${C.green}` : "2px solid transparent",
                    position: "relative",
                    transition: "border-color 0.15s, transform 0.12s",
                    padding: "10px 8px",
                  }}
                  onMouseEnter={e => { if (onCellClick) { e.currentTarget.style.borderColor = C.text; e.currentTarget.style.transform = "scale(1.04)"; } }}
                  onMouseLeave={e => { e.currentTarget.style.borderColor = isBest ? C.green : "transparent"; e.currentTarget.style.transform = "scale(1)"; }}
                >
                  {/* Infeasible badge */}
                  {feasible === false && (
                    <div style={{
                      position: "absolute", top: 4, right: 4,
                      width: 13, height: 13, borderRadius: "50%",
                      background: C.red, border: "1.5px solid rgba(0,0,0,0.25)",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      fontSize: 7, color: "#fff", fontWeight: 900, lineHeight: 1,
                    }}>✕</div>
                  )}
                  {/* Best badge */}
                  {isBest && (
                    <div style={{
                      position: "absolute", top: 3, left: 3,
                      background: C.green, borderRadius: 3,
                      fontSize: 8, color: "#fff", fontWeight: 900,
                      padding: "1px 4px", letterSpacing: "0.5px", lineHeight: 1.5,
                    }}>BEST</div>
                  )}
                  {/* Main value */}
                  <div style={{ fontSize: 20, fontWeight: 800, color: C.bg, lineHeight: 1, fontFamily: FONT }}>
                    {fmtMetric(metric, mean)}
                  </div>
                  {/* CI half-width */}
                  {halfWidth != null && halfWidth > 0 && (
                    <div style={{ fontSize: 9, color: alpha(C.bg, 0.6), marginTop: 3, fontFamily: FONT, lineHeight: 1 }}>
                      ±{fmtMetric(metric, halfWidth)}
                    </div>
                  )}
                </div>
              );
            }),
          ])}
        </div>
      </div>

      {/* Color legend */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontFamily: FONT }}>
        <span style={{ fontSize: 11, color: C.muted }}>Low</span>
        <div style={{
          flex: 1, maxWidth: 160, height: 8, borderRadius: 4,
          background: `linear-gradient(to right, ${C.accent}, ${C.amber}, ${C.red})`,
        }} />
        <span style={{ fontSize: 11, color: C.muted }}>High</span>
        <span style={{ fontSize: 11, color: C.muted, marginLeft: 4 }}>{metricLabel(metric, goals)}</span>
      </div>

      {/* Confidence interval caption */}
      {hasCi && (
        <div style={{ fontSize: 10, fontFamily: FONT, color: C.muted }}>
          Cells show the mean; ± is the 95% CI half-width{replicationCount != null ? ` (n = ${replicationCount} replications per point)` : ""}.
        </div>
      )}
    </div>
  );
}

// ── SingleQueueLinePlot — one line chart for a single queue's series ─────────
// Shared by QueueDepthTimePlot and QueueWaitTimePlot below, mirroring the
// per-queue-card grid pattern used by QueueHistogram for wait distributions.
function SingleQueueLinePlot({ name, points, color, yLabel, timeUnit, width = 280, height = 140 }) {
  const { C, FONT } = useTheme();
  const [tip, setTip] = useState(null);
  const PAD = { top: 12, right: 10, bottom: 26, left: 36 };
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;

  const tMin = points[0].t;
  const tMax = points[points.length - 1].t;
  const tRange = tMax - tMin || 1;
  const maxV = Math.max(1, ...points.map(p => p.v));

  const xScale = (t) => PAD.left + (t - tMin) / tRange * plotW;
  const yScale = (v) => PAD.top + plotH - (v / maxV) * plotH;

  const yTicks = Array.from({ length: 4 }, (_, i) => +((i / 3) * maxV).toFixed(1));
  const xTicks = [tMin, tMin + tRange / 2, tMax];

  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${xScale(p.t).toFixed(1)},${yScale(p.v).toFixed(1)}`).join(" ");

  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 6, padding: 12 }}>
      <div style={{ fontSize: 10, color: C.accent, fontFamily: FONT, fontWeight: 700, marginBottom: 4 }}>{name}</div>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ display: "block", width: "100%" }}
        onMouseLeave={() => setTip(null)}>
        {yTicks.map((tick, i) => (
          <g key={i}>
            <line x1={PAD.left} y1={yScale(tick)} x2={width - PAD.right} y2={yScale(tick)} stroke={C.chartGrid} strokeWidth={1} />
            <text x={PAD.left - 4} y={yScale(tick) + 4} textAnchor="end" fill={C.muted} fontSize={10} fontFamily="monospace">
              {tick}
            </text>
          </g>
        ))}
        <path d={linePath} fill="none" stroke={color} strokeWidth={2.5} />
        {points.map((p, i) => (
          <circle key={i} cx={xScale(p.t)} cy={yScale(p.v)} r={5} fill="transparent" style={{ cursor: "crosshair" }}
            onMouseEnter={() => setTip({ x: xScale(p.t), y: yScale(p.v), label: `t = ${Math.round(p.t)}`, value: `${yLabel}: ${p.v.toFixed(1)}` })} />
        ))}
        {xTicks.map((t, i) => (
          <text key={i} x={xScale(t)} y={height - 4} textAnchor="middle" fill={C.muted} fontSize={10} fontFamily="monospace">
            {Math.round(t)}
          </text>
        ))}
        {tip && (() => {
          const TW = 110, TH = 36, TX = Math.min(Math.max(tip.x - TW / 2, PAD.left), width - PAD.right - TW), TY = Math.max(tip.y - TH - 6, PAD.top);
          return (
            <g style={{ pointerEvents: "none" }}>
              <rect x={TX} y={TY} width={TW} height={TH} rx={4} fill={C.panel} stroke={C.accent} strokeWidth={1} opacity={0.97} />
              <text x={TX + TW / 2} y={TY + 13} textAnchor="middle" fill={C.muted} fontSize={9} fontFamily={FONT}>{tip.label}</text>
              <text x={TX + TW / 2} y={TY + 27} textAnchor="middle" fill={C.text} fontSize={10} fontFamily={FONT} fontWeight={700}>{tip.value}</text>
            </g>
          );
        })()}
      </svg>
      <div style={{ fontSize: 9, color: C.muted, fontFamily: FONT, marginTop: 3 }}>
        {timeUnit ? `time (${timeUnit})` : "simulation time"} · {yLabel}
      </div>
    </div>
  );
}

// G15 — Live queue-depth time-plot chart: one mini chart per queue
export function QueueDepthTimePlot({ timeSeries, queues, timeUnit }) {
  const { C, FONT } = useTheme();
  if (!timeSeries || timeSeries.length < 2) {
    return (
      <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, padding: 12, textAlign: "center", background: C.bg, borderRadius: 6, border: `1px solid ${C.border}` }}>
        No time-series data. Run with "Collect time-series" enabled.
      </div>
    );
  }

  const queueNames = (queues || []).map(q => q.name || q.id || "Queue").filter(Boolean);
  if (queueNames.length === 0) return null;

  const series = queueNames.map(qName => ({
    qName,
    points: timeSeries.map(entry => ({
      t: entry?.t ?? 0,
      v: entry?.byQueue?.[qName]?.waiting ?? entry?.byType?.[qName]?.waiting ?? 0,
    })).filter(p => Number.isFinite(p.v)),
  })).filter(s => s.points.length >= 2);

  if (!series.length) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700 }}>
        QUEUE DEPTH OVER TIME (per queue)
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 }}>
        {series.map(({ qName, points }) => (
          <SingleQueueLinePlot key={qName} name={qName} points={points} color={C.accent} yLabel="depth" timeUnit={timeUnit} />
        ))}
      </div>
    </div>
  );
}

// ── ContainerLevelTimePlot — live container level per container, one chart each ──
// Plots the instantaneous level recorded at each time-series sample
// (timeSeries[].byContainer). The trough line under each chart shows the
// lowest level so far and when it occurred — for product stocks, running dry
// matters more than the peak.
export function ContainerLevelTimePlot({ timeSeries, containerTypes, timeUnit }) {
  const { C, FONT } = useTheme();
  const ts = timeSeries || [];
  const ids = [...new Set([
    ...(containerTypes || []).map(ct => ct.id).filter(Boolean),
    ...Object.keys(ts[ts.length - 1]?.byContainer || {}),
  ])];
  if (!ids.length) return null;

  const series = ids.map(id => ({
    id,
    points: ts
      .map(entry => ({ t: entry?.t ?? 0, v: entry?.byContainer?.[id] }))
      .filter(p => Number.isFinite(p.v)),
  })).filter(s => s.points.length >= 2);

  if (!series.length) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700 }}>
        CONTAINER LEVEL OVER TIME (per container)
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(280px, 100%), 1fr))", gap: 12 }}>
        {series.map(({ id, points }) => {
          const trough = points.reduce((b, p) => p.v < b.v ? p : b, points[0]);
          const last = points[points.length - 1];
          return (
            <div key={id} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <SingleQueueLinePlot name={id} points={points} color={C.green} yLabel="level" timeUnit={timeUnit} />
              <div aria-label={`${id} trough`} style={{ fontSize: 10, color: C.muted, fontFamily: FONT, display: "flex", gap: 12, flexWrap: "wrap" }}>
                <span>Trough <strong style={{ color: C.text }}>{+trough.v.toFixed(2)}</strong> at t = {Math.round(trough.t)}</span>
                <span>Latest <strong style={{ color: C.text }}>{+last.v.toFixed(2)}</strong></span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── QueueWaitTimePlot — time-binned average wait per queue, one chart each ────
// Each point is the average wait of entities that cleared the queue since the
// previous time-series sample, answering "for arrivals around time t, what was
// their typical wait?" Queues with no completed waits yet are omitted.
export function QueueWaitTimePlot({ timeSeries, queues, timeUnit }) {
  const { C, FONT } = useTheme();
  const queueNames = (queues || []).map(q => q.name || q.id || "Queue").filter(Boolean);

  const series = queueNames.map(qName => ({
    qName,
    points: (timeSeries || [])
      .map(entry => ({ t: entry?.t ?? 0, v: entry?.byQueue?.[qName]?.avgWait }))
      .filter(p => Number.isFinite(p.v)),
  })).filter(s => s.points.length >= 2);

  if (!series.length) {
    return (
      <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, padding: 12, textAlign: "center", background: C.bg, borderRadius: 6, border: `1px solid ${C.border}` }}>
        No completed waits yet. This chart fills in as entities clear each queue.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700 }}>
        AVERAGE WAIT OVER TIME (per queue)
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 }}>
        {series.map(({ qName, points }) => (
          <SingleQueueLinePlot key={qName} name={qName} points={points} color={C.amber} yLabel="avg wait" timeUnit={timeUnit} />
        ))}
      </div>
    </div>
  );
}

// ── QueueHistogram — per-queue wait time distribution bar chart ───────────────
export function QueueHistogram({ waitDist }) {
  const { C, FONT } = useTheme();
  if (!waitDist || !Object.keys(waitDist).length) return null;
  const queues = Object.entries(waitDist).filter(([, d]) => d && d.n > 0);
  if (!queues.length) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700 }}>
        WAIT TIME DISTRIBUTIONS (per queue)
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 }}>
        {queues.map(([qName, d]) => (
          <QueueHistogramCard key={qName} name={qName} dist={d} />
        ))}
      </div>
    </div>
  );
}

function QueueHistogramCard({ name, dist }) {
  const { C, FONT } = useTheme();
  const [tip, setTip] = useState(null);
  const values = Array.isArray(dist.values) && dist.values.length > 0 ? dist.values : null;
  const W = 280, H = 140, PAD = { top: 10, right: 10, bottom: 24, left: 34 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  // Build histogram bins from raw values or approximate from percentiles
  let bins = [];
  if (values && values.length >= 3) {
    const minV = Math.min(...values);
    const maxV = Math.max(...values);
    const range = maxV - minV || 1;
    const N = Math.min(10, Math.ceil(Math.sqrt(values.length)));
    const binSize = range / N;
    const counts = Array(N).fill(0);
    values.forEach(v => {
      const idx = Math.min(Math.floor((v - minV) / binSize), N - 1);
      counts[idx]++;
    });
    bins = counts.map((count, i) => ({
      x: minV + i * binSize,
      xEnd: minV + (i + 1) * binSize,
      count,
    }));
  } else {
    // Approximate from percentiles: p0≈0, p50, p90, p95, p99
    const pts = [
      { x: 0, cumP: 0 },
      { x: dist.p50 ?? dist.mean * 0.8, cumP: 0.5 },
      { x: dist.p90 ?? dist.mean * 1.5, cumP: 0.9 },
      { x: dist.p95 ?? dist.mean * 1.8, cumP: 0.95 },
      { x: dist.p99 ?? dist.mean * 2.5, cumP: 0.99 },
    ].filter(p => p.x != null && Number.isFinite(p.x));
    for (let i = 1; i < pts.length; i++) {
      bins.push({ x: pts[i - 1].x, xEnd: pts[i].x, count: (pts[i].cumP - pts[i - 1].cumP) * (dist.n || 1) });
    }
  }

  if (!bins.length) return null;
  const maxCount = Math.max(...bins.map(b => b.count), 1);
  const xMin = bins[0].x;
  const xMax = bins[bins.length - 1].xEnd;
  const xScale = v => PAD.left + (v - xMin) / (xMax - xMin || 1) * plotW;
  const yScale = count => PAD.top + plotH - (count / maxCount) * plotH;

  // Percentile markers
  const pMarkers = [
    dist.p50 != null && { label: "p50", x: dist.p50, color: C.green },
    dist.p90 != null && { label: "p90", x: dist.p90, color: C.amber },
    dist.p99 != null && { label: "p99", x: dist.p99, color: C.red },
  ].filter(Boolean);

  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 6, padding: 12 }}>
      <div style={{ fontSize: 10, color: C.accent, fontFamily: FONT, fontWeight: 700, marginBottom: 4 }}>{name}</div>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ display: "block", width: "100%", overflow: "visible" }}
        onMouseLeave={() => setTip(null)}>
        {/* Grid lines */}
        {Array.from({ length: 3 }, (_, i) => PAD.top + (plotH / 2) * i).map((y, i) => (
          <line key={i} x1={PAD.left} y1={y} x2={W - PAD.right} y2={y} stroke={C.chartGrid} strokeWidth={1} />
        ))}
        {/* Bars */}
        {bins.map((b, i) => {
          const bx = xScale(b.x);
          const bw = Math.max(2, xScale(b.xEnd) - bx - 1);
          const by = yScale(b.count);
          const bh = Math.max(1, plotH - (by - PAD.top));
          return (
            <rect key={i} x={bx} y={by} width={bw} height={bh}
              rx={4} ry={4}
              fill={alpha(C.accent, 0.85)} stroke={C.accent} strokeWidth={0.5}
              style={{ cursor: "crosshair" }}
              onMouseEnter={() => setTip({ x: bx + bw / 2, y: by, label: `${b.x.toFixed(1)} – ${b.xEnd.toFixed(1)}`, value: `count: ${b.count}` })}
            />
          );
        })}
        {/* Percentile lines */}
        {pMarkers.map(m => {
          const mx = xScale(m.x);
          if (mx < PAD.left || mx > W - PAD.right) return null;
          return (
            <g key={m.label}>
              <line x1={mx} y1={PAD.top} x2={mx} y2={PAD.top + plotH} stroke={m.color} strokeWidth={1.5} strokeDasharray="4,3" />
              <text x={mx + 2} y={PAD.top + 10} fill={m.color} fontSize={9} fontFamily="monospace">{m.label}</text>
            </g>
          );
        })}
        {/* X axis ticks */}
        {[xMin, (xMin + xMax) / 2, xMax].map((v, i) => (
          <text key={i} x={xScale(v)} y={H - 4} textAnchor="middle" fill={C.muted} fontSize={10} fontFamily="monospace">
            {v.toFixed(1)}
          </text>
        ))}
        {/* Y axis label */}
        <text x={8} y={H / 2} textAnchor="middle" fill={C.muted} fontSize={10} fontFamily="monospace"
          transform={`rotate(-90, 8, ${H / 2})`}>count</text>
        {tip && (() => {
          const TW = 110, TH = 36, TX = Math.min(Math.max(tip.x - TW/2, PAD.left), W - PAD.right - TW), TY = Math.max(tip.y - TH - 6, PAD.top);
          return (
            <g style={{ pointerEvents: "none" }}>
              <rect x={TX} y={TY} width={TW} height={TH} rx={4} fill={C.panel} stroke={C.accent} strokeWidth={1} opacity={0.97} />
              <text x={TX + TW/2} y={TY + 13} textAnchor="middle" fill={C.muted} fontSize={9} fontFamily={FONT}>{tip.label}</text>
              <text x={TX + TW/2} y={TY + 27} textAnchor="middle" fill={C.text} fontSize={10} fontFamily={FONT} fontWeight={700}>{tip.value}</text>
            </g>
          );
        })()}
      </svg>
      <div style={{ fontSize: 9, color: C.muted, fontFamily: FONT, marginTop: 3, display: "flex", gap: 8, flexWrap: "wrap" }}>
        <span>n={dist.n}</span>
        <span>mean={fmt(dist.mean, 1)}</span>
        {dist.p90 != null && <span style={{ color: C.amber }}>p90={fmt(dist.p90, 1)}</span>}
        {dist.p99 != null && <span style={{ color: C.red }}>p99={fmt(dist.p99, 1)}</span>}
      </div>
    </div>
  );
}

// ── EntitySummaryTable — per-entity lifecycle table ───────────────────────────
const fmtT = v => v != null && Number.isFinite(v) ? v.toFixed(1) : "—";

export function EntitySummaryTable({ entitySummary, meanWait }) {
  const { C, FONT } = useTheme();
  const OUTCOME_COLOR = { done: C.green, served: C.green, reneged: C.red, waiting: C.amber, active: C.cEvent };
  const [sortKey, setSortKey] = useState("arrivalTime");
  const [sortAsc, setSortAsc] = useState(true);
  const [typeFilter, setTypeFilter] = useState("all");
  const [outcomeFilter, setOutcomeFilter] = useState("all");

  const customers = useMemo(
    () => (entitySummary || []).filter(e => e.role !== "server"),
    [entitySummary]
  );

  const entityTypes = useMemo(() => [...new Set(customers.map(e => e.type).filter(Boolean))], [customers]);
  const outcomes = useMemo(() => [...new Set(customers.map(e => e.status).filter(Boolean))], [customers]);

  const computeWait = e => {
    // stageWait / stageService already count service delivered before an
    // interruption as service, not wait (Sprint 99); older records fall back
    // to the intervals.
    if (e.stages?.length) return e.stages.reduce((s, st) => s + (st.stageWait ?? ((st.serviceStartedAt ?? st.serviceStart ?? 0) - (st.waitStartedAt ?? st.arrivalTime ?? 0))), 0);
    if (e.serviceStart != null && e.arrivalTime != null) return Math.max(0, e.serviceStart - e.arrivalTime);
    return null;
  };

  const computeSvc = e => {
    if (e.stages?.length) return e.stages.reduce((s, st) => s + (st.stageService ?? ((st.serviceEndedAt ?? st.completionTime ?? 0) - (st.serviceStartedAt ?? st.serviceStart ?? 0))), 0);
    if (e.serviceStart != null && e.completionTime != null) return Math.max(0, e.completionTime - e.serviceStart);
    return null;
  };

  const computeSojourn = e => {
    const end = e.completionTime ?? e.renegeTime;
    if (end != null && e.arrivalTime != null) return Math.max(0, end - e.arrivalTime);
    return null;
  };

  const rows = useMemo(() => customers.map(e => ({
    ...e,
    _wait: computeWait(e),
    _svc: computeSvc(e),
    _sojourn: computeSojourn(e),
  })), [customers]);

  const attrColumns = useMemo(() => (
    [...new Set(rows.flatMap(row => Object.keys(row.attrs || {})))].sort((a, b) => a.localeCompare(b))
  ), [rows]);

  const filtered = useMemo(() => rows.filter(r => {
    if (typeFilter !== "all" && r.type !== typeFilter) return false;
    if (outcomeFilter !== "all" && r.status !== outcomeFilter) return false;
    return true;
  }), [rows, typeFilter, outcomeFilter]);

  const sorted = useMemo(() => {
    const key = sortKey;
    return [...filtered].sort((a, b) => {
      const av = key.startsWith("attr:") ? a.attrs?.[key.slice(5)] : key.startsWith("_") ? a[key] : (a[key] ?? 0);
      const bv = key.startsWith("attr:") ? b.attrs?.[key.slice(5)] : key.startsWith("_") ? b[key] : (b[key] ?? 0);
      if (av == null && bv == null) return 0;
      if (av == null) return sortAsc ? 1 : -1;
      if (bv == null) return sortAsc ? -1 : 1;
      return sortAsc ? (av < bv ? -1 : av > bv ? 1 : 0) : (av > bv ? -1 : av < bv ? 1 : 0);
    });
  }, [filtered, sortKey, sortAsc]);

  const setSort = col => {
    if (sortKey === col) setSortAsc(a => !a);
    else { setSortKey(col); setSortAsc(true); }
  };

  const thStyle = (col) => ({
    padding: "6px 8px", cursor: "pointer", userSelect: "none",
    color: sortKey === col ? C.accent : C.muted,
    fontWeight: sortKey === col ? 700 : 400, fontSize: 10, whiteSpace: "nowrap",
    background: "transparent", border: "none", textAlign: "left", fontFamily: FONT,
  });

  const formatAttrValue = value => {
    if (value == null || value === "") return "—";
    if (typeof value === "boolean") return value ? "True" : "False";
    if (typeof value === "number") return Number.isFinite(value) ? value.toString() : "—";
    return String(value);
  };

  if (!customers.length) return (
    <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, padding: 12, fontStyle: "italic" }}>
      Entity summary not available for this run type. Run a single simulation (not batch) to see per-entity detail.
    </div>
  );

  const anomalies = meanWait != null && meanWait > 0
    ? sorted.filter(r => r._wait != null && r._wait > meanWait * 3)
    : [];

  const waitValues = filtered.map(r => r._wait).filter(v => v != null && Number.isFinite(v));
  const sojournValues = filtered.map(r => r._sojourn).filter(v => v != null && Number.isFinite(v));
  const avgWait = waitValues.length > 0 ? waitValues.reduce((s, v) => s + v, 0) / waitValues.length : null;
  const avgSojourn = sojournValues.length > 0 ? sojournValues.reduce((s, v) => s + v, 0) / sojournValues.length : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {(avgWait != null || avgSojourn != null) && (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {avgWait != null && (
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 12px", minWidth: 100 }}>
              <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.1, fontWeight: 700, marginBottom: 3 }}>AVG WAIT</div>
              <div style={{ fontSize: 14, color: C.text, fontFamily: FONT, fontWeight: 700 }}>{fmtT(avgWait)}</div>
            </div>
          )}
          {avgSojourn != null && (
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 12px", minWidth: 100 }}>
              <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.1, fontWeight: 700, marginBottom: 3 }}>AVG SOJOURN</div>
              <div style={{ fontSize: 14, color: C.text, fontFamily: FONT, fontWeight: 700 }}>{fmtT(avgSojourn)}</div>
            </div>
          )}
        </div>
      )}
      {anomalies.length > 0 && (
        <div style={{ background: C.amber + "12", border: `1px solid ${C.amber}44`, borderRadius: 5,
          padding: "8px 12px", fontSize: 11, fontFamily: FONT, color: C.amber }}>
          ⚠ {anomalies.length} {anomalies.length === 1 ? "entity" : "entities"} waited more than 3× the mean wait ({fmtT(meanWait)} units).
          {" "}Longest: {fmtT(Math.max(...anomalies.map(r => r._wait)))} units.
        </div>
      )}

      {/* Filters */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)}
          style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 11, padding: "3px 7px" }}>
          <option value="all">All types</option>
          {entityTypes.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <select value={outcomeFilter} onChange={e => setOutcomeFilter(e.target.value)}
          style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 11, padding: "3px 7px" }}>
          <option value="all">All outcomes</option>
          {outcomes.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        <span style={{ fontSize: 10, color: C.muted, fontFamily: FONT }}>
          {filtered.length} / {customers.length} entities
        </span>
      </div>

      <div style={{ overflowX: "auto", overflowY: "auto", maxHeight: 380 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, fontFamily: FONT }}>
          <thead style={{ position: "sticky", top: 0, background: C.surface, zIndex: 1 }}>
            <tr>
              {[
                ["id", "ID"], ["type", "Type"], ["status", "Outcome"],
                ["arrivalTime", "Arrived"], ["_wait", "Wait"], ["_svc", "Service"],
                ["_sojourn", "Sojourn"],
              ].map(([col, label]) => (
                <th key={col} scope="col">
                  <button style={thStyle(col)} onClick={() => setSort(col)}>
                    {label} {sortKey === col ? (sortAsc ? "▲" : "▼") : ""}
                  </button>
                </th>
              ))}
              {attrColumns.map(attrName => {
                const col = `attr:${attrName}`;
                return (
                  <th key={col} scope="col">
                    <button style={thStyle(col)} onClick={() => setSort(col)}>
                      {attrName} {sortKey === col ? (sortAsc ? "▲" : "▼") : ""}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((e, i) => {
              const isAnomaly = meanWait != null && e._wait != null && e._wait > meanWait * 3;
              const outcomeColor = OUTCOME_COLOR[e.status] || C.muted;
              return (
                <tr key={e.id || i} style={{
                  borderBottom: `1px solid ${C.border}22`,
                  background: isAnomaly ? C.amber + "08" : i % 2 === 0 ? C.surface + "44" : "transparent",
                }}>
                  <td style={{ padding: "4px 8px", color: C.muted, whiteSpace: "nowrap" }}>{e.id}</td>
                  <td style={{ padding: "4px 8px", color: C.cEvent }}>{e.type}</td>
                  <td style={{ padding: "4px 8px" }}>
                    <span style={{ color: outcomeColor, fontWeight: 700 }}>{e.status}</span>
                    {isAnomaly && <span style={{ color: C.amber, marginLeft: 4 }}>⚠</span>}
                  </td>
                  <td style={{ padding: "4px 8px", color: C.muted }}>{fmtT(e.arrivalTime)}</td>
                  <td style={{ padding: "4px 8px", color: e._wait != null && meanWait != null && e._wait > meanWait * 2 ? C.amber : C.text }}>
                    {fmtT(e._wait)}
                  </td>
                  <td style={{ padding: "4px 8px" }}>{fmtT(e._svc)}</td>
                  <td style={{ padding: "4px 8px" }}>{fmtT(e._sojourn)}</td>
                  {attrColumns.map(attrName => (
                    <td key={attrName} style={{ padding: "4px 8px", color: C.muted, fontSize: 10, whiteSpace: "nowrap" }}>
                      {formatAttrValue(e.attrs?.[attrName])}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
