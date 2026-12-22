// ui/public/publishBaseline.js — compute the author's baseline result in the
// owner's browser at publish time (ADR-027 Phase 3).
//
// The snapshot is trimmed to what the public outcome cards, goal chips and
// charts read — summary aggregates, confidence intervals, goal outcomes,
// tables and the coarse-grid time series — with no per-replication, per-entity
// or log detail. It is sent to publish_model() as p_baseline and stored only
// in the pinned release payload. If the trimmed snapshot is over the 256 KB
// cap, chart series are dropped first; if it still doesn't fit, publishing is
// refused with guidance rather than shipping an oversized payload.
import { runReplications } from "../../engine/replication-runner.js";
import { buildHistogramFD, summarizeReplicationResults } from "../../engine/statistics.js";
import { estimateMaxCycles } from "../../engine/complexity-estimator.js";
import { checkPublicRun } from "../../engine/published-run-check.js";
import { buildGoalGapsFromResults } from "../../llm/prompts.js";
import {
  CI_METRICS, TIME_SERIES_GRID_POINTS, buildGoalOutcomes, buildRunModelSnapshot,
  makeBatchResult, makeBatchRuntimeMetrics, makeTimeSeriesAccumulator,
} from "../execute/executeHelpers.js";
import { BUILD_FINGERPRINT } from "./resultLinks.js";

export const BASELINE_SIZE_CAP = 256 * 1024;

const KEPT_FIELDS = [
  "summary", "aggregateStats", "runtimeMetrics", "goalOutcomes",
  "timeSeries", "perQueue",
  "phaseCTruncated", "truncatedReplicationCount", "cycleLimitReached",
  "scanLimitReached", "scanLimitReplicationCount",
];

// waitDist / sojournDist carry every raw observation in `values` — per-entity
// detail that does not belong in the published baseline and dominates its
// size (a simple M/M/1 template's waitDist alone was ~28 KB, waitByArrival
// ~159 KB). Keep the summary shape (n, mean, percentiles) plus histogram bins
// (≤20 per queue, ~1–2 KB) computed from the values before stripping them, so
// the recorded baseline can still show the actual wait distribution shape in
// results and in the published report without storing raw observations.
function stripDistributionValues(dist) {
  if (!dist || typeof dist !== "object" || Array.isArray(dist)) return dist;
  if (Array.isArray(dist.values)) {
    const { values, ...rest } = dist;
    if (values.length > 1 && !rest.histogram?.bins?.length) {
      rest.histogram = buildHistogramFD(values, { maxBins: 20 });
    }
    return rest;
  }
  return Object.fromEntries(Object.entries(dist).map(([key, value]) => [key, stripDistributionValues(value)]));
}

/** UTF-8 byte length without assuming Buffer (public code runs in browsers). */
export function baselineByteLength(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
  return text.length;
}

/**
 * Keep only the public baseline fields. Drops per-observation detail
 * (`waitByArrival`, raw `values` arrays in the distributions — replaced by
 * ≤20-bin histograms so the distribution shape survives); if still over
 * the cap, drops chart series first, then the wait/sojourn distribution
 * summaries. The caller checks the final size again and refuses over it.
 * @param {Record<string, any>} batch
 * @param {string} engineVersion
 */
export function trimBaselineBatch(batch, engineVersion = BUILD_FINGERPRINT) {
  const trimmed = {};
  for (const field of KEPT_FIELDS) {
    if (batch?.[field] !== undefined) trimmed[field] = batch[field];
  }
  if (batch?.waitDist !== undefined) trimmed.waitDist = stripDistributionValues(batch.waitDist);
  if (batch?.sojournDist !== undefined) trimmed.sojournDist = stripDistributionValues(batch.sojournDist);
  trimmed._experiment_config = batch?._experiment_config;
  trimmed.engine_version = engineVersion;
  if (baselineByteLength(trimmed) > BASELINE_SIZE_CAP && trimmed.timeSeries !== undefined) {
    delete trimmed.timeSeries;
  }
  if (baselineByteLength(trimmed) > BASELINE_SIZE_CAP) {
    delete trimmed.waitDist;
    delete trimmed.sojournDist;
  }
  return trimmed;
}

/**
 * Run the release defaults and build the trimmed baseline snapshot.
 * @param {{
 *   model: Record<string, any>,
 *   schedulesMap?: Record<string, any>,
 *   engineVersion?: string,
 *   onProgress?: (progress: any) => void,
 *   onComplete?: (baseline: Record<string, any>) => void,
 *   onError?: (error: { message: string }) => void,
 *   onCancelled?: () => void,
 * }} options
 * @returns {{ cancel: () => void }}
 */
export function computePublishBaseline({
  model, schedulesMap = {}, engineVersion = BUILD_FINGERPRINT,
  onProgress, onComplete, onError, onCancelled,
} = {}) {
  const { settings, complexityEstimate, admission } = checkPublicRun(model, schedulesMap);
  if (admission.hardErrors.length > 0) {
    Promise.resolve().then(() => onError?.({ message: admission.hardErrors[0].message }));
    return { cancel() {} };
  }
  const collectTimeSeries = admission.effectiveSettings?.collectTimeSeries !== false;
  const tsAccumulator = collectTimeSeries ? makeTimeSeriesAccumulator(TIME_SERIES_GRID_POINTS, settings.maxSimTime) : null;

  return runReplications({
    model,
    replications: settings.replications,
    baseSeed: settings.seed,
    warmupPeriod: settings.warmupPeriod,
    maxSimTime: settings.maxSimTime,
    terminationCondition: settings.terminationCondition,
    maxCycles: estimateMaxCycles(complexityEstimate),
    maxCEventScans: admission.effectiveSettings?.maxCEventScans,
    collectTimeSeries,
    schedulesMap,
    onTimeSeriesSample: tsAccumulator ? ts => tsAccumulator.addSeries(ts) : undefined,
    timeSeriesGridPoints: tsAccumulator && Number.isFinite(settings.maxSimTime) && settings.maxSimTime > 0 ? TIME_SERIES_GRID_POINTS : null,
    onProgress,
    onComplete: reps => {
      try {
        const stats = summarizeReplicationResults(reps, CI_METRICS);
        const batch = {
          ...makeBatchResult(reps, stats, settings.maxSimTime, settings.warmupPeriod, tsAccumulator?.getResult()),
          runtimeMetrics: makeBatchRuntimeMetrics(reps, reps.length, null),
          aggregateStats: stats,
        };
        batch._experiment_config = {
          maxSimTime: settings.maxSimTime,
          warmupPeriod: settings.warmupPeriod,
          replications: reps.length,
          terminationMode: settings.terminationMode,
          terminationCondition: settings.terminationCondition,
          seed: settings.seed,
        };
        batch._model_snapshot = buildRunModelSnapshot(model, batch._experiment_config);
        batch.goalOutcomes = buildGoalOutcomes(buildGoalGapsFromResults(model, batch));
        const baseline = trimBaselineBatch(batch, engineVersion);
        if (baselineByteLength(baseline) > BASELINE_SIZE_CAP) {
          onError?.({
            message: "This model's baseline result is too large to publish (over 256 KB). Shorten the run or reduce the number of runs in the experiment defaults, then try again.",
          });
          return;
        }
        onComplete?.(baseline);
      } catch {
        onError?.({ message: "Could not build the baseline result." });
      }
    },
    onError: () => onError?.({ message: "Could not compute the baseline result." }),
    onCancelled: () => onCancelled?.(),
  });
}
