// Study save/load helpers extracted from execute/index.jsx so the ExecutePanel
// shell stays under its ESLint max-lines budget. Pure state -> definition and
// definition -> form-restore transformations; the panel only wires setters.
import { summaryPathToMetricRef } from "../../contracts/study";
import { generateSweepValues, generate2DSweepValues } from "../../engine/sweep-params.js";
import { numberDefault, intDefault } from "./runHelpers.js";

/** StudyParameter list for the current planType, in every mode. */
export function buildStudyParameters({
  sweepMode, sampledParams, sweepSelectedParam, sweepSelectedParamB,
  sweepMin, sweepMax, sweepStep, sweepMinB, sweepMaxB, sweepStepB,
  buildSequentialParameters, resolvedSeedValues,
}) {
  if (sweepMode === "sequential") {
    return buildSequentialParameters(resolvedSeedValues).map((p, i) => {
      // Keep the un-narrowed outer range as well as the narrowed window
      // actually sampled, so loading the saved study restores the same outer
      // range + spread and rebuilds the identical narrowed window.
      const outer = sampledParams[i] || p;
      return {
        ...p,
        outerRange: { min: numberDefault(outer.min, 0), max: numberDefault(outer.max, 0) },
        range: { min: p.min, max: p.max, step: (p.max - p.min) / 10 || 1 },
      };
    });
  }
  if (sweepMode === "sampled") {
    return sampledParams.map(p => {
      const min = numberDefault(p.min, 0);
      const max = numberDefault(p.max, 0);
      return { ...p, range: { min, max, step: (max - min) / 10 || 1 } };
    });
  }
  const parameters = [{ ...sweepSelectedParam, range: { min: parseFloat(sweepMin) || 0, max: parseFloat(sweepMax) || 0, step: parseFloat(sweepStep) || 0 } }];
  if (sweepMode === "2d" && sweepSelectedParamB) {
    parameters.push({ ...sweepSelectedParamB, range: { min: parseFloat(sweepMinB) || 0, max: parseFloat(sweepMaxB) || 0, step: parseFloat(sweepStepB) || 0 } });
  }
  return parameters;
}

/** Builds the persisted StudyDefinition from the current sweep form state. */
export function composeStudyDefinition({
  results, sweepMode, currentStudyParameters, sweepKpiMetric, sweepObjectiveDirection,
  studyName, model, replications, seed, effectiveStudyOrigin, sampledPointCount,
  sweepMin, sweepMax, sweepStep, sweepMinB, sweepMaxB, sweepStepB,
  warmupPeriod, maxSimTime, terminationMode, terminationCondition, sequentialSpread,
}) {
  const metricRef = summaryPathToMetricRef(sweepKpiMetric) || { kind: "summary", field: "avgWait" };
  const planType = sweepMode === "sequential" ? "sequential" : sweepMode === "sampled" ? "sampled" : sweepMode === "2d" ? "grid2d" : "grid1d";
  const isSampledPlan = planType === "sampled" || planType === "sequential";
  // The requested plan size, not results.length — a cancelled or partial run
  // must still save the full plan so Load re-runs the same study.
  let requestedPoints = results.length;
  if (isSampledPlan) {
    requestedPoints = intDefault(sampledPointCount, 10);
  } else if (planType === "grid1d") {
    try {
      const counted = generateSweepValues(parseFloat(sweepMin) || 0, parseFloat(sweepMax) || 0, parseFloat(sweepStep) || 0, replications).length;
      if (counted > 0) requestedPoints = counted;
    } catch { /* invalid/over-budget range — fall back to the completed point count */ }
  } else {
    try {
      const counted = generate2DSweepValues(
        { min: parseFloat(sweepMin) || 0, max: parseFloat(sweepMax) || 0, step: parseFloat(sweepStep) || 0 },
        { min: parseFloat(sweepMinB) || 0, max: parseFloat(sweepMaxB) || 0, step: parseFloat(sweepStepB) || 0 },
        replications,
      ).length;
      if (counted > 0) requestedPoints = counted;
    } catch { /* invalid/over-budget range — fall back to the completed point count */ }
  }
  const definition = {
    name: studyName.trim() || `Study — ${new Date().toLocaleDateString()}`,
    planType,
    parameters: currentStudyParameters(),
    goals: model.goals || [],
    objective: { metricRef, direction: sweepObjectiveDirection },
    runBudget: { points: requestedPoints, replicationsPerPoint: replications },
    baseSeed: seed,
    origin: effectiveStudyOrigin,
    runSettings: {
      warmupPeriod,
      maxSimTime: terminationMode === "time" ? maxSimTime : null,
      terminationMode,
      terminationCondition: terminationMode === "condition" ? terminationCondition : null,
    },
  };
  if (planType === "sequential") {
    definition.planSettings = { sequentialSpread: numberDefault(sequentialSpread, 0.3) };
  }
  return definition;
}

