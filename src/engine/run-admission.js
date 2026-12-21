// @ts-check
import { estimateRunComplexity } from "./complexity-estimator.js";
import { validateModel } from "./validation.js";
import { checkModel } from "../simulation/modelChecker.js";

export const RUN_ADMISSION_TIERS = Object.freeze({
  free: Object.freeze({
    id: "free",
    label: "Free",
    maxReplications: 500,
    maxScans: 50000,
    maxPlannedRows: 2000,
    maxSimTime: 10000,
    disableTimeSeriesAt: "large",
  }),
  standard: Object.freeze({
    id: "standard",
    label: "Standard",
    maxReplications: 500,
    maxScans: 250000,
    maxPlannedRows: 10000,
    maxSimTime: 50000,
    disableTimeSeriesAt: "large",
  }),
  // A published model runs in the VISITOR's browser, so the cost is the
  // visitor's machine, not the platform's — the owner's plan is irrelevant and
  // the free tier (sized to protect the platform) would block ordinary models.
  // The limits sit at the top of the range so a realistic model runs at its
  // default settings; the runtime scan cap still stops a runaway replication.
  published: Object.freeze({
    id: "published",
    label: "Published",
    maxReplications: 500,
    maxScans: 1000000,
    maxPlannedRows: 50000,
    maxSimTime: 200000,
    disableTimeSeriesAt: "large",
  }),
  pro: Object.freeze({
    id: "pro",
    label: "Pro",
    maxReplications: 500,
    maxScans: 1000000,
    maxPlannedRows: 50000,
    maxSimTime: 200000,
    disableTimeSeriesAt: "too_large",
  }),
});

// RA7 blocks only when the estimate exceeds this multiple of the tier's
// maxScans; the engine stops any replication at the same multiple at runtime.
export const SCAN_BLOCK_FACTOR = 2;

/**
 * One sentence on how the scan estimate was reached, for RA7/RA8 messages.
 * @param {Record<string, any>} estimate
 */
function describeScanEstimate(estimate) {
  const events = Number(estimate?.estimatedBEventFirings);
  const perEvent = Number(estimate?.scansPerBEvent);
  if (!Number.isFinite(events) || !Number.isFinite(perEvent)) return "";
  const basis = estimate.scanBasis === "measured"
    ? "measured on this model's last run"
    : `estimated for ${Number(estimate.cEventCount) || 0} C-events`;
  return ` Basis: about ${Math.round(events).toLocaleString()} B-events per replication × ${perEvent.toFixed(1)} scans each (${basis}).`;
}

/** @type {Record<string, number>} */
const RISK_ORDER = {
  small: 0,
  medium: 1,
  large: 2,
  too_large: 3,
};

/**
 * @param {string} code
 * @param {string} message
 * @param {string} [source]
 */
function makeDecisionIssue(code, message, source = "admission") {
  return { code, message, source };
}

/**
 * @param {string} tier
 * @param {string} riskLevel
 */
// eslint-disable-next-line no-unused-vars -- kept for reference; not currently wired in, see RA13's own snapLite-cost gate below
function shouldDisableTimeSeries(tier, riskLevel) {
  const threshold = /** @type {Record<string, any>} */ (RUN_ADMISSION_TIERS)[tier]?.disableTimeSeriesAt || "large";
  return (RISK_ORDER[riskLevel] ?? 0) >= (RISK_ORDER[threshold] ?? 2);
}

/**
 * @param {Record<string, any>} model
 * @param {Record<string, any>} options
 */
function normalizeValidationInput(model, options) {
  const terminationMode = options.terminationMode === "condition" ? "condition" : "time";
  return {
    ...model,
    warmupPeriod: options.warmupPeriod ?? 0,
    replications: options.replications ?? 1,
    terminationMode,
    maxSimTime: terminationMode === "time" ? (options.maxSimTime ?? 0) : 0,
    terminationCondition: terminationMode === "condition" ? (options.terminationCondition ?? null) : null,
  };
}

