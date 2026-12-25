// @ts-check
// engine/index.js — Public API
//
// Usage:
//   import { buildEngine } from './engine/index.js'
//   const engine = buildEngine(model)
//   const result = engine.runAll()        // run to completion
//   const step   = engine.step()          // one Phase A→B→C cycle
//   const snap   = engine.getSnap()       // current state snapshot
//   const felSz  = engine.getFelSize()    // events in FEL

import { DISTRIBUTIONS, sample, sampleAttrs, mulberry32, normalizeDistributionName, getPiecewisePeriods, createStreamRegistry } from "./distributions.js";
import { buildWaitDistEntry, finalizeWeightedStats, summarizeEntitySummary } from "./statistics.js";
import { buildTraceFromLog } from "../simulation/traceCollector.js";
import { makeHelpers, createServerEntities, releaseServerClaim, clearWaitingState, markEntityWaiting, preemptCustomer, repairServers, pruneTerminalEntities, createQueueIndex, indexBucket, indexJoinCount, indexTrackEntity, indexUntrackEntity, findEntityById, isMerged, endTurnaround, turnaroundSpecFor, isCarriedClaim, isInSystem, setServerStatus, serverCountsOfType, serversOfType } from "./entities.js";
import { compilePredicate, getPredicateDependencies } from "./conditions.js";
import { fireBEvent, fireCEvent, applyShiftChange } from "./phases.js";
import { setStageRecordSink, retireIdleExcessServers } from "./macros.js";
import { makeSingleRunProgress } from "./progress-contract.js";
import { nullRegistry }                        from "./adapters/index.js";
import { expandWeeklyPatternToEvents, getPatternInitialCapacity, buildShiftPeriodLabels, resolveSchedulePattern, compileArrivalRatePeriods } from "./schedule-pattern.js";
import { applyEntityInheritance } from "./entity-inheritance.js";
import { macroCalls } from "../model/macroParser.js";
import { hasConditionDefinition } from "../model/conditionFormat.js";

export { DISTRIBUTIONS, sample, sampleAttrs };

/**
 * @typedef {{
 *   all: boolean,
 *   queues: Set<string>,
 *   resources: Set<string>,
 *   stateVars: Set<string>,
 *   builtins: Set<string>,
 * }} DirtySet
 */


/** @param {any} value */
function normalizeImpactName(value) {
  return String(value || "").trim().toLowerCase();
}

/** @returns {DirtySet} */
function createDirtySet() {
  return {
    all: false,
    queues: new Set(),
    resources: new Set(),
    stateVars: new Set(),
    builtins: new Set(),
  };
}

/**
 * @param {DirtySet} dirty
 * @param {any} queueName
 */
function markDirtyQueue(dirty, queueName) {
  if (queueName) dirty.queues.add(normalizeImpactName(queueName));
}

/**
 * @param {DirtySet} dirty
 * @param {any} resourceName
 */
function markDirtyResource(dirty, resourceName) {
  if (resourceName) dirty.resources.add(normalizeImpactName(resourceName));
}

/**
 * @param {DirtySet} dirty
 * @param {any} stateVarName
 */
function markDirtyStateVar(dirty, stateVarName) {
  if (stateVarName) dirty.stateVars.add(stateVarName);
}

/**
 * @param {DirtySet} dirty
 * @param {any} builtinName
 */
function markDirtyBuiltin(dirty, builtinName) {
  if (builtinName) dirty.builtins.add(builtinName);
}

/**
 * @param {DirtySet} target
 * @param {DirtySet|null|undefined} source
 */
function mergeDirtyInto(target, source) {
  if (!source) return target;
  target.all = target.all || source.all;
  for (const queueName of source.queues || []) target.queues.add(queueName);
  for (const resourceName of source.resources || []) target.resources.add(resourceName);
  for (const stateVarName of source.stateVars || []) target.stateVars.add(stateVarName);
  for (const builtinName of source.builtins || []) target.builtins.add(builtinName);
  return target;
}

/**
 * @param {Set<any>} a
 * @param {Set<any>} b
 */
function intersectsSet(a, b) {
  for (const value of a) {
    if (b.has(value)) return true;
  }
  return false;
}

/** @param {DirtySet} dirty */
function dirtyHasSignals(dirty) {
  return dirty.all
    || dirty.queues.size > 0
    || dirty.resources.size > 0
    || dirty.stateVars.size > 0
    || dirty.builtins.size > 0;
}

/**
 * @param {any} queueName
 * @param {Record<string, any>} helpers
 * @param {Record<string, any>} model
 */
function queueHasWaiting(queueName, helpers, model) {
  const queueDef = (model.queues || []).find((/** @type {any} */ q) =>
    normalizeImpactName(q.name) === normalizeImpactName(queueName)
  );
  if (queueDef) {
    return (helpers.waitingInQueue?.(queueDef.name, queueDef.discipline || "FIFO") || []).length > 0;
  }
  return (helpers.waitingOf?.(queueName, "FIFO") || []).length > 0;
}

/**
 * @param {Record<string, any>} event
 * @param {DirtySet|null} dirty
 * @param {Record<string, any>} helpers
 * @param {Record<string, any>} model
 * @param {Map<any, any>|null} [queueWaitingCache]
 */
function shouldEvaluateCEvent(event, dirty, helpers, model, queueWaitingCache = null) {
  if (!dirty || !dirtyHasSignals(dirty) || dirty.all) return true;
  const deps = event._conditionDeps;
  if (!deps) return true;
  if (deps.unknown || deps.clock || deps.entityAttrs.size > 0) return true;
  if (intersectsSet(deps.queues, dirty.queues)) return true;
  const nonQueueDirty = intersectsSet(deps.resources, dirty.resources)
    || intersectsSet(deps.stateVars, dirty.stateVars)
    || intersectsSet(deps.builtins, dirty.builtins);
  if (!nonQueueDirty) return false;
  if (deps.queues.size === 0) return true;
  for (const queueName of deps.queues) {
    let hasWaiting;
    if (queueWaitingCache && queueWaitingCache.has(queueName)) {
      hasWaiting = queueWaitingCache.get(queueName);
    } else {
      hasWaiting = queueHasWaiting(queueName, helpers, model);
      queueWaitingCache?.set(queueName, hasWaiting);
    }
    if (hasWaiting) return true;
  }
  return false;
}

/**
 * @param {any} effectStr
 * @returns {Record<string, any>[]}
 */
