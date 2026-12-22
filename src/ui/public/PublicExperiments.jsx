// ui/public/PublicExperiments.jsx — the fixed experiment menu on a published
// model (ADR-027 Phase 2): Test a range, Which setting matters most, Compare
// scenarios, Two-setting map.
//
// Everything runs in the visitor's browser on the release's locked run
// settings (replications, seed, duration, warmup). No plan/tier budget gates
// an experiment; each one shows its estimated time up front, supports
// cancellation and keeps partial results. Nothing is persisted.
import { useEffect, useMemo, useRef, useState } from "react";
import { runSweep, run2DSweep } from "../../engine/sweep-runner.js";
import {
  MAX_SENSITIVITY_PARAMS, PUBLIC_OUTCOME_METRICS,
  buildRangeCsv, buildSensitivityRows, countSweepPoints, eligibleSensitivityParams,
  experimentBounds, experimentRange, experimentRunCounts, formatExperimentId,
  formatOutcomeDelta, formatOutcomeValue, outcomeLabel, parseExperimentId,
} from "../../engine/published-experiments.js";
import { estimatePublicRun, formatRunEstimate } from "./publicRunEstimate.js";
import { buildScenarioComparison } from "./publicOutcomes.js";
import { Btn } from "../shared/components.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";
import { downloadTextFile } from "../shared/utils.js";
import { alpha, lerpColor } from "../shared/tokens.js";

const SANS = "Inter,'Segoe UI',Arial,sans-serif";

const DEFAULT_KIND_LABELS = {
  range: "Test a range",
  sensitivity: "Which setting matters most",
  scenarios: "Compare scenarios",
  map: "Two-setting map",
};

const inputStyle = C => ({
  background: C.bg, border: `1px solid ${C.border}`, borderRadius: 6, color: C.text,
  fontFamily: SANS, fontSize: 12, padding: "6px 8px",
});

function formatRangeValue(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return Number.isInteger(n) ? n.toLocaleString("en-GB") : String(Number(n.toPrecision(6)));
}

function rangeValuesText(plan) {
  const count = countSweepPoints(plan);
  if (!plan || count <= 0) return "";
  return Array.from({ length: count }, (_, index) =>
    formatRangeValue(Number((plan.min + index * plan.step).toPrecision(9)))
  ).join(", ");
}

function Field({ label, children, C }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 130 }}>
      <span style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>{label}</span>
      {children}
    </label>
  );
}

function MetricSelect({ value, onChange, ariaLabel, C }) {
  return (
    <Field label="Outcome to show" C={C}>
      <select aria-label={ariaLabel} value={value} onChange={event => onChange(event.target.value)} style={inputStyle(C)}>
        {PUBLIC_OUTCOME_METRICS.map(metric => (
          <option key={metric.key} value={metric.key}>{metric.label}</option>
        ))}
      </select>
    </Field>
  );
}

function EstimateLine({ estimate, runs, C }) {
  return (
    <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS, lineHeight: 1.5 }}>
      {runs > 0
        ? <>This experiment: {formatRunEstimate(estimate)}{estimate.long ? " — this may take a while, and you can cancel at any time." : "."}</>
        : "Nothing to run."}
    </div>
  );
}

/** Plain SVG line chart with 95% range bars for a range experiment. */
function RangeChart({ points, metricKey, paramLabel, C }) {
  const data = useMemo(() => points
    .map(point => {
      const stat = point.aggregateStats?.[metricKey];
      const mean = Number(stat?.mean);
      if (!Number.isFinite(mean)) return null;
      const lower = Number.isFinite(Number(stat?.lower)) ? Number(stat.lower) : mean;
      const upper = Number.isFinite(Number(stat?.upper)) ? Number(stat.upper) : mean;
      return { value: Number(point.value), mean, lower, upper };
    })
    .filter(Boolean)
    .sort((a, b) => a.value - b.value), [points, metricKey]);

  if (!data.length) return null;

  const W = 560;
  const H = 220;
  const pad = { left: 54, right: 18, top: 16, bottom: 40 };
  const innerW = W - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;
  let minY = Math.min(...data.map(d => Math.min(d.lower, d.mean)));
  let maxY = Math.max(...data.map(d => Math.max(d.upper, d.mean)));
  if (minY === maxY) { const padY = Math.max(Math.abs(minY) * 0.1, 1); minY -= padY; maxY += padY; }
  const xPos = i => pad.left + (data.length === 1 ? innerW / 2 : (i / (data.length - 1)) * innerW);
  const yPos = value => pad.top + ((maxY - value) / (maxY - minY)) * innerH;
  const linePath = data.map((d, i) => `${i === 0 ? "M" : "L"}${xPos(i).toFixed(1)} ${yPos(d.mean).toFixed(1)}`).join(" ");

  return (
    <div style={{ overflowX: "auto" }}>
      <svg
        role="img"
        aria-label={`Chart of ${outcomeLabel(metricKey)} against ${paramLabel}`}
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", maxWidth: W, height: "auto", display: "block" }}
      >
        <line x1={pad.left} y1={pad.top + innerH} x2={W - pad.right} y2={pad.top + innerH} stroke={C.border} strokeWidth={1} />
        <line x1={pad.left} y1={pad.top} x2={pad.left} y2={pad.top + innerH} stroke={C.border} strokeWidth={1} />
        <text x={pad.left - 8} y={pad.top + 4} fontSize={10} textAnchor="end" fill={C.muted} fontFamily={SANS}>
          {formatOutcomeValue(metricKey, maxY)}
        </text>
        <text x={pad.left - 8} y={pad.top + innerH} fontSize={10} textAnchor="end" fill={C.muted} fontFamily={SANS}>
          {formatOutcomeValue(metricKey, minY)}
        </text>
        {data.map((d, i) => (
          <g key={d.value}>
            {(d.lower !== d.mean || d.upper !== d.mean) && (
              <line x1={xPos(i)} y1={yPos(d.lower)} x2={xPos(i)} y2={yPos(d.upper)} stroke={C.muted} strokeWidth={1.5} />
            )}
            <circle cx={xPos(i)} cy={yPos(d.mean)} r={4} fill={C.accent}>
              <title>{`${paramLabel} = ${d.value}: ${formatOutcomeValue(metricKey, d.mean)} (95% range ${formatOutcomeValue(metricKey, d.lower)} to ${formatOutcomeValue(metricKey, d.upper)})`}</title>
            </circle>
            <text x={xPos(i)} y={H - 16} fontSize={10} textAnchor="middle" fill={C.muted} fontFamily={SANS}>
              {String(d.value)}
            </text>
          </g>
        ))}
        <path d={linePath} fill="none" stroke={C.accent} strokeWidth={2} />
      </svg>
    </div>
  );
}

