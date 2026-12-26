// @ts-check
// src/engine/adaptive-batch.js — Adaptive batch runner
// Steps up replications until 95% CI relative half-width drops below the target
// percentage of the mean, or the tier replication limit is reached.
import { runReplications, createReplicationPool } from './replication-runner.js';
import { confidenceInterval95 } from './statistics.js';
import { RUN_ADMISSION_TIERS } from './run-admission.js';

/** @type {Record<string, string>} */
const GOAL_METRIC_TO_PATH = {
  avgWait:    'summary.avgWait',
  avgSvc:     'summary.avgSvc',
  avgSojourn: 'summary.avgSojourn',
  avgTimeInSystem: 'summary.avgTimeInSystem',
  served:     'summary.served',
  servedRatio: 'summary.servedRatio',
  reneged:    'summary.reneged',
  totalCost:  'summary.totalCost',
  avgWIP:     'summary.avgWIP',
  costPerServed: 'summary.costPerServed',
};

/** @param {import('../contracts/model').DesModelJson} model */
function selectKpiPath(model) {
  const firstGoal = (model.goals || [])[0];
  // The Goals editor stores the full path ("summary.served"); older models
  // hold the short name. A goal on one queue or resource has no single path.
  const metric = String(firstGoal?.metric || '').replace(/^summary\./, '');
  if (!firstGoal?.scope && GOAL_METRIC_TO_PATH[metric]) return GOAL_METRIC_TO_PATH[metric];
  return 'summary.avgWait';
}

/**
 * @param {any} obj
 * @param {string} path
 */
function getPathValue(obj, path) {
  return path.split('.').reduce((/** @type {any} */ cur, key) => cur?.[key], obj);
}

/**
 * @param {Record<string, any>} opts
 * @param {AbortSignal} [signal]
 */
function runReplicationsPromise(opts, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const handle = runReplications({
      ...opts,
      onComplete: resolve,
      onError: reject,
      onCancelled: () => reject(new DOMException('Aborted', 'AbortError')),
    });
    signal?.addEventListener('abort', () => handle.cancel(), { once: true });
  });
}

/**
 * Runs a model in progressively larger batches until the 95% CI relative
 * half-width (halfWidth / |mean| * 100) drops below `targetRelativeCI`
 * percent, or the tier replication limit is reached.
 *
 * Seeds across rounds are non-overlapping: round N starts at
 * baseSeed + (replications completed before this round).
 *
 * @param {{
 *   model?: import('../contracts/model').DesModelJson,
 *   tier?: string,
 *   baseSeed?: number,
 *   warmupPeriod?: number,
 *   maxSimTime?: number|null,
 *   terminationCondition?: any,
 *   purgePeriod?: { enabled?: boolean, maxPurgeTime?: number },
 *   schedulesMap?: Record<string, any>,
 *   targetRelativeCI?: number,
 *   maxCycles?: number,
 *   maxCEventScans?: number|null,
 *   timeSeriesGridPoints?: number|null,
 *   collectTimeSeries?: boolean,
 *   onRoundComplete?: (info: { round: number, totalReps: number, ci: any, relativeHalfWidth: number|null }) => void,
 *   onProgress?: (info: { completed: number, total: number, relativeHalfWidth: number|null }) => void,
 *   onTimeSeriesSample?: (...args: any[]) => void,
 *   checkpointAt?: number|null,
 *   onCheckpoint?: (info: { totalReps: number, relativeHalfWidth: number|null, ci: any }) => Promise<boolean>,
 *   signal?: AbortSignal,
 *   _createWorker?: () => any,
 * }} [options]
 * @returns {Promise<{finalReps: number, converged: boolean, relativeHalfWidth: number|null, ci: any, kpiPath: string, results: any[], roundHistory: any[], stoppedAtCheckpoint?: boolean}>}
 */