/** Extracts the full sweep form state a saved study definition restores. */
export function deriveStudyRestore(def) {
  const isGrid2d = def.planType === "grid2d";
  const isSequential = def.planType === "sequential";
  const isSampled = def.planType === "sampled" || isSequential;
  const mode = isSequential ? "sequential" : def.planType === "sampled" ? "sampled" : isGrid2d ? "2d" : "1d";
  const params = def.parameters || [];
  const origin = def.origin || { kind: "user" };
  const useStudy = origin.kind === "study";
  const spread = def.planSettings?.sequentialSpread;
  const budget = def.runBudget || {};
  const rs = def.runSettings && typeof def.runSettings === "object" ? def.runSettings : null;
  const rangeOf = p => (p?.range ? {
    min: String(p.range.min ?? ""),
    max: String(p.range.max ?? ""),
    step: String(p.range.step ?? ""),
  } : null);
  const seedPointIndex = Number.isInteger(origin.pointIndex) && origin.pointIndex >= 0 ? origin.pointIndex : 0;
  return {
    mode, params, isSequential, isSampled, isGrid2d,
    sampledParams: isSampled ? params.map(p => {
      // Sequential studies narrow an outer range around a seed point: the form
      // edits the outer range (the editor shows it), the narrowed window is
      // rebuilt from the seed + spread on Load/Run. Older rows saved without
      // outerRange fall back to their sampled range.
      const src = isSequential ? (p.outerRange || p.range) : p.range;
      return { ...p, min: src?.min != null ? String(src.min) : "", max: src?.max != null ? String(src.max) : "" };
    }) : null,
    selectedParam: isSampled ? null : (params[0] || null),
    selectedParamB: isSampled ? null : (isGrid2d ? (params[1] || null) : null),
    rangeA: isSampled ? null : rangeOf(params[0]),
    rangeB: isSampled ? null : (isGrid2d ? rangeOf(params[1]) : null),
    seed: isSequential ? {
      source: useStudy ? "study" : "experiment",
      experimentId: useStudy ? "" : (origin.refId || ""),
      studyId: useStudy ? (origin.refId || "") : "",
      pointIndex: seedPointIndex,
    } : null,
    spread: isSequential
      ? (spread != null && Number.isFinite(Number(spread)) ? String(spread)
        : (!params.some(p => p.outerRange) ? "1" : null))
      : null,
    metric: def.objective?.metricRef?.kind === "summary" ? `summary.${def.objective.metricRef.field}` : null,
    direction: def.objective?.direction || "min",
    name: def.name || "",
    origin: def.origin || { kind: "user" },
    points: Number(budget.points) > 0 ? String(budget.points) : null,
    replicationsPerPoint: intDefault(budget.replicationsPerPoint, 0) || null,
    baseSeed: def.baseSeed != null && Number.isFinite(Number(def.baseSeed)) ? Number(def.baseSeed) : null,
    runSettings: rs ? {
      warmupPeriod: rs.warmupPeriod != null && Number.isFinite(Number(rs.warmupPeriod)) ? Number(rs.warmupPeriod) : null,
      maxSimTime: rs.maxSimTime != null && Number.isFinite(Number(rs.maxSimTime)) ? Number(rs.maxSimTime) : null,
      terminationMode: rs.terminationMode === "condition" || rs.terminationMode === "time" ? rs.terminationMode : null,
      terminationCondition: rs.terminationMode === "condition" ? (rs.terminationCondition ?? null) : null,
    } : null,
  };
}

