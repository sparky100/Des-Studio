// @ts-check
// What a public run of a published model looks like: the settings it runs
// with, whether it can run at all, and the size estimate behind the time
// disclosure.
//
// ADR-027: a visitor's run executes in their browser and writes nothing to
// the database, so there are NO plan/tier limits on the number of runs or the
// run duration on the public path. Only model errors (and settings the engine
// cannot honour, e.g. a zero run length) block a run; heavy models are
// described with a time estimate, not refused. Callers still apply the
// estimate-based engine cycle safety stop (estimateMaxCycles) and the visitor
// can cancel; there is no tier-derived scan ceiling.
import { estimateRunComplexity } from "./complexity-estimator.js";
import { getRunAdmission } from "./run-admission.js";

// The public tier has no budget: run admission is used only for validation,
// the model checker and non-budget warnings. Infinity limits mean no
// RA2/RA3/RA4/RA5/RA7/RA8 decision is ever produced for a visitor.
const PUBLIC_TIER_POLICY = Object.freeze({
  label: "Public",
  maxReplications: Infinity,
  maxScans: Infinity,
  maxPlannedRows: Infinity,
  maxSimTime: Infinity,
  disableTimeSeriesAt: "never",
});

/**
 * The run settings a visitor gets: the model's own experiment defaults.
 * Visitors cannot change replications, seed, duration or warmup (ADR-027).
 * @param {Record<string, any>} model
 */
export function publishedRunSettings(model) {
  const defaults = model?.experimentDefaults || {};
  const terminationMode = defaults.terminationMode === "condition" ? "condition" : "time";
  return {
    terminationMode,
    warmupPeriod: defaults.warmupPeriod ?? 0,
    maxSimTime: terminationMode === "condition" ? null : (defaults.maxSimTime ?? 500),
    terminationCondition: terminationMode === "condition" ? defaults.terminationCondition : null,
    replications: Math.max(1, Number.parseInt(String(defaults.replications ?? 10), 10) || 10),
    seed: defaults.seed ?? 0,
  };
}

/**
 * Estimate and admit a visitor's run of `model` on the public path.
 * @param {Record<string, any>} model
 * @param {Record<string, any>} [schedulesMap]
 */
export function checkPublicRun(model, schedulesMap = {}) {
  const settings = publishedRunSettings(model);
  // Estimated WITH the schedules map: without it a schedule-driven model's
  // arrivals are under-counted.
  const complexityEstimate = estimateRunComplexity(model, {
    terminationMode: settings.terminationMode,
    maxSimTime: settings.maxSimTime,
    replications: settings.replications,
    schedulesMap,
  });
  // Admitted under an unlimited public tier: validation and the model checker
  // still apply (RA1 zero run length included), but no plan budget can block
  // or warn on run count, duration, planned rows or scans.
  const base = getRunAdmission(model, {
    ...settings,
    tier: "published",
    tierPolicies: { published: PUBLIC_TIER_POLICY },
    complexityEstimate,
  });
  const admission = {
    ...base,
    tier: "public",
    tierPolicy: PUBLIC_TIER_POLICY,
    effectiveSettings: {
      ...base.effectiveSettings,
      allowRun: base.hardErrors.length === 0,
      // No tier-derived scan ceiling on the public path. The estimate-based
      // cycle safety stop (estimateMaxCycles at the call site) remains.
      maxCEventScans: null,
    },
  };
  return { settings, complexityEstimate, admission };
}