export async function runAdaptiveBatch(options = {}) {
  const {
    model,
    tier = 'free',
    baseSeed = 0,
    warmupPeriod = 0,
    maxSimTime = 500,
    terminationCondition = null,
    purgePeriod,
    schedulesMap = {},
    targetRelativeCI = 5,
    maxCycles,
    maxCEventScans,
    timeSeriesGridPoints,
    // Convergence only needs one scalar KPI per replication; time-series
    // collection roughly doubles per-rep cost, so it is opt-in for batches.
    collectTimeSeries = false,
    onRoundComplete,
    onProgress,
    onTimeSeriesSample,
    checkpointAt = 100,
    onCheckpoint,
    signal,
    _createWorker,
  } = options;

  const tierPolicy = /** @type {Record<string, any>} */ (RUN_ADMISSION_TIERS)[tier] || RUN_ADMISSION_TIERS.free;
  const tierMax = tierPolicy.maxReplications;
  const initialBatch = Math.min(10, tierMax);
  const stepSize = Math.max(5, Math.floor(tierMax / 5));
  // model is logically required (selectKpiPath/model.goals below need it) despite
  // being typed optional above so an empty `options = {}` default type-checks.
  const kpiPath = selectKpiPath(/** @type {import('../contracts/model').DesModelJson} */ (model));

  /** @type {any[]} */
  const allResults = [];
  /** @type {number[]} */
  const liveKpiValues = [];
  let totalReps = 0;
  let round = 0;
  const roundHistory = [];
  let checkpointFired = false;

  // One pool for the whole batch: workers persist across rounds instead of
  // being respawned per round (each spawn reloads the full engine module graph).
  const pool = createReplicationPool(
    typeof _createWorker === 'function' ? { createWorker: _createWorker } : {}
  );

  try {
  while (totalReps < tierMax) {
    round++;
    // Size batch to land exactly on checkpointAt before normal stepping resumes
    let batchSize;
    if (totalReps === 0) {
      batchSize = initialBatch;
    } else if (checkpointAt != null && !checkpointFired && totalReps < checkpointAt) {
      batchSize = Math.min(checkpointAt - totalReps, tierMax - totalReps);
    } else {
      batchSize = Math.min(stepSize, tierMax - totalReps);
    }

    const repsBefore = totalReps;
    const runOpts = {
      model,
      replications: batchSize,
      baseSeed: baseSeed + totalReps,
      warmupPeriod,
      maxSimTime,
      terminationCondition,
      purgePeriod,
      schedulesMap,
      collectTimeSeries,
      onTimeSeriesSample,
      pool,
      ...(maxCycles != null ? { maxCycles } : {}),
      ...(maxCEventScans != null ? { maxCEventScans } : {}),
      ...(timeSeriesGridPoints != null ? { timeSeriesGridPoints } : {}),
      onReplicationComplete: (/** @type {any} */ payload, /** @type {any} */ prog) => {
        const kpiVal = getPathValue(payload?.result, kpiPath);
        if (typeof kpiVal === 'number' && Number.isFinite(kpiVal)) {
          liveKpiValues.push(kpiVal);
        }
        if (onProgress) {
          let liveRelativeHalfWidth = null;
          if (liveKpiValues.length >= 2) {
            const liveCI = confidenceInterval95(liveKpiValues);
            if (liveCI.halfWidth != null && liveCI.mean != null && Math.abs(liveCI.mean) > 0) {
              liveRelativeHalfWidth = (liveCI.halfWidth / Math.abs(liveCI.mean)) * 100;
            }
          }
          onProgress({ completed: repsBefore + prog.completed, total: tierMax, relativeHalfWidth: liveRelativeHalfWidth });
        }
      },
    };

    const roundResults = await runReplicationsPromise(runOpts, signal);
    allResults.push(...(Array.isArray(roundResults) ? roundResults.filter(Boolean) : []));
    totalReps += batchSize;

    const kpiValues = allResults
      .map(r => getPathValue(r?.result, kpiPath))
      .filter(v => typeof v === 'number' && Number.isFinite(v));
    const ci = confidenceInterval95(kpiValues);

    let relativeHalfWidth = null;
    if (ci.halfWidth != null && ci.mean != null && Math.abs(ci.mean) > 0) {
      relativeHalfWidth = (ci.halfWidth / Math.abs(ci.mean)) * 100;
    }

    const roundInfo = { round, totalReps, ci, relativeHalfWidth };
    roundHistory.push(roundInfo);
    onRoundComplete?.(roundInfo);

    if (relativeHalfWidth != null && relativeHalfWidth < targetRelativeCI) {
      return { finalReps: totalReps, converged: true, relativeHalfWidth, ci, kpiPath, results: allResults, roundHistory };
    }

    // Checkpoint fires after convergence check — converged models skip it
    if (checkpointAt != null && !checkpointFired && totalReps >= checkpointAt && onCheckpoint) {
      checkpointFired = true;
      const shouldContinue = await onCheckpoint({ totalReps, relativeHalfWidth, ci });
      if (!shouldContinue) {
        return { finalReps: totalReps, converged: false, relativeHalfWidth, ci,
                 kpiPath, results: allResults, roundHistory, stoppedAtCheckpoint: true };
      }
    }
  }

  // Tier max reached — report final state
  const kpiValues = allResults
    .map(r => getPathValue(r?.result, kpiPath))
    .filter(v => typeof v === 'number' && Number.isFinite(v));
  const ci = confidenceInterval95(kpiValues);
  let relativeHalfWidth = null;
  if (ci.halfWidth != null && ci.mean != null && Math.abs(ci.mean) > 0) {
    relativeHalfWidth = (ci.halfWidth / Math.abs(ci.mean)) * 100;
  }

  return { finalReps: totalReps, converged: false, relativeHalfWidth, ci, kpiPath, results: allResults, roundHistory };
  } finally {
    pool.destroy();
  }
}