/** Writes a derived restore plan into ExecutePanel's sweep form setters. */
export function applyStudyRestore(r, s) {
  s.setSweepMode(r.mode);
  s.setComparisonResult(null);
  s.setSweepGridError(null);
  s.setSweepProgress(null);
  if (r.sampledParams) s.setSampledParams(r.sampledParams);
  s.setSweepSelectedParam(r.selectedParam);
  s.setSweepSelectedParamB(r.selectedParamB);
  if (r.rangeA) {
    s.setSweepMin(r.rangeA.min);
    s.setSweepMax(r.rangeA.max);
    s.setSweepStep(r.rangeA.step);
  }
  if (r.rangeB) {
    s.setSweepMinB(r.rangeB.min);
    s.setSweepMaxB(r.rangeB.max);
    s.setSweepStepB(r.rangeB.step);
  }
  if (r.seed) {
    s.setSeedSource(r.seed.source);
    s.setSeedExperimentId(r.seed.experimentId);
    s.setSeedStudyId(r.seed.studyId);
    // The seed-study fetch effect resets the index unless this ref tells it
    // which restored point to select once the points arrive.
    s.pendingSeedPointIndexRef.current = r.seed.pointIndex;
    s.setSeedStudyPointIndex(r.seed.pointIndex);
  }
  if (r.spread != null) s.setSequentialSpread(r.spread);
  if (r.metric) s.setSweepKpiMetric(r.metric);
  s.setSweepObjectiveDirection(r.direction);
  s.setStudyName(r.name);
  s.setStudyOrigin(r.origin);
  if (r.points != null) s.setSampledPointCount(r.points);
  if (r.replicationsPerPoint) s.setReplications(r.replicationsPerPoint);
  if (r.baseSeed != null) s.setSeed(r.baseSeed);
  const rs = r.runSettings;
  if (rs) {
    if (rs.warmupPeriod != null) s.setWarmupPeriod(rs.warmupPeriod);
    if (rs.maxSimTime != null) s.setMaxSimTime(rs.maxSimTime);
    if (rs.terminationMode) s.setTerminationMode(rs.terminationMode);
    s.setTerminationCondition(rs.terminationCondition);
  }
}

/** Hydrates the Studies form from an AI-proposed StudyDefinition for review. */
export function applyStudyProposalForm(definition, rationale, s) {
  const isSequential = definition.planType === "sequential";
  const isSampled = definition.planType === "sampled" || isSequential;
  const isGrid2d = definition.planType === "grid2d";
  s.setSweepResults(null);
  s.setSensitivityRanking(null);
  s.setComparisonResult(null);
  s.setLoadedStudyId(null);
  s.setSweepMode(isSequential ? "sequential" : isSampled ? "sampled" : isGrid2d ? "2d" : "1d");
  if (isSampled) {
    s.setSampledParams(definition.parameters.map(p => ({ ...p, min: p.range?.min, max: p.range?.max })));
    s.setSweepSelectedParam(null);
    s.setSweepSelectedParamB(null);
    // The AI already gives the exact range to run (narrowed, for a sequential
    // proposal) — a spread of 1 with no seed selected makes
    // buildSequentialParameters() reproduce that range unchanged (see its
    // midpoint-seed fallback) rather than narrowing it again.
    if (isSequential) { s.setSequentialSpread(1); s.setSeedExperimentId(""); s.setSeedStudyId(""); }
  } else {
    s.setSweepSelectedParam(definition.parameters[0] || null);
    s.setSweepSelectedParamB(isGrid2d ? (definition.parameters[1] || null) : null);
    if (definition.parameters[0]?.range) {
      s.setSweepMin(String(definition.parameters[0].range.min));
      s.setSweepMax(String(definition.parameters[0].range.max));
      s.setSweepStep(String(definition.parameters[0].range.step));
    }
    if (isGrid2d && definition.parameters[1]?.range) {
      s.setSweepMinB(String(definition.parameters[1].range.min));
      s.setSweepMaxB(String(definition.parameters[1].range.max));
      s.setSweepStepB(String(definition.parameters[1].range.step));
    }
  }
  if (definition.objective?.metricRef?.kind === "summary") {
    s.setSweepKpiMetric(`summary.${definition.objective.metricRef.field}`);
  }
  s.setSweepObjectiveDirection(definition.objective?.direction || "min");
  s.setStudyName(definition.name || "");
  if (definition.runBudget?.points > 0) s.setSampledPointCount(definition.runBudget.points);
  if (definition.runBudget?.replicationsPerPoint > 0) s.setReplications(definition.runBudget.replicationsPerPoint);
  s.setStudyOrigin(definition.origin);
  s.setStudyProposalRationale(rationale || null);
  s.setExecuteSection("studies");
  s.setSweepOpen(true);
}