/** @param {any} issue */
function normalizeCheckerIssue(issue) {
  return makeDecisionIssue(issue.code, issue.message, "model-check");
}

/**
 * @param {string} plan
 * @param {{ isAdmin?: boolean, planTierMap?: Record<string, string>|null }} [options]
 */
export function resolveRunAdmissionTier(plan, options = {}) {
  if (options.isAdmin) return "pro";
  const key = String(plan || "").trim().toLowerCase();
  if (options.planTierMap) {
    const mapped = options.planTierMap[key];
    if (mapped && /** @type {Record<string, any>} */ (RUN_ADMISSION_TIERS)[mapped]) return mapped;
  }
  switch (key) {
    case "pro":       return "standard";
    case "standard":  return "standard";
    case "enterprise":
    case "pro_plus":
    case "pro-plus":  return "pro";
    case "free":
    default:          return "free";
  }
}

/**
 * @param {Record<string, any>} model
 * @param {Record<string, any>} [options]
 */
export function getRunAdmission(model, options = {}) {
  // Merge DB overrides over hardcoded defaults (field-level, per tier)
  /** @type {Record<string, any>} */
  const activePolicies = options.tierPolicies
    ? Object.fromEntries(
        Object.entries(RUN_ADMISSION_TIERS).map(([k, v]) => [k, { ...v, ...(options.tierPolicies[k] || {}) }])
      )
    : RUN_ADMISSION_TIERS;
  const planTierMap = options.tierPolicies?.plan_tier_map || null;
  const tier = activePolicies[options.tier] ? options.tier : resolveRunAdmissionTier(options.plan, { isAdmin: options.isAdmin, planTierMap });
  const tierPolicy = activePolicies[tier] || RUN_ADMISSION_TIERS.pro;
  const validationInput = normalizeValidationInput(model || {}, options);
  const validation = options.validation || validateModel(validationInput);
  const modelCheckIssues = options.modelCheckIssues || checkModel(model || {});
  const complexityEstimate = options.complexityEstimate || estimateRunComplexity(model || {}, {
    terminationMode: options.terminationMode,
    maxSimTime: options.maxSimTime,
    replications: options.replications,
  });

  const hardErrors = [
    ...validation.errors.map((/** @type {any} */ issue) => makeDecisionIssue(issue.code, issue.message, "validation")),
    ...modelCheckIssues.filter((/** @type {any} */ issue) => issue.severity === "error").map(normalizeCheckerIssue),
  ];
  const warnings = [
    ...validation.warnings.map((/** @type {any} */ issue) => makeDecisionIssue(issue.code, issue.message, "validation")),
    ...modelCheckIssues
      .filter((/** @type {any} */ issue) => issue.severity !== "error")
      .map(normalizeCheckerIssue),
  ];
  /** @type {any[]} */
  const confirmations = [];

  const replications = Math.max(1, parseInt(options.replications ?? 1, 10) || 1);
  const maxSimTime = Number(options.maxSimTime);
  const terminationMode = options.terminationMode === "condition" ? "condition" : "time";
  const requestedCollectTimeSeries = options.collectTimeSeries !== false;
  const requestedCollectTrace = options.collectTrace !== false;
  const plannedScheduleRows = Number.isFinite(complexityEstimate.plannedScheduleRows)
    ? complexityEstimate.plannedScheduleRows
    : 0;
  const estimatedCEventScans = Number.isFinite(complexityEstimate.estimatedCEventScans)
    ? complexityEstimate.estimatedCEventScans
    : 0;
  const nearScanThreshold = tierPolicy.maxScans * 0.8;
  const nearPlannedRowsThreshold = tierPolicy.maxPlannedRows * 0.8;

  if (terminationMode === "time" && (!Number.isFinite(maxSimTime) || maxSimTime <= 0)) {
    hardErrors.push(makeDecisionIssue("RA1", "Run duration must be greater than 0 for time-based runs."));
  }
  if (terminationMode === "time" && Number.isFinite(maxSimTime) && maxSimTime > tierPolicy.maxSimTime) {
    hardErrors.push(makeDecisionIssue(
      "RA2",
      `Run duration exceeds the ${tierPolicy.label.toLowerCase()} tier limit of ${tierPolicy.maxSimTime.toLocaleString()}.`
    ));
  }
  if (replications > tierPolicy.maxReplications) {
    hardErrors.push(makeDecisionIssue(
      "RA3",
      `Number of runs exceeds the ${tierPolicy.label.toLowerCase()} tier limit of ${tierPolicy.maxReplications.toLocaleString()}.`
    ));
  }
  if (plannedScheduleRows > tierPolicy.maxPlannedRows) {
    hardErrors.push(makeDecisionIssue(
      "RA4",
      `Planned schedule rows exceed the ${tierPolicy.label.toLowerCase()} tier limit of ${tierPolicy.maxPlannedRows.toLocaleString()}.`
    ));
  } else if (plannedScheduleRows >= nearPlannedRowsThreshold && plannedScheduleRows > 0) {
    warnings.push(makeDecisionIssue(
      "RA5",
      `Planned schedule rows are close to the ${tierPolicy.label.toLowerCase()} tier limit (${plannedScheduleRows.toLocaleString()} of ${tierPolicy.maxPlannedRows.toLocaleString()}).`
    ));
    confirmations.push(makeDecisionIssue(
      "RA6",
      "This run uses a large planned schedule and may take longer than usual to prepare."
    ));
  }
  // The scan estimate is a sizing guide, not a measurement, so it only blocks
  // a run when it is more than SCAN_BLOCK_FACTOR × the tier limit. Between the
  // limit and that, the run is allowed with a warning and the engine enforces
  // the same SCAN_BLOCK_FACTOR × limit per replication at runtime
  // (effectiveSettings.maxCEventScans) — a replication that really needs more
  // stops cleanly and is flagged instead of running unbounded.
  const scanLimitLabel = `${tierPolicy.label.toLowerCase()} tier limit of ${tierPolicy.maxScans.toLocaleString()} per replication`;
  const scanEstimateText = `${Math.round(estimatedCEventScans).toLocaleString()} per replication`;
  const scanBasisText = describeScanEstimate(complexityEstimate);
  const runtimeScanCap = Math.round(tierPolicy.maxScans * SCAN_BLOCK_FACTOR);
  if (estimatedCEventScans > runtimeScanCap) {
    hardErrors.push(makeDecisionIssue(
      "RA7",
      `Estimated C-event scans (${scanEstimateText}) are more than ${SCAN_BLOCK_FACTOR}× the ${scanLimitLabel}.${scanBasisText} Shorten the run, reduce arrivals, or merge C-events that share a queue.`
    ));
  } else if (estimatedCEventScans > tierPolicy.maxScans) {
    warnings.push(makeDecisionIssue(
      "RA8",
      `Estimated C-event scans (${scanEstimateText}) exceed the ${scanLimitLabel}, but are within the ${SCAN_BLOCK_FACTOR}× margin allowed for estimate error.${scanBasisText} Any replication that reaches ${runtimeScanCap.toLocaleString()} scans will stop early and be flagged.`
    ));
    confirmations.push(makeDecisionIssue(
      "RA9",
      `This run is estimated to be over the scan limit. It will run, but a replication that reaches ${runtimeScanCap.toLocaleString()} C-event scans stops early and its results cover only part of the run.`
    ));
  } else if (estimatedCEventScans >= nearScanThreshold && estimatedCEventScans > 0) {
    warnings.push(makeDecisionIssue(
      "RA8",
      `Estimated C-event scans are close to the ${scanLimitLabel} (${scanEstimateText}).${scanBasisText}`
    ));
    confirmations.push(makeDecisionIssue(
      "RA9",
      "This run is likely to be heavy and may take longer or save fewer visuals."
    ));
  }
  if (terminationMode === "condition") {
    warnings.push(makeDecisionIssue(
      "RA10",
      "Stop-on-condition runs are harder to size accurately before execution."
    ));
    confirmations.push(makeDecisionIssue(
      "RA11",
      "This run stops when a rule becomes true, so run time and saved result size are less predictable."
    ));
  }
  for (const bottleneck of complexityEstimate.bottlenecks || []) {
    const pct = bottleneck.utilisationEstimate != null
      ? `~${Math.round(bottleneck.utilisationEstimate * 100)}%`
      : null;
    const resource = Array.isArray(bottleneck.resourceNames) && bottleneck.resourceNames.length > 0
      ? bottleneck.resourceNames[0]
      : null;
    const action = resource
      ? `consider adding ${resource} capacity or reducing arrivals`
      : `consider increasing capacity`;
    const msg = pct
      ? `${bottleneck.queueName} may queue heavily (${pct} estimated utilisation) — ${action}.`
      : `${bottleneck.queueName} may fill up — ${action}.`;
    warnings.push(makeDecisionIssue("RA12", msg));
  }

  // Gate time series on the actual cost of snapLite (O(entities) per B-event cycle),
  // not on overall risk level which is dominated by C-event scan count. A model with
  // many C-events but few in-flight entities is cheap to snapshot; a high-volume
  // low-complexity model can be expensive. Threshold: ~100M iterations per rep.
  const estimatedBEventFirings = Number.isFinite(complexityEstimate.estimatedBEventFirings)
    ? complexityEstimate.estimatedBEventFirings
    : complexityEstimate.estimatedCEventScans / Math.max(1, complexityEstimate.cEventCount);
  const estimatedSnapLiteCost = complexityEstimate.expectedEntities * estimatedBEventFirings;
  const effectiveCollectTimeSeries = requestedCollectTimeSeries && estimatedSnapLiteCost <= 100_000_000;
  if (requestedCollectTimeSeries && !effectiveCollectTimeSeries) {
    warnings.push(makeDecisionIssue(
      "RA13",
      "Chart data will be turned off automatically for this run to reduce browser and storage cost."
    ));
    confirmations.push(makeDecisionIssue(
      "RA14",
      "Chart data will be turned off automatically because this run looks large."
    ));
  }

  // Gate the per-cycle event trace on estimated C-event scans — each scan can push a
  // trace entry, so this is the same metric already used for RA7/RA8 above. Observed
  // cost on a real ~180k-cycle run: ~500k trace entries, ~480MB and 20+ minutes just to
  // build the array. Batch Run already defaults collectTrace to false (replication-runner.js);
  // this gate covers Auto Run / single-run, which otherwise inherit the engine's collectTrace
  // default of true regardless of model size.
  const TRACE_SCAN_THRESHOLD = 150_000;
  const effectiveCollectTrace = requestedCollectTrace && estimatedCEventScans <= TRACE_SCAN_THRESHOLD;
  if (requestedCollectTrace && !effectiveCollectTrace) {
    warnings.push(makeDecisionIssue(
      "RA15",
      "Live event trace will be turned off automatically for this run to avoid excessive memory use and slowdown."
    ));
    confirmations.push(makeDecisionIssue(
      "RA16",
      "Event trace will be turned off automatically because this run looks large. You can force it on for debugging."
    ));
  }

  return {
    hardErrors,
    warnings,
    confirmations,
    effectiveSettings: {
      allowRun: hardErrors.length === 0,
      collectTimeSeries: effectiveCollectTimeSeries,
      collectTrace: effectiveCollectTrace,
      maxCEventScans: runtimeScanCap,
    },
    tier,
    tierPolicy,
    validation,
    modelCheckIssues,
    complexityEstimate,
  };
}
