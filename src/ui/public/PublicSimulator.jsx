// ui/public/PublicSimulator.jsx — the public model's Explore surface (ADR-027).
//
// The model JSON is the payload, and the engine is client-side, so the
// visitor's machine does the work: there is no server-side run, no per-viewer
// cost, and no way for a visitor's parameter changes to touch the owner's
// model (ADR-022). Visitor runs are never persisted — nothing here calls a
// database write of any kind.
//
// This is NOT a read-only copy of the app. It shows the model (as a live,
// inspectable map), the settings the owner chose to expose, the author's
// baseline or the first run of the visit, outcome-first results, and kept run
// attempts that can be compared and shared as a settings-only link.
//
// The named schedules (ADR-016) matter here more than anywhere else in the
// product: a B-event's `scheduleRef` points at a row in `model_schedules`, and
// the engine resolves that reference through a schedules map. If the map is
// missing, the engine pushes the event to t=1e9 and the published model
// silently runs with NO scheduled arrivals. So the map is built from the
// payload's own schedule snapshot, using the same rule the app uses for a
// model it owns (the default schedule if there is one, otherwise all of
// them).
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { buildPublishedSchedulesMap } from "../../db/published.js";
import { resolveExposedParams, clampExposedValue } from "../../engine/exposed-params.js";
import { applySweepValues } from "../../engine/sweep-params.js";
import { runReplications } from "../../engine/replication-runner.js";
import { summarizeReplicationResults } from "../../engine/statistics.js";
import { estimateMaxCycles } from "../../engine/complexity-estimator.js";
import { checkPublicRun } from "../../engine/published-run-check.js";
import { buildGoalGapsFromResults } from "../../llm/prompts.js";
import {
  CI_METRICS, TIME_SERIES_GRID_POINTS, buildGoalOutcomes, buildRunModelSnapshot,
  makeBatchResult, makeBatchRuntimeMetrics, makeTimeSeriesAccumulator,
} from "../execute/executeHelpers.js";
import { ResultsWorkspace } from "../results/ResultsWorkspace.jsx";
import { Btn } from "../shared/components.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";
import { downloadTextFile } from "../shared/utils.js";
import { BUILD_FINGERPRINT, encodeResultLink, isLinkBuildMismatch, resolveSharedValues } from "./resultLinks.js";
import { estimatePublicRun, formatRunBasis, formatRunEstimate } from "./publicRunEstimate.js";
import { buildComparisonRows, buildGoalChips, buildHeadlineCards, orderHeadlineCards } from "./publicOutcomes.js";
import { PublicDiagram } from "./PublicDiagram.jsx";
import { PublicElementInspector } from "./PublicElementInspector.jsx";
import { ProvenanceBadge, provenanceForParam } from "./PublicModelBrief.jsx";
import { buildBackableUnits } from "../../engine/backing-links.js";
import { PublicExperiments } from "./PublicExperiments.jsx";

const PublicLiveRun = lazy(() => import("./PublicLiveRun.jsx").then(m => ({ default: m.PublicLiveRun })));

const SANS = "Inter,'Segoe UI',Arial,sans-serif";

function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  return new Promise((resolve, reject) => {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      resolve();
    } catch (err) {
      reject(err);
    }
  });
}

function changedSettingSummary(resolvedParams, valuesMap) {
  const changed = resolvedParams
    .map(param => {
      const raw = valuesMap[param.path];
      const value = raw === undefined || raw === "" ? param.currentValue : Number(raw);
      return { param, raw, value };
    })
    .filter(({ param, value }) => Number.isFinite(value) && value !== param.currentValue);
  if (!changed.length) return "";
  const parts = changed.slice(0, 2).map(({ param, value }) => `${param.displayLabel || param.label || param.path} = ${value}`);
  if (changed.length > 2) parts.push(`+${changed.length - 2} more`);
  return parts.join(", ");
}

