// @ts-check
// What a public run of a published model looks like: the settings it runs
// with, whether it can run at all, and the size estimate behind the time
// disclosure.
//
// ADR-027: a visitor's run executes in their browser and writes nothing to
// the database, so plan/tier budgets do NOT gate the public path. Only model
// errors (and run settings the engine cannot honour, e.g. a zero run length)
// block a run; heavy models are described with a time estimate, not refused.
// A fixed runtime scan ceiling still stops a runaway replication for safety.
import { estimateRunComplexity } from "./complexity-estimator.js";
import { getRunAdmission, RUN_ADMISSION_TIERS } from "./run-admission.js";

// Tier-budget decisions that must not gate a public run (ADR-027). RA1 (a
// zero run length) and validation/model-check errors are real blockers.
const BUDGET_GATED_CODES = new Set(["RA2", "RA3", "RA4", "RA7"]);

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
  // Evaluated under the most generous built-in tier purely as a vehicle for
  // validation, the model checker and the size warnings; its plan budgets are
  // removed below and the runtime scan ceiling is used only as a safety stop.
  const base = getRunAdmission(model, { ...settings, tier: "pro", complexityEstimate });
  const hardErrors = base.hardErrors.filter(issue => !BUDGET_GATED_CODES.has(issue.code));
  const admission = {
    ...base,
    hardErrors,
    effectiveSettings: { ...base.effectiveSettings, allowRun: hardErrors.length === 0 },
    tier: "public",
    tierPolicy: RUN_ADMISSION_TIERS.pro,
  };
  return { settings, complexityEstimate, admission };
}