function compileEffectImpactTemplate(effectStr) {
  const text = Array.isArray(effectStr) ? effectStr.filter(Boolean).join(";") : String(effectStr || "");
  const parts = text.split(";").map(part => part.trim()).filter(Boolean);
  /** @type {Record<string, any>[]} */
  const actions = [];

  for (const part of parts) {
    let m;
    if ((m = part.match(/^ARRIVE\(([^,)]+)(?:\s*,\s*([^,)]+))?\)$/i))) {
      actions.push({ kind: "arrive", typeName: m[1].trim(), queueName: m[2]?.trim() || `${m[1].trim()}Queue` });
    } else if ((m = part.match(/^ASSIGN\(([^,)]+)\s*,\s*([^,)]+)(?:\s*,\s*(?:"[^"]+"|Entity\.\w+))?(?:\s*,\s*SCAN(?::\d+)?)?\)$/i))
               && m[2].trim().toUpperCase() !== "ANY") {
      // Skill and SCAN arguments don't change which queue/resource the ASSIGN
      // touches, so they get precise dirty marking too (ANY pools every server
      // type and container-gated forms change a container — both fall through
      // to the conservative default).
      actions.push({ kind: "assign", queueName: m[1].trim(), resourceName: m[2].trim() });
    } else if (part.match(/^COMPLETE\(\)$/i)) {
      actions.push({ kind: "complete" });
    } else if ((m = part.match(/^RELEASE\(([^,)]+)(?:\s*,\s*([^,)]+))?\)$/i))) {
      actions.push({ kind: "release", resourceName: m[1].trim(), targetQueue: m[2]?.trim() || null });
    } else if ((m = part.match(/^RELEASE_COSEIZED\(\s*\[([^\]]+)\]\s*(?:,\s*([^,)]+))?\)$/i))) {
      actions.push({ kind: "releaseCoseized", resourceNames: m[1].split(",").map(s => s.trim()).filter(Boolean), targetQueue: m[2]?.trim() || null });
    } else if ((m = part.match(/^RENEGE(?:_OLDEST)?\(([^)]*)\)$/i))) {
      actions.push({ kind: "renege", queueHint: m[1]?.trim() || null });
    } else if ((m = part.match(/^COSEIZE\(([^,)]+)\s*,\s*(.+)\)$/i))) {
      // Strip per-type "[Skill]" brackets and ":N" quantity suffixes so the
      // dirty resource names match real server type names — an unstripped
      // "Nurse:2"/"Doctor[Surgery]" would never intersect an idle(Nurse)/
      // idle(Doctor) condition dep and the waiting C-event would be skipped.
      actions.push({ kind: "coseize", queueName: m[1].trim(), resourceNames: m[2].split(",")
        .map(s => s.trim().replace(/\[[^\]]*\]/, "").replace(/:\s*\d+$/, "").trim())
        .filter(Boolean) });
    } else if ((m = part.match(/^MATCH\(([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^,)]+)\)$/i))) {
      actions.push({ kind: "match", queueNames: [m[2].trim(), m[4].trim(), m[5].trim()] });
    } else if ((m = part.match(/^BATCH\(([^,)]+)\s*,/i))) {
      actions.push({ kind: "queueOnly", queueNames: [m[1].trim()] });
    } else if ((m = part.match(/^UNBATCH\(([^,)]+)\)$/i))) {
      actions.push({ kind: "queueOnly", queueNames: [m[1].trim()] });
    } else if ((m = part.match(/^JOIN\(([^,)]+)\s*,\s*([^,)]+)\)$/i))) {
      // JOIN consumes family members from the rendezvous queue and routes the
      // survivor to the target — precise marking matters here more than for
      // most macros, since a JOIN C-event fires on every cycle its rendezvous
      // queue is non-empty (including no-op passes over incomplete families);
      // the unrecognized-macro fallback would set dirty.all each such cycle
      // and largely defeat the filter for the whole model.
      actions.push({ kind: "queueOnly", queueNames: [m[1].trim(), m[2].trim()] });
    } else if ((m = part.match(/^PREEMPT\(([^,)]+)(?:\s*,\s*.+)?\)$/i))) {
      actions.push({ kind: "preempt", resourceName: m[1].trim() });
    } else if ((m = part.match(/^FAIL\(([^,)]+)(?:\s*,\s*\d+\s*)?\)$/i)) || (m = part.match(/^REPAIR\(([^,)]+)(?:\s*,\s*\d+\s*)?\)$/i))) {
      actions.push({ kind: "resourceOnly", resourceName: m[1].trim() });
    } else if ((m = part.match(/^SET\((\w+)\s*,/i))) {
      actions.push({ kind: "stateVar", stateVarName: m[1] });
    } else if (part.match(/^SET_ATTR\(/i)) {
      actions.push({ kind: "all" });
    } else if (part.match(/^COST\(/i)) {
      actions.push({ kind: "noop" });
    } else {
      const scalarMatch = part.match(/^(\w+)\s*(\+\+|--|\+=|-=|=)/);
      if (scalarMatch) {
        actions.push({ kind: "stateVar", stateVarName: scalarMatch[1] });
      } else {
        actions.push({ kind: "all" });
      }
    }
  }

  return actions;
}

// Routing destinations (RELEASE's conditional `routing` / `probabilisticRouting`
// branches, plus `defaultQueueName` and loop-guard `exitQueueName`) pick a queue
// dynamically at runtime — the literal effect string never names it, so
// compileEffectImpactTemplate can't see it. Without marking every statically-known
// candidate destination dirty here, a C-event waiting on one of those queues can be
// skipped by the dirty-set filter even though a routed entity just landed there.
/** @param {Record<string, any>} event */
function compileEventImpactTemplate(event) {
  const template = compileEffectImpactTemplate(event.effect);
  /** @type {any[]} */
  const destinationQueues = [];
  for (const branch of event.routing || []) {
    if (branch?.queueName) destinationQueues.push(branch.queueName);
  }
  for (const branch of event.probabilisticRouting || []) {
    if (branch?.queueName) destinationQueues.push(branch.queueName);
  }
  if (event.defaultQueueName) destinationQueues.push(event.defaultQueueName);
  if (event.loopConfig?.exitQueueName) destinationQueues.push(event.loopConfig.exitQueueName);
  if (destinationQueues.length > 0) {
    template.push({ kind: "queueOnly", queueNames: destinationQueues });
  }
  return template;
}

/**
 * @param {Record<string, any>[]} template
 * @param {Record<string, any>} event
 * @param {Record<string, any>} ctx
 */
function deriveDirtyFromTemplate(template, event, ctx) {
  const dirty = createDirtySet();
  const currentCustomer = () => {
    const custId = ctx._lastCustId ?? event?._contextCustId;
    return custId != null ? findEntityById(ctx.index ?? null, ctx.entities, custId) : null;
  };
  const currentServer = () => {
    const srvId = ctx._lastSrvId ?? event?._contextSrvId;
    return srvId != null ? findEntityById(ctx.index ?? null, ctx.entities, srvId) : null;
  };

  for (const action of template || []) {
    switch (action.kind) {
      case "arrive":
        markDirtyQueue(dirty, action.typeName);
        markDirtyQueue(dirty, action.queueName);
        break;
      case "assign":
        markDirtyQueue(dirty, action.queueName);
        markDirtyResource(dirty, action.resourceName);
        break;
      case "complete": {
        const customer = currentCustomer();
        const server = currentServer();
        markDirtyBuiltin(dirty, "served");
        markDirtyQueue(dirty, customer?.type);
        markDirtyQueue(dirty, customer?.lastQueue || customer?.queue);
        markDirtyResource(dirty, server?.type);
        break;
      }
      case "release": {
        const customer = currentCustomer();
        markDirtyResource(dirty, action.resourceName);
        markDirtyQueue(dirty, customer?.type);
        markDirtyQueue(dirty, customer?.lastQueue || customer?.queue);
        markDirtyQueue(dirty, action.targetQueue);
        break;
      }
      case "releaseCoseized": {
        const customer = currentCustomer();
        action.resourceNames.forEach((/** @type {any} */ resourceName) => markDirtyResource(dirty, resourceName));
        markDirtyQueue(dirty, customer?.type);
        markDirtyQueue(dirty, customer?.lastQueue || customer?.queue);
        markDirtyQueue(dirty, action.targetQueue);
        break;
      }
      case "renege": {
        const customer = currentCustomer();
        markDirtyBuiltin(dirty, "reneged");
        markDirtyQueue(dirty, customer?.type);
        markDirtyQueue(dirty, customer?.lastQueue || customer?.queue || action.queueHint);
        break;
      }
      case "coseize":
        markDirtyQueue(dirty, action.queueName);
        action.resourceNames.forEach((/** @type {any} */ resourceName) => markDirtyResource(dirty, resourceName));
        break;
      case "match":
      case "queueOnly":
        action.queueNames.forEach((/** @type {any} */ queueName) => markDirtyQueue(dirty, queueName));
        break;
      case "preempt": {
        const customer = currentCustomer();
        markDirtyResource(dirty, action.resourceName);
        markDirtyQueue(dirty, customer?.type);
        markDirtyQueue(dirty, customer?.lastQueue || customer?.queue);
        break;
      }
      case "resourceOnly":
        markDirtyResource(dirty, action.resourceName);
        break;
      case "stateVar":
        markDirtyStateVar(dirty, action.stateVarName);
        break;
      case "all":
        dirty.all = true;
        break;
      default:
        break;
    }
  }

  if (event?.type === "SHIFT_CHANGE" || event?.type === "FAILURE" || event?.type === "REPAIR" || event?.type === "TURNAROUND_END") {
    markDirtyResource(dirty, event.serverTypeName);
  }
  return dirty;
}

/** @param {Record<string, any>} entityType */
function getValidShiftSchedule(entityType) {
  if (!Array.isArray(entityType.shiftSchedule) || entityType.shiftSchedule.length === 0) return [];
  return entityType.shiftSchedule
    .filter(step => !step.when) // `when` entries are handled separately (see getShiftWhenEntries) — never time-anchored
    .map(step => ({
      time: parseFloat(step.time ?? step.startTime ?? 0),
      capacity: parseInt(step.capacity, 10),
    }))
    .filter(step => Number.isFinite(step.time) && Number.isInteger(step.capacity) && step.capacity > 0)
    .sort((a, b) => a.time - b.time);
}

// Condition-triggered shift entries — `{ when: <predicate>, capacity: N }`.
// Index 0 is always time-anchored by construction/validation (V14/V48), so it's
// never a `when` entry — no special-casing needed here beyond the `step.when` filter.
// Preserves original array index for stable id/priority assignment.
/** @param {Record<string, any>} entityType */
function getShiftWhenEntries(entityType) {
  if (!Array.isArray(entityType.shiftSchedule) || entityType.shiftSchedule.length === 0) return [];
  /** @type {Record<string, any>[]} */
  const entries = [];
  entityType.shiftSchedule.forEach((step, index) => {
    if (!step.when) return;
    const capacity = parseInt(step.capacity, 10);
    if (!Number.isInteger(capacity) || capacity <= 0) return;
    entries.push({ index, when: step.when, capacity });
  });
  return entries;
}

/** @param {Record<string, any>} model */
function modelWithShiftInitialCapacity(model) {
  return {
    ...model,
    entityTypes: (model.entityTypes || []).map((/** @type {any} */ entityType) => {
      if (entityType.role !== "server") return entityType;
      const resolved = resolveSchedulePattern(entityType.schedulePattern);
      const pattern = getPatternInitialCapacity(resolved.pattern, model.epoch, model.timeUnit);
      if (pattern != null) {
        return { ...entityType, count: pattern, schedulePattern: resolved.pattern };
      }
      const schedule = getValidShiftSchedule(entityType);
      if (!schedule.length) return entityType;
      return { ...entityType, count: schedule[0].capacity };
    }),
  };
}

// Compile any B-event/C-event schedule using dist:"SchedulePattern" into a
// cyclic, Piecewise-equivalent periods list, stashed on distParams._compiled.
// Runs once per buildEngine() call (piggybacking on the same
// _runtimeModelCache memoization modelWithShiftInitialCapacity already
// relies on) — a B-event's self-chaining arrival sampler needs the active
// period at arbitrary future clock values, not just at FEL-build time, so
// this precomputes the lookup table rather than re-running the week-
// expansion loop on every single arrival sample. See schedule-pattern.js's
// compileArrivalRatePeriods for the rate-conversion/closed-period design.
/** @param {Record<string, any>} model */
function compileSchedulePatternDistributions(model) {
  /** @type {string[]} */
  const warnings = [];
  const compileList = (/** @type {any[]} */ list) => (list || []).map((/** @type {any} */ s) => {
    if (normalizeDistributionName(s.dist) !== "SchedulePattern") return s;
    const { periods, cycleLength, warnings: w } = compileArrivalRatePeriods(
      s.distParams?.schedulePattern, model.epoch, model.timeUnit || "minutes"
    );
    warnings.push(...w);
    return { ...s, distParams: { ...(s.distParams || {}), _compiled: { periods, cycleLength } } };
  });
  return {
    model: {
      ...model,
      bEvents: (model.bEvents || []).map((/** @type {any} */ b) => ({ ...b, schedules: compileList(b.schedules) })),
      cEvents: (model.cEvents || []).map((/** @type {any} */ c) => ({ ...c, cSchedules: compileList(c.cSchedules) })),
    },
    warnings,
  };
}

/** @param {Record<string, any>} model */
function makeShiftChangeEvents(model) {
  return (model.entityTypes || [])
    .filter((/** @type {any} */ entityType) => entityType.role === "server")
    .flatMap((/** @type {any} */ entityType) => getValidShiftSchedule(entityType).map(step => ({
      id: `shift:${entityType.id || entityType.name}:${step.time}`,
      type: "SHIFT_CHANGE",
      name: `Shift change: ${entityType.name}`,
      scheduledTime: step.time,
      serverTypeName: entityType.name,
      newCapacity: step.capacity,
    })));
}

// Synthetic conditional-event-like objects for condition-triggered shift entries.
// These are merged into sortedCEvents (see buildEngine) so they go through the
// exact same Phase C scan/restart/dirty-filter loop as real C-events. `priority`
// is the entry's array index (ascending — lower index fires first when multiple
// become true at the same event, matching the existing "lower priority value
// fires first" convention used by real C-events: `ev.priority ?? 9999`, sorted
// ascending).
/** @param {Record<string, any>} model */
function makeShiftWhenEvents(model) {
  /** @type {Record<string, any>[]} */
  const events = [];
  for (const entityType of model.entityTypes || []) {
    if (entityType.role !== "server") continue;
    for (const entry of getShiftWhenEntries(entityType)) {
      events.push({
        id: `shift:${entityType.id || entityType.name}:${entry.index}`,
        name: `Shift change (when): ${entityType.name} #${entry.index}`,
        priority: entry.index,
        condition: entry.when,
        _isShiftWhen: true,
        _fired: false,
        entityTypeName: entityType.name,
        capacity: entry.capacity,
      });
    }
  }
  return events;
}

/** @param {Record<string, any>} model */
function makeRateChangeEvents(model) {
  /** @type {Record<string, any>[]} */
  const events = [];
  const addPeriods = (/** @type {any} */ ownerName, /** @type {any} */ dist, /** @type {any} */ distParams) => {
    const distName = normalizeDistributionName(dist);
    // SchedulePattern's periods live under _compiled (populated by
    // compileSchedulePatternDistributions, which runs before this — see
    // buildEngine's runtimeModel construction) rather than directly on
    // distParams.periods the way Piecewise stores them.
    const periods = distName === "Piecewise" ? getPiecewisePeriods(distParams)
      : distName === "SchedulePattern" ? (distParams?._compiled?.periods || [])
      : null;
    if (!periods) return;
    for (const period of periods.slice(1)) {
      const startTime = parseFloat(period.startTime ?? period.time);
      if (!Number.isFinite(startTime)) continue;
      events.push({
        id: `rate:${ownerName}:${startTime}`,
        type: "RATE_CHANGE",
        name: `Rate change: ${ownerName}`,
        sourceName: ownerName,
        scheduledTime: startTime,
      });
    }
  };

  for (const bEvent of model.bEvents || []) {
    (bEvent.schedules || []).forEach((/** @type {any} */ schedule, /** @type {any} */ index) =>
      addPeriods(`${bEvent.name || bEvent.id} schedule ${index + 1}`, schedule.dist, schedule.distParams));
  }
  for (const cEvent of model.cEvents || []) {
    (cEvent.cSchedules || []).forEach((/** @type {any} */ schedule, /** @type {any} */ index) =>
      addPeriods(`${cEvent.name || cEvent.id} cSchedule ${index + 1}`, schedule.dist, schedule.distParams));
  }
  return events;
}

/**
 * @param {Record<string, any>} model
 * @param {any} rng
 * @param {any} streamRegistry
 */
function makeFailureEvents(model, rng, streamRegistry) {
  /** @type {Record<string, any>[]} */
  const events = [];
  for (const entityType of model.entityTypes || []) {
    if (entityType.role !== "server") continue;
    const mtbfDist = entityType.mtbfDist || entityType.failureDist;
    const mtbfParams = entityType.mtbfDistParams || entityType.failureDistParams;
    const mttrDist = entityType.mttrDist || entityType.repairDist;
    const mttrParams = entityType.mttrDistParams || entityType.repairDistParams;
    if (!mtbfDist || !mtbfParams) continue;

    const serverName = entityType.name;
    const scope = entityType.failureScope || "unit";
    const instanceCount = Math.max(1, parseInt(entityType.count, 10) || 1);

    if (scope === "pool") {
      const ctx = { streamName: `mtbf:${serverName}`, streamRegistry };
      let t = sample(mtbfDist, mtbfParams, rng, null, ctx);
      const maxTime = 100000;
      let count = 0;
      while (t < maxTime && count < 1000) {
        events.push({
          id: `fail:${serverName}:${t.toFixed(4)}`,
          type: "FAILURE",
          name: `Failure: ${serverName}`,
          serverTypeName: serverName,
          scheduledTime: t,
          mttrDist,
          mttrParams,
          failureScope: "pool",
        });
        const repairTime = t + sample(mttrDist, mttrParams, rng, null, { streamName: `mttr:${serverName}`, streamRegistry });
        events.push({
          id: `repair:${serverName}:${repairTime.toFixed(4)}`,
          type: "REPAIR",
          name: `Repair: ${serverName}`,
          serverTypeName: serverName,
          scheduledTime: repairTime,
          failureScope: "pool",
        });
        // MTBF is operating time between failures, so it runs from the end of
        // the repair (as unit scope does at REPAIR) — not from the previous
        // failure's start, which let a pool fail again while still down.
        t = repairTime + sample(mtbfDist, mtbfParams, rng, null, { streamName: `mtbf:${serverName}`, streamRegistry });
        count++;
      }
    } else {
      for (let idx = 0; idx < instanceCount; idx++) {
        const instanceName = `${serverName}:${idx + 1}`;
        const t = sample(mtbfDist, mtbfParams, rng, null, { streamName: `mtbf:${instanceName}`, streamRegistry });
        events.push({
          id: `fail:${instanceName}:${t.toFixed(4)}`,
          type: "FAILURE",
          name: `Failure: ${serverName} #${idx + 1}`,
          serverTypeName: serverName,
          serverIndex: idx,
          scheduledTime: t,
          mttrDist,
          mttrParams,
          failureScope: "unit",
        });
      }
    }
  }
  return events;
}

// ── resolveInlineSchedules ────────────────────────────────────────────────────
//
// Merges external schedule data (from the model_schedules table) into bEvent
// schedule entries that carry a scheduleRef UUID.
//
// This is a pure function — no mutations, no side-effects.
// Backward-compatible: when schedulesMap is empty / not provided the model is
// returned unchanged and all existing callers continue to work.
//
// schedulesMap shape:
//   { "<uuid>": { eventId, rows }, "<uuid>:<eventId>": { eventId, rows }, ... }
// The compound "<uuid>:<eventId>" key is preferred for multi-event schedules so
// each bEvent gets its own rows; the plain "<uuid>" key is the single-event fallback.
/**
 * @param {Record<string, any>} model
 * @param {Record<string, any>} [schedulesMap]
 */
export function resolveInlineSchedules(model, schedulesMap = {}) {
  if (!schedulesMap || Object.keys(schedulesMap).length === 0) return model;
  return {
    ...model,
    bEvents: (model.bEvents || []).map((/** @type {any} */ be) => ({
      ...be,
      schedules: (be.schedules || []).map((/** @type {any} */ s) => {
        if (!s.scheduleRef) return s;                              // no ref — leave as-is
        // Always prefer schedulesMap when scheduleRef is present so updated named-schedule rows
        // override any stale inline rows[] left from a prior import.
        // Prefer compound key (multi-event schedule), fall back to plain uuid
        const resolved = schedulesMap[`${s.scheduleRef}:${be.id}`] ?? schedulesMap[s.scheduleRef];
        if (!resolved) return s;                                   // ref not found — 0 arrivals
        // Only overwrite when the schedule has no rows yet — idempotent
        if (s.rows && s.rows.length > 0) return s;
        return { ...s, rows: resolved.rows ?? [] };
      }),
    })),
  };
}

// Cache the resolved runtimeModel across engine instances that share the same
// model+schedulesMap references (all reps in a persistent worker). The WeakMap
// key is the raw model object so entries are GC'd when the model is released.
const _runtimeModelCache = new WeakMap();

/**
 * @param {Record<string, any>} model
 * @param {number} seed
 * @param {number} [warmupPeriod]
 * @param {number|null} [maxSimTime]
 * @param {any} [terminationCondition]
 * @param {number} [maxCycles]
 * @param {number} [maxCPasses]
 * @param {boolean} [collectTimeSeries]
 * @param {any} [registry]
 * @param {Record<string, any>} [options]
 */
export function buildEngine(model, seed, warmupPeriod = 0, maxSimTime = null, terminationCondition = null, maxCycles = 5000, maxCPasses = 5000, collectTimeSeries = false, registry = nullRegistry, options = {}) {
  const engineOptions = options || {};
  const schedulesMap = engineOptions.schedulesMap;
  // Resolve external schedule references before any processing.
  // When options.schedulesMap is provided, inline rows[] are merged from the
  // model_schedules table. Falls back to inline rows if no map is provided.
  /** @type {Record<string, any>} */
  let runtimeModel;
  /** @type {string[]} */
  let _patternWarnings;
  const _cached = _runtimeModelCache.get(model);
  if (_cached && _cached.schedulesMap === schedulesMap) {
    runtimeModel = _cached.runtimeModel;
    _patternWarnings = _cached.patternWarnings;
  } else {
    const resolvedModel = resolveInlineSchedules(model, schedulesMap);
    const shiftResolved = modelWithShiftInitialCapacity(applyEntityInheritance(/** @type {any} */ (resolvedModel)));
    const { model: patternCompiled, warnings: patternWarnings } = compileSchedulePatternDistributions(shiftResolved);
    runtimeModel = patternCompiled;
    _patternWarnings = patternWarnings;
    _runtimeModelCache.set(model, { schedulesMap, runtimeModel, patternWarnings });
  }
  // ── Seeded PRNG — all sampling in this engine instance uses this rng ──────
  const rng = mulberry32(seed);
  const streamRegistry = createStreamRegistry(seed);
  let _warmupComplete = false;
  let _terminationConditionMet = false;
  let _phaseCTruncated = false;
  let _cycleLimitReached = false;
  // Per-replication C-event scan cap (run admission passes 2× the tier's
  // maxScans). The pre-run estimate is only a guide, so this is what actually
  // bounds a run whose estimate was too low. null/0 = no cap.
  const maxCEventScans = Number(engineOptions.maxCEventScans) > 0 ? Number(engineOptions.maxCEventScans) : null;
  let _scanLimitReached = false;
  let _excludedCount = 0;
  let _statsResetTime = 0;
  let _purgePhase = false;
  /** @type {number|null} */
  let _purgeStartedAt = null;
  const purgeConfig = engineOptions.purgePeriod || {};
  const purgeEnabled = !!purgeConfig.enabled;
  const maxPurgeTime = purgeConfig.maxPurgeTime || Math.min(2 * (maxSimTime || 500), 5000);
  // collectTrace=false (batch mode) skips per-cycle trace entry construction and
  // the final trace build — purely observational output that batch paths discard.
  const collectTrace = engineOptions.collectTrace !== false;
  // entityDetail=false (batch reps ≥ 1) builds entitySummaryCompact in the worker
  // instead of cloning every entity object, reducing structured-clone payload size.
  const entityDetail = engineOptions.entityDetail !== false;
  /** @type {string[]} */
  const warnings = [];
  warnings.push(..._patternWarnings);

  // ── Per-queue metrics (F11.4): blockingCount, balkCount per queue name ───────
  /** @type {Record<string, any>} */
  const _perQueue = {};
  const incQueueMetric = (/** @type {string} */ qName, /** @type {string} */ field) => {
    if (!_perQueue[qName]) _perQueue[qName] = { blockingCount: 0, balkCount: 0 };
    _perQueue[qName][field]++;
  };

  // ── Quantity (B1): entity types may name one numeric attribute as their
  // quantity (`quantityAttr`, e.g. "volume"). When any type does, results also
  // accumulate that attribute alongside the existing counts (servedQuantity,
  // quantityInSystem, per-queue/resource/outcome/journey quantities). The
  // value is read from the entity's current attributes when it's measured.
  /** @type {Map<string, string>} */
  const _quantityAttrByType = new Map();
  for (const et of runtimeModel.entityTypes || []) {
    if (et?.role === "server" || !et?.name) continue;
    const attr = typeof et.quantityAttr === "string" ? et.quantityAttr.trim() : "";
    if (attr) _quantityAttrByType.set(String(et.name).trim().toLowerCase(), attr);
  }
  const quantityEnabled = _quantityAttrByType.size > 0;
  /** @type {Map<any, string|undefined>} */
  const _quantityAttrByRawType = new Map();
  /** @param {any} e @returns {number} */
  const qtyOf = (e) => {
    if (!e || e.role === "server") return 0;
    let attr = _quantityAttrByRawType.get(e.type);
    if (attr === undefined && !_quantityAttrByRawType.has(e.type)) {
      attr = _quantityAttrByType.get(String(e.type || "").trim().toLowerCase());
      _quantityAttrByRawType.set(e.type, attr);
    }
    // A matched pair or a batch carries what went into it. Its attributes were
    // copied from its members, so until the model sets the quantity attribute on
    // the group itself, the attribute still shows one member's value.
    if (!attr) return e._quantity || 0;
    if (e._quantity != null && e.attrs?.[attr] === e._quantityCopied) return e._quantity;
    const v = Number(e.attrs?.[attr]);
    return Number.isFinite(v) ? v : 0;
  };
  /** @param {number} v */
  const roundQty = (v) => +v.toFixed(4);

  // ── Event fire counts: how many times each B/C-event has fired ─────────────
  /** @type {Record<string, number>} */
  const _eventCounts = {};
  // Raw C-event firings, kept separately because one DELAY firing can start
  // many entities — _eventCounts counts entities started (see fireCEvent).
  /** @type {Record<string, number>} */
  const _cEventFirings = {};
  // Counts already reached when warm-up ended (see the WARMUP event).
  /** @type {Record<string, number>} */
  const _eventCountsAtReset = {};
  /** @type {Record<string, number>} */
  const _cEventFiringsAtReset = {};
  const incEventCount = (/** @type {any} */ id, /** @type {number} */ n = 1, /** @type {boolean} */ isCEvent = false) => {
    if (!id) return;
    _eventCounts[id] = (_eventCounts[id] || 0) + n;
    if (isCEvent) _cEventFirings[id] = (_cEventFirings[id] || 0) + 1;
  };
  const _runtimeMetrics = {
    eventsProcessed: 0,
    cEventScans: 0,
    cEventsFired: 0,
    entitiesCreated: 0,
    /** @type {Record<string, number>} */
    maxQueueLengthByQueue: {},
    maxFutureEventListSize: 0,
  };
  let _cycleCount = 0;

  // ── Structured trace ─────────────────────────────────────────────────────
  // Monotonically increasing sequence index for ordering trace entries.
  // Trace is observational only — never mutates state, entities, or fel.
  let _traceSeq = 0;
  const nextSeq = () => ++_traceSeq;

  // Structured state-variable change log (see phases.js recordStateChange).
  // Observational only — records { time, variable, from, to, sourceEventId,
  // sourceEventName, phase } for every SET / ROUND_ROBIN / scalar-shorthand
  // write, in chronological order. Exposed on the run result and per-step.
  /** @type {any[]} */
  const _stateChanges = [];

  // Core structured trace emitter. Returns a trace entry with all required
  // phase/A fields populated. Callers add phase-specific payload fields.
  const _trace = (/** @type {any} */ phase, extra = {}) => ({
    phase,
    time: clock,
    seq: nextSeq(),
    ...extra,
  });

  const makeTraceEntry = (/** @type {any} */ phase, extra = {}) => _trace(phase, extra);
  const noteQueueDepth = (/** @type {any} */ queueName) => {
    if (!queueName) return;
    // Servers never join queues via markEntityWaiting, so the index bucket
    // for a queue name is already customer/batch-only — no role filter needed.
    const depth = (indexBucket(queueIndex, queueName) || []).length;
    const currentMax = _runtimeMetrics.maxQueueLengthByQueue[queueName] || 0;
    if (depth > currentMax) {
      _runtimeMetrics.maxQueueLengthByQueue[queueName] = depth;
    }
  };
  const noteEntityCreated = (/** @type {any} */ entity) => {
    _runtimeMetrics.entitiesCreated++;
    if (entity?.queue) noteQueueDepth(entity.queue);
  };
  const noteFelSize = () => {
    if (fel.length > _runtimeMetrics.maxFutureEventListSize) {
      _runtimeMetrics.maxFutureEventListSize = fel.length;
    }
  };

  // ── Initialise scalar state ───────────────────────────────────────────────
  /** @type {Record<string, any>} */
  const state = { __served: 0, __reneged: 0, __completedSinceSample: 0 };
  for (const sv of runtimeModel.stateVariables || []) {
    try   { state[sv.name] = JSON.parse(sv.initialValue); }
    catch { state[sv.name] = sv.initialValue; }
  }
  // Container/level resources (G21)
  for (const ct of runtimeModel.containerTypes || []) {
    const cap  = isFinite(parseFloat(ct.capacity)) ? parseFloat(ct.capacity) : Infinity;
    const init = Math.min(Math.max(parseFloat(ct.initialLevel) || 0, 0), cap);
    state[`__container_${ct.id}`]         = init;
    state[`__containerCap_${ct.id}`]      = cap;
    state[`__containerMin_${ct.id}`]      = init;
    state[`__containerMax_${ct.id}`]      = init;
    state[`__containerStatMin_${ct.id}`]  = init;
    state[`__containerStatMax_${ct.id}`]  = init;
    state[`__containerIntegral_${ct.id}`] = 0;
    state[`__containerPrev_${ct.id}`]     = 0;
  }

  // ── Entity pool ───────────────────────────────────────────────────────────
  let _seq = 0;
  const nextId = () => ++_seq;

  let entities = createServerEntities(
    runtimeModel.entityTypes || [],
    (attrDefs) => sampleAttrs(attrDefs, rng),
    rng
  );
  // Assign IDs to pre-created servers
  for (const e of entities) e.id = nextId();
  _runtimeMetrics.entitiesCreated += entities.length;

  // ── Queue index ───────────────────────────────────────────────────────────
  // Incrementally-maintained waiting-queue membership index (see entities.js
  // for chokepoint details). Pruning never invalidates it — pruneStaleEntities
  // only ever removes done/reneged entities, which are by definition never in
  // a waiting bucket — so no rebuild is needed after a prune sweep.
  const queueIndex = createQueueIndex();
  // `entities` at this point (post createServerEntities, pre-arrivals) contains
  // only servers, so this seeds the server roster used by idleOf/busyOf/etc.
  queueIndex.servers.push(...entities);
  for (const srv of entities) indexTrackEntity(queueIndex, srv);

  // ── Terminal-entity accumulator ──────────────────────────────────────────
  // Post-warmup done/reneged entities are swept out of `entities` (see
  // pruneStaleEntities below) so hot-path scans stay bounded by live
  // population, not cumulative throughput. Stats readers (snap/getSummary/
  // computeWaitDist etc.) read entities.concat(_completed) so end-of-run and
  // snapshot numbers are unaffected by when a sweep happened to run.
  /** @type {Record<string, any>[]} */
  let _completed = [];
  // Test-only cross-check of queueIndex.inSystem against a full scan each cycle.
  const verifyInSystemCounter = engineOptions._verifyInSystemCounter === true;
  const allEntitiesForStats = () => (_completed.length ? entities.concat(_completed) : entities);
  // Running tallies over _completed for the snapshot/time-series code. Swept
  // entities are terminal and never change again, so their contribution to
  // byType/byQueue totals is fixed — folding it in here keeps sampleLive()/snap()
  // O(live entities) instead of O(every entity created so far), which made
  // chart collection O(N²) per run.
  const _completedAgg = {
    /** @type {Record<string, number>} */ totalByType: {},
    /** @type {Record<string, number>} */ liteQueueTotal: {},   // keyed by queue || lastQueue (sampleLive)
    /** @type {Record<string, number>} */ seenByQueue: {},      // queue === q || lastQueue === q (snap)
    /** @type {Record<string, number>} */ renegedByQueue: {},
    /** @type {Record<string, number>} */ balkedByQueue: {},
  };
  const foldCompleted = (/** @type {Record<string, any>} */ e) => {
    const agg = _completedAgg;
    if (e.type) agg.totalByType[e.type] = (agg.totalByType[e.type] || 0) + 1;
    if (e.role === "server") return;
    const liteQ = e.queue || e.lastQueue;
    if (liteQ) agg.liteQueueTotal[liteQ] = (agg.liteQueueTotal[liteQ] || 0) + 1;
    const seen = e.queue && e.lastQueue && e.queue !== e.lastQueue ? [e.queue, e.lastQueue] : [e.queue || e.lastQueue].filter(Boolean);
    for (const q of seen) {
      agg.seenByQueue[q] = (agg.seenByQueue[q] || 0) + 1;
      if (e.status === "reneged") agg.renegedByQueue[q] = (agg.renegedByQueue[q] || 0) + 1;
    }
    if (e.status === "balked" && e.terminalQueue) agg.balkedByQueue[e.terminalQueue] = (agg.balkedByQueue[e.terminalQueue] || 0) + 1;
  };
  // Below this many live entities, a sweep isn't worth its own O(live) cost.
  // Kept low (rather than the old 1,000) so `entities` tracks live population
  // instead of sawtoothing up to a high ceiling between sweeps — that ceiling
  // is what hot-path scans over `entities` pay for on every cycle, not the
  // sweep itself. PRUNE_INTERVAL_CYCLES is left unchanged: it's what actually
  // gates how often the O(live) sweep (and its FEL filter pass) runs, and on
  // long sustained-high-population runs (e.g. the refugee-displacement-
  // corridor benchmark) lowering it too multiplies that O(live) cost far more
  // than the smaller ceiling saves — measured as a net regression when tried.
  const PRUNE_MIN_LIVE = 64;
  // Cheap periodic trigger — checking "what fraction is terminal" before
  // deciding to sweep would itself be an O(N) scan, defeating the purpose.
  const PRUNE_INTERVAL_CYCLES = 500;
  const pruneStaleEntities = (/** @type {{ intoAccumulator: boolean }} */ { intoAccumulator }) => {
    const { entities: kept, fel: keptFel, removed } = pruneTerminalEntities(entities, fel);
    entities = kept;
    fel = keptFel;
    for (const e of removed) {
      indexUntrackEntity(queueIndex, e);
      if (intoAccumulator) { _completed.push(e); foldCompleted(e); }
    }
    return removed;
  };

  // Lightweight per-resource utilisation streak tracking
  /** @type {Record<string, any>} */
  const _utilStreaks = {};
  for (const srv of entities) {
    if (srv.role === "server" && !_utilStreaks[srv.type]) {
      _utilStreaks[srv.type] = { highStart: null, maxHigh: 0, zeroStart: null, maxZero: 0 };
    }
  }

  // Starvation (H5/H9, live L2/L4): server-time spent idle while a queue the
  // server type serves has work waiting. Which queues a type serves comes
  // from the model's plain ASSIGN(Queue|CustomerType, ServerType) effects;
  // skill-filtered, ANY, container-gated and entity-filtered assigns are left
  // out, since an idle server there may legitimately be unable to take the
  // waiting work (it may be another class's, or the container empty). Accounted at every
  // clock advance from the index's O(1) idle/queue counts.
  /** @type {Map<string, string[]>} server type → queue names it serves */
  const _starveQueues = new Map();
  {
    const norm = (/** @type {any} */ v) => String(v ?? "").trim().toLowerCase();
    const queues = runtimeModel.queues || [];
    for (const ce of runtimeModel.cEvents || []) {
      if (hasConditionDefinition(ce.entityFilter)) continue;
      for (const { macro, args } of macroCalls(ce.effect)) {
        if (String(macro).toUpperCase() !== "ASSIGN" || args.length < 2) continue;
        const extra = args.slice(2).map(a => String(a).trim());
        // Skill, SCAN[:N], PREEMPT, or a Container:amount guard.
        if (extra.some(a => /^"|^Entity\./i.test(a) || /^(SCAN|PREEMPT)\b/i.test(a) || /^[A-Za-z_]\w*\s*:/.test(a))) continue;
        const sType = norm(args[1]);
        if (!sType || sType === "any") continue;
        const target = norm(args[0]);
        const byName = queues.filter((/** @type {any} */ q) => norm(q.name) === target);
        const served = byName.length ? byName : queues.filter((/** @type {any} */ q) => norm(q.customerType) === target);
        if (!served.length) continue;
        const list = _starveQueues.get(sType) || [];
        for (const q of served) if (!list.includes(q.name)) list.push(q.name);
        _starveQueues.set(sType, list);
      }
    }
  }
  /** @type {Map<string, { serverTime: number, since: number|null, maxStretch: number }>} */
  const _starvation = new Map([..._starveQueues.keys()].map(t => [t, { serverTime: 0, since: null, maxStretch: 0 }]));
  // The state now (after the last C-phase) held from `from` until `to`.
  const accountStarvation = (/** @type {number} */ from, /** @type {number} */ to) => {
    if (!_starvation.size || !(to > from)) return;
    for (const [sType, acc] of _starvation) {
      const idle = serverCountsOfType(queueIndex, sType).idle;
      let starving = false;
      if (idle > 0) {
        for (const qName of /** @type {string[]} */ (_starveQueues.get(sType))) {
          const bucket = indexBucket(queueIndex, qName);
          if (bucket && bucket.length > 0) { starving = true; break; }
        }
      }
      if (starving) {
        acc.serverTime += idle * (to - from);
        if (acc.since == null) acc.since = from;
      } else if (acc.since != null) {
        acc.maxStretch = Math.max(acc.maxStretch, from - acc.since);
        acc.since = null;
      }
    }
  };

  const helpers = () => makeHelpers(entities, runtimeModel, queueIndex);
  const createServerEntity = (/** @type {any} */ serverTypeName, arrivalTime = clock) => {
    const match = (/** @type {any} */ a, /** @type {any} */ b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
    const entityType = (runtimeModel.entityTypes || []).find((/** @type {any} */ et) => et.role === "server" && match(et.name, serverTypeName));
    if (!entityType) return null;
    const created = {
      id: nextId(),
      type: entityType.name.trim(),
      role: "server",
      status: "idle",
      attrs: sampleAttrs(entityType.attrDefs || entityType.attrs, rng),
      arrivalTime,
      stages: [],
      _starvationStart: clock,
    };
    noteEntityCreated(created);
    return created;
  };
  // sortedCEvents is built once per buildEngine() call (i.e. once per run, not
  // rebuilt per step()) — so `_fired` flags stored directly on synthetic shift-when
  // event objects persist correctly across the whole run.
  /** @type {Record<string, any>[]} */
  const sortedCEvents = (runtimeModel.cEvents || []).slice()
    .concat(makeShiftWhenEvents(runtimeModel))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => (a.priority ?? 9999) - (b.priority ?? 9999))
    .map((/** @type {any} */ event) => event._isShiftWhen ? {
      ...event,
      _compiledCondition: compilePredicate(event.condition),
      _conditionDeps: getPredicateDependencies(event.condition),
    } : {
      ...event,
      _compiledCondition: compilePredicate(event.condition),
      _conditionDeps: getPredicateDependencies(event.condition),
      _effectImpactTemplate: compileEventImpactTemplate(event),
    });
  const enableFilteredPhaseC = sortedCEvents.length >= 8;
  /** @type {Map<any, any>|null} */
  const bEventImpactTemplates = enableFilteredPhaseC
    ? new Map((runtimeModel.bEvents || []).map((/** @type {any} */ event) => [event.id, compileEventImpactTemplate(event)]))
    : null;
  // What actually changed since the last look, as recorded by the queue index.
  if (enableFilteredPhaseC) queueIndex.touched = { queues: new Set(), resources: new Set(), builtins: new Set() };
  const takeTouched = (/** @type {DirtySet} */ dirty) => {
    const touched = queueIndex.touched;
    if (!touched) return;
    for (const q of touched.queues) dirty.queues.add(q);
    for (const r of touched.resources) dirty.resources.add(r);
    for (const b of touched.builtins) dirty.builtins.add(b);
    touched.queues.clear();
    touched.resources.clear();
    touched.builtins.clear();
  };
  const compiledTerminationCondition = terminationCondition ? compilePredicate(terminationCondition) : null;
  /** @type {Record<string, any>} */
  const predicateState = {
    currentEntity: /** @type {any} */ (null),
    helpers: /** @type {any} */ (null),
    entities,
    model: runtimeModel,
    scalars: state,
    get clock() { return clock; },
    get __served() { return state.__served ?? 0; },
    get __reneged() { return state.__reneged ?? 0; },
    get __loopCount() { return state.__loopCount ?? 0; },
  };
  const usePredicateState = (/** @type {any} */ helpers, /** @type {any} */ currentEntity = null) => {
    predicateState.helpers = helpers;
    predicateState.currentEntity = currentEntity;
    predicateState.entities = entities;
    return predicateState;
  };

  // ── Snapshot ──────────────────────────────────────────────────────────────
  function snap(/** @type {any} */ clock) {
    const h = makeHelpers(entities, runtimeModel, queueIndex);
    // Live entities are scanned; swept (terminal) ones come from _completedAgg,
    // so a snapshot costs O(live) rather than O(every entity created).
    const agg = _completedAgg;
    /** @type {Record<string, number>} */
    const liveTotalByType = {};
    /** @type {Record<string, number>} */
    const turnaroundByType = {};
    for (const e of entities) {
      liveTotalByType[e.type] = (liveTotalByType[e.type] || 0) + 1;
      if (e.status === "turnaround") turnaroundByType[e.type] = (turnaroundByType[e.type] || 0) + 1;
    }
    const types = [...new Set([...Object.keys(liveTotalByType), ...Object.keys(agg.totalByType)])];
    /** @type {Record<string, any>} */
    const byType = {};
    types.forEach((/** @type {any} */ t) => {
      byType[t] = {
        waiting: h.waitingOf(t).length,
        idle:    h.idleOf(t).length,
        // A server in turnaround (B4) is unavailable but carries no entity;
        // it counts as busy here, as it does in utilisation.
        busy:    h.busyOf(t).length + (turnaroundByType[t] || 0),
        failed:  h.failedOf(t).length,
        total:   (liveTotalByType[t] || 0) + (agg.totalByType[t] || 0),
      };
    });
    /** @type {Record<string, any>} */
    const byQueue = {};
    // Balked/blocked entities never actually joined a queue (that's the point of
    // balking), so they never get `.queue`/`.lastQueue` set to it — they're
    // attributed via `.terminalQueue` instead (set in entities.js discardFailedJoin).
    // Tally them in one pass rather than re-filtering per queue.
    /** @type {Record<string, number>} */
    const balkedByQueue = { ...agg.balkedByQueue };
    /** @type {Record<string, number>} */
    const seenByQueue = { ...agg.seenByQueue };
    /** @type {Record<string, number>} */
    const renegedByQueue = { ...agg.renegedByQueue };
    for (const e of entities) {
      if (e.role === "server") continue;
      if (e.status === "balked" && e.terminalQueue) {
        balkedByQueue[e.terminalQueue] = (balkedByQueue[e.terminalQueue] || 0) + 1;
      }
      const seen = e.queue && e.lastQueue && e.queue !== e.lastQueue ? [e.queue, e.lastQueue] : [e.queue || e.lastQueue].filter(Boolean);
      for (const q of seen) {
        seenByQueue[q] = (seenByQueue[q] || 0) + 1;
        if (e.status === "reneged") renegedByQueue[q] = (renegedByQueue[q] || 0) + 1;
      }
    }
    (runtimeModel.queues || []).forEach((/** @type {any} */ q) => {
      const qName = q.name;
      if (!qName) return;
      const waitingEntities = entities.filter((/** @type {any} */ e) => e.role !== "server" && e.queue === qName && e.status === "waiting");
      byQueue[qName] = {
        waiting: waitingEntities.length,
        total: seenByQueue[qName] || 0,
        reneged: renegedByQueue[qName] || 0,
        balked: balkedByQueue[qName] || 0,
        ...(quantityEnabled ? { quantityWaiting: roundQty(waitingEntities.reduce((sum, e) => sum + qtyOf(e), 0)) } : {}),
      };
    });
    // nextArrivals: maps each b-event id to its next scheduled time in the FEL.
    // Used by the Execute canvas to show countdowns on Source nodes.
    // FEL is already sorted; first occurrence of each id is the earliest.
    /** @type {Record<string, any>} */
    const nextArrivals = {};
    const _seen = new Set();
    for (const entry of fel) {
      if (entry.id && !_seen.has(entry.id)) {
        nextArrivals[entry.id] = entry.scheduledTime;
        _seen.add(entry.id);
      }
    }

    // Container level snapshot for canvas display
    /** @type {Record<string, any>} */
    const containers = {};
    for (const ct of runtimeModel.containerTypes || []) {
      containers[ct.id] = {
        level:    state[`__container_${ct.id}`] ?? 0,
        capacity: state[`__containerCap_${ct.id}`] ?? Infinity,
      };
    }

    return {
      clock:    clock || 0,
      served:   state.__served  || 0,
      reneged:  state.__reneged || 0,
      balked:   state.__balked  || 0,
      entities: entities.map(e => ({ ...e, attrs: { ...e.attrs } })),
      scalars:  Object.fromEntries(
        Object.entries(state).filter(([k]) => !k.startsWith("__"))
      ),
      byType,
      byQueue,
      nextArrivals,
      eventCounts: { ..._eventCounts },
      // ASSIGN … PREEMPT: servers each activity took from lower-ranked work.
      preemptTakes: state.__preemptTakes ? { ...state.__preemptTakes } : undefined,
      containers:  Object.keys(containers).length ? containers : undefined,
      felPreview:  fel.slice(0, 100).map(e => ({
        scheduledTime:   e.scheduledTime,
        name:            e.name || e.id,
        id:              e.id,
        isRenege:        e._isRenege || false,
        contextEntityId: e._contextCustId ?? null,
      })),
    };
  }

  // ── Lightweight snapshot for time-series collection ───────────────────────
  // One pass over the live entities per sample: the byType/byQueue counts
  // (same shape as snap()), work in progress and its quantity, and the waits
  // of stages that ended since the previous sample. Swept (terminal) entities
  // contribute only fixed totals, kept in _completedAgg.
  /** @param {number} sinceT @param {number} untilT */
  function sampleLive(sinceT, untilT) {
    /** @type {Record<string, any>} */
    const byType = {};
    /** @type {Record<string, any>} */
    const byQueue = {};
    /** @type {Record<string, { sum: number, n: number }>} */
    const recentWaits = {};
    let wip = 0;
    let wipQuantity = 0;
    for (const e of entities) {
      const t = e.type;
      if (t) {
        if (!byType[t]) byType[t] = { waiting: 0, idle: 0, busy: 0, failed: 0, total: 0 };
        byType[t].total++;
        if (e.status === "waiting") byType[t].waiting++;
        else if (e.status === "idle") byType[t].idle++;
        else if (e.status === "busy" || e.status === "serving" || e.status === "turnaround") byType[t].busy++;
        else if (e.status === "failed") byType[t].failed++;
      }
      if (e.role === "server") continue;
      if (e.queue || e.lastQueue) {
        const qName = e.queue || e.lastQueue;
        if (!byQueue[qName]) byQueue[qName] = quantityEnabled ? { waiting: 0, total: 0, quantityWaiting: 0 } : { waiting: 0, total: 0 };
        byQueue[qName].total++;
        if (e.status === "waiting") {
          byQueue[qName].waiting++;
          if (quantityEnabled) byQueue[qName].quantityWaiting += qtyOf(e);
        }
      }
      if (isInSystem(e)) {
        wip++;
        if (quantityEnabled) wipQuantity += qtyOf(e);
      }
      // Time-binned average wait (layered onto the time-series depth chart):
      // stage records are created when a stage ends, so bucketing on
      // serviceEndedAt picks each stage up exactly once, in the sample where
      // it became known. Stages are appended in end order, so walk back from
      // the newest and stop at the first that ended before this window.
      const stages = e.stages;
      if (stages && stages.length) {
        let first = stages.length;
        while (first > 0) {
          const endedAt = stages[first - 1].serviceEndedAt;
          if (endedAt != null && endedAt <= sinceT) break;
          first--;
        }
        for (let i = first; i < stages.length; i++) {
          const stage = stages[i];
          const clearedAt = stage.serviceEndedAt;
          if (clearedAt == null || clearedAt <= sinceT || clearedAt > untilT) continue;
          const qName = stage.queueName;
          if (!qName) continue;
          if (!recentWaits[qName]) recentWaits[qName] = { sum: 0, n: 0 };
          recentWaits[qName].sum += stageWaitAfterWarmup(stage);
          recentWaits[qName].n++;
        }
      }
    }
    // Swept (terminal) entities only ever add to totals — see _completedAgg.
    // Added after the live pass so key order matches a live-then-swept scan.
    for (const t in _completedAgg.totalByType) {
      if (!byType[t]) byType[t] = { waiting: 0, idle: 0, busy: 0, failed: 0, total: 0 };
      byType[t].total += _completedAgg.totalByType[t];
    }
    for (const qName in _completedAgg.liteQueueTotal) {
      if (!byQueue[qName]) byQueue[qName] = quantityEnabled ? { waiting: 0, total: 0, quantityWaiting: 0 } : { waiting: 0, total: 0 };
      byQueue[qName].total += _completedAgg.liteQueueTotal[qName];
    }
    if (quantityEnabled) for (const q of Object.values(byQueue)) q.quantityWaiting = roundQty(q.quantityWaiting);
    return { byType, byQueue, recentWaits, wip, wipQuantity };
  }

  // Grid mode: fold this cycle's completions and new stage waits into the
  // pending sample — the same values a per-cycle sample would have recorded
  // here (a stage counts only if its entity is still live, as the per-cycle
  // stage walk over `entities` would see it).
  function foldGridCycle() {
    _gridCompleted += state.__completedSinceSample || 0;
    state.__completedSinceSample = 0;
    for (const { entity, record } of _gridNewStages) {
      if (entity.role === "server" || queueIndex.byId.get(entity.id) !== entity) continue;
      const clearedAt = record.serviceEndedAt;
      if (clearedAt == null || clearedAt <= _lastTimeSeriesSampleT || clearedAt > clock) continue;
      const qName = record.queueName;
      if (!qName) continue;
      if (!_gridWaits[qName]) _gridWaits[qName] = { sum: 0, n: 0 };
      _gridWaits[qName].sum += stageWaitAfterWarmup(record);
      _gridWaits[qName].n++;
    }
    _gridNewStages = [];
    _lastTimeSeriesSampleT = clock;
    _gridPendingClock = clock;
  }

  // Grid mode: keep the pending cycle's sample if it is the last one at or
  // before a grid point, i.e. the next event comes after that point. State is
  // unchanged since that cycle ended, so it is read now.
  /** @param {number} nextTime */
  function flushGridSample(nextTime) {
    if (!gridTimes || _gridPendingClock == null || !_timeSeries) return;
    const c = _gridPendingClock;
    _gridPendingClock = null;
    while (_gridIdx < gridTimes.length && gridTimes[_gridIdx] < c) _gridIdx++;
    if (_gridIdx >= gridTimes.length || gridTimes[_gridIdx] >= nextTime) return;
    const sample = sampleLive(c, c);
    _timeSeries.push({ t: c, byType: sample.byType, byQueue: withQueueWaits(sample.byQueue, _gridWaits), ...timeSeriesLevels(sample), wip: sample.wip, completed: _gridCompleted });
    _gridWaits = {};
    _gridCompleted = 0;
  }

  // A time-series point's byQueue with each queue's waits since the previous
  // point attached. A queue whose waits were recorded but that no live entity
  // references any more (the last one through it moved on) still gets an
  // entry — otherwise those waits were dropped from the chart.
  /** @param {Record<string, any>} byQueueIn @param {Record<string, { sum: number, n: number }>} waits */
  function withQueueWaits(byQueueIn, waits) {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [qName, qData] of Object.entries(byQueueIn || {})) {
      const w = waits[qName];
      out[qName] = { ...qData, avgWait: w ? w.sum / w.n : null, waitN: w ? w.n : 0 };
    }
    for (const [qName, w] of Object.entries(waits)) {
      if (out[qName] || !w.n) continue;
      out[qName] = { waiting: 0, total: 0, ...(quantityEnabled ? { quantityWaiting: 0 } : {}), avgWait: w.sum / w.n, waitN: w.n };
    }
    return out;
  }

  // Container levels and quantity in system for a time-series point.
  /** @param {{ wipQuantity: number }} sample */
  function timeSeriesLevels(sample) {
    /** @type {Record<string, number> | null} */
    let byContainer = null;
    if (runtimeModel.containerTypes?.length) {
      byContainer = {};
      for (const ct of runtimeModel.containerTypes) byContainer[ct.id] = state[`__container_${ct.id}`] ?? 0;
    }
    return {
      ...(byContainer ? { byContainer } : {}),
      ...(quantityEnabled ? { quantityInSystem: roundQty(sample.wipQuantity) } : {}),
    };
  }

  // byType counts for server types only — what utilisation streaks and
  // schedule adherence read each cycle when the full sample is not taken.
  function serverTypeCounts() {
    serversOfType(queueIndex, "");  // (re)build the per-type buckets and counts if stale
    /** @type {Record<string, any>} */
    const byType = {};
    for (const list of /** @type {Map<string, Record<string, any>[]>} */ (queueIndex.serversByType).values()) {
      const t = list[0]?.type;
      if (!t) continue;
      const c = serverCountsOfType(queueIndex, t);
      byType[t] = { waiting: 0, idle: c.snapIdle, busy: c.snapBusy, failed: c.snapFailed, total: c.total + (_completedAgg.totalByType[t] || 0) };
    }
    return byType;
  }

  // ── Build initial FEL ─────────────────────────────────────────────────────
  let clock = 0;
  /** @type {Record<string, any>[]} */
  const log = [];
  /** @type {Record<string, any>[]|null} */
  const _timeSeries = collectTimeSeries ? [] : null; // null = disabled, zero overhead
  let _lastTimeSeriesSampleT = 0; // bucket start for the per-sample avgWait computed below

  // ── Grid sampling (batch runs) ────────────────────────────────────────────
  // Batch charts resample every replication's series onto N equal points over
  // [0, maxSimTime] (makeTimeSeriesAccumulator in ui/execute/executeHelpers.js),
  // reading the last sample at or before each point and summing the
  // waits/completions of every sample since the previous point. With
  // timeSeriesGridPoints set, the engine keeps exactly those samples — the last
  // cycle at or before each grid point — carrying the waits and completions
  // accumulated since the previous kept sample, so the batch chart is the
  // same while a replication holds ~N points instead of one per cycle.
  const gridPointCount = Number(engineOptions.timeSeriesGridPoints);
  const gridTimes = _timeSeries !== null && Number.isInteger(gridPointCount) && gridPointCount >= 2
    && Number.isFinite(maxSimTime) && /** @type {number} */ (maxSimTime) > 0
    ? Array.from({ length: gridPointCount }, (_, i) => (i / (gridPointCount - 1)) * /** @type {number} */ (maxSimTime))
    : null;
  let _gridIdx = 0;
  /** @type {number|null} */
  let _gridPendingClock = null;
  let _gridCompleted = 0;
  /** @type {Record<string, { sum: number, n: number }>} */
  let _gridWaits = {};
  /** @type {{ entity: Record<string, any>, record: Record<string, any> }[]} */
  let _gridNewStages = [];
  const _gridStageSink = (/** @type {Record<string, any>} */ entity, /** @type {Record<string, any>} */ record) => {
    _gridNewStages.push({ entity, record });
  };

  // G11 — WIP time-average tracking (Little's Law: avgWIP = ∫ WIP dt / T)
  let _wipIntegral = 0;
  let _lastWipSnapTime = 0;
  // Called as the clock reaches an event, before that event changes anything:
  // the count so far is the one that held since the previous event.
  const accountWip = () => {
    const dt = clock - _lastWipSnapTime;
    if (dt > 0) _wipIntegral += queueIndex.inSystem * dt;
    _lastWipSnapTime = clock;
  };

  // "9999" is the editors' and schema docs' placeholder time for a B-event that
  // another event schedules (service completions, patience timers).
  /** @type {Set<any>} */
  const scheduledByOthers = new Set([
    ...(runtimeModel.cEvents || []).flatMap((/** @type {any} */ c) => (c.cSchedules || []).map((/** @type {any} */ s) => s.eventId)),
    ...(runtimeModel.bEvents || []).flatMap((/** @type {any} */ b) => (b.schedules || []).map((/** @type {any} */ s) => s.eventId).filter((/** @type {any} */ id) => id !== b.id)),
  ]);
  /** @type {Record<string, any>[]} */
  let fel = (runtimeModel.bEvents || [])
    .map((/** @type {any} */ ev) => {
      let scheduledTime = parseFloat(ev.scheduledTime);
      if (!Number.isFinite(scheduledTime)) scheduledTime = 0;

      // For B-events whose self-schedule entry uses rows[]/times[] planned data,
      // advance the initial FEL entry to the first planned time so there is no
      // phantom arrival at t=0 with no attributes.
      let _scheduleRowAttrs = undefined;
      for (const sched of ev.schedules || []) {
        // eventId may be absent when scheduleRef was set without eventId (treat as self-referencing)
        // When scheduleRef is set, the schedule was resolved upstream — skip eventId matching
        if (sched.eventId != null && sched.eventId !== ev.id && !sched.scheduleRef) continue;
        const dp = sched.distParams || {};
        const rows = sched.rows ? sched.rows : (Array.isArray(dp.rows) ? dp.rows : null);
        const rawTimes = rows
          ? rows.map((/** @type {any} */ r) => Number(r.time))
          : (sched.times ? sched.times.map(Number) : (Array.isArray(dp.times) ? dp.times.map(Number) : []));
        const isScheduleDist = (sched.dist || "") === "Schedule" || rows || sched.times || dp.rows || dp.times;
        if (isScheduleDist && rawTimes.length > 0 && Number.isFinite(rawTimes[0])) {
          const schedKey = sched.eventId ?? ev.id;
          // Pre-advance: skip the phantom t=0 firing and start at the first planned time
          state[`__schedIdx_${schedKey}`] = 1;
          _scheduleRowAttrs = rows?.[0]?.attrs ?? null;
          state[`__schedRowAttrs_${schedKey}`] = _scheduleRowAttrs;
          scheduledTime = rawTimes[0];
        } else if (isScheduleDist) {
          // Schedule distribution detected but rows/times are empty (e.g. companion CSV not yet
          // imported). Push the event beyond any realistic sim horizon so no phantom arrival fires
          // at the model's default scheduledTime (often 0).
          scheduledTime = 1e9;
        }
        break;
      }

      return {
        ...ev,
        scheduledTime,
        ...(scheduledTime === 9999 && scheduledByOthers.has(ev.id) ? { _isPlaceholder: true } : {}),
        ...(_scheduleRowAttrs !== undefined ? {
          _scheduleRowAttrs,
          // rows[0] entity is planned for scheduledTime; set so ARRIVE() stores _plannedTime
          ...(_scheduleRowAttrs !== null ? { _plannedArrivalTime: scheduledTime } : {}),
        } : {}),
      };
    });

  // Inject FEL events from rate changes, shift changes (manual + weekly pattern),
  // and server failure schedules.
  /** @type {Record<string, any>[]} */
  const patternShiftEvents = [];
  /** @type {Set<string>} */
  const patternServerNames = new Set();
  for (const et of runtimeModel.entityTypes || []) {
    if (et.role !== "server") continue;
    if (!et.schedulePattern?.periods?.length) continue;
    patternServerNames.add(et.name);
    const { events, warnings: pw } = expandWeeklyPatternToEvents(
      et.schedulePattern,
      runtimeModel.epoch,
      // Shifts carry on through a purge period.
      maxSimTime != null && purgeEnabled ? maxSimTime + maxPurgeTime : maxSimTime,
      runtimeModel.timeUnit || "minutes"
    );
    for (const w of pw) warnings.push(w);
    let idx = 0;
    for (const ev of events) {
      patternShiftEvents.push({
        id: `pattern:${et.id || et.name}:${idx++}`,
        type: "SHIFT_CHANGE",
        name: `Shift change (pattern): ${et.name}`,
        scheduledTime: ev.time,
        serverTypeName: et.name,
        newCapacity: ev.capacity,
      });
    }
  }
  // Filter manual shift changes for entity types that use schedulePattern
  const manualShiftEvents = makeShiftChangeEvents(runtimeModel)
    .filter((/** @type {any} */ ev) => !patternServerNames.has(ev.serverTypeName));
  fel.push(...makeRateChangeEvents(runtimeModel), ...manualShiftEvents, ...patternShiftEvents, ...makeFailureEvents(runtimeModel, rng, streamRegistry));

  if (warmupPeriod > 0) {
    fel.push({ type: "WARMUP", name: "Warm-up complete", scheduledTime: warmupPeriod });
  }

  fel.sort((a, b) => a.scheduledTime - b.scheduledTime);
  noteFelSize();
  // The FEL is kept sorted by scheduledTime from here on. New entries go in
  // by binary search after every entry with the same or an earlier time —
  // the exact position a stable re-sort would give them — instead of
  // re-sorting the whole list on every event.
  const felInsert = (/** @type {Record<string, any>} */ entry) => {
    const t = entry.scheduledTime;
    let lo = 0;
    let hi = fel.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (fel[mid].scheduledTime <= t) lo = mid + 1;
      else hi = mid;
    }
    fel.splice(lo, 0, entry);
  };

  log.push(_trace("INIT", { message: "Engine initialised" }));

// ── Shared execution context ──────────────────────────────────────────────
  // _arbitration: set by ASSIGN macro to record queue/server selection reasoning
  // for structured trace emission. Shape defined in F27.4 contract.
  /** @type {Record<string, any>} */
  const _arbitration = {};
  /** @returns {Record<string, any>} */
  const makeCtx = (/** @type {any} */ felRef = null) => ({
    entities,
    state,
    model: runtimeModel,
    clock,
    felRef,
    fel,
    helpers: makeHelpers(entities, runtimeModel, queueIndex),
    insertEvent: felInsert,
    index: queueIndex,
    nextId,
    rng,
    streamRegistry,
    warnings,
    createServerEntity,
    incQueueMetric,
    incEventCount,
    noteEntityCreated,
    noteQueueDepth,
    quantityOf: qtyOf,
    quantityAttrOf: (/** @type {string} */ type) => _quantityAttrByType.get(String(type || "").trim().toLowerCase()),
    // Arbitration records only feed the structured trace; without a trace,
    // ASSIGN/PREEMPT skip building them (they list every waiting entity and
    // idle server, per assignment).
    _arbitration: collectTrace ? _arbitration : null,
    _purgePhase,
    registry,
  });

  function checkTermination() {
    if (!terminationCondition) return null;
    const h = makeHelpers(entities, runtimeModel, queueIndex);
    if (!compiledTerminationCondition(usePredicateState(h))) return null;
    _terminationConditionMet = true;
    const msg      = "Termination condition met — simulation complete";
    const endEntry = makeTraceEntry("END", { message: msg });
    log.push(endEntry);
    return endEntry;
  }

  function buildFelEventLog(/** @type {any} */ phase, /** @type {any} */ ev, /** @type {any} */ msgs, /** @type {any} */ ctx, /** @type {any} */ felEntries) {
    const msg = [`${phase}: "${ev.name}"`, ...msgs].filter(Boolean).join("  ·  ");
    const entityIds = [
      ...(ctx._lastCustId != null ? [ctx._lastCustId] : []),
      ...(ctx._lastSrvId  != null ? [ctx._lastSrvId]  : []),
    ];
    const newEvents = felEntries.map((/** @type {any} */ fe) => ({
      id:     fe.id || fe.name || "?",
      name:   fe.name || fe.id || "?",
      at:     fe.scheduledTime,
      reason: fe._isRenege ? "renege" : "schedule",
    }));
    return { msg, entityIds, newEvents };
  }

  // ── step(): one Phase A → B → C cycle ────────────────────────────────────
  // Wall-clock time spent inside step(), reported as runtimeMetrics.wall_clock_ms
  // so every replication (single run, batch worker, step-driven run) carries
  // its own timing.
  const _perfNow = typeof globalThis.performance?.now === "function"
    ? () => globalThis.performance.now()
    : () => Date.now();
  let _wallClockMs = 0;
  /** @param {{ captureSnap?: boolean }} [options] */
  function step(options = {}) {
    const startedAt = _perfNow();
    const gridMode = gridTimes != null && options.captureSnap === false;
    if (gridMode) {
      flushGridSample(fel.length ? fel[0].scheduledTime : Infinity);
      _gridNewStages = [];
      setStageRecordSink(_gridStageSink);
    }
    try {
      return stepCycle(options, gridMode);
    } finally {
      if (gridMode) setStageRecordSink(null);
      _wallClockMs += _perfNow() - startedAt;
    }
  }

  /** @param {{ captureSnap?: boolean }} [options] @param {boolean} [gridMode] */
  function stepCycle(options = {}, gridMode = false) {
    const captureSnap = options.captureSnap !== false;
    const stepSnapshot = () => (captureSnap ? snap(clock) : null);

    if (_terminationConditionMet || _scanLimitReached) {
      return { done: true, cycleLog: [], snap: stepSnapshot(), ...(_scanLimitReached ? { scanLimitReached: true } : {}) };
    }

if (fel.length === 0) {
      log.push(_trace("END", { message: "FEL empty — simulation complete" }));
      return { done: true, cycleLog: [_trace("END", { message: "FEL empty" })], snap: stepSnapshot() };
    }

const cycleLog = [];
  const cycleStateChanges = [];

    // Phase A — advance clock
    const previousClock = clock;
    const nextTime = fel[0].scheduledTime;

    // Compute due events before clock advance — needed for Phase A trace entry
    // Sorted FEL: the events due now are a prefix.
    let dueCount = 0;
    while (dueCount < fel.length && Math.abs(fel[dueCount].scheduledTime - nextTime) < 1e-9) dueCount++;
    const due = fel.slice(0, dueCount);

    // Time-based termination check (before advancing clock)
    const endRunAt = (/** @type {number} */ endTime, /** @type {string} */ msg) => {
      accountStarvation(clock, endTime);
      clock = endTime;
      accountWip();
      _terminationConditionMet = true;
      log.push(_trace("END", { message: msg }));
      return { done: true, cycleLog: [_trace("END", { message: msg })], snap: stepSnapshot() };
    };
    if (maxSimTime != null && nextTime > maxSimTime) {
      if (!purgeEnabled) {
        return endRunAt(maxSimTime, `Run limit reached (t=${maxSimTime.toFixed(3)}) — simulation complete`);
      }
      // Purge period: past the run length, arrivals stop (see fireBEvent) and
      // the run carries on until the system is empty or the time limit.
      if (!_purgePhase) {
        accountStarvation(clock, maxSimTime);
        clock = maxSimTime;
        accountWip();
        _purgePhase = true;
        _purgeStartedAt = clock;
        const msg = `Purge period started — no new arrivals; the run ends when the system is empty (max ${maxPurgeTime} time units)`;
        log.push(_trace("PURGE", { message: msg }));
        cycleLog.push(_trace("PURGE", { message: msg }));
      }
      if (queueIndex.inSystem === 0) {
        return endRunAt(clock, `Purge period complete (t=${clock.toFixed(3)}) — system empty`);
      }
      if (nextTime > maxSimTime + maxPurgeTime) {
        return endRunAt(maxSimTime + maxPurgeTime, `Purge period max time reached (${maxPurgeTime})`);
      }
    }

    accountStarvation(clock, nextTime);
    clock = nextTime;
    accountWip();

    // Condition-based termination check
    {
      const endEntry = checkTermination();
      if (endEntry) return { done: true, cycleLog: [endEntry], snap: stepSnapshot() };
    }

    _cycleCount++;
    if (collectTrace) {
      const phaseAClock = { from: previousClock, to: clock, dueEvents: due.map(e => ({ id: e.id || e.name, name: e.name || e.id || "?", type: e.type || "B" })) };
      const phaseAEntry = makeTraceEntry("A", { message: `Clock → t=${clock.toFixed(3)}`, clock: phaseAClock });
      cycleLog.push(phaseAEntry);
      log.push(phaseAEntry);
    }

    // Phase B — fire all due events
    fel.splice(0, dueCount);
    let phaseCDirty = enableFilteredPhaseC ? createDirtySet() : null;
    // Conditions true from the start haven't been evaluated yet, and warm-up
    // can reset any state variable.
    if (phaseCDirty && (_cycleCount === 1 || due.some(ev => ev.type === "WARMUP"))) phaseCDirty.all = true;

    for (const ev of due) {
      _runtimeMetrics.eventsProcessed++;
      if (ev.type === 'WARMUP' && !_warmupComplete) {
        _warmupComplete = true;
        _statsResetTime = clock;
        // Sustained ≥90% / zero-utilisation stretches are post-warm-up figures
        // like every other utilisation number; a stretch in progress restarts
        // its measurement here.
        for (const acc of _starvation.values()) {
          acc.serverTime = 0;
          acc.maxStretch = 0;
          if (acc.since != null) acc.since = clock;
        }
        for (const streak of Object.values(_utilStreaks)) {
          if (streak.highStart != null) streak.highStart = clock;
          if (streak.zeroStart != null) streak.zeroStart = clock;
          streak.maxHigh = 0;
          streak.maxZero = 0;
        }
        _wipIntegral = 0;
        _lastWipSnapTime = clock;
        // Container level stats (G21) restart from the current level, like
        // every other statistic here. Without this the level×time integral
        // kept its pre-warm-up area but was divided by post-warm-up elapsed
        // time (avg inflated, even above max), and min/max reflected the
        // warm-up period that's meant to be excluded. The reported min/max
        // live in __containerStatMin/Max; __containerMin/Max are left alone
        // because model conditions read them (container(X).min/.max) and a
        // statistics reset must not change model behaviour.
        for (const ct of runtimeModel.containerTypes || []) {
          const level = state[`__container_${ct.id}`] ?? 0;
          state[`__containerIntegral_${ct.id}`] = 0;
          state[`__containerPrev_${ct.id}`]     = clock;
          state[`__containerStatMin_${ct.id}`]  = level;
          state[`__containerStatMax_${ct.id}`]  = level;
        }
        const msg = `Warm-up complete at t=${clock.toFixed(3)}. Statistics reset.`;
        cycleLog.push({ phase: "WARMUP", time: clock, message: msg });
        log.push(_trace("WARMUP", { message: msg }));
        state.__served = 0;
        state.__reneged = 0;
        state.__completedSinceSample = 0;
        // Cost, balk/block, preemption and activity counts are results like the
        // ones above. Left running, they mixed warm-up into cost per served,
        // and per-queue block counts disagreed with summary.balked.
        state.__totalCost = 0;
        for (const e of entities) if (e.attrs?.__cost) e.attrs.__cost = 0;
        for (const q of Object.keys(_perQueue)) delete _perQueue[q];
        delete state.__preemptCounts;
        delete state.__scheduleAdherenceSamples;
        // The live canvas and pause rules read running event counts, so those
        // carry on; the summary subtracts what had happened by now.
        Object.assign(_eventCountsAtReset, _eventCounts);
        Object.assign(_cEventFiringsAtReset, _cEventFirings);
        for (const srv of entities.filter(e => e.role === 'server')) {
          srv._busyTime = 0;
          srv._turnaroundTime = 0;
          srv._turnaroundCount = 0;
          if (srv.status === "turnaround") srv._turnaroundStart = clock;
          // _shiftBusyTime/_skillBusyTime (F86.4 per-shift and per-skill utilisation,
          // see releaseServerClaim) are per-label maps that mirror _busyTime but are
          // never overwritten in place — only _busyTime was being zeroed here, so
          // busy time credited to these maps before warmup survived into the
          // post-warmup denominator-clipped calculation and could push
          // calendarUtilisation/skillUtil above 100%.
          srv._shiftBusyTime = {};
          srv._shiftCompletions = {};
          srv._skillBusyTime = {};
          srv._totalDowntime = 0;
          srv._failureCount  = 0;
          srv._starvationTime = 0;
          if (srv.status === 'busy' && !srv._suspended) { srv._busyStart = clock; srv._shiftSegStart = clock; }
          else delete srv._busyStart;
          if (srv.status === 'failed') srv._failedAt = clock;
          if (srv._starvationStart != null) srv._starvationStart = clock;
        }
        // Servers retired before warmup completed already flushed their lifetime
        // busy/starvation/downtime/skill/shift stats into this accumulator (see
        // flushRetiredServerStats) — discard it along with the live-server resets
        // above, or a resource whose instances turn over (count changes, capacity
        // schedules that shed servers) leaks pre-warmup history into the
        // post-warmup summary the same way _busyTime would without the reset.
        state.__retiredResourceStats = {};
        for (const sv of runtimeModel.stateVariables || []) {
          if (sv.resetOnWarmup) {
            try   { state[sv.name] = JSON.parse(sv.initialValue); }
            catch { state[sv.name] = sv.initialValue; }
          }
        }
        // M2 fix: pre-warmup terminal entities (and their renege/cSchedule FEL
        // entries) are discarded entirely, not accumulated — they're outside
        // the warmed-up statistics window by definition. pruneStaleEntities
        // is the same helper the periodic in-run sweep uses (see step()),
        // sharing the keep/FEL-carve-out rule so the two never drift apart.
        const removedAtWarmup = pruneStaleEntities({ intoAccumulator: false });
        _excludedCount = removedAtWarmup.length;
        continue; // Proceed to next due event
      }

      if (ev.type === 'FAILURE') {
        const sType = ev.serverTypeName;
        const key = sType.trim().toLowerCase();

        if (ev.failureScope === "unit" && ev.serverIndex != null) {
          const srv = entities.find(e =>
            e.role === "server" && e.type.trim().toLowerCase() === key && e._instanceIndex === ev.serverIndex
            && (e.status === "busy" || e.status === "serving" || e.status === "idle" || e.status === "turnaround")
          );
          if (srv) {
            if (srv.status === "turnaround") endTurnaround(srv, clock);
            if (srv.status === "idle" && srv._starvationStart != null) {
              srv._starvationTime = (srv._starvationTime || 0) + Math.max(0, clock - srv._starvationStart);
              delete srv._starvationStart;
            }
            if (srv.status === "busy" || srv.status === "serving") {
              const cust = findEntityById(queueIndex, entities, srv.currentCustId);
              if (cust) {
                const failCtx = makeCtx();
                // A server the entity carries from an earlier stage: the entity's own
                // pending events (its current stage) must survive.
                if (!isCarriedClaim(cust, srv, failCtx)) {
                  fel = fel.filter(entry =>
                    !(entry._contextCustId === cust.id && entry._requiresCtxEntity)
                  );
                }
                preemptCustomer(cust, srv, clock, failCtx, "FAILURE");
              }
            }
            setServerStatus(srv, "failed");
            srv._failedAt = clock;
            const repairTime = clock + sample(ev.mttrDist, ev.mttrParams, rng, null,
              { streamName: `mttr:${sType}:${ev.serverIndex + 1}`, streamRegistry });
            felInsert({
              id: `repair:${sType}:${ev.serverIndex}:${repairTime.toFixed(4)}`,
              type: "REPAIR",
              name: `Repair: ${sType} #${ev.serverIndex + 1}`,
              serverTypeName: sType,
              serverIndex: ev.serverIndex,
              scheduledTime: repairTime,
            });
            if (collectTrace) {
              const msg = `FAILURE: ${sType} #${ev.serverIndex + 1} failed at t=${clock.toFixed(3)}`;
              cycleLog.push({ phase: "B", time: clock, message: msg });
              log.push(_trace("B", { message: msg, event: { type: "B", id: ev.id, name: ev.name, fired: true, result: [msg], entityIds: [srv.id] } }));
            }
          } else if (collectTrace) {
            const msg = `FAILURE: ${sType} #${ev.serverIndex + 1} skipped — server not found`;
            cycleLog.push({ phase: "B", time: clock, message: msg });
            log.push(_trace("B", { message: msg, event: { type: "B", id: ev.id, name: ev.name, fired: true, result: [msg] } }));
          }
        } else {
          const servers = entities.filter(e =>
            e.role === "server" && e.type.trim().toLowerCase() === key && (e.status === "busy" || e.status === "serving" || e.status === "idle" || e.status === "turnaround")
          );
          let failedCount = 0;
          for (const srv of servers) {
            if (srv.status === "turnaround") endTurnaround(srv, clock);
            if (srv.status === "idle" && srv._starvationStart != null) {
              srv._starvationTime = (srv._starvationTime || 0) + Math.max(0, clock - srv._starvationStart);
              delete srv._starvationStart;
            }
            if (srv.status === "busy" || srv.status === "serving") {
              const cust = findEntityById(queueIndex, entities, srv.currentCustId);
              if (cust) {
                const failCtx = makeCtx();
                // A server the entity carries from an earlier stage: the entity's own
                // pending events (its current stage) must survive.
                if (!isCarriedClaim(cust, srv, failCtx)) {
                  fel = fel.filter(entry =>
                    !(entry._contextCustId === cust.id && entry._requiresCtxEntity)
                  );
                }
                preemptCustomer(cust, srv, clock, failCtx, "FAILURE");
              }
            }
            setServerStatus(srv, "failed");
            srv._failedAt = clock;
            failedCount++;
          }
          if (collectTrace) {
            const msg = `FAILURE: ${failedCount} ${sType} server(s) failed at t=${clock.toFixed(3)}`;
            cycleLog.push({ phase: "B", time: clock, message: msg });
            log.push(_trace("B", { message: msg, event: { type: "B", id: ev.id, name: ev.name, fired: true, result: [msg], entityIds: servers.map(s => s.id) } }));
          }
        }
        continue;
      }

      if (ev.type === 'TURNAROUND_END') {
        const srv = findEntityById(queueIndex, entities, ev.serverId);
        // A stale entry (the server failed during turnaround, or started a
        // newer one) carries an old token and is ignored.
        const current = srv && srv.status === "turnaround" && srv._turnaroundToken === ev.token;
        if (current) {
          endTurnaround(srv, clock);
          setServerStatus(srv, "idle");
          srv._starvationStart = clock;
          // Capacity may have dropped while this server was away.
          retireIdleExcessServers(makeCtx(), srv.type);
          if (enableFilteredPhaseC) markDirtyResource(/** @type {DirtySet} */ (phaseCDirty), srv.type);
        }
        if (collectTrace) {
          const msg = current
            ? `TURNAROUND: ${srv.type} #${srv.id} available again at t=${clock.toFixed(3)}`
            : `TURNAROUND: server #${ev.serverId} no longer in turnaround — skipped`;
          cycleLog.push({ phase: "B", time: clock, message: msg });
          log.push(_trace("B", { message: msg, event: { type: "B", id: ev.id, name: ev.name, fired: current, result: [msg], entityIds: srv ? [srv.id] : [] } }));
        }
        continue;
      }

      if (ev.type === 'REPAIR') {
        const sType = ev.serverTypeName;
        const key = sType.trim().toLowerCase();

        if (ev.serverIndex != null) {
          const srv = entities.find(e =>
            e.role === "server" && e.type.trim().toLowerCase() === key && e._instanceIndex === ev.serverIndex && e.status === "failed"
          );
          if (srv) {
            repairServers([srv], clock);
            retireIdleExcessServers(makeCtx(), srv.type);
            const et = (runtimeModel.entityTypes || []).find((/** @type {any} */ et) => et.role === "server" && String(et.name || "").trim().toLowerCase() === key);
            if (et && (et.mtbfDist || et.failureDist) && (et.mtbfDistParams || et.failureDistParams)) {
              const nextFailTime = clock + sample(
                et.mtbfDist || et.failureDist,
                et.mtbfDistParams || et.failureDistParams,
                rng, null,
                { streamName: `mtbf:${sType}:${ev.serverIndex + 1}`, streamRegistry }
              );
              felInsert({
                id: `fail:${sType}:${ev.serverIndex}:${nextFailTime.toFixed(4)}`,
                type: "FAILURE",
                name: `Failure: ${sType} #${ev.serverIndex + 1}`,
                serverTypeName: sType,
                serverIndex: ev.serverIndex,
                scheduledTime: nextFailTime,
                mttrDist: et.mttrDist || et.repairDist,
                mttrParams: et.mttrDistParams || et.repairDistParams,
                failureScope: "unit",
              });
            }
            if (collectTrace) {
              const msg = `REPAIR: ${sType} #${ev.serverIndex + 1} restored at t=${clock.toFixed(3)}`;
              cycleLog.push({ phase: "B", time: clock, message: msg });
              log.push(_trace("B", { message: msg, event: { type: "B", id: ev.id, name: ev.name, fired: true, result: [msg], entityIds: [srv.id] } }));
            }
          } else if (collectTrace) {
            const msg = `REPAIR: ${sType} #${ev.serverIndex + 1} skipped — server not failed or not found`;
            cycleLog.push({ phase: "B", time: clock, message: msg });
            log.push(_trace("B", { message: msg, event: { type: "B", id: ev.id, name: ev.name, fired: true, result: [msg] } }));
          }
        } else {
          const failedServers = entities.filter(e =>
            e.role === "server" && e.type.trim().toLowerCase() === key && e.status === "failed"
          );
          const repairedCount = repairServers(failedServers, clock);
          if (repairedCount) retireIdleExcessServers(makeCtx(), sType);
          if (collectTrace) {
            const msg = `REPAIR: ${repairedCount} ${sType} server(s) restored at t=${clock.toFixed(3)}`;
            cycleLog.push({ phase: "B", time: clock, message: msg });
            log.push(_trace("B", { message: msg, event: { type: "B", id: ev.id, name: ev.name, fired: true, result: [msg], entityIds: failedServers.map(s => s.id) } }));
          }
        }
        continue;
      }

      // A B-event can PREEMPT too; start its arbitration record clean.
      for (const k in _arbitration) delete _arbitration[k];
      const ctx = makeCtx(ev);
      ctx.clock = clock;
      const { msgs, felEntries, skipped, stateChanges } = fireBEvent(ev, ctx);
      if (stateChanges?.length) {
        _stateChanges.push(...stateChanges);
        cycleStateChanges.push(...stateChanges);
      }
      if (enableFilteredPhaseC) {
        // enableFilteredPhaseC true guarantees phaseCDirty/bEventImpactTemplates
        // were both initialised (see their declarations above) — the casts are
        // for TS's flow analysis only, not a behavior change.
        mergeDirtyInto(
          /** @type {DirtySet} */ (phaseCDirty),
          deriveDirtyFromTemplate(
            /** @type {Map<any, any>} */ (bEventImpactTemplates).get(ev.id),
            { ...ev, _contextCustId: ctx._lastCustId ?? ev._contextCustId, _contextSrvId: ctx._lastSrvId ?? ev._contextSrvId },
            ctx
          )
        );
      }

      for (const entry of felEntries) felInsert(entry);
      noteFelSize();

      if (collectTrace) {
        const { msg, entityIds, newEvents } = buildFelEventLog("B", ev, msgs, ctx, felEntries);
        cycleLog.push({ phase: "B", time: clock, message: msg, skipped, event: { type: "B", id: ev.id || ev.name || "?", name: ev.name || ev.id || "?", fired: !skipped, result: msgs, entityIds, newEvents } });
        const bArbitration = ctx._arbitration && Object.keys(ctx._arbitration).length ? { ...ctx._arbitration } : undefined;
        log.push(_trace("B", { event: { type: "B", id: ev.id || ev.name || "?", name: ev.name || ev.id || "?", fired: !skipped, result: msgs, entityIds, newEvents }, message: msg, skipped, arbitration: bArbitration }));
      }
    }

// Phase C — evaluate conditionals until stable
    let cFired = true, cPass = 0;
    while (cFired && cPass < maxCPasses) {
      cFired = false; cPass++;
      if (phaseCDirty) takeTouched(phaseCDirty);
      const h = makeHelpers(entities, runtimeModel, queueIndex);
      const predicateCtx = usePredicateState(h);
      const queueWaitingCache = enableFilteredPhaseC ? new Map() : null;
      for (let idx = 0; idx < sortedCEvents.length; idx++) {
        const ev = sortedCEvents[idx];
        if (enableFilteredPhaseC && !shouldEvaluateCEvent(ev, phaseCDirty, h, runtimeModel, queueWaitingCache)) {
          continue;
        }
        _runtimeMetrics.cEventScans++;
        // A fired shift-`when` event is permanently false — it fires at most once per run.
        const condTrue = ev._isShiftWhen
          ? (!ev._fired && ev._compiledCondition(predicateCtx))
          : ev._compiledCondition(predicateCtx);
        if (!condTrue) {
          if (collectTrace) {
            const falseEntry = makeTraceEntry("C", {
              message: `C: "${ev.name || ev.id}" — condition false`,
              cEval: {
                eventId: ev.id || ev.name || "?",
                eventName: ev.name || ev.id || "?",
                priority: ev.priority ?? 9999,
                pass: cPass,
                conditionTrue: false,
                failureReason: "condition false",
              },
            });
            cycleLog.push(falseEntry);
            log.push(falseEntry);
          }
          continue;
        }
        // Clear arbitration from any prior C-event pass, then build fresh ctx
        for (const k in _arbitration) delete _arbitration[k];
        const ctx = makeCtx(null);
        ctx.clock = clock;
        /** @type {any[]|undefined} */
        let stateChanges;
        let msgs, felEntries, effectNoOp = false;
        if (ev._isShiftWhen) {
          ev._fired = true;
          const fakeEv = { serverTypeName: ev.entityTypeName, newCapacity: ev.capacity };
          msgs = applyShiftChange(fakeEv, ctx);
          felEntries = [];
        } else {
          ({ msgs, felEntries, noOp: effectNoOp = false, stateChanges } = fireCEvent(ev, ctx));
        }
        if (stateChanges?.length) {
          _stateChanges.push(...stateChanges);
          cycleStateChanges.push(...stateChanges);
        }
        if (effectNoOp) {
          // The effect declared itself a complete no-op (e.g. JOIN over an
          // incomplete split family): no state changed, so restarting the
          // scan would spin every remaining pass on the same no-op — treat
          // it like a false condition and move to the next C-event instead.
          if (collectTrace) {
            const noopEntry = makeTraceEntry("C", {
              message: `C: "${ev.name || ev.id}" — no-op (nothing to do)${msgs.length ? `  ·  ${msgs.join("  ·  ")}` : ""}`,
              cEval: {
                eventId: ev.id || ev.name || "?",
                eventName: ev.name || ev.id || "?",
                priority: ev.priority ?? 9999,
                pass: cPass,
                conditionTrue: true,
                failureReason: "effect no-op",
              },
            });
            cycleLog.push(noopEntry);
            log.push(noopEntry);
          }
          continue;
        }
        if (enableFilteredPhaseC) {
          // enableFilteredPhaseC true guarantees phaseCDirty was initialised
          // (see its declaration above) — this cast is for TS's flow analysis
          // only, not a behavior change.
          mergeDirtyInto(
            /** @type {DirtySet} */ (phaseCDirty),
            ev._isShiftWhen
              ? (() => { const d = createDirtySet(); markDirtyResource(d, ev.entityTypeName); return d; })()
              : deriveDirtyFromTemplate(
                  ev._effectImpactTemplate,
                  { ...ev, _contextCustId: ctx._lastCustId ?? ev._contextCustId, _contextSrvId: ctx._lastSrvId ?? ev._contextSrvId },
                  ctx
                )
          );
        }
        for (const entry of felEntries) felInsert(entry);
        noteFelSize();
        _runtimeMetrics.cEventsFired++;
        _runtimeMetrics.eventsProcessed++;
        cFired = true;
        if (collectTrace) {
          const { msg, entityIds, newEvents } = buildFelEventLog("C", ev, msgs, ctx, felEntries);
          const firedEntry = makeTraceEntry("C", {
            cEval: { eventId: ev.id || ev.name || "?", eventName: ev.name || ev.id || "?", priority: ev.priority ?? 9999, pass: cPass, conditionTrue: true },
            event: { type: "C", id: ev.id || ev.name || "?", name: ev.name || ev.id || "?", fired: true, result: msgs, entityIds, newEvents },
            message: msg,
            arbitration: Object.keys(ctx._arbitration).length ? { ...ctx._arbitration } : undefined,
          });
          cycleLog.push(firedEntry);
          log.push(firedEntry);
          for (let skippedIndex = idx + 1; skippedIndex < sortedCEvents.length; skippedIndex++) {
            const skippedEvent = sortedCEvents[skippedIndex];
            const skippedEntry = makeTraceEntry("C", {
              cEval: {
                eventId: skippedEvent.id || skippedEvent.name || "?",
                eventName: skippedEvent.name || skippedEvent.id || "?",
                priority: skippedEvent.priority ?? 9999,
                pass: cPass,
                conditionTrue: false,
                skippedBecause: "restart",
              },
              message: `C: "${skippedEvent.name || skippedEvent.id}" skipped (restart)`,
            });
            cycleLog.push(skippedEntry);
            log.push(skippedEntry);
          }
        }
        break; // restart from Priority 1 — Three-Phase restart rule
      }
      if (!cFired && collectTrace) {
        const stableEntry = makeTraceEntry("C", { message: "No C-events can fire → Phase A" });
        cycleLog.push(stableEntry);
        log.push(stableEntry);
      }
    }

    // cFired=true at loop exit means the cap stopped an in-progress scan — truncated
    const phaseCTruncated = cFired;
    if (phaseCTruncated) {
      const truncMsg = `Phase C truncated after ${maxCPasses} passes at t=${clock.toFixed(3)} — model may have an unstable condition`;
      _phaseCTruncated = true;
      warnings.push(truncMsg);
      if (collectTrace) {
        cycleLog.push({ phase: "C", time: clock, message: truncMsg });
        log.push(_trace("WARNING", { warning: { code: "PHASE_C_TRUNCATED", message: truncMsg, detail: `reached ${maxCPasses} passes` }, message: truncMsg }));
      }
    }

    // Periodic terminal-entity sweep (M2 fix, Part A) — bounds the hot-path
    // entities array by live population instead of cumulative throughput.
    // Runs at most every PRUNE_INTERVAL_CYCLES cycles, and only once the pool
    // is large enough to be worth the O(live) sweep cost. Gated on
    // (warmupPeriod <= 0 || _warmupComplete): with no warmup window there's
    // nothing to wait for; with one, we must not sweep done/reneged entities
    // into _completed before the one-time warmup prune has run, or they'd
    // wrongly survive into post-warmup stats instead of being excluded.
    if ((warmupPeriod <= 0 || _warmupComplete) && entities.length > PRUNE_MIN_LIVE && _cycleCount % PRUNE_INTERVAL_CYCLES === 0) {
      pruneStaleEntities({ intoAccumulator: true });
    }

    // Condition-based termination check (post-step)
    {
      const endEntry = checkTermination();
      if (endEntry) return { done: true, cycleLog: [...cycleLog, endEntry], snap: stepSnapshot(), felSize: fel.length, phaseCTruncated, stateChanges: cycleStateChanges };
    }

    // Collect time-series snapshot after Phase C stabilises (F10.4a)
    const stepSnap = captureSnap ? snap(clock) : null;
    let liteSnap = null;
    /** @type {number|null} */
    let wipThisCycle = null;
    /** @type {Record<string, any>|null} */
    let gridByType = null;
    /** @type {Record<string, any>|null} */
    let cycleByType = null;
    if (_timeSeries !== null && gridMode) {
      foldGridCycle();
      gridByType = serverTypeCounts();
      // Max queue depth per cycle, as the full sample would have read it:
      // waiting entities by their queue name, from the waiting-queue index.
      for (const bucket of queueIndex.waitingByQueue.values()) {
        if (!bucket.length) continue;
        /** @type {Record<string, number>} */
        const depthByName = {};
        for (const e of bucket) if (e.status === "waiting" && e.queue) depthByName[e.queue] = (depthByName[e.queue] || 0) + 1;
        for (const qName in depthByName) {
          if (depthByName[qName] > (_runtimeMetrics.maxQueueLengthByQueue[qName] || 0)) _runtimeMetrics.maxQueueLengthByQueue[qName] = depthByName[qName];
        }
      }
    } else if (_timeSeries !== null) {
      const sample = sampleLive(_lastTimeSeriesSampleT, clock);
      const withRecentWaits = (/** @type {any} */ byQueueIn) => withQueueWaits(byQueueIn, sample.recentWaits);
      const wipCountAtSample = sample.wip;
      wipThisCycle = sample.wip;
      const completedSinceSample = state.__completedSinceSample || 0;
      // Container levels (G21) — the instantaneous level at this sample time,
      // not an interval average: FILL/DRAIN move a level in jumps, and an
      // average would smooth over the moment a stock runs dry.
      const containerField = timeSeriesLevels(sample);
      if (stepSnap) {
        _timeSeries.push({ t: clock, byType: stepSnap.byType, byQueue: withRecentWaits(stepSnap.byQueue), ...containerField, wip: wipCountAtSample, completed: completedSinceSample });
      } else {
        liteSnap = sample;
        _timeSeries.push({ t: clock, byType: liteSnap.byType, byQueue: withRecentWaits(liteSnap.byQueue), ...containerField, wip: wipCountAtSample, completed: completedSinceSample });
      }
      state.__completedSinceSample = 0;
      _lastTimeSeriesSampleT = clock;
      // Track max queue depth from this snapshot (same source as charts)
      const byQueue = stepSnap?.byQueue ?? liteSnap?.byQueue;
      if (byQueue) {
        for (const [qName, qData] of Object.entries(byQueue)) {
          const depth = qData?.waiting ?? 0;
          const currentMax = _runtimeMetrics.maxQueueLengthByQueue[qName] || 0;
          if (depth > currentMax) _runtimeMetrics.maxQueueLengthByQueue[qName] = depth;
        }
      }
      cycleByType = stepSnap?.byType ?? liteSnap?.byType ?? null;
    }
    if (_timeSeries !== null) {
      // Schedule adherence sampling (F86.5) — compare actual count to desired capacity
      const byType = gridByType ?? cycleByType;
      if (byType && state.__desiredServerCapacity) {
        state.__scheduleAdherenceSamples = state.__scheduleAdherenceSamples || {};
        // byType is keyed by the entity type's actual-case name (e.g. "Nurse");
        // __desiredServerCapacity keys are normalized lowercase (see
        // applyShiftChange in phases.js). Comparing srvType against byType
        // directly always missed for any type name containing an uppercase
        // letter — bt came back undefined, so `matching` never incremented and
        // scheduleAdherence read 0% regardless of actual adherence. Look up
        // through a lowercase-keyed view instead, matching the normName/match
        // convention used elsewhere for this same map (macros.js, phases.js).
        /** @type {Record<string, any>} */
        const byTypeNorm = {};
        for (const [t, bt] of Object.entries(byType)) byTypeNorm[String(t).trim().toLowerCase()] = bt;
        for (const [srvType, desired] of Object.entries(state.__desiredServerCapacity)) {
          if (!state.__scheduleAdherenceSamples[srvType]) state.__scheduleAdherenceSamples[srvType] = { total: 0, matching: 0 };
          state.__scheduleAdherenceSamples[srvType].total++;
          // A type with zero live instances (e.g. fully retired during a
          // capacity-0/closed period) has no entry in byType at all — that's a
          // legitimate actual count of 0, not a missing sample, so it must
          // still be comparable against `desired` rather than short-circuiting
          // the match on `bt` being undefined.
          const bt = byTypeNorm[srvType] || { busy: 0, idle: 0 };
          // Suspended servers show as busy but are off shift.
          const suspended = serversOfType(queueIndex, srvType).filter(s => s._suspended && s.status === "busy").length;
          if ((bt.busy + bt.idle - suspended) === desired) {
            state.__scheduleAdherenceSamples[srvType].matching++;
          }
        }
      }

      // Update utilisation streaks from this snapshot
      if (byType) {
        for (const [typeName, streak] of Object.entries(_utilStreaks)) {
          const bt = byType[typeName];
          if (!bt || !bt.total) continue;
          const util = bt.busy / bt.total;

          // High utilisation streak (≥ 90%). Utilisation only changes at
          // events, so a stretch lasts until the snapshot where it dropped
          // (or the end of the run), not just until the last high snapshot.
          if (util >= 0.90) {
            if (streak.highStart == null) streak.highStart = clock;
          } else if (streak.highStart != null) {
            const dur = clock - streak.highStart;
            if (dur > streak.maxHigh) streak.maxHigh = dur;
            streak.highStart = null;
          }

          // Zero utilisation streak
          if (util === 0) {
            if (streak.zeroStart == null) streak.zeroStart = clock;
          } else if (streak.zeroStart != null) {
            const dur = clock - streak.zeroStart;
            if (dur > streak.maxZero) streak.maxZero = dur;
            streak.zeroStart = null;
          }
        }
      }
    }

    if (verifyInSystemCounter) {
      // Exact running count kept by the queue index (see isInSystem in entities.js).
      const wipCount = queueIndex.inSystem;
      let scanned = 0;
      for (const e of entities) if (isInSystem(e)) scanned++;
      if (scanned !== wipCount || (wipThisCycle != null && wipThisCycle !== wipCount)) {
        throw new Error(`in-system counter drift at t=${clock}: counter ${wipCount}, scan ${scanned}, sample ${wipThisCycle}`);
      }
      /** @type {Map<string, Record<string, any>>} */
      const scannedByType = new Map();
      for (const e of queueIndex.servers) {
        const key = e.type.trim().toLowerCase();
        if (!scannedByType.has(key)) scannedByType.set(key, { type: e.type, idle: 0, busy: 0, snapIdle: 0, snapBusy: 0, snapFailed: 0, total: 0 });
        const c = /** @type {Record<string, any>} */ (scannedByType.get(key));
        c.total++;
        if (e.status === "idle") c.snapIdle++;
        else if (e.status === "busy" || e.status === "serving" || e.status === "turnaround") c.snapBusy++;
        else if (e.status === "failed") c.snapFailed++;
        if (e._suspended) continue;
        if (e.status === "idle") c.idle++;
        else if (e.status === "busy" || e.status === "serving") c.busy++;
      }
      for (const c of scannedByType.values()) {
        const counts = /** @type {Record<string, any>} */ (serverCountsOfType(queueIndex, c.type));
        for (const field of ["idle", "busy", "snapIdle", "snapBusy", "snapFailed", "total"]) {
          if (counts[field] !== c[field]) {
            throw new Error(`server count drift for ${c.type} at t=${clock}: ${field} ${counts[field]}/${c[field]}`);
          }
        }
      }
    }

    if (_cycleCount >= maxCycles) {
      _cycleLimitReached = true;
      const cycleLimitMsg = `Cycle limit reached (${maxCycles}) — simulation halted before reaching its intended duration or termination condition`;
      warnings.push(cycleLimitMsg);
      if (collectTrace) {
        log.push(_trace("WARNING", { warning: { code: "CYCLE_LIMIT_REACHED", message: cycleLimitMsg }, message: cycleLimitMsg }));
      }
      return { done: true, cycleLog, snap: stepSnap, felSize: fel.length, phaseCTruncated, cycleLimitReached: true, stateChanges: cycleStateChanges };
    }

    if (maxCEventScans != null && _runtimeMetrics.cEventScans >= maxCEventScans) {
      _scanLimitReached = true;
      const scanLimitMsg = `Scan limit reached (${maxCEventScans.toLocaleString()} C-event scans) — simulation halted at t=${clock.toFixed(2)} before reaching its intended duration or termination condition`;
      warnings.push(scanLimitMsg);
      if (collectTrace) {
        log.push(_trace("WARNING", { warning: { code: "SCAN_LIMIT_REACHED", message: scanLimitMsg }, message: scanLimitMsg }));
      }
      return { done: true, cycleLog, snap: stepSnap, felSize: fel.length, phaseCTruncated, scanLimitReached: true, stateChanges: cycleStateChanges };
    }

    return { done: false, cycleLog, snap: stepSnap, felSize: fel.length, phaseCTruncated, stateChanges: cycleStateChanges };
  }

  /** @param {Record<string, any>} [overrides] */
  function getProgressSnapshot(overrides = {}) {
    const cancelled = !!overrides.cancelled;
    const done = !!overrides.done || cancelled || _terminationConditionMet || fel.length === 0 || _cycleCount >= maxCycles || _scanLimitReached;
    return makeSingleRunProgress({
      completed: _cycleCount,
      total: maxCycles,
      running: done ? 0 : 1,
      cancelled,
      clock,
      felSize: fel.length,
      eventsProcessed: _runtimeMetrics.eventsProcessed,
      terminationMode: terminationCondition ? "condition" : "time",
      ...overrides,
    });
  }

  /** @param {Record<string, any>|null} [cancelMeta] */
  function buildRunResult(cancelMeta = null) {
    const cancellation = cancelMeta?.cancelled ? {
      cancelled: true,
      partial: true,
      completionStatus: "cancelled",
    } : null;
    if (cancelMeta?.message) {
      log.push(makeTraceEntry("CANCEL", { message: cancelMeta.message }));
    }

    const engineSummary = getSummary();
    const engineSummaryWithDuration = { ...engineSummary, simulatedDuration: clock };
    // Quiet mode: trace is observational only and batch consumers discard it —
    // skip the (expensive) trace build entirely and return an empty log.
    const { trace, traceTruncated } = collectTrace
      ? buildTraceFromLog(log, runtimeModel, engineSummaryWithDuration)
      : { trace: undefined, traceTruncated: undefined };

    return {
      finalTime: clock,
      log: collectTrace ? log : [],
      snap:            snap(clock),
      summary:         engineSummary,
      stateChanges:    _stateChanges.slice(),
      runtimeMetrics:  getRuntimeMetrics(engineSummary.served),
      phaseCTruncated: _phaseCTruncated,
      cycleLimitReached: _cycleLimitReached,
      scanLimitReached: _scanLimitReached,
      warnings:        warnings.slice(),
      ...(entityDetail
        ? { entitySummary: allEntitiesForStats().map(e => ({ ...e, attrs: { ...e.attrs } })) }
        : { entitySummaryCompact: summarizeEntitySummary(allEntitiesForStats()) }),
      timeSeries:      _timeSeries ?? undefined,
      waitDist:        computeWaitDist(allEntitiesForStats()),
      sojournDist:     computeSojournDist(allEntitiesForStats()),
      waitByArrival:   computeWaitByArrival(allEntitiesForStats()),
      perQueue:        Object.keys(_perQueue).length ? { ..._perQueue } : undefined,
      trace,
      traceTruncated,
      ...(cancellation || {}),
    };
  }

  // ── runAll(): run to completion ───────────────────────────────────────────
  /** @param {Record<string, any>} [runOptions] */
  function runAll(runOptions = {}) {
    const onProgress = runOptions.onProgress || engineOptions.onProgress;
    const shouldCancel = runOptions.shouldCancel || engineOptions.shouldCancel;

    // Initial termination check
    if (terminationCondition) {
      const h = makeHelpers(entities, runtimeModel, queueIndex);
      if (compiledTerminationCondition(usePredicateState(h))) {
        _terminationConditionMet = true;
        log.push(makeTraceEntry("END", { message: "Termination condition met at start" }));
      }
    }

    onProgress?.(getProgressSnapshot());
    if (shouldCancel?.(getProgressSnapshot())) {
      onProgress?.(getProgressSnapshot({ cancelled: true, done: true }));
      return buildRunResult({ cancelled: true, message: "Run cancelled before processing any events." });
    }

    while (fel.length > 0 && _cycleCount < maxCycles && !_scanLimitReached && !_terminationConditionMet) {
      const r = step({ captureSnap: false });
      onProgress?.(getProgressSnapshot());
      if (r.done) break;
      if (shouldCancel?.(getProgressSnapshot())) {
        onProgress?.(getProgressSnapshot({ cancelled: true, done: true }));
        return buildRunResult({ cancelled: true, message: "Run cancelled at a safe checkpoint. Partial results shown." });
      }
    }
    if (!_terminationConditionMet && _scanLimitReached) {
      log.push(makeTraceEntry("END", { message: `Scan limit reached (${maxCEventScans}) — simulation halted` }));
    } else if (!_terminationConditionMet && _cycleCount >= maxCycles) {
      log.push(makeTraceEntry("END", { message: `Cycle limit reached (${maxCycles}) — simulation halted` }));
    } else if (fel.length === 0 && !_terminationConditionMet) {
      log.push(makeTraceEntry("END", { message: "FEL empty — simulation complete" }));
    }
    onProgress?.(getProgressSnapshot({ done: true }));
    return buildRunResult();
  }

  function truncateInterval(/** @type {any} */ start, /** @type {any} */ end) {
    if (start == null || end == null) return 0;
    return Math.max(0, end - Math.max(start, _statsResetTime));
  }

  // A stage's wait and service after warm-up. Service delivered before an
  // interruption (stage.serviceSegments, Sprint 99) lies inside
  // [waitStartedAt, serviceStartedAt]: it is moved from wait to service, each
  // segment truncated at the warm-up boundary on its own.
  function stageSegmentsAfterWarmup(/** @type {any} */ segments) {
    if (!Array.isArray(segments) || !segments.length) return 0;
    return segments.reduce((/** @type {number} */ sum, /** @type {any} */ seg) => sum + truncateInterval(seg.serviceStartedAt, seg.serviceEndedAt), 0);
  }
  function stageWaitAfterWarmup(/** @type {any} */ stage) {
    return Math.max(0, truncateInterval(stage.waitStartedAt, stage.serviceStartedAt) - stageSegmentsAfterWarmup(stage.serviceSegments));
  }
  function stageServiceAfterWarmup(/** @type {any} */ stage) {
    return truncateInterval(stage.serviceStartedAt, stage.serviceEndedAt) + stageSegmentsAfterWarmup(stage.serviceSegments);
  }

  function entityWaitAfterWarmup(/** @type {any} */ entity) {
    if (!entity?.stages?.length) {
      if (entity?.serviceStart == null) return 0;
      return truncateInterval(entity.arrivalTime, entity.serviceStart);
    }
    return entity.stages.reduce((/** @type {any} */ sum, /** @type {any} */ stage) => sum + stageWaitAfterWarmup(stage), 0);
  }

  function entityServiceAfterWarmup(/** @type {any} */ entity) {
    if (!entity?.stages?.length) {
      if (entity?.serviceStart == null || entity?.completionTime == null) return null;
      if (entity?._isDelay) return null;
      return truncateInterval(entity.serviceStart, entity.completionTime);
    }
    // "delay" stages hold no server, so their duration isn't service time —
    // it's accounted for separately (sojourn-only), not folded into avgSvc.
    return entity.stages
      .filter((/** @type {any} */ stage) => stage.serverType !== "delay")
      .reduce((/** @type {any} */ sum, /** @type {any} */ stage) => sum + stageServiceAfterWarmup(stage), 0);
  }

  function entitySojournAfterWarmup(/** @type {any} */ entity) {
    const endTime = entity?.completionTime ?? entity?.renegeTime ?? null;
    if (endTime == null) return null;
    return truncateInterval(entity.arrivalTime, endTime);
  }


  // ── waitDist: per-queue wait-time distribution (F10.4b) ───────────────────
  // Wait time = serviceStart − arrivalTime, recorded for every served customer.
  // Always computed (cheap O(n)) regardless of collectTimeSeries flag.
  function computeWaitDist(/** @type {any} */ allEntities) {
    /** @type {Record<string, number[]>} */
    const byQueue = {};
    // Time spent waiting in each queue, finished waits and open ones. Summed
    // over entities this is the area under the queue-length curve, so dividing
    // by the run time gives the time-average queue length.
    /** @type {Record<string, number>} */
    const waitArea = {};
    /** @type {Record<string, number>} */
    const renegedFrom = {};
    const addArea = (/** @type {string|null|undefined} */ q, /** @type {number} */ t) => {
      if (q && t > 0) waitArea[q] = (waitArea[q] || 0) + t;
    };
    const visit = (/** @type {any} */ e) => {
      if (e.role === "server") return;
      // Entities still inside a batch are not in the entity list, but the time
      // they spent queueing before they were batched happened all the same.
      if (e.role === "batch" && e.batch?.children && !e.batch.released) e.batch.children.forEach(visit);
      // Aggregate waits for ALL stages, keyed by queueName recorded in each stage
      for (const stage of e.stages || []) {
        const qName = stage.queueName || e.lastQueue || e.queue;
        if (!qName) continue;
        // A stage that was over before warm-up ended is not a zero wait.
        if (_warmupComplete && stage.serviceEndedAt != null && stage.serviceEndedAt <= _statsResetTime) continue;
        const wait = stageWaitAfterWarmup(stage);
        if (!byQueue[qName]) byQueue[qName] = [];
        byQueue[qName].push(wait);
        addArea(qName, wait);
      }
      if (e.status === "waiting" || e.status === "serving") {
        const until = e.status === "waiting" ? clock : (e.serviceStart ?? clock);
        addArea(e.queue || e.lastQueue, truncateInterval(e.lastStageStart ?? e.arrivalTime, until) - stageSegmentsAfterWarmup(e._serviceSegments));
      } else if (e.status === "reneged") {
        const qName = e.stages?.[e.stages.length - 1]?.queueName;
        if (qName) renegedFrom[qName] = (renegedFrom[qName] || 0) + 1;
      }
    };
    allEntities.forEach(visit);
    const elapsed = clock - _statsResetTime;
    /** @type {Record<string, any>} */
    const dist = {};
    for (const [q, waits] of Object.entries(byQueue)) {
      const sorted = [...waits].sort((a, b) => a - b);
      if (sorted.length === 0) continue;
      dist[q] = {
        ...buildWaitDistEntry(sorted),
        avgDepth: elapsed > 0 ? +((waitArea[q] || 0) / elapsed).toFixed(4) : 0,
        reneged: renegedFrom[q] || 0,
      };
    }
    return dist;
  }

  // ── sojournDist: system-wide total-time-in-system distribution ───────────
  // Pools sojournTime (clock − arrivalTime) across every completed entity,
  // independent of which queues/stages it passed through.
  function computeSojournDist(/** @type {any} */ allEntities) {
    const sojourns = [];
    for (const e of allEntities) {
      if (e.role === "server" || e.status !== "done") continue;
      if (typeof e.sojournTime === "number") sojourns.push(e.sojournTime);
    }
    const sorted = sojourns.sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    return buildWaitDistEntry(sorted);
  }

  // ── waitByArrival: total wait (across every queue/stage) vs. arrival time,
  // pooled across all completed entities.
  function computeWaitByArrival(/** @type {any} */ allEntities) {
    const points = [];
    for (const e of allEntities) {
      if (e.role === "server" || e.status !== "done" || !e.stages || e.stages.length === 0) continue;
      points.push([e.arrivalTime, entityWaitAfterWarmup(e)]);
    }
    return points;
  }

  function getSummary() {
    const customers    = allEntitiesForStats().filter(e => e.role !== "server");
    // Every finished stay, for the time averages: an order that waited for its
    // part did wait, even though the pair is what goes on to be served.
    const finished     = customers.filter(e => e.status === "done");
    // The counts take each piece of work once. A MATCH side, a merged JOIN
    // member and an opened batch live on in another entity, which is counted.
    const served       = finished.filter(e => !isMerged(e));
    const total        = customers.length - (finished.length - served.length);
    const reneged      = customers.filter(e => e.status === "reneged");
    const balked       = customers.filter(e => e.status === "balked");
    const waitingAtEnd = customers.filter(e => e.status === "waiting");
    const servingAtEnd = customers.filter(e => e.status === "serving").length;
    const servers      = entities.filter(e => e.role === "server");

    const servedWaits  = finished
      .map(entityWaitAfterWarmup);
    const renegedWaits = reneged
      .filter(e => e.stages?.length)
      .map(e => entityWaitAfterWarmup(e))
      .filter(w => w > 0);
    const inProgressWaits = waitingAtEnd.map(e => {
      const completed = e.stages?.length
        ? e.stages.reduce((/** @type {any} */ sum, /** @type {any} */ st) => sum + stageWaitAfterWarmup(st), 0)
        : 0;
      // Waiting again after an interruption: the service it already received
      // on this stage isn't wait.
      const partial = Math.max(0, truncateInterval(e.lastStageStart ?? e.arrivalTime, clock) - stageSegmentsAfterWarmup(e._serviceSegments));
      return Math.max(0, completed + partial);
    }).filter(w => w > 0);

    // An unfinished wait counts in full. Its true length is at least what has
    // been seen so far, so giving it less weight (or leaving it out) understates
    // the average exactly when a queue is falling behind or being passed over.
    const waitSamples = [...servedWaits, ...renegedWaits, ...inProgressWaits];
    const avgWait = waitSamples.length > 0
      ? +(waitSamples.reduce((a, b) => a + b, 0) / waitSamples.length).toFixed(4)
      : null;
    const serviceSamples = finished
      .map(entityServiceAfterWarmup)
      .filter(value => value != null);
    const avgSvc = serviceSamples.length
      ? serviceSamples.reduce((s, value) => s + value, 0) / serviceSamples.length
      : null;
    const sojournSamples = [...finished, ...reneged]
      .map(entitySojournAfterWarmup)
      .filter(value => value != null);
    const avgSojourn = sojournSamples.length
      ? sojournSamples.reduce((s, value) => s + value, 0) / sojournSamples.length
      : null;
    const maxSojourn = sojournSamples.length
      ? Math.max(...sojournSamples)
      : null;

    const inProgressAtEnd = customers.filter(e => e.status === "waiting" || e.status === "serving");
    const servedSojourns = finished
      .map(entitySojournAfterWarmup)
      .filter(v => v != null);
    const renegedSojourns = reneged
      .map(entitySojournAfterWarmup)
      .filter(v => v != null);
    const inProgressSojourns = inProgressAtEnd.map(e => {
      const partial = truncateInterval(e.arrivalTime, clock);
      return Math.max(0, partial);
    }).filter(v => v > 0);
    const timeInSystemSamples = [...servedSojourns, ...renegedSojourns, ...inProgressSojourns];
    const avgTimeInSystem = timeInSystemSamples.length > 0
      ? +(timeInSystemSamples.reduce((a, b) => a + b, 0) / timeInSystemSamples.length).toFixed(4)
      : null;

    const servedRatio = total > 0
      ? +(served.length / total).toFixed(4)
      : null;

    /** @type {Record<string, any>} */
    const outcomes = {};
    const ensureOutcome = (/** @type {any} */ entity) => {
      // In practice every reneged/balked entity already has entity.outcome
      // set by RENEGE/discardFailedJoin, so this fallback is defense-in-
      // depth for a hypothetical future path that flips status without it.
      const fallbackStatus = entity.status === "reneged" ? "reneged" : entity.status === "balked" ? "balked" : "completed";
      const fallbackRoute = entity.status === "reneged" ? "status:reneged" : entity.status === "balked" ? "status:balked" : "status:done";
      const fallbackLabel = entity.status === "reneged" ? "Reneged" : entity.status === "balked" ? "Balked" : "Completed";
      return entity.outcome || {
        status: fallbackStatus,
        routeId: fallbackRoute,
        routeLabel: fallbackLabel,
        endedBy: "status",
        endedAt: entity.renegeTime ?? entity.balkTime ?? entity.completionTime ?? null,
      };
    };
    for (const entity of customers) {
      if (entity.status !== "done" && entity.status !== "reneged" && entity.status !== "balked") continue;
      const outcome = ensureOutcome(entity);
      if (outcome.endedAt != null && outcome.endedAt < _statsResetTime) continue;
      const routeId = outcome.routeId || `${outcome.status || entity.status}:unknown`;
      if (!outcomes[routeId]) {
        outcomes[routeId] = {
          routeId,
          routeLabel: outcome.routeLabel || routeId,
          status: outcome.status || (entity.status === "reneged" ? "reneged" : "completed"),
          endedBy: outcome.endedBy || "unknown",
          count: 0,
          ...(quantityEnabled ? { quantity: 0 } : {}),
          _waitSum: 0, _waitN: 0,
          _sojournSum: 0, _sojournN: 0,
        };
      }
      outcomes[routeId].count++;
      if (quantityEnabled) outcomes[routeId].quantity += qtyOf(entity);
      const wait = entityWaitAfterWarmup(entity);
      if (Number.isFinite(wait)) { outcomes[routeId]._waitSum += wait; outcomes[routeId]._waitN++; }
      const endTime = entity.completionTime ?? entity.renegeTime ?? entity.balkTime ?? null;
      const sojourn = endTime != null ? truncateInterval(entity.arrivalTime, endTime) : null;
      if (Number.isFinite(sojourn)) { outcomes[routeId]._sojournSum += sojourn; outcomes[routeId]._sojournN++; }
    }
    for (const o of Object.values(outcomes)) {
      finalizeWeightedStats(o);
      if (quantityEnabled) o.quantity = roundQty(o.quantity);
    }
    const elapsed = clock - _statsResetTime;
    const avgWip = elapsed > 0 ? +(_wipIntegral / elapsed).toFixed(4) : 0;
    // Little's Law check: L = λW → W = L/λ. L is the time-average number in
    // the system (waiting AND in service), so W is time in system — compare
    // it with measured time in system (sojourn), not with queue wait alone
    // (which differed by the whole service time and flagged every model).
    // λ counts every stay that avgSojourn averages, merged ones included.
    const arrivalRate = elapsed > 0 ? finished.length / elapsed : 0;
    const avgTimeInSystemByLittle = arrivalRate > 0 ? +(avgWip / arrivalRate).toFixed(4) : null;
    const waitDiscrepancy = avgSojourn != null && avgTimeInSystemByLittle != null && avgTimeInSystemByLittle > 0
      ? Math.round((Math.abs(avgSojourn - avgTimeInSystemByLittle) / avgTimeInSystemByLittle) * 100)
      : null;

    /** @type {Record<string, any>} */
    const perResource = {};
    /** @type {Record<string, any>} */
    const perShiftBuckets = {}; // { type: { label: { busyTimeSum, completions } } }
    // Seed every server-role type up front, not just ones with a currently-alive
    // instance — a calendar-closed resource legitimately has 0 current entities
    // at snapshot time, but its utilisation/perShiftUtil history (accumulated in
    // state.__shiftTimeline, independent of current population) must still be
    // reported rather than silently vanishing from the summary.
    for (const et of runtimeModel.entityTypes || []) {
      if (et.role !== "server") continue;
      perResource[et.name] = { total: 0, busyTimeSum: 0, starvationTimeSum: 0, maxContStarvDur: 0, downtimeSum: 0, failureCount: 0 };
    }
    for (const srv of servers) {
      if (!perResource[srv.type]) perResource[srv.type] = { total: 0, busyTimeSum: 0, starvationTimeSum: 0, maxContStarvDur: 0, downtimeSum: 0, failureCount: 0 };
      perResource[srv.type].total++;
      const busyTime = (srv._busyTime || 0) + (
        srv.status === "busy" && srv._busyStart != null
          ? Math.max(0, clock - srv._busyStart)
          : 0
      );
      perResource[srv.type].busyTimeSum += busyTime;
      const turnaroundTime = (srv._turnaroundTime || 0) + (
        srv.status === "turnaround" && srv._turnaroundStart != null
          ? Math.max(0, clock - srv._turnaroundStart)
          : 0
      );
      if (turnaroundTime > 0) perResource[srv.type].turnaroundTimeSum = (perResource[srv.type].turnaroundTimeSum || 0) + turnaroundTime;
      if (srv._turnaroundCount) perResource[srv.type].turnaroundCount = (perResource[srv.type].turnaroundCount || 0) + srv._turnaroundCount;
      // A server still down at the end counts too; repairServers only books a
      // failure once it is repaired.
      const stillDown = srv.status === "failed" && srv._failedAt != null;
      perResource[srv.type].downtimeSum  += (srv._totalDowntime || 0) + (stillDown ? Math.max(0, clock - srv._failedAt) : 0);
      perResource[srv.type].failureCount += (srv._failureCount  || 0) + (stillDown ? 1 : 0);

      // Per-skill busy time accumulation
      if (srv._skillBusyTime) {
        if (!perResource[srv.type].skillBusyTimeSum) perResource[srv.type].skillBusyTimeSum = {};
        for (const [skill, bt] of Object.entries(srv._skillBusyTime)) {
          perResource[srv.type].skillBusyTimeSum[skill] = (perResource[srv.type].skillBusyTimeSum[skill] || 0) + bt;
        }
      }

      // Per-shift utilisation bucket (F86.4) — each completed stint's duration is
      // already attributed to the label active when THAT stint started (see
      // _shiftBusyTime in releaseServerClaim); only the still-in-progress partial
      // (if this server is busy right now) needs adding here, against its current
      // label. Do not use the lifetime `busyTime` total here — that would
      // re-misattribute every prior stint to just the current label again.
      const addToBucket = (/** @type {string} */ label, /** @type {number} */ amount, completions = 0) => {
        if (!label || (!amount && !completions)) return;
        if (!perShiftBuckets[srv.type]) perShiftBuckets[srv.type] = {};
        if (!perShiftBuckets[srv.type][label]) perShiftBuckets[srv.type][label] = { busyTimeSum: 0, completions: 0 };
        perShiftBuckets[srv.type][label].busyTimeSum += amount;
        perShiftBuckets[srv.type][label].completions += completions;
      };
      for (const [label, bt] of Object.entries(srv._shiftBusyTime || {})) addToBucket(label, bt);
      for (const [label, n] of Object.entries(srv._shiftCompletions || {})) addToBucket(label, 0, n);
      if (srv.status === "busy" && srv._busyStart != null) {
        const segStart = Math.max(srv._shiftSegStart ?? srv._busyStart, srv._busyStart);
        addToBucket(srv._shiftLabel, Math.max(0, clock - segStart));
      }

      // Flush active starvation timer if running
      if (srv._starvationStart != null && srv.status === "idle") {
        const starvTime = (srv._starvationTime || 0) + Math.max(0, clock - srv._starvationStart);
        perResource[srv.type].starvationTimeSum += starvTime;
        const contDur = (srv._starvationTime || 0) + Math.max(0, clock - srv._starvationStart);
        if (contDur > perResource[srv.type].maxContStarvDur) perResource[srv.type].maxContStarvDur = contDur;
        srv._starvationTime = starvTime;
        delete srv._starvationStart;
      } else if (srv._starvationTime) {
        perResource[srv.type].starvationTimeSum += srv._starvationTime;
        if (srv._starvationTime > perResource[srv.type].maxContStarvDur) perResource[srv.type].maxContStarvDur = srv._starvationTime;
      }
    }
    // Fold in stats flushed from servers already retired during the run (see
    // flushRetiredServerStats) — without this, a resource that opens/closes
    // every day (any weekly schedulePattern) loses all its historical busy
    // time from the summary the moment its last-open-period servers retire.
    for (const [type, acc] of Object.entries(state.__retiredResourceStats || {})) {
      if (!perResource[type]) perResource[type] = { total: 0, busyTimeSum: 0, starvationTimeSum: 0, maxContStarvDur: 0, downtimeSum: 0, failureCount: 0 };
      const r = perResource[type];
      r.busyTimeSum      += acc.busyTimeSum;
      if (acc.turnaroundTimeSum) r.turnaroundTimeSum = (r.turnaroundTimeSum || 0) + acc.turnaroundTimeSum;
      r.starvationTimeSum += acc.starvationTimeSum;
      r.downtimeSum      += acc.downtimeSum;
      r.failureCount     += acc.failureCount;
      if (acc.maxContStarvDur > r.maxContStarvDur) r.maxContStarvDur = acc.maxContStarvDur;
      if (Object.keys(acc.skillBusyTimeSum).length) {
        r.skillBusyTimeSum = r.skillBusyTimeSum || {};
        for (const [skill, bt] of Object.entries(acc.skillBusyTimeSum)) {
          r.skillBusyTimeSum[skill] = (r.skillBusyTimeSum[skill] || 0) + bt;
        }
      }
      if (Object.keys(acc.perShiftBusyTimeSum).length) {
        if (!perShiftBuckets[type]) perShiftBuckets[type] = {};
        for (const [label, bt] of Object.entries(acc.perShiftBusyTimeSum)) {
          if (!perShiftBuckets[type][label]) perShiftBuckets[type][label] = { busyTimeSum: 0, completions: 0 };
          perShiftBuckets[type][label].busyTimeSum += bt;
        }
      }
      for (const [label, n] of Object.entries(acc.perShiftCompletions || {})) {
        if (!perShiftBuckets[type]) perShiftBuckets[type] = {};
        if (!perShiftBuckets[type][label]) perShiftBuckets[type][label] = { busyTimeSum: 0, completions: 0 };
        perShiftBuckets[type][label].completions += n;
      }
    }
    for (const type of Object.keys(perResource)) {
      const r = perResource[type];
      // Server-time on shift. With a shift schedule the headcount varies, so
      // it is summed over the periods; the number of servers left at the end
      // says nothing about the rest of the run.
      const shiftTimeline = state.__shiftTimeline?.[type] || [];
      const denominator = shiftTimeline.length > 0
        ? shiftTimeline.reduce((/** @type {number} */ sum, /** @type {any} */ p) => sum + truncateInterval(p.startTime, p.endTime ?? clock) * p.capacity, 0)
        : elapsed * r.total;
      // Turnaround (B4) counts toward utilisation — the server is committed
      // to the work even though no entity is with it — and is also reported
      // on its own so busy-with-entity time stays visible.
      const turnaroundSum = r.turnaroundTimeSum || 0;
      r.utilisation = denominator > 0 ? +((r.busyTimeSum + turnaroundSum) / denominator).toFixed(4) : 0;
      if (turnaroundSum > 0 || turnaroundSpecFor(runtimeModel, type)) {
        r.turnaroundTime = +turnaroundSum.toFixed(4);
        r.turnaroundFraction = denominator > 0 ? +(turnaroundSum / denominator).toFixed(4) : 0;
        r.busyUtilisation = denominator > 0 ? +(r.busyTimeSum / denominator).toFixed(4) : 0;
        r.turnaroundCount = r.turnaroundCount || 0;
      }
      r.skillUtil = r.skillBusyTimeSum ? Object.fromEntries(
        Object.entries(r.skillBusyTimeSum).map(([skill, bt]) => [skill, denominator > 0 ? +(bt / denominator).toFixed(4) : 0])
      ) : undefined;
      // Starvation: idle server-time while a queue this type serves had work
      // waiting (see accountStarvation). Not tracked (null) for types no plain
      // ASSIGN serves.
      const starve = _starvation.get(String(type).trim().toLowerCase());
      if (starve) {
        const openStretch = starve.since != null ? clock - starve.since : 0;
        const longest = Math.max(starve.maxStretch, openStretch);
        r.starvationTime = r.total > 0 ? +(starve.serverTime / r.total).toFixed(4) : 0;
        r.starvationPct = denominator > 0 ? +(starve.serverTime / denominator).toFixed(4) : 0;
        r.maxStarvationDuration = longest > 0 ? +longest.toFixed(4) : null;
      } else {
        r.starvationTime = null;
        r.starvationPct = null;
        r.maxStarvationDuration = null;
      }
      r.totalDowntime = +r.downtimeSum.toFixed(4);
      r.availability  = denominator > 0 ? +Math.max(0, 1 - r.downtimeSum / denominator).toFixed(4) : 1;
      r.meanDowntimePerFailure = r.failureCount > 0 ? +(r.downtimeSum / r.failureCount).toFixed(4) : null;

      // Per-shift utilisation (F86.4) — for any resource type with shift timeline data
      const timeline = state.__shiftTimeline?.[type] || [];
      const buckets = perShiftBuckets[type] || {};
      if (timeline.length > 0) {
        r.perShiftUtil = timeline
          // A period that ended before warm-up finished has no measured time.
          .filter((/** @type {any} */ period) => (period.endTime ?? clock) > _statsResetTime)
          .map((/** @type {any} */ period) => {
          const label = `shift_${period.startTime}_cap${period.capacity}`;
          const bucket = buckets[label] || { busyTimeSum: 0 };
          // Clip to the post-warmup window: busyTimeSum only ever accrues after
          // _statsResetTime (server _busyTime is zeroed at warmup), so a period
          // that spans the warmup boundary must not count its pre-warmup span
          // in elapsed, or utilisation for that period is understated.
          const periodStart = Math.max(period.startTime, _statsResetTime);
          const periodEnd = period.endTime ?? clock;
          const pElapsed = Math.max(0, periodEnd - periodStart);
          const pDenom = pElapsed * period.capacity;
          return {
            label: `T=${period.startTime} cap=${period.capacity}`,
            startTime: period.startTime,
            endTime: period.endTime ?? clock,
            plannedCapacity: period.capacity,
            busyTimeSum: +bucket.busyTimeSum.toFixed(4),
            elapsed: pElapsed,
            utilisation: pDenom > 0 ? +(bucket.busyTimeSum / pDenom).toFixed(4) : 0,
            completions: bucket.completions || 0,
          };
        });
        // Calendar-aware overall utilisation: aggregate the same per-period
        // open-capacity-time the per-shift breakdown above already computes,
        // instead of the plain wall-clock elapsed*headcount denominator used
        // for `r.utilisation`.
        const busySum = r.perShiftUtil.reduce((/** @type {any} */ s, /** @type {any} */ p) => s + p.busyTimeSum, 0);
        const denomSum = r.perShiftUtil.reduce((/** @type {any} */ s, /** @type {any} */ p) => s + p.elapsed * p.plannedCapacity, 0);
        r.calendarUtilisation = denomSum > 0 ? +((busySum + turnaroundSum) / denomSum).toFixed(4) : 0;
        // Overwrite r.utilisation with the shift-correct value so downstream
        // consumers that do not check calendarUtilisation first get the right
        // answer for shift-scheduled resources.
        r.utilisation = r.calendarUtilisation;
        if (starve && denomSum > 0) r.starvationPct = +(starve.serverTime / denomSum).toFixed(4);
      }
      // Schedule adherence (F86.5) — weekly patterns only
      const match = (/** @type {any} */ a, /** @type {any} */ b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
      const et = (runtimeModel.entityTypes || []).find((/** @type {any} */ et) => et.role === "server" && match(et.name, type));
      if (et?.schedulePattern?.type === 'weekly') {
        const adhSamples = state.__scheduleAdherenceSamples?.[type.toLowerCase()];
        if (adhSamples && adhSamples.total > 0) {
          r.scheduleAdherence = +(adhSamples.matching / adhSamples.total).toFixed(4);
        }
      }

      delete r.busyTimeSum;
      delete r.starvationTimeSum;
      delete r.maxContStarvDur;
      delete r.downtimeSum;
      delete r.skillBusyTimeSum;
    }

    // Flush and add utilisation streak data
    for (const [type, streak] of Object.entries(_utilStreaks)) {
      if (!perResource[type]) continue;
      if (streak.highStart != null) {
        const dur = clock - streak.highStart;
        if (dur > streak.maxHigh) streak.maxHigh = dur;
      }
      if (streak.zeroStart != null) {
        const dur = clock - streak.zeroStart;
        if (dur > streak.maxZero) streak.maxZero = dur;
      }
      perResource[type].maxSustainedHighUtil = streak.maxHigh > 0 ? +streak.maxHigh.toFixed(4) : null;
      perResource[type].maxSustainedZeroUtil = streak.maxZero > 0 ? +streak.maxZero.toFixed(4) : null;
    }

    const totalCost   = state.__totalCost || 0;
    const costPerServed = served.length > 0 ? +(totalCost / served.length).toFixed(4) : null;

    // Container level summary (G21)
    /** @type {Record<string, any>} */
    const containerLevels = {};
    for (const ct of runtimeModel.containerTypes || []) {
      const level = state[`__container_${ct.id}`] ?? 0;
      const integral = state[`__containerIntegral_${ct.id}`] ?? 0;
      const prev = state[`__containerPrev_${ct.id}`] ?? 0;
      // Flush remaining area up to current clock
      const totalIntegral = integral + level * Math.max(0, clock - prev);
      containerLevels[ct.id] = {
        min:   +(state[`__containerStatMin_${ct.id}`] ?? level).toFixed(4),
        max:   +(state[`__containerStatMax_${ct.id}`] ?? level).toFixed(4),
        avg:   elapsed > 0 ? +(totalIntegral / elapsed).toFixed(4) : +level.toFixed(4),
        final: +level.toFixed(4),
      };
    }

    // Plan deviation: average of (arrivalTime - _plannedTime) for planned entities
    const plannedEntities = customers.filter(e => e._plannedTime != null && e.arrivalTime != null);
    const avgPlanDeviation = plannedEntities.length
      ? +(plannedEntities.reduce((s, e) => s + (e.arrivalTime - e._plannedTime), 0) / plannedEntities.length).toFixed(4)
      : null;

    // Per-section metrics
    /** @type {Record<string, any>} */
    const sectionStats = {};
    /** @type {Record<string, any>} */
    const journeys = {};
    /** @type {Record<string, number>} */
    const journeyQuantities = {};
    if (runtimeModel.sections?.length) {
      /** @type {Record<string, any>} */
      const queueIdByName = {};
      for (const q of runtimeModel.queues || []) {
        if (q.id && q.name) queueIdByName[q.name.trim().toLowerCase()] = q.id;
      }
      /** @type {Record<string, any>} */
      const sectionMemberSet = {};
      for (const sec of runtimeModel.sections) {
        sectionMemberSet[sec.id] = new Set(sec.memberIds || []);
        sectionStats[sec.id] = { count: 0, _sojournSum: 0 };
      }
      for (const entity of customers) {
        if (!entity.stages?.length) continue;
        const visitedSections = [];
        let lastSection = null;
        for (const sec of runtimeModel.sections) {
          let sojourn = 0, didVisit = false;
          for (const stage of entity.stages) {
            const qid = queueIdByName[stage.queueName?.trim().toLowerCase()];
            if (!qid || !sectionMemberSet[sec.id].has(qid)) continue;
            didVisit = true;
            sojourn += truncateInterval(stage.waitStartedAt, stage.serviceStartedAt)
                     + truncateInterval(stage.serviceStartedAt, stage.serviceEndedAt);
          }
          if (didVisit) {
            sectionStats[sec.id].count++;
            sectionStats[sec.id]._sojournSum += sojourn;
            if (sec.id !== lastSection) { visitedSections.push(sec.id); lastSection = sec.id; }
          }
        }
        if (visitedSections.length > 0) {
          // isDone means "reached a terminal state" (done/reneged/balked), not
          // literally status === "done" — kept the historical name.
          const isDone = entity.status === "done" || entity.status === "reneged" || entity.status === "balked";
          let sink;
          if (!isDone)                          sink = "Incomplete";
          else if (entity.outcome?.routeLabel)  sink = entity.outcome.routeLabel;
          else if (entity.status === "reneged") sink = "Reneged";
          else if (entity.status === "balked")  sink = "Balked";
          else                                  sink = null;
          const key = sink != null
            ? [...visitedSections, sink].join("→")
            : visitedSections.join("→");
          journeys[key] = (journeys[key] || 0) + 1;
          if (quantityEnabled) journeyQuantities[key] = (journeyQuantities[key] || 0) + qtyOf(entity);
        }
      }
      for (const sec of runtimeModel.sections) {
        const s = sectionStats[sec.id];
        s.avgSojourn = s.count > 0 ? +(s._sojournSum / s.count).toFixed(4) : null;
        delete s._sojournSum;
      }
    }

    /** @type {Record<string, any>} */
    const queueJourneys = {};
    /** @type {Record<string, number>} */
    const queueJourneyQuantities = {};
    for (const entity of customers) {
      if (!entity.stages?.length) continue;
      const queueParts = entity.stages.map((/** @type {any} */ s) => s.queueName).filter(Boolean);
      if (!queueParts.length) continue;
      const isDone = entity.status === "done" || entity.status === "reneged" || entity.status === "balked";
      let sink;
      if (!isDone)                          sink = "Incomplete";
      else if (entity.outcome?.routeLabel)  sink = entity.outcome.routeLabel;
      else if (entity.status === "reneged") sink = "Reneged";
      else if (entity.status === "balked")  sink = "Balked";
      else                                  sink = null;
      const path = sink != null ? [...queueParts, sink].join("→") : queueParts.join("→");
      queueJourneys[path] = (queueJourneys[path] || 0) + 1;
      if (quantityEnabled) queueJourneyQuantities[path] = (queueJourneyQuantities[path] || 0) + qtyOf(entity);
    }

    // Quantity (B1) through each queue / processed by each resource type:
    // credited per completed post-warm-up stage, so it lines up with the
    // stage-based wait/service statistics. A co-seized stage credits every
    // server type that took part.
    /** @type {Record<string, number>} */
    const quantityThroughByQueue = {};
    if (quantityEnabled) {
      for (const entity of customers) {
        const q = qtyOf(entity);
        if (!q || !entity.stages?.length) continue;
        for (const stage of entity.stages) {
          if ((stage.serviceStartedAt ?? 0) < _statsResetTime) continue;
          // The batch carries this quantity through the queue; once the batch
          // is opened its members would otherwise add it a second time.
          if (stage.batched) continue;
          if (stage.queueName) quantityThroughByQueue[stage.queueName] = (quantityThroughByQueue[stage.queueName] || 0) + q;
          const types = Array.isArray(stage.serverTypes) ? stage.serverTypes : [stage.serverType];
          for (const t of types) {
            if (t && perResource[t]) perResource[t].quantityProcessed = (perResource[t].quantityProcessed || 0) + q;
          }
        }
      }
      for (const k of Object.keys(quantityThroughByQueue)) quantityThroughByQueue[k] = roundQty(quantityThroughByQueue[k]);
      for (const r of Object.values(perResource)) r.quantityProcessed = roundQty(r.quantityProcessed || 0);
      for (const k of Object.keys(journeyQuantities)) journeyQuantities[k] = roundQty(journeyQuantities[k]);
      for (const k of Object.keys(queueJourneyQuantities)) queueJourneyQuantities[k] = roundQty(queueJourneyQuantities[k]);
    }

    // Activity throughput: how many entities each activity (C-event) started.
    // _eventCounts tracks every B/C-event firing (see fireBEvent/fireCEvent in
    // phases.js), with a C-event credited once per entity it starts — a single
    // DELAY firing moves every waiting entity at once, so counting firings
    // under-reported DELAY activities by the batch size. `firings` keeps the
    // raw number of times the C-event fired.
    /** @type {Record<string, any>} */
    const activityCounts = {};
    for (const ev of runtimeModel.cEvents || []) {
      const count = (_eventCounts[ev.id] || 0) - (_eventCountsAtReset[ev.id] || 0);
      if (count > 0) activityCounts[ev.id] = { name: ev.name || ev.id, count, firings: (_cEventFirings[ev.id] || 0) - (_cEventFiringsAtReset[ev.id] || 0) };
    }

    return {
      total,
      served:            served.length,
      reneged:           reneged.length,
      balked:            balked.length,
      avgWait:           avgWait   != null ? +avgWait.toFixed(4)   : null,
      avgTimeInSystemByLittle,
      waitDiscrepancy,
      waitSamplesBreakdown: {
        served:      servedWaits.length,
        reneged:     renegedWaits.length,
        inProgress:  inProgressWaits.length,
      },
      terminatingState: {
        waitingAtEnd: waitingAtEnd.length,
        servingAtEnd,
        wipPct: total > 0 ? Math.round(((waitingAtEnd.length + servingAtEnd) / total) * 100) : 0,
      },
      avgSvc:            avgSvc    != null ? +avgSvc.toFixed(4)    : null,
      avgSojourn:        avgSojourn!= null ? +avgSojourn.toFixed(4): null,
      maxSojourn:        maxSojourn!= null ? +maxSojourn.toFixed(4): null,
      avgTimeInSystem:   avgTimeInSystem != null ? +avgTimeInSystem.toFixed(4) : null,
      servedRatio,
      avgWIP:            avgWip,
      totalCost:         +totalCost.toFixed(4),
      costPerServed,
      avgPlanDeviation,
      outcomes:          Object.keys(outcomes).length      ? outcomes      : undefined,
      perResource:       Object.keys(perResource).length   ? perResource   : undefined,
      perQueue:          Object.keys(_perQueue).length     ? { ..._perQueue } : undefined,
      containerLevels:   Object.keys(containerLevels).length ? containerLevels : undefined,
      preemptCounts:     Object.keys(state.__preemptCounts || {}).length ? { ...state.__preemptCounts } : undefined,
      activityCounts:    Object.keys(activityCounts).length ? activityCounts : undefined,
      sections:          Object.keys(sectionStats).length  ? sectionStats  : undefined,
      journeys:          Object.keys(journeys).length      ? journeys      : undefined,
      queueJourneys:     Object.keys(queueJourneys).length ? queueJourneys : undefined,
      // Quantity (B1) — only when an entity type sets quantityAttr.
      ...(quantityEnabled ? {
        servedQuantity:          roundQty(served.reduce((sum, e) => sum + qtyOf(e), 0)),
        quantityInSystem:        roundQty(customers.filter(e => e.status === "waiting" || e.status === "serving").reduce((sum, e) => sum + qtyOf(e), 0)),
        renegedQuantity:         roundQty(reneged.reduce((sum, e) => sum + qtyOf(e), 0)),
        balkedQuantity:          roundQty(balked.reduce((sum, e) => sum + qtyOf(e), 0)),
        quantityThroughByQueue,
        ...(Object.keys(journeyQuantities).length ? { journeyQuantities } : {}),
        ...(Object.keys(queueJourneyQuantities).length ? { queueJourneyQuantities } : {}),
        quantityAttrs:           Object.fromEntries((runtimeModel.entityTypes || []).filter((/** @type {any} */ et) => et.role !== "server" && et.quantityAttr).map((/** @type {any} */ et) => [et.name, et.quantityAttr])),
      } : {}),
      warmupPeriod,
      excludedCount:     _excludedCount,
      phaseCTruncated:   _phaseCTruncated,
      maxCPasses,
      purgePeriodUsed:   _purgePhase ? !!(purgeConfig.enabled) : false,
      purgeStartTime:    _purgeStartedAt,
      warnings,
    };
  }

  function getRuntimeMetrics(entitiesCompleted = state.__served || 0) {
    return {
      wall_clock_ms: Math.round(_wallClockMs),
      replications: 1,
      events_processed: _runtimeMetrics.eventsProcessed,
      c_event_scans: _runtimeMetrics.cEventScans,
      c_events_fired: _runtimeMetrics.cEventsFired,
      entities_created: _runtimeMetrics.entitiesCreated,
      entities_completed: entitiesCompleted,
      max_queue_length_by_queue: Object.keys(_runtimeMetrics.maxQueueLengthByQueue).length
        ? { ..._runtimeMetrics.maxQueueLengthByQueue }
        : undefined,
      max_future_event_list_size: _runtimeMetrics.maxFutureEventListSize,
    };
  }

  /**
   * Reschedule a planned-arrival FEL entry to a new simulation time.
   * Matches FEL entries by entityId in _scheduleRowAttrs (planned arrivals) or
   * by _contextCustId (service completion events for a named entity).
   * Returns true if at least one entry was updated.
   *
   * @param {string} entityId  Value of the entity's entityId attribute
   * @param {number} newSimTime  New scheduled time in simulation units
   */
  function updateScheduledTime(entityId, newSimTime) {
    if (!entityId || !Number.isFinite(newSimTime)) return false;
    if (newSimTime < clock) return false; // never reschedule an event before the current clock — violates FEL monotonicity
    let updated = false;
    for (const entry of fel) {
      const scheduledEntityId = entry._scheduleRowAttrs?.entityId;
      if (scheduledEntityId === entityId) {
        entry._plannedArrivalTime = entry._plannedArrivalTime ?? entry.scheduledTime;
        entry.scheduledTime = newSimTime;
        updated = true;
      }
    }
    if (updated) fel.sort((a, b) => a.scheduledTime - b.scheduledTime);
    return updated;
  }

  return {
    step,
    runAll,
    buildResult:          (/** @type {Record<string, any>} */ options = {}) => buildRunResult(options?.cancelled ? options : null),
    getSnap:              () => snap(clock),
    getFelSize:           () => fel.length,
    getCycleCount:        () => _cycleCount,
    getClock:             () => clock,
    // Cheap per-step probes for run-time pause rules (no snapshot needed).
    getQueueDepth:        (/** @type {string} */ queueName) => (indexBucket(queueIndex, queueName) || []).length,
    getQueueJoins:        (/** @type {string} */ queueName) => indexJoinCount(queueIndex, queueName),
    getProgress:          (overrides = {}) => getProgressSnapshot(overrides),
    getSummary,
    getRuntimeMetrics,
    getTimeSeries:        () => _timeSeries ?? undefined,
    getWaitDist:          () => computeWaitDist(allEntitiesForStats()),
    getWaitByArrival:     () => computeWaitByArrival(allEntitiesForStats()),
    getEntitySummary:     () => allEntitiesForStats().map(e => ({ ...e, attrs: { ...e.attrs } })),
    updateScheduledTime,
  };
}

