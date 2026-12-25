// @ts-check
import { buildEngine } from "./index.js";

export const WORKER_MESSAGE_TYPES = {
  INIT_RUN: "INIT_RUN",
  RUN_REPLICATION: "RUN_REPLICATION",
  REPLICATION_COMPLETE: "REPLICATION_COMPLETE",
  REPLICATION_ERROR: "REPLICATION_ERROR",
};

/**
 * @param {Record<string, any>} [payload]
 * @param {Record<string, any>|null} [shared]
 */
export function runReplicationPayload(payload = {}, shared = null) {
  const {
    replicationIndex,
    model,
    seed,
    warmupPeriod = 0,
    maxSimTime = null,
    terminationCondition = null,
    maxCycles = 5000,
    maxCPasses = 5000,
    maxCEventScans,
    timeSeriesGridPoints,
    collectTimeSeries,
    collectTrace,
    entityDetail,
    purgePeriod,
    schedulesMap,    // ADR-016: resolved schedule rows keyed by scheduleRef UUID
  } = shared ? { ...shared, ...payload } : payload;

  const engine = buildEngine(
    model,
    seed,
    warmupPeriod,
    maxSimTime,
    terminationCondition,
    maxCycles,
    maxCPasses,
    collectTimeSeries,
    undefined,
    { schedulesMap, purgePeriod, collectTrace, entityDetail, maxCEventScans, timeSeriesGridPoints }
  );

  return {
    replicationIndex,
    seed,
    result: engine.runAll(),
  };
}

/**
 * @param {Record<string, any>} [payload]
 * @param {any} [error]
 */
export function buildReplicationError(payload = {}, error = null) {
  return {
    replicationIndex: payload.replicationIndex,
    seed: payload.seed,
    message: error?.message || String(error),
    stack: error?.stack || "",
  };
}

/**
 * @param {any} message
 * @param {Record<string, any>|null} [shared]
 */
export function handleWorkerMessage(message, shared = null) {
  if (message?.type !== WORKER_MESSAGE_TYPES.RUN_REPLICATION) {
    return {
      type: WORKER_MESSAGE_TYPES.REPLICATION_ERROR,
      payload: buildReplicationError(message?.payload, new Error(`Unknown worker message type: ${message?.type}`)),
    };
  }

  try {
    return {
      type: WORKER_MESSAGE_TYPES.REPLICATION_COMPLETE,
      payload: runReplicationPayload(message.payload, shared),
    };
  } catch (error) {
    return {
      type: WORKER_MESSAGE_TYPES.REPLICATION_ERROR,
      payload: buildReplicationError(message.payload, error),
    };
  }
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  // Shared run config (model, schedules, termination settings) is sent once per
  // worker via INIT_RUN so each RUN_REPLICATION message only carries the seed.
  /** @type {Record<string, any>|null} */
  let sharedRunConfig = null;
  self.onmessage = (event) => {
    const message = event.data;
    if (message?.type === WORKER_MESSAGE_TYPES.INIT_RUN) {
      sharedRunConfig = message.payload || null;
      return;
    }
    self.postMessage(handleWorkerMessage(message, sharedRunConfig));
  };
}
