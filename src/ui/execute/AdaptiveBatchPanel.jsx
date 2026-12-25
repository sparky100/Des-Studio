// ui/execute/AdaptiveBatchPanel.jsx — Modal panel for the ✦ Explore feature
// Runs an adaptive batch (stepping up replications until CI converges),
// streams an LLM opportunity analysis, and saves results to the DB.
import { useState, useEffect, useRef, useMemo } from "react";
import { runAdaptiveBatch } from "../../engine/adaptive-batch.js";
import { runReplications } from "../../engine/replication-runner.js";
import { buildBatchAnalysisPrompt, buildApplyOpportunityPrompt, parseSuggestionResponse, applySuggestionPatch, buildGoalGapsFromResults, buildKpis, buildUtilisationMap, correctUtilisationFigures } from "../../llm/prompts.js";
import { streamNarrative, streamModelBuilder, callLLMOnce } from "../../llm/apiClient.js";
import { buildModelBuilderSystemPrompt, buildModelBuilderUserMessage } from "../../llm/model-builder-prompts.js";
import { makeBatchResult, CI_METRICS, formatRunTimestamp, makeTimeSeriesAccumulator, TIME_SERIES_GRID_POINTS, purgePeriodOption } from "./executeHelpers.js";
import { summarizeReplicationResults, compareScenarios } from "../../engine/statistics.js";
import { RUN_ADMISSION_TIERS, getRunAdmission } from "../../engine/run-admission.js";
import { estimateMaxCycles } from "../../engine/complexity-estimator.js";
import { RADIUS, Z, SPACE, SHADOW } from "../shared/tokens.js";
import { Btn } from "../shared/components.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";
import { useViewport } from "../shared/hooks.js";
import { ModelDiffPreview } from "../editors/ModelDiffPreview.jsx";
import { SummaryCardGrid } from "../results/ResultsWorkspace.jsx";
import { ScenarioComparisonTable } from "../shared/ScenarioComparisonTable.jsx";
import { MarkdownContent } from "../shared/MarkdownContent.jsx";
import { ChartDataChoiceDialog } from "./ChartDataChoiceDialog.jsx";

const WIDE_EXPLORE_MIN_WIDTH = 1100;
const RISK_LABELS = { small: "Low", medium: "Medium", large: "High", too_large: "Very high" };

const RISK_COLORS = { small: C => C.green, medium: C => C.amber, large: C => C.amber, too_large: C => C.red };