/**
 * @param {{
 *   payload: Record<string, any>,
 *   onClose?: () => void,
 *   sharedLink?: { values?: Record<string, number>, experimentId?: string|null, fingerprint?: string|null }|null,
 * }} props
 */
export function PublicSimulator({ payload, onClose, sharedLink = null }) {
  const { C, FONT } = useTheme();

  // The published payload's model, with the owner's exposed-parameter paths
  // folded in so the same resolution the Business view uses applies.
  const model = useMemo(() => ({
    ...(payload?.model || {}),
    exposedParams: payload?.exposed_params || [],
  }), [payload]);

  // The schedules map. Built the same way the app builds it for a model it
  // owns — see the note at the top of this file.
  const schedulesMap = useMemo(
    () => buildPublishedSchedulesMap(payload?.schedules),
    [payload]
  );

  const { resolved } = useMemo(() => resolveExposedParams(model), [model]);

  // Published registers (ADR-027 follow-up): provenance badges beside the
  // exposed settings and in the element inspector. Null when the owner did
  // not publish any records, in which case no badges are shown.
  const registers = useMemo(() => {
    const reg = payload?.registers;
    if (!reg || (!reg.evidence?.length && !reg.assumptions?.length && !reg.backingLinks?.length)) return null;
    return reg;
  }, [payload]);
  const backingUnits = useMemo(
    () => (registers ? buildBackableUnits(model, { schedules: payload?.schedules || [] }) : []),
    [registers, model, payload]
  );

  // Shared settings from a result link: values keyed by parameter path,
  // reconciled against this release's exposed settings (clamped; unknown
  // paths dropped and reported). Opening a link never auto-runs.
  const shared = useMemo(
    () => (sharedLink ? resolveSharedValues(resolved, sharedLink.values || {}) : null),
    [sharedLink, resolved]
  );
  const [values, setValues] = useState(() => (shared ? { ...shared.values } : {}));
  const buildMismatch = sharedLink ? isLinkBuildMismatch(sharedLink.fingerprint) : false;

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [runError, setRunError] = useState(null);
  const [attempts, setAttempts] = useState(() => {
    // Phase 3 bakes an author baseline into the release payload. When it is
    // present, it is the baseline shown before any visitor action.
    const baked = payload?.baseline_result;
    if (baked && baked.summary) {
      const config = baked._experiment_config || {};
      const detail = Number.isFinite(Number(config.replications)) && config.replications > 0
        ? ` (seed ${config.seed ?? 0}, ${config.replications} run${Number(config.replications) === 1 ? "" : "s"})`
        : "";
      return [{
        id: "published-baseline",
        kind: "baseline",
        recorded: true,
        label: `Baseline — recorded at publish${detail}`,
        values: {},
        batch: baked,
        reps: [],
        model,
      }];
    }
    return [];
  });
  const [activeAttemptId, setActiveAttemptId] = useState(() => (payload?.baseline_result?.summary ? "published-baseline" : null));
  const [comparing, setComparing] = useState(false);
  const [experimentRunning, setExperimentRunning] = useState(false);
  const [scenarios, setScenarios] = useState([]);
  const [watching, setWatching] = useState(false);
  const [selectedNode, setSelectedNode] = useState(null);
  const [copied, setCopied] = useState(false);
  const [reporting, setReporting] = useState(false);
  const cancelRef = useRef(null);
  const runIdRef = useRef(0);
  const attemptIdRef = useRef(0);
  const scenarioCounterRef = useRef(0);

  const attemptsRef = useRef(attempts);
  attemptsRef.current = attempts;

  useEffect(() => () => {
    runIdRef.current += 1;
    cancelRef.current?.cancel?.();
  }, []);

  const patched = useMemo(() => {
    const deltas = resolved.map(param => ({
      paramConfig: param,
      value: clampExposedValue(param, values[param.path] === undefined || values[param.path] === ""
        ? param.currentValue : Number(values[param.path])),
    })).filter(delta => Number.isFinite(delta.value) && delta.value !== delta.paramConfig.currentValue);
    return deltas.length ? applySweepValues(model, deltas) : model;
  }, [model, resolved, values]);

  const { settings, complexityEstimate, admission } = useMemo(
    () => checkPublicRun(patched, schedulesMap),
    [patched, schedulesMap]
  );
  const {
    warmupPeriod, maxSimTime, terminationCondition, terminationMode, seed,
    replications: desiredReplications,
  } = settings;

  const blocked = admission.hardErrors.length > 0;

  // A model whose timetable is missing from the payload would run with no
  // scheduled arrivals. Say so rather than quietly showing a visitor fewer
  // arrivals than the owner intended.
  const schedulesMissing = (model.bEvents || []).some(event => (event.schedules || []).some(
    schedule => schedule.scheduleRef && !schedulesMap[schedule.scheduleRef] && !schedulesMap[`${schedule.scheduleRef}:${event.id}`]
  ));

  // ADR-027: public runs are not gated by plan/tier budgets — time is the only
  // cost. Show the estimate up front instead of a block.
  const timeEstimate = useMemo(
    () => estimatePublicRun(complexityEstimate, desiredReplications),
    [complexityEstimate, desiredReplications]
  );

  const activeAttempt = attempts.find(attempt => attempt.id === activeAttemptId) || attempts[attempts.length - 1] || null;
  const baselineAttempt = attempts[0] || null;
  const canCompare = Boolean(activeAttempt && baselineAttempt && activeAttempt.id !== baselineAttempt.id);
  const activeBatch = activeAttempt?.batch || null;
  const activeReplications = activeAttempt
    ? (activeAttempt.reps?.length || Number(activeBatch?.summary?.numReplications) || 1)
    : 1;

  const handleRun = () => {
    if (running || experimentRunning || blocked || schedulesMissing) return;
    setRunError(null);
    setProgress(null);
    setRunning(true);
    setCopied(false);

    const runId = ++runIdRef.current;
    // The charts in the results need the time series, dropped only if the
    // run looks too large to chart cheaply (a safety/memory gate, not a limit).
    const collectTimeSeries = admission.effectiveSettings?.collectTimeSeries !== false;
    const tsAccumulator = collectTimeSeries ? makeTimeSeriesAccumulator(TIME_SERIES_GRID_POINTS, maxSimTime) : null;
    const startedAt = Date.now();
    const modelForRun = patched;
    const valuesForRun = { ...values };
    const resolvedForRun = resolved;
    try {
      const handle = runReplications({
        model: modelForRun,
        replications: desiredReplications,
        baseSeed: seed,
        warmupPeriod,
        maxSimTime,
        terminationCondition,
        maxCycles: estimateMaxCycles(complexityEstimate),
        maxCEventScans: admission.effectiveSettings?.maxCEventScans,
        collectTimeSeries,
        schedulesMap,
        onTimeSeriesSample: tsAccumulator ? ts => tsAccumulator.addSeries(ts) : undefined,
        timeSeriesGridPoints: tsAccumulator && Number.isFinite(maxSimTime) && maxSimTime > 0 ? TIME_SERIES_GRID_POINTS : null,
        onProgress: p => { if (runId === runIdRef.current) setProgress(p); },
        onComplete: reps => {
          if (runId !== runIdRef.current) return;
          const stats = summarizeReplicationResults(reps, CI_METRICS);
          const batch = {
            ...makeBatchResult(reps, stats, maxSimTime, warmupPeriod, tsAccumulator?.getResult()),
            runtimeMetrics: makeBatchRuntimeMetrics(reps, reps.length, Date.now() - startedAt),
            aggregateStats: stats,
          };
          // Same extras the Run page stores, so the results view reads them the same way.
          batch._experiment_config = {
            maxSimTime, warmupPeriod, replications: reps.length, terminationMode, terminationCondition, seed,
          };
          batch._model_snapshot = buildRunModelSnapshot(modelForRun, batch._experiment_config);
          batch.goalOutcomes = buildGoalOutcomes(buildGoalGapsFromResults(modelForRun, batch));

          const id = `attempt-${++attemptIdRef.current}`;
          const previous = attemptsRef.current;
          const changed = changedSettingSummary(resolvedForRun, valuesForRun);
          let label;
          if (previous.length === 0) {
            label = changed
              ? `Baseline — your first run (${changed})`
              : "Baseline — standard settings";
          } else {
            const ownRunsBefore = previous.filter(attempt => !attempt.recorded).length;
            const ownRunLabel = ownRunsBefore === 0 ? "Your run" : `Your run ${ownRunsBefore + 1}`;
            label = `${ownRunLabel}${changed ? ` · ${changed}` : ""}`;
          }
          const attempt = {
            id,
            kind: previous.length === 0 ? "baseline" : "run",
            label,
            values: valuesForRun,
            batch,
            reps,
            model: modelForRun,
          };
          setAttempts(prev => [...prev, attempt]);
          setActiveAttemptId(id);
          setComparing(false);
          setRunning(false);
          cancelRef.current = null;
        },
        onError: () => {
          if (runId !== runIdRef.current) return;
          setRunError("Something went wrong while running the model.");
          setRunning(false);
          cancelRef.current = null;
        },
        onCancelled: () => {
          if (runId !== runIdRef.current) return;
          setRunning(false);
          cancelRef.current = null;
        },
      });
      cancelRef.current = handle;
    } catch {
      setRunError("Something went wrong while starting the model.");
      setRunning(false);
    }
  };

  const copyLink = async (experimentId = null) => {
    try {
      const link = encodeResultLink({
        modelId: payload?.model_id || "",
        values,
        experimentId,
        fingerprint: BUILD_FINGERPRINT,
      });
      const url = `${window.location.origin}${window.location.pathname}${link}`;
      await copyText(url);
      setCopied(true);
    } catch {
      setRunError("Could not copy a link to these settings.");
    }
  };
  const copyShareLink = () => copyLink(null);

  const saveScenario = () => {
    if (!activeAttempt || activeAttempt.recorded) return;
    if (scenarios.some(scenario => scenario.attemptId === activeAttempt.id)) return;
    const n = scenarioCounterRef.current + 1;
    scenarioCounterRef.current = n;
    setScenarios(prev => [...prev, { id: `scenario-${n}`, name: `Scenario ${n}`, attemptId: activeAttempt.id }]);
  };

  const downloadReport = async () => {
    if (!activeAttempt) return;
    setReporting(true);
    try {
      const { generateReport } = await import("../../reports/index.js");
      const reportReplications = activeAttempt.reps?.length || activeReplications;
      const report = await generateReport(
        { ...activeAttempt.model, name: payload.title, description: payload.description },
        activeAttempt.batch,
        { maxSimTime, warmupPeriod, replications: reportReplications, seed },
        { modelDescriptionText: payload.description || payload.summary || "", version: payload.released_version },
        { format: "html", includeAi: false, showConfidenceIntervals: false, aggregateStats: activeAttempt.batch.aggregateStats }
      );
      downloadTextFile(report, "simulation-report.html", "text/html");
    } catch {
      setRunError("Could not create the report. Please try again.");
    } finally {
      setReporting(false);
    }
  };

  const panel = { background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12 };
  const headlineCards = activeBatch
    ? orderHeadlineCards(
        buildHeadlineCards(activeBatch, activeReplications),
        Array.isArray(payload?.headline_metrics) ? payload.headline_metrics : []
      )
    : [];
  const goalChips = activeBatch && payload?.show_goals !== false ? buildGoalChips(activeBatch) : [];
  const baselineBuildMismatch = Boolean(payload?.engine_version) && payload.engine_version !== BUILD_FINGERPRINT;

  const applyAuthorPreset = presetValues => {
    setValues(prev => {
      const next = { ...prev };
      for (const param of resolved) {
        if (!presetValues || !Object.prototype.hasOwnProperty.call(presetValues, param.path)) continue;
        const clamped = clampExposedValue(param, Number(presetValues[param.path]));
        if (Number.isFinite(clamped)) next[param.path] = String(clamped);
      }
      return next;
    });
    setCopied(false);
  };
  const comparisonRows = comparing && canCompare
    ? buildComparisonRows(
        baselineAttempt.batch,
        activeAttempt.batch,
        baselineAttempt.reps?.length || 1,
        activeAttempt.reps?.length || 1
      )
    : [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {sharedLink && (
        <div style={panel} role="region" aria-label="Shared settings">
          <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: 1.2, fontWeight: 700, marginBottom: 8 }}>
            SHARED SETTINGS
          </div>
          {shared?.applied?.length > 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 8 }}>
              {shared.applied.map(entry => (
                <div key={entry.path} style={{ fontSize: 12, color: C.text, fontFamily: SANS, lineHeight: 1.6 }}>
                  {entry.label}: <strong>{entry.value}</strong>
                  <span style={{ color: C.muted }}> (standard {entry.base === Infinity ? "unlimited" : entry.base})</span>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS, lineHeight: 1.6, marginBottom: 8 }}>
              This link changes no settings — it re-runs the author&apos;s standard settings.
            </div>
          )}
          {shared?.unknown?.length > 0 && (
            <div role="note" style={{ fontSize: 11, color: C.amber, fontFamily: SANS, lineHeight: 1.6, marginBottom: 6 }}>
              Some settings in this link no longer exist and were ignored.
            </div>
          )}
          {buildMismatch && (
            <div role="note" style={{ fontSize: 11, color: C.amber, fontFamily: SANS, lineHeight: 1.6, marginBottom: 6 }}>
              These settings were shared from a different version of Flow, so your results may differ slightly.
            </div>
          )}
          <Btn
            variant="primary"
            onClick={handleRun}
            disabled={running || blocked || schedulesMissing}
          >
            {running ? "Running…" : "Re-run this result"}
          </Btn>
        </div>
      )}

      {/* The model at a glance, alive and inspectable */}
      <div style={panel}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
          <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: 1.2, fontWeight: 700 }}>
            THE MODEL
          </div>
          {!watching && (
            <span style={{ marginLeft: "auto" }}>
              <Btn small variant="ghost" onClick={() => setWatching(true)} disabled={blocked || schedulesMissing}>
                ▶ Watch it run
              </Btn>
            </span>
          )}
        </div>
        {watching ? (
          <Suspense fallback={<div style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>Preparing the run…</div>}>
            <PublicLiveRun
              model={patched}
              schedulesMap={schedulesMap}
              settings={{ seed, warmupPeriod, maxSimTime, terminationMode, terminationCondition }}
              complexityEstimate={complexityEstimate}
              maxCEventScans={admission.effectiveSettings?.maxCEventScans}
              onExit={() => setWatching(false)}
            />
          </Suspense>
        ) : (
          <>
            <PublicDiagram
              model={patched}
              onSelectNode={setSelectedNode}
              selectedNodeId={selectedNode?.id || null}
            />
            {selectedNode && (
              <div style={{ marginTop: 8 }}>
                <PublicElementInspector
                  model={patched}
                  node={selectedNode}
                  results={activeBatch}
                  replications={activeReplications}
                  registers={registers}
                  onClose={() => setSelectedNode(null)}
                />
              </div>
            )}
          </>
        )}
      </div>

      {resolved.length > 0 && (
        <div style={panel}>
          <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: 1.2, fontWeight: 700, marginBottom: 10 }}>
            SETTINGS YOU CAN CHANGE
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {resolved.map(param => {
              const changed = values[param.path] !== undefined && values[param.path] !== "" && Number(values[param.path]) !== param.currentValue;
              const raw = values[param.path];
              const currentNumber = raw === undefined || raw === "" ? param.currentValue : Number(raw);
              const hasSlider = param.min != null && param.max != null && Number(param.max) > Number(param.min);
              const sliderValue = Number.isFinite(Number(currentNumber))
                ? Number(currentNumber)
                : Number(param.min);
              const sliderStep = Number.isInteger(param.min) && Number.isInteger(param.max) ? 1 : "any";
              return (
                <div key={param.path} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    <div style={{ flex: 1, minWidth: 200 }}>
                      <div style={{ fontSize: 13, color: C.text, fontFamily: SANS, fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span>{param.displayLabel}</span>
                        <ProvenanceBadge provenance={provenanceForParam(param, registers, model, backingUnits)} C={C} />
                      </div>
                      <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
                        Standard: {param.currentValue === Infinity ? "unlimited" : param.currentValue}
                        {hasSlider ? ` · between ${param.min} and ${param.max}` : ""}
                      </div>
                    </div>
                    <input
                      type="number"
                      disabled={running}
                      aria-label={param.displayLabel}
                      value={values[param.path] ?? (param.currentValue === Infinity ? "" : param.currentValue)}
                      min={param.min}
                      max={param.max}
                      onChange={e => { setValues(v => ({ ...v, [param.path]: e.target.value })); setCopied(false); }}
                      onBlur={e => {
                        if (e.target.value === "") return;
                        const clamped = clampExposedValue(param, Number(e.target.value));
                        if (Number.isFinite(clamped) && clamped !== Number(e.target.value)) {
                          setValues(v => ({ ...v, [param.path]: String(clamped) }));
                        }
                      }}
                      style={{
                        width: 110, background: C.bg, border: `1px solid ${changed ? C.accent : C.border}`,
                        borderRadius: 6, color: C.text, fontFamily: FONT, fontSize: 13, padding: "8px 10px",
                      }}
                    />
                    {changed && (
                      <Btn small variant="ghost" onClick={() => { setValues(v => { const n = { ...v }; delete n[param.path]; return n; }); setCopied(false); }}>
                        Reset
                      </Btn>
                    )}
                  </div>
                  {hasSlider && (
                    <input
                      type="range"
                      disabled={running}
                      aria-label={`${param.displayLabel} slider`}
                      min={param.min}
                      max={param.max}
                      step={sliderStep}
                      value={sliderValue}
                      onChange={e => { setValues(v => ({ ...v, [param.path]: e.target.value })); setCopied(false); }}
                      style={{ width: "100%", accentColor: C.accent }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {schedulesMissing && (
        <div style={{ ...panel, borderColor: `${C.amber}55`, fontSize: 12, color: C.amber, fontFamily: SANS, lineHeight: 1.6 }}>
          This published copy is missing a timetable. Its author needs to publish it again before it can run.
        </div>
      )}

      {blocked && (
        <div style={{ ...panel, borderColor: `${C.amber}55`, fontSize: 13, color: C.amber, fontFamily: SANS, lineHeight: 1.6 }}>
          This model can&apos;t be run with these settings{admission.hardErrors[0] ? `: ${admission.hardErrors[0].message}` : "."} Reset your changes or ask the author to review the published model.
        </div>
      )}

      <div style={panel}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <Btn variant="primary" onClick={handleRun} disabled={running || experimentRunning || blocked || schedulesMissing}>
            {running
              ? "Running…"
              : activeAttempt?.recorded
                ? "Re-run baseline"
                : activeAttempt
                  ? "Run again"
                  : "Run the simulation"}
          </Btn>
          {running && <Btn small variant="ghost" onClick={() => cancelRef.current?.cancel?.()}>Cancel</Btn>}
          {onClose && <Btn small variant="ghost" onClick={onClose}>Close</Btn>}
          <Btn small variant="ghost" onClick={copyShareLink} disabled={blocked || schedulesMissing}>
            {copied ? "Link copied" : "Copy link to these settings"}
          </Btn>
          <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS, lineHeight: 1.5 }}>
            Runs in your browser: {desiredReplications} run{desiredReplications === 1 ? "" : "s"} with different random
            variations, averaged ({formatRunBasis(settings, model.timeUnit)}). Nothing is saved and there is no plan
            limit on runs or run length. {formatRunEstimate(timeEstimate)}.
            {timeEstimate.long ? " This may take a while — you can cancel at any time." : ""}
          </div>
        </div>
        {running && progress && (
          <div style={{ marginTop: 10 }}>
            <div aria-label="Run progress" style={{ height: 6, background: C.bg, borderRadius: 3, overflow: "hidden" }}>
              <div style={{
                height: "100%",
                width: `${Math.round(((progress.completed || 0) / Math.max(1, progress.total || desiredReplications)) * 100)}%`,
                background: C.accent, transition: "width 200ms ease",
              }} />
            </div>
            <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS, marginTop: 4 }}>
              Finished {progress.completed || 0} of {progress.total || desiredReplications} runs
            </div>
          </div>
        )}
        {runError && (
          <div role="alert" style={{ fontSize: 12, color: C.red, fontFamily: SANS, marginTop: 8 }}>{runError}</div>
        )}
        {copied && (
          <div role="status" style={{ fontSize: 11, color: C.green, fontFamily: SANS, marginTop: 6 }}>
            Link copied — it shares these settings only. Whoever opens it can re-run the model in their browser.
          </div>
        )}
      </div>

      {attempts.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: 1.2, fontWeight: 700 }}>
            YOUR RUNS
          </span>
          {attempts.map(attempt => (
            <Btn
              key={attempt.id}
              small
              variant={activeAttempt?.id === attempt.id ? "primary" : "ghost"}
              ariaLabel={`Show results: ${attempt.label}`}
              onClick={() => { setActiveAttemptId(attempt.id); setComparing(false); }}
            >
              {attempt.label}
            </Btn>
          ))}
          {canCompare && (
            <Btn small variant="ghost" onClick={() => setComparing(value => !value)}>
              {comparing ? "Hide comparison" : "Compare with baseline"}
            </Btn>
          )}
        </div>
      )}

      {activeAttempt && (
        <div style={panel}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: 1.2, fontWeight: 700 }}>
              RESULTS
            </div>
            <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
              {activeAttempt.label}
            </div>
            <span style={{ marginLeft: "auto", display: "flex", gap: 6, flexWrap: "wrap" }}>
              {!activeAttempt.recorded && !scenarios.some(scenario => scenario.attemptId === activeAttempt.id) && (
                <Btn small variant="ghost" onClick={saveScenario}>Save as scenario</Btn>
              )}
              <Btn small variant="ghost" onClick={downloadReport} disabled={reporting}>
                {reporting ? "Preparing report…" : "Download report"}
              </Btn>
            </span>
          </div>

          {(activeBatch?.cycleLimitReached || activeBatch?.scanLimitReached || activeBatch?.phaseCTruncated) && (
            <div role="alert" style={{ color: C.amber, fontFamily: SANS, fontSize: 12, lineHeight: 1.6, marginBottom: 8 }}>
              Some runs stopped at a safety limit or could not finish all events. Treat these results as incomplete.
            </div>
          )}
          {baselineBuildMismatch && activeAttempt.recorded && (
            <div role="note" style={{ color: C.amber, fontFamily: SANS, fontSize: 11, lineHeight: 1.6, marginBottom: 8 }}>
              This baseline was recorded on a different version of Flow, so your re-run may differ slightly.
            </div>
          )}

          {goalChips.length > 0 && (
            <div aria-label="Goals" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              {goalChips.map(chip => {
                const color = chip.status === "met" ? C.green : chip.status === "not-met" ? C.red : C.muted;
                return (
                  <span
                    key={chip.key}
                    title={chip.detail || undefined}
                    style={{
                      fontSize: 11, fontFamily: SANS, fontWeight: 600, color, border: `1px solid ${color}66`,
                      borderRadius: 6, padding: "3px 8px",
                    }}
                  >
                    {chip.statusText}: {chip.label}
                  </span>
                );
              })}
            </div>
          )}

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            {headlineCards.map(card => (
              <div key={card.key} style={{
                flex: "1 1 150px", minWidth: 140, background: C.bg, border: `1px solid ${C.border}`,
                borderRadius: 8, padding: "10px 12px",
              }}>
                <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS, lineHeight: 1.4 }}>{card.label}</div>
                <div style={{ fontSize: 22, fontWeight: 700, color: C.text, fontFamily: SANS, marginTop: 2 }}>
                  {card.display}
                </div>
                {Number.isFinite(Number(card.ci)) && Number(card.ci) > 0 && (
                  <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS }}>
                    ± {Number(card.ci).toFixed(1)} (95% range)
                  </div>
                )}
              </div>
            ))}
          </div>

          {comparing && canCompare && (
            <div style={{ overflowX: "auto", marginBottom: 10 }}>
              <table aria-label="Comparison with baseline" style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, fontFamily: SANS }}>
                <thead>
                  <tr style={{ color: C.muted, textAlign: "left" }}>
                    <th style={{ padding: "4px 6px" }}>Outcome</th>
                    <th style={{ padding: "4px 6px", whiteSpace: "nowrap" }} title={baselineAttempt.label}>Baseline</th>
                    <th style={{ padding: "4px 6px", whiteSpace: "nowrap" }} title={activeAttempt.label}>
                      {String(activeAttempt.label || "").split(" · ")[0].split(" — ")[0].trim() || "This run"}
                    </th>
                    <th style={{ padding: "4px 6px", whiteSpace: "nowrap" }}>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {comparisonRows.map(row => (
                    <tr key={row.key} style={{ borderTop: `1px solid ${C.border}` }}>
                      <td style={{ padding: "5px 6px", color: C.text }}>{row.label}</td>
                      <td style={{ padding: "5px 6px", color: C.text, whiteSpace: "nowrap" }}>{row.baselineText}</td>
                      <td style={{ padding: "5px 6px", color: C.text, whiteSpace: "nowrap" }}>{row.activeText}</td>
                      <td style={{ padding: "5px 6px", color: C.text, fontWeight: 600, whiteSpace: "nowrap" }}>{row.deltaText}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <details>
            <summary style={{ cursor: "pointer", fontSize: 12, color: C.accent, fontFamily: SANS, fontWeight: 600 }}>
              All charts and tables
            </summary>
            <div style={{ marginTop: 10 }}>
              <ResultsWorkspace
                results={activeBatch}
                replicationResults={activeAttempt.reps || []}
                model={activeAttempt.model}
              />
            </div>
          </details>
        </div>
      )}

      {!blocked && !schedulesMissing && (
        <PublicExperiments
          model={patched}
          resolved={resolved}
          runSettings={{
            replications: desiredReplications,
            seed,
            warmupPeriod,
            maxSimTime,
            terminationCondition,
            complexityEstimate,
            maxCycles: estimateMaxCycles(complexityEstimate),
            maxCEventScans: admission.effectiveSettings?.maxCEventScans ?? null,
          }}
          schedulesMap={schedulesMap}
          attempts={attempts}
          baselineAttempt={baselineAttempt}
          activeAttempt={activeAttempt}
          scenarios={scenarios}
          onSaveScenario={saveScenario}
          onRenameScenario={(id, name) => setScenarios(prev => prev.map(scenario => scenario.id === id ? { ...scenario, name } : scenario))}
          onRemoveScenario={id => setScenarios(prev => prev.filter(scenario => scenario.id !== id))}
          onCopyExperimentLink={copyLink}
          initialExperimentId={sharedLink?.experimentId || null}
          publishedExperiments={Array.isArray(payload?.published_experiments) ? payload.published_experiments : []}
          publishedScenarios={Array.isArray(payload?.published_scenarios) ? payload.published_scenarios : []}
          onApplyPreset={applyAuthorPreset}
          mainRunning={running}
          onBusyChange={setExperimentRunning}
        />
      )}
    </div>
  );
}