function RangeResult({ result, C }) {
  const points = [...(result.points || [])].sort((a, b) => a.value - b.value);
  if (!points.length && !result.done) return <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>Waiting for the first value…</div>;
  if (!points.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {result.cancelled && (
        <div role="note" style={{ fontSize: 11, color: C.amber, fontFamily: SANS }}>Cancelled — showing the values that finished.</div>
      )}
      <RangeChart points={points} metricKey={result.metric} paramLabel={result.label} C={C} />
      <div style={{ overflowX: "auto" }}>
        <table aria-label="Range experiment results" style={{ borderCollapse: "collapse", width: "100%", fontSize: 12, fontFamily: SANS }}>
          <thead>
            <tr style={{ color: C.muted, textAlign: "left" }}>
              <th style={{ padding: "4px 6px" }}>{result.label}</th>
              <th style={{ padding: "4px 6px" }}>{outcomeLabel(result.metric)}</th>
              <th style={{ padding: "4px 6px" }}>95% range</th>
            </tr>
          </thead>
          <tbody>
            {points.map(point => {
              const stat = point.aggregateStats?.[result.metric];
              const mean = Number(stat?.mean);
              const halfWidth = Number(stat?.halfWidth);
              return (
                <tr key={point.value} style={{ borderTop: `1px solid ${C.border}` }}>
                  <td style={{ padding: "5px 6px", color: C.text }}>{String(point.value)}</td>
                  <td style={{ padding: "5px 6px", color: C.text, fontWeight: 600 }}>
                    {Number.isFinite(mean) ? formatOutcomeValue(result.metric, mean) : "—"}
                  </td>
                  <td style={{ padding: "5px 6px", color: C.muted }}>
                    {Number.isFinite(halfWidth) ? `± ${formatOutcomeValue(result.metric, halfWidth)}` : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div>
        <Btn small variant="ghost" onClick={() => downloadTextFile(
          buildRangeCsv(points, result.label, result.metric),
          "range-results.csv",
          "text/csv"
        )}>
          Download CSV
        </Btn>
      </div>
    </div>
  );
}

function SensitivityResult({ result, C }) {
  const rows = useMemo(() => buildSensitivityRows(result.paramResults || [], result.metric), [result.paramResults, result.metric]);
  if (!rows.length) {
    return (
      <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>
        {result.done ? "No results to show." : "Waiting for the first setting…"}
      </div>
    );
  }
  const maxRange = Math.max(...rows.map(row => row.absRange), 0) || 1;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {result.cancelled && (
        <div role="note" style={{ fontSize: 11, color: C.amber, fontFamily: SANS }}>Cancelled — showing the settings that finished.</div>
      )}
      <div role="img" aria-label={`Sensitivity chart of ${outcomeLabel(result.metric)} across settings`} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {rows.map(row => {
          const widthPct = Math.max(2, Math.round((Math.max(row.absRange, 0) / maxRange) * 100));
          return (
            <div key={row.key} style={{ display: "grid", gridTemplateColumns: "150px 1fr auto", gap: 8, alignItems: "center" }}>
              <span style={{ fontSize: 12, color: C.text, fontFamily: SANS }}>{row.label}</span>
              <div style={{ background: C.bg, borderRadius: 4, height: 10, overflow: "hidden" }}>
                <div style={{ width: `${widthPct}%`, height: "100%", background: C.accent, borderRadius: 4 }} />
              </div>
              <span style={{ fontSize: 11, color: C.muted, fontFamily: SANS, whiteSpace: "nowrap" }}>
                {row.lowDisplay} → {row.highDisplay}
              </span>
            </div>
          );
        })}
      </div>
      <table aria-label="Sensitivity results" style={{ borderCollapse: "collapse", width: "100%", fontSize: 12, fontFamily: SANS }}>
        <thead>
          <tr style={{ color: C.muted, textAlign: "left" }}>
            <th style={{ padding: "4px 6px" }}>Setting</th>
            <th style={{ padding: "4px 6px" }}>Low value</th>
            <th style={{ padding: "4px 6px" }}>High value</th>
            <th style={{ padding: "4px 6px" }}>Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.key} style={{ borderTop: `1px solid ${C.border}` }}>
              <td style={{ padding: "5px 6px", color: C.text }}>{row.label}</td>
              <td style={{ padding: "5px 6px", color: C.text }}>{`${row.low}: ${row.lowDisplay}`}</td>
              <td style={{ padding: "5px 6px", color: C.text }}>{`${row.high}: ${row.highDisplay}`}</td>
              <td style={{ padding: "5px 6px", color: C.text, fontWeight: 600 }}>{row.deltaDisplay}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
        Each setting is moved from its low to its high value on its own, with the others unchanged.
      </div>
    </div>
  );
}

function MapResult({ result, C }) {
  const [selectedCell, setSelectedCell] = useState(null);
  const { points, labelA, labelB, metric } = result;
  const stats = useMemo(() => {
    const valuesA = [...new Set(points.map(point => point.valueA))].sort((a, b) => a - b);
    const valuesB = [...new Set(points.map(point => point.valueB))].sort((a, b) => a - b);
    const byKey = new Map();
    let min = Infinity;
    let max = -Infinity;
    for (const point of points) {
      const stat = point.aggregateStats?.[metric];
      const mean = Number(stat?.mean);
      byKey.set(`${point.valueA}|${point.valueB}`, { point, stat, mean });
      if (Number.isFinite(mean)) { min = Math.min(min, mean); max = Math.max(max, mean); }
    }
    return { valuesA, valuesB, byKey, min, max };
  }, [points, metric]);

  if (!points.length) {
    return (
      <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>
        {result.done ? "No results to show." : "Waiting for the first value…"}
      </div>
    );
  }

  const { valuesA, valuesB, byKey, min, max } = stats;
  const range = max - min;
  const colorFor = mean => {
    if (!Number.isFinite(mean) || range <= 0) return C.accent;
    const t = (mean - min) / range;
    return t < 0.5 ? lerpColor(C.green, C.amber, t * 2) : lerpColor(C.amber, C.red, (t - 0.5) * 2);
  };
  const selected = selectedCell ? byKey.get(selectedCell) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {result.cancelled && (
        <div role="note" style={{ fontSize: 11, color: C.amber, fontFamily: SANS }}>Cancelled — showing the values that finished.</div>
      )}
      <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
        {outcomeLabel(metric)} across {labelA} (rows) and {labelB} (columns). Click a cell for its numbers.
      </div>
      <div style={{ overflowX: "auto" }}>
        <table aria-label="Two-setting map" style={{ borderCollapse: "separate", borderSpacing: 4, fontSize: 11, fontFamily: SANS }}>
          <thead>
            <tr>
              <th style={{ color: C.muted, textAlign: "left", padding: "2px 6px" }}>
                <span>{labelA} \\ {labelB}</span>
              </th>
              {valuesB.map(valueB => (
                <th key={valueB} style={{ color: C.muted, fontWeight: 600, padding: "2px 6px" }}>{String(valueB)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {valuesA.map(valueA => (
              <tr key={valueA}>
                <th scope="row" style={{ color: C.muted, fontWeight: 600, textAlign: "right", padding: "2px 6px" }}>{String(valueA)}</th>
                {valuesB.map(valueB => {
                  const key = `${valueA}|${valueB}`;
                  const cell = byKey.get(key);
                  const mean = cell?.mean;
                  const color = colorFor(mean);
                  const active = selectedCell === key;
                  const text = Number.isFinite(mean) ? formatOutcomeValue(metric, mean) : "…";
                  return (
                    <td key={key} style={{ padding: 0 }}>
                      <button
                        type="button"
                        aria-label={`${labelA} ${valueA}, ${labelB} ${valueB}: ${text}`}
                        aria-pressed={active}
                        onClick={() => setSelectedCell(key)}
                        style={{
                          minWidth: 64, padding: "8px 6px", borderRadius: 6, cursor: "pointer",
                          border: `2px solid ${active ? C.text : color}`, background: alpha(color, 0.28),
                          color: C.text, fontFamily: SANS, fontSize: 12, fontWeight: 600,
                        }}
                      >
                        {text}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {selected && (
        <div role="region" aria-label="Selected cell details" style={{ fontSize: 12, color: C.text, fontFamily: SANS, lineHeight: 1.6 }}>
          {`${labelA} = ${selected.point.valueA}, ${labelB} = ${selected.point.valueB} — ${outcomeLabel(metric)}: `}
          <strong>{Number.isFinite(selected.mean) ? formatOutcomeValue(metric, selected.mean) : "—"}</strong>
          {Number.isFinite(Number(selected.stat?.halfWidth)) ? ` (± ${formatOutcomeValue(metric, Number(selected.stat.halfWidth))})` : ""}
        </div>
      )}
    </div>
  );
}

/**
 * @param {{
 *   model: Record<string, any>,
 *   resolved: any[],
 *   runSettings: { replications: number, seed: number, warmupPeriod: number, maxSimTime: number|null, terminationCondition: any, complexityEstimate: any },
 *   schedulesMap: Record<string, any>,
 *   attempts: any[],
 *   baselineAttempt: any,
 *   activeAttempt: any,
 *   scenarios: Array<{ id: string, name: string, attemptId: string }>,
 *   onSaveScenario?: () => void,
 *   onRenameScenario?: (id: string, name: string) => void,
 *   onRemoveScenario?: (id: string) => void,
 *   onCopyExperimentLink?: (experimentId: string) => void,
 *   initialExperimentId?: string|null,
 *   mainRunning?: boolean,
 *   onBusyChange?: (busy: boolean) => void,
 * }} props
 */
export function PublicExperiments({
  model, resolved, runSettings, schedulesMap,
  attempts, baselineAttempt, activeAttempt,
  scenarios = [], onSaveScenario, onRenameScenario, onRemoveScenario,
  onCopyExperimentLink, initialExperimentId = null,
  publishedExperiments = [], publishedScenarios = [], onApplyPreset,
  mainRunning = false, onBusyChange,
}) {
  const { C } = useTheme();
  const parsedInitial = useMemo(() => parseExperimentId(initialExperimentId), [initialExperimentId]);
  const rangeParams = useMemo(() => resolved.filter(param => experimentRange(param, 5) != null), [resolved]);
  const sensibleParams = useMemo(() => eligibleSensitivityParams(resolved), [resolved]);
  // Author-curated featured experiments (ADR-027 Phase 3). When present they
  // are the menu, in author order; when absent the generic four-kind menu is
  // the fallback for releases published before curation existed.
  const featured = useMemo(
    () => (Array.isArray(publishedExperiments) ? publishedExperiments : []).filter(exp => exp && DEFAULT_KIND_LABELS[exp.kind]),
    [publishedExperiments]
  );
  const hasFeatured = featured.length > 0;

  const hasParam = path => rangeParams.some(param => param.path === path);
  const initialTabKey = useMemo(() => {
    if (!hasFeatured) return parsedInitial?.kind || "range";
    const match = parsedInitial
      ? featured.find(exp =>
          exp.kind === parsedInitial.kind
          && (parsedInitial.kind !== "range" || !parsedInitial.path || exp.path === parsedInitial.path)
          && (parsedInitial.kind !== "map" || (exp.pathA === parsedInitial.pathA && exp.pathB === parsedInitial.pathB)))
      : null;
    return (match || featured[0]).id;
  }, [hasFeatured, featured, parsedInitial]);
  const initialFeatured = hasFeatured ? (featured.find(exp => exp.id === initialTabKey) || featured[0]) : null;
  const initialKind = parsedInitial?.kind || initialFeatured?.kind || "range";
  const initialRangePath = parsedInitial?.kind === "range" && hasParam(parsedInitial.path)
    ? parsedInitial.path
    : (initialFeatured?.kind === "range" && hasParam(initialFeatured.path) ? initialFeatured.path : (rangeParams[0]?.path || ""));
  const initialMapA = parsedInitial?.kind === "map" && hasParam(parsedInitial.pathA)
    ? parsedInitial.pathA
    : (initialFeatured?.kind === "map" && hasParam(initialFeatured.pathA) ? initialFeatured.pathA : (rangeParams[0]?.path || ""));
  const initialMapB = parsedInitial?.kind === "map" && hasParam(parsedInitial.pathB)
    ? parsedInitial.pathB
    : (initialFeatured?.kind === "map" && hasParam(initialFeatured.pathB) ? initialFeatured.pathB
      : (rangeParams.find(param => param.path !== initialMapA)?.path || ""));
  const initialMetric = initialFeatured?.metric || "summary.avgWait";

  const [activeTab, setActiveTab] = useState(initialTabKey);
  const [rangePath, setRangePath] = useState(initialRangePath);
  const [rangePoints, setRangePoints] = useState(5);
  const [rangeMetric, setRangeMetric] = useState(initialMetric);
  const [sensMetric, setSensMetric] = useState(initialMetric);
  const [sensSelected, setSensSelected] = useState(() => new Set(sensibleParams.slice(0, MAX_SENSITIVITY_PARAMS).map(param => param.path)));
  const [mapPathA, setMapPathA] = useState(initialMapA);
  const [mapPathB, setMapPathB] = useState(initialMapB);
  const [mapValuesPerAxis, setMapValuesPerAxis] = useState(3);
  const [mapMetric, setMapMetric] = useState(initialMetric);

  const tabs = useMemo(() => (hasFeatured
    ? featured.map(exp => ({ key: exp.id, label: exp.title || DEFAULT_KIND_LABELS[exp.kind], kind: exp.kind, exp }))
    : Object.entries(DEFAULT_KIND_LABELS).map(([kind, label]) => ({ key: kind, label, kind }))), [hasFeatured, featured]);
  const activeFeatured = hasFeatured ? (featured.find(exp => exp.id === activeTab) || null) : null;
  const kind = activeFeatured ? activeFeatured.kind : activeTab;

  // Switching to an author featured experiment loads its chosen settings.
  useEffect(() => {
    if (!activeFeatured) return;
    const exp = activeFeatured;
    if (exp.metric) {
      setRangeMetric(exp.metric);
      setSensMetric(exp.metric);
      setMapMetric(exp.metric);
    }
    if (exp.kind === "range" && hasParam(exp.path)) setRangePath(exp.path);
    if (exp.kind === "map") {
      if (hasParam(exp.pathA)) setMapPathA(exp.pathA);
      if (hasParam(exp.pathB)) setMapPathB(exp.pathB);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const [runningKind, setRunningKind] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [rangeResult, setRangeResult] = useState(null);
  const [sensitivityResult, setSensitivityResult] = useState(null);
  const [mapResult, setMapResult] = useState(null);
  const cancelRef = useRef(null);

  useEffect(() => {
    onBusyChange?.(runningKind !== null);
  }, [runningKind, onBusyChange]);

  useEffect(() => () => { cancelRef.current?.cancel?.(); }, []);

  const replications = Math.max(1, Number(runSettings?.replications) || 1);
  const baseSeed = runSettings?.seed ?? 0;
  const warmupPeriod = runSettings?.warmupPeriod ?? 0;
  const maxSimTime = runSettings?.maxSimTime ?? null;
  const terminationCondition = runSettings?.terminationCondition ?? null;
  const complexityEstimate = runSettings?.complexityEstimate || {};
  // Public experiments are not gated by the shared Study budget or a tier scan
  // ceiling (ADR-027): the release's locked run count/duration apply, with the
  // estimate-based cycle safety stop passed through by the caller.
  const maxCycles = runSettings?.maxCycles;
  const maxCEventScans = runSettings?.maxCEventScans ?? null;
  const busy = mainRunning || runningKind !== null;

  const rangeParam = rangeParams.find(param => param.path === rangePath) || rangeParams[0] || null;
  const rangePlan = rangeParam ? experimentRange(rangeParam, rangePoints) : null;
  const rangeValues = rangePlan ? rangeValuesText(rangePlan) : "";
  const rangeRunCount = rangePlan
    ? experimentRunCounts({ kind: "range", replications, points: countSweepPoints(rangePlan) })
    : 0;
  const rangeEstimate = estimatePublicRun(complexityEstimate, Math.max(1, rangeRunCount));

  const selectedSensibleParams = sensibleParams.filter(param => sensSelected.has(param.path));
  const sensRunCount = experimentRunCounts({ kind: "sensitivity", replications, paramsCount: selectedSensibleParams.length });
  const sensEstimate = estimatePublicRun(complexityEstimate, Math.max(1, sensRunCount));

  const mapParamA = rangeParams.find(param => param.path === mapPathA) || rangeParams[0] || null;
  const mapParamB = rangeParams.find(param => param.path === mapPathB) || rangeParams.find(param => param.path !== mapParamA?.path) || null;
  const mapPlanA = mapParamA ? experimentRange(mapParamA, mapValuesPerAxis) : null;
  const mapPlanB = mapParamB ? experimentRange(mapParamB, mapValuesPerAxis) : null;
  const mapGridPoints = mapPlanA && mapPlanB ? countSweepPoints(mapPlanA) * countSweepPoints(mapPlanB) : 0;
  const mapRunCount = experimentRunCounts({ kind: "map", replications, gridPoints: mapGridPoints });
  const mapEstimate = estimatePublicRun(complexityEstimate, Math.max(1, mapRunCount));

  const clearCancel = () => { cancelRef.current = null; };

  const cancelExperiment = () => {
    cancelRef.current?.cancel?.();
  };

  const finish = () => {
    setRunningKind(null);
    setProgress(null);
    clearCancel();
  };

  const startRange = () => {
    if (busy || !rangeParam || !rangePlan) return;
    setError(null);
    const meta = { path: rangeParam.path, label: rangeParam.displayLabel || rangeParam.label || rangeParam.path, metric: rangeMetric };
    const totalPoints = countSweepPoints(rangePlan);
    setRunningKind("range");
    setProgress({ done: 0, total: totalPoints });
    setRangeResult({ ...meta, points: [], done: false, cancelled: false });
    try {
      cancelRef.current = runSweep({
        model,
        paramConfig: rangeParam,
        min: rangePlan.min,
        max: rangePlan.max,
        step: rangePlan.step,
        replications,
        baseSeed,
        warmupPeriod,
        maxSimTime,
        terminationCondition,
        maxCycles,
        maxCEventScans,
        enforceStudyBudget: false,
        collectTimeSeries: false,
        schedulesMap,
        onProgress: p => {
          setProgress(current => current && p.pointReplications
            ? { ...current, detail: `${p.pointReplications.completed || 0} of ${p.pointReplications.total || replications} runs for this value` }
            : current);
        },
        onPointComplete: (point, meta) => {
          setRangeResult(prev => {
            if (!prev) return prev;
            const points = [...prev.points.filter(existing => existing.value !== point.value), point].sort((a, b) => a.value - b.value);
            return { ...prev, points };
          });
          setProgress(current => current
            ? { ...current, done: meta?.completedPoints ?? current.done, total: meta?.totalPoints || current.total }
            : current);
        },
        onComplete: results => {
          setRangeResult(prev => prev ? {
            ...prev,
            points: [...results].sort((a, b) => a.value - b.value),
            done: true,
          } : prev);
          finish();
        },
        onCancelled: info => {
          setRangeResult(prev => prev ? {
            ...prev,
            points: [...(info?.results || prev.points)].sort((a, b) => a.value - b.value),
            done: true,
            cancelled: true,
          } : prev);
          finish();
        },
        onError: err => {
          setError(err?.message || "The experiment could not run.");
          setRangeResult(prev => prev ? { ...prev, done: true } : prev);
          finish();
        },
      });
    } catch (err) {
      setError(err?.message || "The experiment could not start.");
      finish();
    }
  };

  const startSensitivity = () => {
    if (busy) return;
    const plans = selectedSensibleParams
      .map(param => ({ param, bounds: experimentBounds(param) }))
      .filter(entry => entry.bounds);
    if (!plans.length) {
      setError("Choose at least one setting to test.");
      return;
    }
    setError(null);
    const metric = sensMetric;
    setRunningKind("sensitivity");
    setProgress({ done: 0, total: plans.length });
    setSensitivityResult({ metric, paramResults: [], done: false, cancelled: false });
    let index = 0;
    const collected = [];
    const holder = { current: null };
    cancelRef.current = { cancel: () => holder.current?.cancel?.() };

    const runNext = () => {
      if (index >= plans.length) {
        setSensitivityResult(prev => prev ? { ...prev, paramResults: [...collected], done: true } : prev);
        finish();
        return;
      }
      const { param, bounds } = plans[index];
      const label = param.displayLabel || param.label || param.path;
      const step = bounds.high - bounds.low;
      holder.current = runSweep({
        model,
        paramConfig: param,
        min: bounds.low,
        max: bounds.high,
        step,
        replications,
        baseSeed,
        warmupPeriod,
        maxSimTime,
        terminationCondition,
        maxCycles,
        maxCEventScans,
        enforceStudyBudget: false,
        collectTimeSeries: false,
        schedulesMap,
        onPointComplete: point => {
          // Show each low/high point as it lands so partial results are visible.
          setSensitivityResult(prev => {
            if (!prev) return prev;
            const existing = prev.paramResults.find(entry => entry.path === param.path) || {};
            const isLow = point.value <= bounds.low + 1e-9;
            const lowPoint = isLow ? point : existing.lowPoint;
            const highPoint = isLow ? existing.highPoint : point;
            const entry = { path: param.path, label, low: bounds.low, high: bounds.high, lowPoint, highPoint };
            return { ...prev, paramResults: [...prev.paramResults.filter(item => item.path !== param.path), entry] };
          });
        },
        onComplete: results => {
          const sorted = [...results].sort((a, b) => a.value - b.value);
          collected.push({
            path: param.path,
            label,
            low: bounds.low,
            high: bounds.high,
            lowPoint: sorted[0],
            highPoint: sorted[sorted.length - 1],
          });
          index += 1;
          setSensitivityResult(prev => prev ? { ...prev, paramResults: [...collected] } : prev);
          setProgress({ done: index, total: plans.length });
          runNext();
        },
        onCancelled: () => {
          setSensitivityResult(prev => prev ? { ...prev, paramResults: [...collected], done: true, cancelled: true } : prev);
          finish();
        },
        onError: err => {
          setError(err?.message || "The experiment could not run.");
          setSensitivityResult(prev => prev ? { ...prev, paramResults: [...collected], done: true } : prev);
          finish();
        },
      });
    };
    runNext();
  };

  const startMap = () => {
    if (busy) return;
    if (!mapParamA || !mapParamB || mapParamA.path === mapParamB.path) {
      setError("Choose two different settings for the map.");
      return;
    }
    if (!mapPlanA || !mapPlanB) {
      setError("These settings can't be mapped.");
      return;
    }
    setError(null);
    const meta = {
      pathA: mapParamA.path, pathB: mapParamB.path,
      labelA: mapParamA.displayLabel || mapParamA.label || mapParamA.path,
      labelB: mapParamB.displayLabel || mapParamB.label || mapParamB.path,
      metric: mapMetric,
    };
    setRunningKind("map");
    setProgress({ done: 0, total: mapGridPoints });
    setMapResult({ ...meta, points: [], done: false, cancelled: false });
    try {
      cancelRef.current = run2DSweep({
        model,
        paramConfigs: [mapParamA, mapParamB],
        ranges: [
          { min: mapPlanA.min, max: mapPlanA.max, step: mapPlanA.step },
          { min: mapPlanB.min, max: mapPlanB.max, step: mapPlanB.step },
        ],
        replications,
        baseSeed,
        warmupPeriod,
        maxSimTime,
        terminationCondition,
        maxCycles,
        maxCEventScans,
        enforceStudyBudget: false,
        collectTimeSeries: false,
        schedulesMap,
        onPointComplete: (point, meta) => {
          setMapResult(prev => {
            if (!prev) return prev;
            const points = [
              ...prev.points.filter(existing => !(existing.valueA === point.valueA && existing.valueB === point.valueB)),
              point,
            ];
            return { ...prev, points };
          });
          setProgress(current => current
            ? { ...current, done: meta?.completedPoints ?? current.done, total: meta?.totalPoints || current.total }
            : current);
        },
        onComplete: results => {
          setMapResult(prev => prev ? { ...prev, points: [...results], done: true } : prev);
          finish();
        },
        onCancelled: info => {
          setMapResult(prev => prev ? { ...prev, points: [...(info?.results || prev.points)], done: true, cancelled: true } : prev);
          finish();
        },
        onError: err => {
          setError(err?.message || "The experiment could not run.");
          setMapResult(prev => prev ? { ...prev, done: true } : prev);
          finish();
        },
      });
    } catch (err) {
      setError(err?.message || "The experiment could not start.");
      finish();
    }
  };

  const panel = { background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 };

  const scenarioEntries = scenarios
    .map(scenario => {
      const attempt = attempts.find(entry => entry.id === scenario.attemptId);
      return attempt ? { ...scenario, batch: attempt.batch, reps: attempt.reps?.length || 1 } : null;
    })
    .filter(Boolean);
  const scenarioRows = baselineAttempt ? buildScenarioComparison(baselineAttempt.batch, scenarioEntries, baselineAttempt.reps?.length || 1) : [];
  const activeAlreadyScenario = activeAttempt && scenarios.some(scenario => scenario.attemptId === activeAttempt.id);

  const copyButton = experimentId => (
    onCopyExperimentLink && experimentId ? (
      <Btn small variant="ghost" onClick={() => onCopyExperimentLink(experimentId)}>
        Copy link to this experiment
      </Btn>
    ) : null
  );

  return (
    <div style={panel}>
      <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: 1.2, fontWeight: 700, marginBottom: 8 }}>
        EXPERIMENTS
      </div>
      <div role="tablist" aria-label="Experiments" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {tabs.map(tab => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            disabled={runningKind !== null}
            onClick={() => { setActiveTab(tab.key); setError(null); }}
            style={{
              background: activeTab === tab.key ? alpha(C.accent, 0.16) : "transparent",
              border: `1px solid ${activeTab === tab.key ? C.accent : C.border}`, borderRadius: 6,
              color: activeTab === tab.key ? C.text : C.muted, fontFamily: SANS, fontSize: 12,
              fontWeight: activeTab === tab.key ? 700 : 500, padding: "5px 9px",
              cursor: runningKind !== null ? "not-allowed" : "pointer", opacity: runningKind !== null && activeTab !== tab.key ? 0.5 : 1,
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {activeFeatured?.guidance && (
        <div role="note" style={{ fontSize: 12, color: C.text, fontFamily: SANS, lineHeight: 1.6, marginBottom: 10 }}>
          What to try first: {activeFeatured.guidance}
        </div>
      )}

      {kind === "range" && (
        <div role="tabpanel" aria-label={DEFAULT_KIND_LABELS.range} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {rangeParams.length === 0 ? (
            <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>This model has no settings with a range to test.</div>
          ) : (
            <>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                <Field label="Setting to vary" C={C}>
                  <select aria-label="Setting to vary" value={rangePath} onChange={event => setRangePath(event.target.value)} style={inputStyle(C)}>
                    {rangeParams.map(param => (
                      <option key={param.path} value={param.path}>{param.displayLabel || param.label || param.path}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Number of values" C={C}>
                  <select aria-label="Number of values" value={rangePoints} onChange={event => setRangePoints(Number(event.target.value))} style={inputStyle(C)}>
                    {[3, 5, 7].map(count => <option key={count} value={count}>{count}</option>)}
                  </select>
                </Field>
                <MetricSelect value={rangeMetric} onChange={setRangeMetric} ariaLabel="Outcome to chart" C={C} />
                <Btn variant="primary" onClick={startRange} disabled={busy || !rangePlan}>Run this experiment</Btn>
                {copyButton(formatExperimentId("range", { path: rangeParam?.path }))}
              </div>
              {rangeValues && (
                <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS, lineHeight: 1.5 }}>
                  Values tested: <strong style={{ color: C.text, fontWeight: 600 }}>{rangeValues}</strong>
                </div>
              )}
              <EstimateLine estimate={rangeEstimate} runs={rangeRunCount} C={C} />
              {rangeResult && <RangeResult result={rangeResult} C={C} />}
            </>
          )}
        </div>
      )}

      {kind === "sensitivity" && (
        <div role="tabpanel" aria-label={DEFAULT_KIND_LABELS.sensitivity} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {sensibleParams.length === 0 ? (
            <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>This model has no settings that can be tested this way.</div>
          ) : (
            <>
              <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
                Choose up to {MAX_SENSITIVITY_PARAMS} settings to move from a low to a high value, one at a time.
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                {sensibleParams.map(param => {
                  const checked = sensSelected.has(param.path);
                  const limitReached = !checked && sensSelected.size >= MAX_SENSITIVITY_PARAMS;
                  const label = param.displayLabel || param.label || param.path;
                  return (
                    <label key={param.path} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.text, fontFamily: SANS }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={limitReached || runningKind !== null}
                        onChange={event => {
                          setSensSelected(prev => {
                            const next = new Set(prev);
                            if (event.target.checked) next.add(param.path); else next.delete(param.path);
                            return next;
                          });
                        }}
                      />
                      {label}
                    </label>
                  );
                })}
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                <MetricSelect value={sensMetric} onChange={setSensMetric} ariaLabel="Outcome to compare" C={C} />
                <Btn variant="primary" onClick={startSensitivity} disabled={busy || selectedSensibleParams.length === 0}>Run this experiment</Btn>
                {copyButton(formatExperimentId("sensitivity"))}
              </div>
              <EstimateLine estimate={sensEstimate} runs={sensRunCount} C={C} />
              {sensitivityResult && <SensitivityResult result={sensitivityResult} C={C} />}
            </>
          )}
        </div>
      )}

      {kind === "scenarios" && (
        <div role="tabpanel" aria-label={DEFAULT_KIND_LABELS.scenarios} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {publishedScenarios.length > 0 && (
            <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>Suggested scenarios from the author</div>
              {publishedScenarios.map(preset => (
                <div key={preset.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12, color: C.text, fontFamily: SANS, fontWeight: 600 }}>{preset.name}</span>
                  <span style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
                    {Object.entries(preset.values || {}).map(([path, value]) => {
                      const param = resolved.find(entry => entry.path === path);
                      return `${param?.displayLabel || param?.label || path} = ${value}`;
                    }).join(", ")}
                  </span>
                  {onApplyPreset && (
                    <Btn small variant="ghost" onClick={() => onApplyPreset(preset.values || {})}>
                      Use these settings
                    </Btn>
                  )}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {activeAttempt && !activeAttempt.recorded && !activeAlreadyScenario && onSaveScenario && (
              <Btn small variant="ghost" onClick={onSaveScenario}>Save this attempt as a scenario</Btn>
            )}
            {copyButton(formatExperimentId("scenarios"))}
          </div>
          {scenarios.length === 0 ? (
            <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS, lineHeight: 1.6 }}>
              Run the model with different settings, then save each attempt as a scenario to compare them here side by side.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {scenarios.map(scenario => (
                <div key={scenario.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input
                    aria-label={`Name for ${scenario.name}`}
                    value={scenario.name}
                    onChange={event => onRenameScenario?.(scenario.id, event.target.value)}
                    style={{ ...inputStyle(C), minWidth: 180 }}
                  />
                  <Btn small variant="ghost" onClick={() => onRemoveScenario?.(scenario.id)}>Remove</Btn>
                </div>
              ))}
            </div>
          )}
          {baselineAttempt && scenarioEntries.length > 0 && (
            <div style={{ overflowX: "auto" }}>
              <table aria-label="Scenario comparison" style={{ borderCollapse: "collapse", width: "100%", fontSize: 12, fontFamily: SANS }}>
                <thead>
                  <tr style={{ color: C.muted, textAlign: "left" }}>
                    <th style={{ padding: "4px 6px" }}>Outcome</th>
                    <th style={{ padding: "4px 6px" }}>Baseline</th>
                    {scenarioEntries.map(entry => (
                      <th key={entry.id} style={{ padding: "4px 6px" }}>{entry.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {scenarioRows.map(row => (
                    <tr key={row.key} style={{ borderTop: `1px solid ${C.border}` }}>
                      <td style={{ padding: "5px 6px", color: C.text }}>{row.label}</td>
                      <td style={{ padding: "5px 6px", color: C.text }}>{row.baselineText}</td>
                      {row.columns.map((column, index) => (
                        <td key={scenarioEntries[index]?.id || index} style={{ padding: "5px 6px", color: C.text }}>
                          {column.valueText}
                          <span style={{ color: C.muted, marginLeft: 6, fontSize: 11 }}>({column.deltaText})</span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {kind === "map" && (
        <div role="tabpanel" aria-label={DEFAULT_KIND_LABELS.map} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {rangeParams.length < 2 ? (
            <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>At least two settings with a range are needed for a map.</div>
          ) : (
            <>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                <Field label="Rows (first setting)" C={C}>
                  <select aria-label="First setting" value={mapPathA} onChange={event => setMapPathA(event.target.value)} style={inputStyle(C)}>
                    {rangeParams.map(param => (
                      <option key={param.path} value={param.path}>{param.displayLabel || param.label || param.path}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Columns (second setting)" C={C}>
                  <select aria-label="Second setting" value={mapPathB} onChange={event => setMapPathB(event.target.value)} style={inputStyle(C)}>
                    {rangeParams.map(param => (
                      <option key={param.path} value={param.path}>{param.displayLabel || param.label || param.path}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Values per setting" C={C}>
                  <select aria-label="Values per setting" value={mapValuesPerAxis} onChange={event => setMapValuesPerAxis(Number(event.target.value))} style={inputStyle(C)}>
                    {[3, 4, 5].map(count => <option key={count} value={count}>{count}</option>)}
                  </select>
                </Field>
                <MetricSelect value={mapMetric} onChange={setMapMetric} ariaLabel="Outcome to show" C={C} />
                <Btn variant="primary" onClick={startMap} disabled={busy || !mapPlanA || !mapPlanB || mapParamA?.path === mapParamB?.path}>Run this experiment</Btn>
                {copyButton(formatExperimentId("map", { pathA: mapParamA?.path, pathB: mapParamB?.path }))}
              </div>
              <EstimateLine estimate={mapEstimate} runs={mapRunCount} C={C} />
              {mapResult && <MapResult result={mapResult} C={C} />}
            </>
          )}
        </div>
      )}

      {error && (
        <div role="alert" style={{ fontSize: 12, color: C.red, fontFamily: SANS, marginTop: 8 }}>{error}</div>
      )}

      {runningKind !== null && progress && (
        <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div aria-label="Experiment progress" style={{ flex: "1 1 160px", height: 6, background: C.bg, borderRadius: 3, overflow: "hidden" }}>
            <div style={{
              height: "100%",
              width: `${Math.round((Math.min(progress.done || 0, progress.total || 1) / Math.max(1, progress.total || 1)) * 100)}%`,
              background: C.accent, transition: "width 200ms ease",
            }} />
          </div>
          <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
            Finished {progress.done || 0} of {progress.total || 0}
            {progress.detail ? ` · ${progress.detail}` : ""}
          </div>
          <Btn small variant="ghost" onClick={cancelExperiment}>Cancel experiment</Btn>
        </div>
      )}
    </div>
  );
}