function parseOptions(text) {
  if (!text) return [];
  const lines = text.split("\n");
  const options = [];
  let inAutomatable = false;
  for (const line of lines) {
    if (/^[ \t]*#{1,3}[ \t]+/.test(line)) inAutomatable = /automatable/i.test(line);
    if (!inAutomatable) continue;
    const m = line.match(/^[ \t]*(\d+)\.\s+(.+)/);
    if (m) options.push(m[2].trim());
  }
  return options;
}

function getResultPathValue(obj, path) {
  return path.split('.').reduce((cur, key) => cur?.[key], obj);
}

// The batch-analysis prompt requires the response to open directly with
// "### Bottlenecks" — the first requested section. Any text before the first
// "### " heading is a preamble (e.g. a numeric-values verification table the
// model wrote out despite being told not to) that the user never asked to
// see, so drop it before rendering. While still streaming, no heading yet
// just means the model hasn't reached it — hide the in-progress preamble
// rather than flash it. Once the response is complete, fall back to showing
// the raw text if no heading ever appeared, so a malformed response doesn't
// render as blank.
function stripAnalysisPreamble(text, { fallbackToFull = false } = {}) {
  const cleaned = String(text || "").replace(/^\uFEFF/, "");
  const heading = cleaned.match(/^[ \t]*#{1,3}[ \t]+\S/m);
  if (heading && heading.index != null) return cleaned.slice(heading.index);
  return fallbackToFull ? cleaned.trim() : "";
}

export function AdaptiveBatchPanel({
  model,
  tier,
  schedulesMap = {},
  schedulesLoading = false,
  experimentConfig = {},
  onSave,
  onSaveInsights,
  onGoToResults,
  onApplyModel,
  onClose,
}) {
  const { C, FONT } = useTheme();
  const { width: viewportWidth } = useViewport();
  const [phase, setPhase] = useState("confirming");
  const [roundHistory, setRoundHistory] = useState([]);
  const [totalReps, setTotalReps] = useState(0);
  const [currentCiPct, setCurrentCiPct] = useState(null);
  const [batchResult, setBatchResult] = useState(null);
  const [combinedBatchResult, setCombinedBatchResult] = useState(null);
  const [replicationResults, setReplicationResults] = useState([]);
  const [streamedText, setStreamedText] = useState("");
  const [goalGaps, setGoalGaps] = useState([]);
  const [savedRunId, setSavedRunId] = useState(null);
  const [error, setError] = useState(null);
  const [applyPhase, setApplyPhase] = useState("idle"); // "idle" | "generating" | "preview" | "apply-error"
  const [proposedModel, setProposedModel] = useState(null);
  const [proposalExplanation, setProposalExplanation] = useState(null);
  const [applyError, setApplyError] = useState(null);
  const [checkpointData, setCheckpointData] = useState(null); // null | { totalReps, relativeHalfWidth }
  const [exploreTab, setExploreTab] = useState("analysis"); // "analysis" | "options"
  const [comparisonStates, setComparisonStates] = useState({}); // { [idx]: { status, patchedModel, comparison, explanation, error } }
  const [collectCharts, setCollectCharts] = useState(true);
  const [chartChoiceDialog, setChartChoiceDialog] = useState(null); // { messages } | null
  const applyAbortRef = useRef(null);
  const abortRef = useRef(null);
  const analysisContextRef = useRef(null);
  const baseSeedRef = useRef(experimentConfig.seed ?? (Date.now() % 1_000_000));
  const checkpointResolveRef = useRef(null);
  const chartChoiceResolveRef = useRef(null);

  function askChartDataChoice(messages) {
    return new Promise(resolve => {
      chartChoiceResolveRef.current = resolve;
      setChartChoiceDialog({ messages });
    });
  }
  function resolveChartDataChoice(choice) {
    chartChoiceResolveRef.current?.(choice);
    chartChoiceResolveRef.current = null;
    setChartChoiceDialog(null);
  }

  const tierPolicy = RUN_ADMISSION_TIERS[tier] || RUN_ADMISSION_TIERS.free;
  const tierMax = tierPolicy.maxReplications;
  // The same settings a normal run of this model uses: it ends either at a
  // time or on a condition, and may let entities in progress finish.
  const terminationMode = experimentConfig.terminationMode === "condition" ? "condition" : "time";
  const terminationCondition = terminationMode === "condition" ? (experimentConfig.terminationCondition ?? null) : null;
  const maxSimTime = terminationMode === "time" ? (experimentConfig.maxSimTime ?? 500) : null;
  const purgeEnabled = !!experimentConfig.purgePeriod?.enabled;
  const purgePeriod = useMemo(() => purgePeriodOption(purgeEnabled, experimentConfig.maxSimTime), [purgeEnabled, experimentConfig.maxSimTime]);
  const warmupPeriod = experimentConfig.warmupPeriod ?? 0;

  // Run pre-flight admission check synchronously — no simulation started yet
  const admission = useMemo(() => getRunAdmission(model, {
    tier,
    replications: tierMax,
    maxSimTime,
    warmupPeriod,
    terminationMode,
    terminationCondition,
    collectTimeSeries: collectCharts,
  }), [model, tier, tierMax, maxSimTime, terminationMode, terminationCondition, warmupPeriod, collectCharts]);

  // Complexity label uses single-rep estimate — the multi-rep multiplier (500) inflates
  // the scan count and makes all non-trivial models appear "Very high"
  const singleRepAdmission = useMemo(() => getRunAdmission(model, {
    tier,
    replications: 1,
    maxSimTime,
    warmupPeriod,
    terminationMode,
    terminationCondition,
    collectTimeSeries: false,
  }), [model, tier, maxSimTime, terminationMode, terminationCondition, warmupPeriod]);

  const riskLevel = singleRepAdmission.complexityEstimate?.riskLevel || "small";
  const riskColor = (RISK_COLORS[riskLevel] || (C => C.muted))(C);
  const hasHardErrors = admission.hardErrors.length > 0;
  const hasWarnings = admission.warnings.length > 0;

  // Cleanup workers on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      applyAbortRef.current?.abort();
    };
  }, []);

  async function runAnalysis(context, signal) {
    const { prompt, combinedResult, runId } = context;
    analysisContextRef.current = context;
    setError(null);
    setStreamedText("");
    setPhase("analysing");
    let accumulated = "";
    await streamNarrative(prompt, {
      signal,
      onToken: token => {
        accumulated += token;
        setStreamedText(stripAnalysisPreamble(accumulated));
      },
      onComplete: async (meta) => {
        // correctUtilisationFigures is the same deterministic post-processing
        // AiAssistantPanel applies to its "What Happened" narrative — this prompt
        // has no structured suggestion.goalImpact field to override instead, so
        // free-text utilisation mentions in the markdown sections above need the
        // same guard (a Goal Status checklist below covers the goal figures).
        accumulated = stripAnalysisPreamble(accumulated, { fallbackToFull: true });
        const utilMap = buildUtilisationMap(buildKpis(model, combinedResult).resources || []);
        const corrected = Object.keys(utilMap).length ? correctUtilisationFigures(accumulated, utilMap) : accumulated;
        if (!String(corrected || "").trim()) {
          setStreamedText("");
          setError("The analysis came back empty or incomplete. Try again.");
          setPhase("done");
          return;
        }
        setStreamedText(corrected);
        if (meta?.truncated) {
          setError("The analysis was cut off before it finished — the text below may be incomplete. Retry the analysis.");
        } else {
          setError(null);
        }
        setPhase("done");
        if (runId && onSaveInsights && corrected) {
          try {
            await onSaveInsights(runId, {
              summary: corrected.slice(0, 500),
              savedAt: new Date().toISOString(),
            });
          } catch { /* non-fatal */ }
        }
      },
      onError: err => {
        setError(err?.message || "Analysis unavailable");
        setPhase("done");
      },
    });
  }

  function retryAnalysis() {
    const context = analysisContextRef.current;
    if (!context) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    void runAnalysis(context, controller.signal);
  }

  async function handleProceed() {
    if (hasHardErrors) {
      setError("Fix the blocking issues before running Explore.");
      return;
    }
    if (schedulesLoading) {
      setError("Still loading this model's timetable — try again in a moment.");
      return;
    }
    let forceCollectCharts;
    if (admission.confirmations.length > 0) {
      const choice = await askChartDataChoice(admission.confirmations);
      if (choice === "cancel") return;
      forceCollectCharts = choice === "force";
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setPhase("running");
    runPipeline(controller.signal, { forceCollectCharts });
  }

  function handleCheckpointContinue() {
    setCheckpointData(null);
    checkpointResolveRef.current?.(true);
  }

  function handleCheckpointStop() {
    setCheckpointData(null);
    checkpointResolveRef.current?.(false);
  }

  async function runPipeline(signal, { forceCollectCharts } = {}) {
    const effectiveCollectCharts = forceCollectCharts ?? collectCharts;
    const chartsAutoDisabled = collectCharts && !effectiveCollectCharts;
    try {
      const tsAccumulator = effectiveCollectCharts ? makeTimeSeriesAccumulator(TIME_SERIES_GRID_POINTS, maxSimTime) : null;
      const adaptiveResult = await runAdaptiveBatch({
        model,
        tier,
        baseSeed: baseSeedRef.current,
        warmupPeriod,
        maxSimTime,
        terminationCondition,
        purgePeriod,
        schedulesMap,
        collectTimeSeries: effectiveCollectCharts,
        maxCycles: estimateMaxCycles(admission.complexityEstimate),
        maxCEventScans: admission.effectiveSettings?.maxCEventScans,
        onTimeSeriesSample: tsAccumulator ? ts => tsAccumulator.addSeries(ts) : undefined,
        timeSeriesGridPoints: tsAccumulator && Number.isFinite(maxSimTime) && maxSimTime > 0 ? TIME_SERIES_GRID_POINTS : null,
        signal,
        onProgress: ({ completed, relativeHalfWidth }) => {
          setTotalReps(completed);
          if (relativeHalfWidth != null) setCurrentCiPct(+relativeHalfWidth.toFixed(1));
        },
        onRoundComplete: ({ totalReps: reps, relativeHalfWidth }) => {
          setTotalReps(reps);
          setCurrentCiPct(relativeHalfWidth != null ? +relativeHalfWidth.toFixed(1) : null);
          setRoundHistory(prev => [...prev, { reps, relativeHalfWidth }]);
        },
        onCheckpoint: ({ totalReps: reps, relativeHalfWidth }) =>
          new Promise(resolve => {
            setCheckpointData({ totalReps: reps, relativeHalfWidth });
            checkpointResolveRef.current = resolve;
          }),
      });
      setBatchResult({
        ...adaptiveResult,
        ...(chartsAutoDisabled ? { _requested_collect_time_series: true, _effective_collect_time_series: false } : {}),
      });
      setTotalReps(adaptiveResult.finalReps);

      const aggregateStats = summarizeReplicationResults(adaptiveResult.results, CI_METRICS);
      const combinedResult = {
        ...makeBatchResult(adaptiveResult.results, aggregateStats, maxSimTime, warmupPeriod, tsAccumulator?.getResult()),
        aggregateStats,
        ...(chartsAutoDisabled ? { _requested_collect_time_series: true, _effective_collect_time_series: false } : {}),
      };
      setCombinedBatchResult(combinedResult);
      setReplicationResults(adaptiveResult.results);
      setGoalGaps(buildGoalGapsFromResults(model, combinedResult) || []);

      let runId = null;
      if (onSave) {
        try {
          runId = await onSave(combinedResult, {
            replications: adaptiveResult.finalReps,
            maxTime: maxSimTime,
            warmupPeriod,
            seed: baseSeedRef.current,
            runLabel: `Explore ${formatRunTimestamp()}`,
            aggregateStats,
            modelSnapshot: JSON.parse(JSON.stringify(model)),
            // Embed the experiment config so _experiment_config is written into
            // results_json and the replication count is never reconstructed from
            // the wrong fallback (e.g. the initial-batch size of 5).
            experimentConfig: {
              replications: adaptiveResult.finalReps,
              maxSimTime,
              warmupPeriod,
              seed: baseSeedRef.current,
              terminationMode,
              terminationCondition,
            },
            replicationResults: adaptiveResult.results.map(p => ({
              replicationIndex: p.replicationIndex,
              seed: p.seed,
              summary: p.result?.summary || {},
              finalTime: p.result?.finalTime,
            })),
          });
          setSavedRunId(runId);
        } catch { /* non-fatal — proceed to analysis */ }
      }

      const prompt = buildBatchAnalysisPrompt(
        model,
        combinedResult,
        aggregateStats,
        {
          kpiPath: adaptiveResult.kpiPath,
          ci: adaptiveResult.ci,
          converged: adaptiveResult.converged,
          finalReps: adaptiveResult.finalReps,
          relativeHalfWidth: adaptiveResult.relativeHalfWidth,
        },
        tier
      );

      await runAnalysis({ prompt, combinedResult, runId }, signal);
    } catch (err) {
      if (err?.name === "AbortError") {
        setPhase("cancelled");
        return;
      }
      setError(err?.message || "Run failed");
      setPhase("error");
    }
  }

  async function startApply(opportunityText) {
    if (!onApplyModel) return;
    applyAbortRef.current?.abort();
    const controller = new AbortController();
    applyAbortRef.current = controller;
    setApplyPhase("generating");
    setApplyError(null);
    setProposedModel(null);
    setProposalExplanation(null);

    try {
      // Step 1: structured patch approach — same schema as the Analyse panel
      const applyPrompt = buildApplyOpportunityPrompt(opportunityText, model, batchResult || null);
      const rawText = await callLLMOnce(applyPrompt);

      if (controller.signal.aborted) return;

      const { analysis, suggestions } = parseSuggestionResponse(rawText);
      const suggestion = suggestions?.[0];

      if (suggestion?.change && suggestion.change.type !== "manual") {
        const patched = applySuggestionPatch(model, suggestion.change);
        const changeDesc = `${suggestion.change.target}: ${suggestion.change.from} → ${suggestion.change.to}`;
        setProposedModel(patched);
        setProposalExplanation(analysis || `${changeDesc}. ${suggestion.predicted || ""}`);
        setApplyPhase("preview");
        return;
      }

      // Step 2: structural / manual change — fall back to full model builder
      const systemPrompt = buildModelBuilderSystemPrompt();
      const userMessage = buildModelBuilderUserMessage(
        `Apply the following improvement to the model. Respond with intent "refine" and include the complete updated model.\n\nImprovement: ${opportunityText}`,
        model,
        batchResult || null
      );
      const response = await streamModelBuilder(systemPrompt, [{ role: "user", content: userMessage }], {
        signal: controller.signal,
        onToken: () => {},
        onError: (err) => {
          setApplyError(err?.message || "Failed to generate model change.");
          setApplyPhase("apply-error");
        },
      });

      if (controller.signal.aborted) return;

      if (!response?.proposedModel) {
        setApplyError(
          response?.explanation || analysis ||
          "This improvement requires structural changes that cannot be applied automatically. Please edit the model manually."
        );
        setApplyPhase("apply-error");
        return;
      }

      setProposedModel(response.proposedModel);
      setProposalExplanation(response.explanation || null);
      setApplyPhase("preview");
    } catch (err) {
      if (controller.signal.aborted) return;
      setApplyError(err?.message || "Failed to generate model change.");
      setApplyPhase("apply-error");
    }
  }

  async function runComparison(idx, optionText) {
    if (!onApplyModel) return;
    if (schedulesLoading) {
      setComparisonStates(prev => ({ ...prev, [idx]: { status: 'error', error: "Still loading this model's timetable — try again in a moment." } }));
      return;
    }
    setComparisonStates(prev => ({ ...prev, [idx]: { status: 'generating' } }));
    try {
      const applyPrompt = buildApplyOpportunityPrompt(optionText, model, batchResult || null);
      const rawText = await callLLMOnce(applyPrompt);
      const { analysis, suggestions } = parseSuggestionResponse(rawText);
      const suggestion = suggestions?.[0];
      if (!suggestion?.change || suggestion.change.type === 'manual') {
        setComparisonStates(prev => ({ ...prev, [idx]: { status: 'error', error: 'This change requires manual model edits — use Apply ↗ in the Analysis tab.' } }));
        return;
      }
      const patched = applySuggestionPatch(model, suggestion.change);
      setComparisonStates(prev => ({ ...prev, [idx]: { status: 'running', patchedModel: patched } }));
      const finalReps = batchResult?.finalReps || 10;
      const patchedResults = await new Promise((resolve, reject) => {
        runReplications({
          model: patched,
          replications: finalReps,
          baseSeed: baseSeedRef.current,
          warmupPeriod,
          maxSimTime,
          terminationCondition,
          purgePeriod,
          schedulesMap,
          collectTimeSeries: false,
          maxCycles: estimateMaxCycles(admission.complexityEstimate),
          maxCEventScans: admission.effectiveSettings?.maxCEventScans,
          onComplete: resolve,
          onError: reject,
        });
      });
      const baselineReps = batchResult?.results || [];
      const comparison = compareScenarios(baselineReps, patchedResults, CI_METRICS, {
        labelA: 'Baseline',
        labelB: 'With change',
      });
      const meansA = {};
      const meansB = {};
      for (const m of CI_METRICS) {
        const valsA = baselineReps.map(r => getResultPathValue(r?.result, m)).filter(v => Number.isFinite(v));
        const valsB = (Array.isArray(patchedResults) ? patchedResults : []).map(r => getResultPathValue(r?.result, m)).filter(v => Number.isFinite(v));
        meansA[m] = valsA.length > 0 ? valsA.reduce((s, v) => s + v, 0) / valsA.length : null;
        meansB[m] = valsB.length > 0 ? valsB.reduce((s, v) => s + v, 0) / valsB.length : null;
      }
      setComparisonStates(prev => ({ ...prev, [idx]: {
        status: 'done',
        patchedModel: patched,
        comparison: { ...comparison, meansA, meansB },
        explanation: analysis || suggestion.predicted || '',
      }}));
    } catch (err) {
      setComparisonStates(prev => ({ ...prev, [idx]: { status: 'error', error: err?.message || 'Comparison failed.' } }));
    }
  }

  const pct = tierMax > 0 ? Math.round((totalReps / tierMax) * 100) : 0;
  const isResultsPhase = phase === "analysing" || phase === "done";
  const wideWorkspace = viewportWidth >= WIDE_EXPLORE_MIN_WIDTH && isResultsPhase;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Explore panel"
      style={{
        position: "fixed", inset: 0, zIndex: Z.modal,
        background: C.overlay,
        display: "flex", alignItems: "center", justifyContent: "center",
        padding: SPACE.lg,
      }}
      onClick={e => { if (e.target === e.currentTarget && phase === "confirming") onClose?.(); }}
    >
      <div style={{
        background: C.surface,
        border: `1px solid ${C.border}`,
        borderRadius: RADIUS.lg,
        boxShadow: SHADOW.overlay,
        width: "100%",
        maxWidth: wideWorkspace ? 1180 : 560,
        height: wideWorkspace ? "min(88vh, 920px)" : undefined,
        maxHeight: wideWorkspace ? "min(88vh, 920px)" : "80vh",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}>

        {/* Header */}
        <div style={{
          padding: `${SPACE.md}px ${SPACE.lg}px`,
          borderBottom: `1px solid ${C.border}`,
          display: "flex", alignItems: "center", gap: SPACE.sm,
          flexShrink: 0,
        }}>
          <span style={{ color: C.accent, fontSize: 14 }}>✦</span>
          <span style={{ fontFamily: FONT, fontWeight: 700, fontSize: 13, color: C.text, flex: 1 }}>
            Explore
          </span>
          <span style={{ fontFamily: FONT, fontSize: 11, color: C.muted }}>
            {tier} plan · max {tierMax} reps
          </span>
        </div>

        {/* Body */}
        <div style={{
          flex: 1,
          minHeight: 0,
          overflowY: wideWorkspace ? "hidden" : "auto",
          padding: wideWorkspace ? 0 : SPACE.lg,
          display: wideWorkspace ? "flex" : "block",
          flexDirection: wideWorkspace ? "column" : undefined,
        }}>

          {/* ── Confirming phase ── */}
          {phase === "confirming" && (
            <div style={{ display: "flex", flexDirection: "column", gap: SPACE.md }}>
              <div style={{ fontFamily: FONT, fontSize: 12, color: C.text, lineHeight: 1.6 }}>
                Explore will run up to <strong style={{ color: C.accent }}>{tierMax} replications</strong> of the model,
                stepping up in batches until the 95% confidence interval is within ±5% of the mean,
                then provide an analysis of the results.
                {tier === 'pro' && (
                  <span style={{ color: C.muted }}> You will be prompted at 100 reps to continue further if needed.</span>
                )}
              </div>

              {/* Model complexity row */}
              <div style={{
                display: "flex", gap: SPACE.md, padding: `${SPACE.sm}px ${SPACE.md}px`,
                background: C.panel, borderRadius: RADIUS.md,
                border: `1px solid ${C.border}`,
              }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontFamily: FONT, fontSize: 10, color: C.muted, letterSpacing: "0.8px", textTransform: "uppercase" }}>
                    Model complexity
                  </div>
                  <div style={{ fontFamily: FONT, fontSize: 12, color: riskColor, marginTop: 2 }}>
                    {RISK_LABELS[riskLevel] || "Unknown"}
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontFamily: FONT, fontSize: 10, color: C.muted, letterSpacing: "0.8px", textTransform: "uppercase" }}>
                    Run duration
                  </div>
                  <div style={{ fontFamily: FONT, fontSize: 12, color: C.text, marginTop: 2 }}>
                    {maxSimTime == null ? "Until the stop condition is met" : `${maxSimTime.toLocaleString()} time units`}
                    {warmupPeriod > 0 && ` (+${warmupPeriod} warmup)`}
                    {purgeEnabled && ", then entities in progress finish"}
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontFamily: FONT, fontSize: 10, color: C.muted, letterSpacing: "0.8px", textTransform: "uppercase" }}>
                    Target CI
                  </div>
                  <div style={{ fontFamily: FONT, fontSize: 12, color: C.text, marginTop: 2 }}>
                    ±5% of mean
                  </div>
                </div>
              </div>

              {/* Collect charts toggle */}
              <div style={{
                display: "flex", alignItems: "center", gap: SPACE.sm,
                padding: `${SPACE.sm}px ${SPACE.md}px`,
                background: C.panel, borderRadius: RADIUS.md,
                border: `1px solid ${C.border}`,
              }}>
                <label style={{ display: "flex", alignItems: "center", gap: SPACE.sm, cursor: "pointer", flex: 1 }}>
                  <input
                    type="checkbox"
                    checked={collectCharts}
                    onChange={e => setCollectCharts(e.target.checked)}
                    style={{ accentColor: C.accent, width: 14, height: 14 }}
                  />
                  <div>
                    <div style={{ fontFamily: FONT, fontSize: 12, color: C.text, fontWeight: 600 }}>
                      Collect charts
                    </div>
                    <div style={{ fontFamily: FONT, fontSize: 10, color: C.muted, lineHeight: 1.4 }}>
                      Record queue depth and server utilisation over time for charts in Results. Slightly slower.
                    </div>
                  </div>
                </label>
              </div>

              {/* Hard errors — block proceed */}
              {hasHardErrors && (
                <div style={{
                  display: "flex", flexDirection: "column", gap: SPACE.xs,
                  padding: `${SPACE.sm}px ${SPACE.md}px`,
                  background: C.errorBg, borderRadius: RADIUS.md,
                  border: `1px solid ${C.danger}`,
                }}>
                  <div style={{ fontFamily: FONT, fontSize: 11, fontWeight: 700, color: C.error }}>
                    Cannot run — fix these issues first:
                  </div>
                  {admission.hardErrors.map((e, i) => (
                    <div key={i} style={{ fontFamily: FONT, fontSize: 11, color: C.error }}>
                      · {e.message}
                    </div>
                  ))}
                </div>
              )}

              {/* Warnings — show but allow proceed */}
              {!hasHardErrors && hasWarnings && (
                <div style={{
                  display: "flex", flexDirection: "column", gap: SPACE.xs,
                  padding: `${SPACE.sm}px ${SPACE.md}px`,
                  background: C.panel, borderRadius: RADIUS.md,
                  border: `1px solid ${C.amber}`,
                }}>
                  <div style={{ fontFamily: FONT, fontSize: 11, fontWeight: 700, color: C.amber }}>
                    Warnings — you can still proceed:
                  </div>
                  {admission.warnings.map((w, i) => (
                    <div key={i} style={{ fontFamily: FONT, fontSize: 11, color: C.amber }}>
                      · {w.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── Running phase ── */}
          {(phase === "running" || phase === "checkpoint") && (
            <div style={{ display: "flex", flexDirection: "column", gap: SPACE.md }}>
              {!checkpointData && (
                <>
                  <div style={{ fontFamily: FONT, fontSize: 12, color: C.muted }}>
                    Running adaptive batch — stepping up replications to achieve statistical confidence...
                  </div>
                  <div style={{
                    height: 6, borderRadius: RADIUS.sm,
                    background: C.panel, overflow: "hidden",
                  }}>
                    <div style={{
                      height: "100%",
                      width: `${pct}%`,
                      background: C.accent,
                      borderRadius: RADIUS.sm,
                      transition: "width 300ms ease",
                    }} />
                  </div>
                  <div style={{ fontFamily: FONT, fontSize: 11, color: C.muted }}>
                    {totalReps} / {tierMax} replications
                    {currentCiPct != null && ` — CI ±${currentCiPct}%`}
                  </div>
                </>
              )}

              {/* ── Checkpoint dialog ── */}
              {checkpointData && (() => {
                const rhw = checkpointData.relativeHalfWidth;
                const interpretation = rhw == null
                  ? "Statistical precision cannot yet be measured — the model may need more variation across runs."
                  : rhw < 5
                  ? "Results have already converged — the model is statistically stable at this sample size."
                  : rhw < 10
                  ? "Good precision achieved. Running more replications will tighten the confidence interval further."
                  : "Results are still variable. Continuing would significantly improve reliability.";
                return (
                  <div style={{
                    background: C.panel,
                    border: `1px solid ${C.accent}`,
                    borderRadius: RADIUS.md,
                    padding: SPACE.md,
                    display: "flex", flexDirection: "column", gap: SPACE.sm,
                  }}>
                    <div style={{ fontFamily: FONT, fontWeight: 700, fontSize: 13, color: C.text }}>
                      {checkpointData.totalReps} replications complete
                    </div>
                    <div style={{ fontFamily: FONT, fontSize: 12, color: C.accent }}>
                      95% CI precision:{" "}
                      {rhw != null
                        ? `±${rhw.toFixed(1)}% of mean`
                        : "not yet measurable"}
                    </div>
                    <div style={{ fontFamily: FONT, fontSize: 12, color: C.muted, lineHeight: 1.5 }}>
                      {interpretation}
                    </div>
                    <div style={{ display: "flex", gap: SPACE.sm, marginTop: SPACE.xs }}>
                      <Btn small variant="primary" onClick={handleCheckpointContinue}>
                        Continue to 500 reps
                      </Btn>
                      <Btn small variant="ghost" onClick={handleCheckpointStop}>
                        Stop here — use these results
                      </Btn>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* ── Analysing + done phases ── */}
          {isResultsPhase && (
            <div style={wideWorkspace ? {
              flex: 1, minHeight: 0, display: "grid",
              gridTemplateColumns: "minmax(360px, 0.82fr) minmax(0, 1.18fr)",
            } : { display: "flex", flexDirection: "column", gap: SPACE.md }}>
              {/* Left pane: run context (side-by-side with the AI report on wide screens) */}
              <div
                role={wideWorkspace ? "region" : undefined}
                aria-label={wideWorkspace ? "Run summary" : undefined}
                style={wideWorkspace ? {
                  display: "flex", flexDirection: "column", gap: SPACE.md,
                  padding: SPACE.lg, overflowY: "auto", minHeight: 0,
                  borderRight: `1px solid ${C.border}`,
                } : { display: "flex", flexDirection: "column", gap: SPACE.md }}
              >
              {batchResult && (
                <div style={{
                  padding: `${SPACE.sm}px ${SPACE.md}px`,
                  background: C.panel,
                  borderRadius: RADIUS.md,
                  border: `1px solid ${batchResult.converged ? C.green : C.amber}`,
                }}>
                  <span style={{ fontFamily: FONT, fontSize: 11, color: batchResult.converged ? C.green : batchResult.stoppedAtCheckpoint ? C.text : C.amber }}>
                    {batchResult.converged
                      ? `✓ Confidence achieved: ±${batchResult.relativeHalfWidth?.toFixed(1)}% with ${batchResult.finalReps} replication${batchResult.finalReps !== 1 ? "s" : ""}`
                      : batchResult.stoppedAtCheckpoint
                      ? `✓ Stopped at ${batchResult.finalReps} replications${batchResult.relativeHalfWidth != null ? ` — CI ±${batchResult.relativeHalfWidth.toFixed(1)}%` : ""}`
                      : `⚠ Tier limit reached (${batchResult.finalReps} reps)${batchResult.relativeHalfWidth != null ? ` — CI ±${batchResult.relativeHalfWidth.toFixed(1)}%` : ""} — results are indicative`}
                  </span>
                </div>
              )}
              {batchResult?._requested_collect_time_series && !batchResult?._effective_collect_time_series && (
                <div style={{
                  padding: `${SPACE.sm}px ${SPACE.md}px`,
                  background: C.panel,
                  borderRadius: RADIUS.md,
                  border: `1px solid ${C.amber}`,
                }}>
                  <span style={{ fontFamily: FONT, fontSize: 11, color: C.amber }}>
                    Chart/time-series data was not collected for this run — collection was skipped because the run was estimated to be large. Numeric results above are unaffected.
                  </span>
                </div>
              )}
              {combinedBatchResult && (
                <SummaryCardGrid results={combinedBatchResult} replicationResults={replicationResults} />
              )}

              {/* Goal status stays with the run context, visible while reading the report */}
              {phase === "done" && goalGaps.length > 0 && (
                <div>
                  <div style={{ fontSize: 10, color: C.accent, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700, marginBottom: 4 }}>
                    GOAL STATUS
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {goalGaps.map(g => {
                      const pass = g.current != null && g.met;
                      const chipColor = g.current == null ? C.muted : pass ? C.green : C.red;
                      const chipLabel = g.current == null ? "UNKNOWN" : pass ? "✓ MET" : "✗ MISSED";
                      const isPercentile = typeof g.operator === "string" && g.operator.startsWith("p");
                      const opLabel = isPercentile ? `${g.operator.replace("p", "")}th %ile <` : g.operator;
                      return (
                        <div key={g.metric + (g.scope?.id || "")} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6 }}>
                          <div style={{ flex: 1, fontFamily: FONT, fontSize: 11, color: C.text }}>{g.label}</div>
                          <div style={{ fontFamily: FONT, fontSize: 11, color: C.muted }}>
                            {g.current != null ? `${Number(g.current).toFixed(1)} ${opLabel} ${g.target}` : "n/a"}
                          </div>
                          <div style={{ padding: "1px 7px", borderRadius: 4, background: chipColor + "22", border: `1px solid ${chipColor}55`, fontFamily: FONT, fontSize: 9, fontWeight: 700, color: chipColor, letterSpacing: 0.5 }}>
                            {chipLabel}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              </div>

              {/* Right pane: tabs + AI report / options */}
              <div
                role={wideWorkspace ? "region" : undefined}
                aria-label={wideWorkspace ? "AI analysis" : undefined}
                style={wideWorkspace ? {
                  display: "flex", flexDirection: "column", gap: SPACE.md,
                  padding: SPACE.lg, overflowY: "auto", minHeight: 0,
                } : { display: "flex", flexDirection: "column", gap: SPACE.md }}
              >

              {/* ── Tab headers ── */}
              {(() => {
                const options = parseOptions(streamedText);
                return (
                  <>
                    <div style={{
                      display: "flex", gap: 6, borderBottom: `1px solid ${C.border}`, paddingBottom: 6,
                      ...(wideWorkspace ? { position: "sticky", top: 0, zIndex: 2, background: C.surface } : {}),
                    }}>
                      {["analysis", "options"].map(tab => (
                        <button
                          key={tab}
                          type="button"
                          onClick={() => setExploreTab(tab)}
                          style={{
                            background: exploreTab === tab ? C.accent : "transparent",
                            border: `1px solid ${exploreTab === tab ? C.accent : C.border}`,
                            borderRadius: RADIUS.sm,
                            color: exploreTab === tab ? C.surface : C.text,
                            fontFamily: FONT, fontSize: 11, fontWeight: 700,
                            padding: "3px 10px", cursor: "pointer",
                          }}
                        >
                          {tab === "analysis" ? "Analysis" : `Options${options.length > 0 ? ` (${options.length})` : ""}`}
                        </button>
                      ))}
                    </div>

                    {/* ── Analysis tab ── */}
                    {exploreTab === "analysis" && (
                      <div>
                        {phase === "analysing" && !streamedText && (
                          <div style={{ fontFamily: FONT, fontSize: 12, color: C.muted }}>
                            Analysing results...
                          </div>
                        )}
                        {streamedText && (
                          <div aria-live={phase === "analysing" ? "polite" : "off"}>
                            <MarkdownContent
                              text={streamedText}
                              style={{ fontFamily: FONT, fontSize: 12, color: C.text, lineHeight: 1.65 }}
                            />
                            {phase === "analysing" && (
                              <span style={{ color: C.accent, fontFamily: FONT }}>▌</span>
                            )}
                          </div>
                        )}
                        {/* Legacy apply overlays (used when starting apply from Analysis tab) */}
                        {applyPhase === "generating" && (
                          <div style={{ marginTop: SPACE.md, padding: `${SPACE.sm}px ${SPACE.md}px`, background: C.panel, borderRadius: RADIUS.md, border: `1px solid ${C.border}`, display: "flex", alignItems: "center", gap: SPACE.sm }}>
                            <span style={{ color: C.accent, fontFamily: FONT }}>▌</span>
                            <span style={{ fontFamily: FONT, fontSize: 12, color: C.muted }}>Generating model change…</span>
                            <button type="button" onClick={() => { applyAbortRef.current?.abort(); setApplyPhase("idle"); }} style={{ marginLeft: "auto", background: "none", border: "none", color: C.muted, cursor: "pointer", fontFamily: FONT, fontSize: 11 }}>Cancel</button>
                          </div>
                        )}
                        {applyPhase === "apply-error" && applyError && (
                          <div style={{ marginTop: SPACE.md, padding: `${SPACE.sm}px ${SPACE.md}px`, background: C.errorBg, borderRadius: RADIUS.md, display: "flex", alignItems: "center", gap: SPACE.sm }}>
                            <span style={{ fontFamily: FONT, fontSize: 11, color: C.error, flex: 1 }}>{applyError}</span>
                            <button type="button" onClick={() => setApplyPhase("idle")} style={{ background: "none", border: "none", color: C.muted, cursor: "pointer", fontFamily: FONT, fontSize: 11 }}>Dismiss</button>
                          </div>
                        )}
                        {applyPhase === "preview" && proposedModel && (
                          <div style={{ marginTop: SPACE.md }}>
                            <ModelDiffPreview
                              currentModel={model}
                              proposedModel={proposedModel}
                              llmExplanation={proposalExplanation}
                              onApply={(merged) => { onApplyModel(merged); onClose?.(); }}
                              onDiscard={() => setApplyPhase("idle")}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* ── Options tab ── */}
                    {exploreTab === "options" && (
                      <div style={{ display: "flex", flexDirection: "column", gap: SPACE.sm }}>
                        {phase === "analysing" && options.length === 0 && (
                          <div style={{ fontFamily: FONT, fontSize: 12, color: C.muted }}>
                            Identifying improvement options…
                          </div>
                        )}
                        {options.length === 0 && phase === "done" && (
                          <div style={{ fontFamily: FONT, fontSize: 12, color: C.muted }}>
                            No numbered options found in analysis. Check the Analysis tab.
                          </div>
                        )}
                        {options.map((optText, idx) => {
                          const cs = comparisonStates[idx];
                          return (
                            <div key={idx} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: RADIUS.md, padding: SPACE.md, display: "flex", flexDirection: "column", gap: SPACE.sm }}>
                              <div style={{ display: "flex", alignItems: "flex-start", gap: SPACE.sm }}>
                                <span style={{ color: C.accent, fontFamily: FONT, fontSize: 11, fontWeight: 700, flexShrink: 0 }}>{idx + 1}.</span>
                                <span style={{ fontFamily: FONT, fontSize: 12, color: C.text, flex: 1, lineHeight: 1.55 }}>{optText}</span>
                                {onApplyModel && (!cs || cs.status === 'idle') && phase === "done" && (
                                  <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                                    <Btn small variant="ghost" onClick={() => { startApply(optText); setExploreTab("analysis"); }}>
                                      Apply
                                    </Btn>
                                    <Btn small variant="ghost" onClick={() => runComparison(idx, optText)}>
                                      Run Comparison
                                    </Btn>
                                  </div>
                                )}
                              </div>
                              {cs?.status === 'generating' && (
                                <div style={{ fontFamily: FONT, fontSize: 11, color: C.muted }}>
                                  ▌ Generating model patch…
                                </div>
                              )}
                              {cs?.status === 'running' && (
                                <div style={{ fontFamily: FONT, fontSize: 11, color: C.muted }}>
                                  ▌ Running {batchResult?.finalReps || 10} replications of patched model…
                                </div>
                              )}
                              {cs?.status === 'error' && (
                                <div style={{ fontFamily: FONT, fontSize: 11, color: C.error }}>
                                  {cs.error}
                                </div>
                              )}
                              {cs?.status === 'done' && cs.comparison && (
                                <div style={{ display: "flex", flexDirection: "column", gap: SPACE.sm }}>
                                  {cs.explanation && (
                                    <div style={{ fontFamily: FONT, fontSize: 11, color: C.muted, lineHeight: 1.5 }}>
                                      {cs.explanation}
                                    </div>
                                  )}
                                  <ScenarioComparisonTable comparison={cs.comparison} />
                                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                                    <Btn small variant="primary" onClick={() => { onApplyModel(cs.patchedModel); onClose?.(); }}>
                                      Apply to Model
                                    </Btn>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                );
              })()}

              {error && (
                <div style={{
                  padding: `${SPACE.sm}px ${SPACE.md}px`,
                  background: C.errorBg,
                  borderRadius: RADIUS.md,
                  display: "flex", alignItems: "center", gap: SPACE.sm,
                }}>
                  <span style={{ flex: 1, fontFamily: FONT, fontSize: 11, color: C.error }}>{error}</span>
                  {phase === "done" && analysisContextRef.current && (
                    <Btn small variant="ghost" onClick={retryAnalysis}>Retry analysis</Btn>
                  )}
                </div>
              )}
              </div>
            </div>
          )}

          {/* ── Cancelled phase ── */}
          {phase === "cancelled" && (
            <div style={{ fontFamily: FONT, fontSize: 12, color: C.muted }}>
              Exploration cancelled.
              {roundHistory.length > 0
                ? ` Completed ${totalReps} replication${totalReps !== 1 ? "s" : ""} before stopping.`
                : ""}
            </div>
          )}

          {/* ── Error phase ── */}
          {phase === "error" && (
            <div style={{
              padding: `${SPACE.sm}px ${SPACE.md}px`,
              background: C.errorBg,
              borderRadius: RADIUS.md,
              fontFamily: FONT, fontSize: 12, color: C.error,
            }}>
              {error || "An unexpected error occurred."}
            </div>
          )}

        </div>

        {/* Footer */}
        <div style={{
          padding: `${SPACE.sm}px ${SPACE.lg}px`,
          borderTop: `1px solid ${C.border}`,
          display: "flex", gap: SPACE.sm, justifyContent: "flex-end",
          flexShrink: 0,
        }}>
          {phase === "confirming" && (
            <>
              <Btn small variant="ghost" onClick={onClose}>Cancel</Btn>
              {!hasHardErrors && (
                <Btn small variant="primary" onClick={handleProceed} disabled={schedulesLoading}
                  title={schedulesLoading ? "Waiting for the model's timetable to load…" : undefined}>
                  {schedulesLoading ? "Loading timetable…" : hasWarnings ? "Proceed anyway" : "Proceed"}
                </Btn>
              )}
            </>
          )}
          {(phase === "running" || phase === "checkpoint") && (
            <Btn small variant="ghost" onClick={() => abortRef.current?.abort()}>
              Cancel
            </Btn>
          )}
          {phase === "done" && (savedRunId || combinedBatchResult) && (
            <Btn
              small
              variant="primary"
              onClick={() => onGoToResults?.({
                results: combinedBatchResult,
                replicationResults,
                runId: savedRunId,
              })}
            >
              View Results
            </Btn>
          )}
          {(phase === "done" || phase === "cancelled" || phase === "error") && (
            <Btn small variant="ghost" onClick={onClose}>
              Close
            </Btn>
          )}
        </div>

      </div>

      <ChartDataChoiceDialog
        isOpen={!!chartChoiceDialog}
        messages={chartChoiceDialog?.messages}
        onCancel={() => resolveChartDataChoice("cancel")}
        onProceedWithoutCharts={() => resolveChartDataChoice("without")}
        onProceedWithCharts={() => resolveChartDataChoice("force")}
      />
    </div>
  );
}
