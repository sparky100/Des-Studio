// @ts-check
// engine/macros.js — Effect macro registry
//
// EXTENDING: To add a new macro (e.g. BATCH, PRIORITY_ASSIGN):
//   1. Add an entry to MACROS below
//   2. pattern:  regex matching the macro call
//   3. apply:    function(match, ctx) => void
//      ctx contains: { entities, state, helpers, clock, felRef,
//                      setLastCustId, setLastSrvId, getLastCustId, getLastSrvId,
//                      scheduleEvent, msgs }
//   3. No changes needed anywhere else

import { sampleAttrs } from "./distributions.js";
import { evaluatePredicate } from "./conditions.js";
import { isMeaningfulRoutingBranch } from "../model/conditionFormat.js";
import { PREEMPT_ASSIGN_PATTERN, applyPreemptAssign } from "./preemptAssign.js";
import { claimServerForEntity, releaseServerClaim, clearWaitingState, selectWaiting, listWaiting, preemptCustomer, repairServers, attemptQueueJoin, indexRemove, indexRemoveServer, indexBucket, indexTrackEntity, indexUntrackEntity, findEntityById, flushRetiredServerStats, noteShiftCompletion, selectVictimServer, noteServiceInterrupted, setOutcome, MERGED, beginTurnaround, endTurnaround, isCarriedClaim, consumeLostClaim, noteServerClaim, mayHoldOtherServers, markTerminal, setServerStatus, waitedSoFar } from "./entities.js";

// ctx is an intentionally loose bag — see the EXTENDING note above and the
// per-macro usages below for the (large, and macro-specific) set of fields
// that can be present. Record<string, any> reflects that honestly.
/**
 * @typedef {{
 *   name: string,
 *   pattern: RegExp,
 *   apply: (match: RegExpMatchArray, ctx: Record<string, any>) => void,
 * }} MacroDef
 */

// ── Private helpers shared across multiple macros ────────────────────────────

/**
 * @param {string} s
 * @returns {any} a number, boolean, string, or raw string fallback
 */
function resolveScalarString(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
    return s.slice(1, -1);
  if (s === 'true')  return true;
  if (s === 'false') return false;
  const n = safeArithmetic(s);
  if (!isNaN(n)) return n;
  const num = Number(s);
  if (!isNaN(num) && s !== '') return num;
  return s;
}

/**
 * @param {Record<string, any>} state
 * @param {number} clock
 * @param {string} cName
 */
function flushContainerIntegral(state, clock, cName) {
  const key  = `__container_${cName}`;
  const prev = state[`__containerPrev_${cName}`] ?? clock;
  state[`__containerIntegral_${cName}`] =
    (state[`__containerIntegral_${cName}`] ?? 0) + state[key] * Math.max(0, clock - prev);
  state[`__containerPrev_${cName}`] = clock;
}

/**
 * @param {Record<string, any>} state
 * @param {string} cName
 * @param {number} newLevel
 */
function updateContainerMinMax(state, cName, newLevel) {
  const minKey = `__containerMin_${cName}`;
  const maxKey = `__containerMax_${cName}`;
  if (newLevel < (state[minKey] ?? newLevel)) state[minKey] = newLevel;
  if (newLevel > (state[maxKey] ?? newLevel)) state[maxKey] = newLevel;
  // Reporting min/max — reset at warm-up (engine/index.js), unlike the
  // condition-visible keys above.
  const statMinKey = `__containerStatMin_${cName}`;
  const statMaxKey = `__containerStatMax_${cName}`;
  if (newLevel < (state[statMinKey] ?? newLevel)) state[statMinKey] = newLevel;
  if (newLevel > (state[statMaxKey] ?? newLevel)) state[statMaxKey] = newLevel;
}


/** @param {Record<string, any>} ctx */
function resolveContextEntity(ctx) {
  const custId = ctx.getLastCustId();
  return custId != null ? findEntityById(ctx.index, ctx.entities, custId) : null;
}

// ── Safe scalar expression evaluator (replaces new Function in applyScalar) ──

// Recursive descent parser for arithmetic on number literals: + - * / ()
// Exported so the UI (EffectPicker) can validate expression-bearing effect
// operands (BATCH/FILL/DRAIN/ASSIGN container amounts) against the exact
// grammar the engine accepts, without duplicating or drifting from it.
/** @param {string} s */
export function safeArithmetic(s) {
  let i = 0;
  function skipWS() { while (i < s.length && s[i] === ' ') i++; }
  /** @returns {number} */
  function parseNumber() {
    skipWS();
    let str = '';
    if (i < s.length && s[i] === '-') { str += '-'; i++; }
    while (i < s.length && /[\d.]/.test(s[i])) str += s[i++];
    // Very small or large values are written with an exponent (1e-7).
    const exponent = /\d\.?$/.test(str) ? s.slice(i).match(/^e[+-]?\d+/i) : null;
    if (exponent) { str += exponent[0]; i += exponent[0].length; }
    return str ? parseFloat(str) : NaN;
  }
  /** @returns {number} */
  function parsePrimary() {
    skipWS();
    // Math functions: min(a,b), max(a,b), abs(a), round(a), floor(a), ceil(a)
    const rest = s.slice(i);
    const fnM  = rest.match(/^(min|max|abs|round|floor|ceil)\s*\(/i);
    if (fnM) {
      const fn = fnM[1].toLowerCase();
      i += fnM[0].length;
      const arg1 = parseAddSub();
      skipWS();
      let result;
      if (fn === 'abs' || fn === 'round' || fn === 'floor' || fn === 'ceil') {
        if (i < s.length && s[i] === ')') i++;
        result = Math[fn](arg1);
      } else {
        if (i < s.length && s[i] === ',') i++;
        const arg2 = parseAddSub();
        skipWS();
        if (i < s.length && s[i] === ')') i++;
        result = fn === 'min' ? Math.min(arg1, arg2) : Math.max(arg1, arg2);
      }
      return result;
    }
    if (i < s.length && s[i] === '(') {
      i++;
      const v = parseAddSub();
      skipWS();
      if (i < s.length && s[i] === ')') i++;
      return v;
    }
    // A minus in front of a bracket, a function or a negative value: -(a), -max(a,b), --5.
    if (s[i] === '-' && !/^-[\d.]/.test(s.slice(i))) {
      i++;
      return -parsePrimary();
    }
    return parseNumber();
  }
  /** @returns {number} */
  function parseMulDiv() {
    let result = parsePrimary();
    skipWS();
    while (i < s.length && (s[i] === '*' || s[i] === '/')) {
      const op = s[i++];
      const right = parsePrimary();
      result = op === '*' ? result * right : (right !== 0 ? result / right : NaN);
      skipWS();
    }
    return result;
  }
  /** @returns {number} */
  function parseAddSub() {
    let result = parseMulDiv();
    skipWS();
    while (i < s.length && (s[i] === '+' || s[i] === '-')) {
      const op = s[i++];
      const right = parseMulDiv();
      result = op === '+' ? result + right : result - right;
      skipWS();
    }
    return result;
  }
  const result = parseAddSub();
  skipWS();
  return i === s.length ? result : NaN;
}

// Evaluate a scalar RHS expression after state variable substitution.
// Returns a number, boolean, string, or raw string fallback — never executes code.
/**
 * @param {string} v
 * @returns {any}
 */
function safeEvalScalar(v) {
  return resolveScalarString(v.trim());
}

// Evaluate an expression that may reference Entity.<attr>, state variables, clock,
// arithmetic operators (+,-,*,/), parentheses, and math functions (min,max,abs,round,floor,ceil).
// Never calls eval or new Function.
/**
 * @param {any} expr
 * @param {{ state: Record<string, any>, clock: number, entity: Record<string, any>|null }} context
 * @returns {any}
 */
function evalEntityExpr(expr, { state, clock, entity }) {
  let s = String(expr).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
    return s.slice(1, -1);
  // Substitute Entity.attrName references
  s = s.replace(/\bEntity\.(\w+)\b/g, (_, attrName) => {
    const v = entity?.attrs?.[attrName];
    if (v === undefined) return '0';
    if (typeof v === 'string') return `"${v}"`;
    return String(+v || 0);
  });
  // Substitute state variables — longest names first to avoid partial replacement
  Object.keys(state || {})
    .filter(k => !k.startsWith('__'))
    .sort((a, b) => b.length - a.length)
    .forEach(k => {
      s = s.replace(new RegExp(`\\b${k}\\b`, 'g'),
        typeof state[k] === 'string' ? `"${state[k]}"` : String(state[k] ?? 0));
    });
  s = s.replace(/\bclock\b/g, String(clock));
  return resolveScalarString(s.trim());
}

/** @param {any} value */
function normName(value) {
  return String(value || "").trim().toLowerCase();
}

/**
 * @param {Record<string, any>} ctx
 * @param {string} serverTypeName
 */
export function retireIdleExcessServers(ctx, serverTypeName) {
  const key = normName(serverTypeName);
  const desired = ctx.state?.__desiredServerCapacity?.[key];
  if (!Number.isInteger(desired)) return 0;

  // A suspended server is off shift: it waits with its job, outside the headcount.
  const servers = ctx.entities.filter((/** @type {any} */ e) => e.role === "server" && normName(e.type) === key && !e._suspended);
  let excess = servers.length - desired;
  let retired = 0;
  for (let i = ctx.entities.length - 1; i >= 0 && excess > 0; i--) {
    const entity = ctx.entities[i];
    if (
      entity.role === "server" &&
      normName(entity.type) === key &&
      entity.status === "idle" &&
      entity.currentCustId == null
    ) {
      ctx.entities.splice(i, 1);
      flushRetiredServerStats(entity, ctx.state);
      indexRemoveServer(ctx.index, entity);
      indexUntrackEntity(ctx.index, entity);
      excess--;
      retired++;
    }
  }
  return retired;
}

// Optional observer of new stage records — set by the engine for the duration
// of one cycle when it samples chart data on a coarse grid (see
// timeSeriesGridPoints in engine/index.js), so it can fold each stage's wait
// in without scanning every entity's stage history per cycle.
/** @type {((entity: Record<string, any>, record: Record<string, any>) => void) | null} */
let _stageRecordSink = null;
/** @param {((entity: Record<string, any>, record: Record<string, any>) => void) | null} sink */
export function setStageRecordSink(sink) {
  _stageRecordSink = sink;
}

// srvOrServers: a single server (existing single-resource callers) or an array
// of servers (a COSEIZE hold releasing more than one type at once) — pass the
// full array so the stage record retains every co-seized resource type, not
// just the first.
/**
 * @param {Record<string, any>} cust
 * @param {Record<string, any>|Record<string, any>[]|null} srvOrServers
 * @param {number} clock
 */
export function buildStageRecord(cust, srvOrServers, clock) {
  const servers = Array.isArray(srvOrServers) ? srvOrServers.filter(Boolean) : (srvOrServers ? [srvOrServers] : []);
  const waitStartedAt = cust.lastStageStart ?? cust.arrivalTime;
  const serviceStartedAt = cust.serviceStart ?? null;
  const wait = serviceStartedAt != null
    ? Math.max(0, serviceStartedAt - waitStartedAt)
    : Math.max(0, clock - waitStartedAt);
  const svc = serviceStartedAt != null
    ? Math.max(0, clock - serviceStartedAt)
    : 0;
  // Service delivered before an interruption (PREEMPT, FAIL, a breakdown, a
  // shift change) lies between waitStartedAt and serviceStartedAt; it is
  // service, not wait (Sprint 99). See noteServiceInterrupted.
  const segments = Array.isArray(cust._serviceSegments) ? cust._serviceSegments : [];
  const segmentTime = segments.reduce((sum, seg) => sum + Math.max(0, seg.serviceEndedAt - seg.serviceStartedAt), 0);
  const record = {
    serverType: servers[0]?.type || (cust._isDelay ? "delay" : "unknown"),
    ...(servers.length > 1 ? { serverTypes: servers.map(s => s.type) } : {}),
    // Still waiting: the queue it is in now. lastQueue is only updated when it
    // is taken for service, so it still names the previous stage's queue.
    queueName: (cust.status === "waiting" && cust.queue) || cust.lastQueue || cust.queue || null,
    waitStartedAt,
    serviceStartedAt: serviceStartedAt ?? clock,
    serviceEndedAt: clock,
    stageWait:  +Math.max(0, wait - segmentTime).toFixed(4),
    stageService: +(svc + segmentTime).toFixed(4),
    ...(segments.length ? { serviceSegments: segments.map(seg => ({ ...seg })) } : {}),
    ...(cust._interruptions ? { interruptions: cust._interruptions } : {}),
  };
  delete cust._serviceSegments;
  delete cust._interruptions;
  delete cust._servicePaused;
  _stageRecordSink?.(cust, record);
  return record;
}

/**
 * @param {Record<string, any>|null} customer
 * @param {Record<string, any>|null} server
 */
function claimMatchesPair(customer, server) {
  if (!customer || !server) return false;

  const customerServerId = customer.serverId ?? customer.resourceClaim?.serverId ?? null;
  const serverCustomerId = server.currentCustId ?? server.resourceClaim?.customerId ?? null;

  if (customerServerId != null && customerServerId !== server.id) return false;
  if (serverCustomerId != null && serverCustomerId !== customer.id) return false;

  if (customer.resourceClaim?.customerId != null && customer.resourceClaim.customerId !== customer.id) return false;
  if (server.resourceClaim?.serverId != null && server.resourceClaim.serverId !== server.id) return false;

  if (customer.resourceClaim && server.resourceClaim) {
    if (customer.resourceClaim.customerId !== server.resourceClaim.customerId) return false;
    if (customer.resourceClaim.serverId !== server.resourceClaim.serverId) return false;
  }

  return true;
}

// setOutcome is imported from entities.js — relocated there so
// discardFailedJoin (balked/blocked entities) can share it without a
// circular import (entities.js is the lower-level module; macros.js already
// imports several helpers from it).

// Shared completion logic for COMPLETE() and FINISH(ServerType) — marks the
// customer done, records the service stage, releases the primary server (and any
// COSEIZE auxiliary servers still claimed by this customer). Callers are
// responsible for validating cust/srv beforehand (status checks, claim matching).
/**
 * @param {Record<string, any>} cust
 * @param {Record<string, any>|null} srv
 * @param {Record<string, any>} ctx
 * @param {{ felRef?: Record<string, any>|null, endedBy?: string }} [options]
 */
function finishServiceForPair(cust, srv, ctx, { felRef = null, endedBy = "COMPLETE" } = {}) {
  const { state, clock, msgs } = ctx;

  if (cust.status === "serving" || cust.role === "batch") {
    if (!cust.stages) cust.stages = [];
    cust.stages.push(buildStageRecord(cust, srv, clock));
    clearWaitingState(cust, ctx.index);
    markTerminal(ctx.index, cust, "done");
    cust.completionTime = clock;
    cust.sojournTime    = +(clock - cust.arrivalTime).toFixed(4);
    setOutcome(cust, {
      status: "completed",
      routeId: `event:${felRef?.id || felRef?.name || endedBy.toLowerCase()}`,
      routeLabel: felRef?.name || endedBy,
      endedBy,
      endedAt: clock,
      sourceEventId: felRef?.id || null,
      sourceEventName: felRef?.name || null,
    });
    state.__served      = (state.__served || 0) + 1;
    state.__completedSinceSample = (state.__completedSinceSample || 0) + 1;
    msgs.push(`#${cust.id} done [sojourn ${cust.sojournTime.toFixed(2)} t, ${cust.stages.length} stage(s)]`);
  }
  if (srv) {
    noteShiftCompletion(srv);
    releaseServerClaim(cust, srv, clock);
    if (!beginTurnaround(srv, ctx)) msgs.push(`Server #${srv.id} → idle`);
    const retired = retireIdleExcessServers(ctx, srv.type);
    if (retired > 0) {
      msgs.push(`Server capacity reconciliation: retired ${retired} idle ${srv.type} server(s)`);
    }
  }
  // Release any auxiliary servers that were co-seized with this customer (COSEIZE pattern).
  // They have currentCustId pointing to the now-done customer but were not tracked in
  // the primary server context, so completion would otherwise leave them permanently busy.
  // Only an entity that has claimed more than one server can hold any besides srv.
  const auxiliaryBusy = mayHoldOtherServers(cust) ? serverRoster(ctx).filter((/** @type {any} */ e) =>
    e.role === "server" &&
    e.currentCustId === cust.id &&
    e.id !== srv?.id &&
    (e.status === "busy" || e.status === "serving")
  ) : [];
  for (const auxSrv of auxiliaryBusy) {
    releaseServerClaim(null, auxSrv, clock);
    if (!beginTurnaround(auxSrv, ctx)) msgs.push(`Server #${auxSrv.id} (${auxSrv.type}) → idle (COSEIZE release)`);
    retireIdleExcessServers(ctx, auxSrv.type);
  }
}

// RELEASE with no target queue, on an event with routing, puts the entity back
// in its old queue only until that same event's routing picks the real one. That
// provisional join must not apply the old queue's balking, capacity or patience:
// a full or balking source queue threw away entities it had already served.
/**
 * @param {string|null} targetQueue
 * @param {Record<string, any>|null|undefined} felRef
 */
function releaseJoinOptions(targetQueue, felRef) {
  const routed = !targetQueue && (
    (Array.isArray(felRef?.routing) && felRef.routing.some(isMeaningfulRoutingBranch))
    || (Array.isArray(felRef?.probabilisticRouting) && felRef.probabilisticRouting.length > 0)
  );
  return routed ? { skipBalk: true, skipCapacity: true, skipRenege: true } : {};
}

// Every server, in roster order: the index's server list when there is one
// (servers only — far shorter than `entities` on a busy model), else entities.
/** @param {Record<string, any>} ctx */
function serverRoster(ctx) {
  return ctx.index ? ctx.index.servers : ctx.entities;
}

/** @type {MacroDef[]} */
export const MACROS = [

  // ── ARRIVE(Type[, QueueName]) ──────────────────────────────────────────────
  {
    name:    "ARRIVE",
    pattern: /^ARRIVE\(([^,)]+)(?:\s*,\s*([^,)]+))?\)$/i,
    apply(match, ctx) {
      const typeName  = match[1].trim();
      const queueName = match[2]?.trim() || (typeName + "Queue");
      const { model, clock, helpers, msgs, felRef } = ctx;
      const et = (model.entityTypes || []).find(
        (/** @type {any} */ e) => e.name.trim().toLowerCase() === typeName.trim().toLowerCase()
      );

      // ── Construct the entity, then run it through the centralized join
      // check (F11.1/F11.2/F11.3) — balking/capacity/overflow are normally
      // configured on the Queue itself; the B-event-level balkCondition/
      // balkProbability fallback below exists only for legacy models authored
      // before balking moved to the Queue (pre-migration / hand-edited JSON).
      const id = ctx.nextId();
      const sampledAttrs = sampleAttrs(et?.attrDefs || et?.attrs || "", ctx.rng);
      const rowAttrs = felRef?._scheduleRowAttrs ?? null;
      const ent = {
        id,
        type:           typeName,
        role:           et?.role || "customer",
        attrs:          rowAttrs ? { ...sampledAttrs, ...rowAttrs } : sampledAttrs,
        arrivalTime:    clock,
        stages:         [],
        lastStageStart: null,
        loopCount:      0,
        _plannedTime:   felRef?._plannedArrivalTime ?? undefined,
      };

      const joined = attemptQueueJoin(ent, queueName, clock, ctx, {
        legacyBalkCondition:  felRef?.balkCondition,
        legacyBalkProbability: felRef?.balkProbability,
      });
      if (joined) {
        const depth = ctx.index ? (indexBucket(ctx.index, queueName) || []).length : helpers.waitingOf(typeName).length;
        msgs.push(`#${id} (${typeName}) arrived → waiting [queue: ${queueName}, depth: ${depth}]`);
      }
    },
  },

// ── ASSIGN(Queue, ServerType, PREEMPT[, Criterion][, Policy][, MAX:n][, MINSERVICE:t]) ──
  // Preempt-and-assign (Sprint 99): an ordinary ASSIGN when a server is idle;
  // otherwise takes a server from a strictly lower-ranked job and gives it to
  // the head of the queue in the same firing. See preemptAssign.js.
  {
    name:    "ASSIGN_PREEMPT",
    pattern: PREEMPT_ASSIGN_PATTERN,
    apply(match, ctx) {
      applyPreemptAssign(match, ctx, (queue, serverType) => {
        const assign = MACROS.find(m => m.name === "ASSIGN");
        const text = `ASSIGN(${queue}, ${serverType})`;
        assign?.apply(/** @type {RegExpMatchArray} */ (text.match(assign.pattern)), ctx);
      });
    },
  },

// ── ASSIGN(CustomerType|QueueName, ServerType|ANY[, "Skill"|Entity.attrName][, Container:amount]) ──
  // Optional 3rd parameter: a skill name (quoted string) OR Entity.attrName
  // (unquoted, resolves from the entity's attribute at runtime). When a skill is
  // specified, only idle servers whose server type has that skill are considered.
  // When Entity.attrName is used, the skill is read from the first waiting entity;
  // if the attribute is null/empty, no skill filter is applied.
  // ServerType may be the reserved token ANY (case-insensitive) to pool idle
  // servers across every server type, filtered by the given skill. When
  // multiple candidates match, servers with a higher SkillProfile.priority
  // are preferred; ties keep FIFO-by-idle-time order.
  // Optional trailing Container:amount clause gates the assignment on a
  // declared container having at least `amount` available — mirrors DRAIN's
  // guard, but checked atomically alongside the server claim: if either the
  // server or the container check fails, neither is committed.
  // Optional SCAN / SCAN:N after the skill argument (B2): instead of testing
  // only the front entity, walk the queue in discipline order and assign the
  // first entity for which an idle server with ITS skill exists — so a sour
  // cargo at the front no longer blocks sweet cargoes behind it. SCAN:N caps
  // the look-ahead at the first N entities. Without SCAN, behaviour is
  // unchanged. Validation requires a skill argument with SCAN (V77).
  {
    name:    "ASSIGN",
    pattern: /^ASSIGN\(([^,)]+)\s*,\s*([^,)]+)(?:\s*,\s*"([^"]+)"|\s*,\s*Entity\.(\w+))?(?:\s*,\s*(SCAN)(?::(\d+))?)?(?:\s*,\s*([A-Za-z_]\w*):([^)]+))?\)$/i,
    apply(match, ctx) {
      const cType = match[1].trim();
      const sType = match[2].trim();
      const isAnyType = sType.toUpperCase() === "ANY";
      const skillLiteral = match[3] ? match[3].trim() : null;
      const skillAttrName = match[4] ? match[4].trim() : null;
      const scan = !!match[5];
      const scanLimit = match[6] ? parseInt(match[6], 10) : null;
      const containerName = match[7] ? match[7].trim() : null;
      const rawContainerAmount = match[8] ? match[8].trim() : null;
      const { entities, helpers, state, clock, setLastCustId, setLastSrvId, msgs, _arbitration } = ctx;
      const arbitrationTarget = _arbitration && typeof _arbitration === "object" ? _arbitration : null;

      const matchedQ = helpers.findQueueConfig?.(cType);
      const discipline = matchedQ?.discipline || 'FIFO';
      const queueToken = matchedQ ? matchedQ.name : cType;

      const filterFn = ctx.entityFilter
        ? (/** @type {any} */ entity) => evaluatePredicate(ctx.entityFilter, { currentEntity: entity })
        : null;

      const candidates = listWaiting(queueToken, discipline, entities, filterFn, !!matchedQ, true, ctx.index);
      // Plain ASSIGN (one type, no skill, no SCAN, no trace) only needs the
      // first idle server — skip building the full sorted idle list.
      const firstIdleOnly = !isAnyType && !skillLiteral && !skillAttrName && !scan && !arbitrationTarget && typeof helpers.firstIdleOf === "function";
      const firstIdle = firstIdleOnly ? helpers.firstIdleOf(sType) : null;
      const allIdleServers = firstIdleOnly
        ? (firstIdle ? [firstIdle] : [])
        : isAnyType
          ? (helpers.allServers ? helpers.allServers().filter((/** @type {any} */ s) => s.status === "idle" && !s._suspended) : [])
          : (helpers.idleOf(sType) || []);
      const idleServerTotal = () => (firstIdleOnly && helpers.idleCount ? helpers.idleCount(sType) : allIdleServers.length);

      // Resolve skill: literal takes precedence, otherwise resolve from entity attribute
      const skillFor = (/** @type {any} */ entity) => {
        if (skillLiteral) return skillLiteral;
        if (skillAttrName && entity) {
          const raw = entity.attrs?.[skillAttrName];
          return (raw !== null && raw !== undefined && raw !== '') ? String(raw) : null;
        }
        return null;
      };

      // Filter by skill (cross-type pooling uses the dedicated helper so it
      // stays consistent with per-type skill resolution). Skill-based
      // preference: higher SkillProfile.priority wins; stable sort preserves
      // FIFO-by-idle-time order within the same tier.
      /** @type {Map<string, any[]>} */
      const serversBySkill = new Map();
      const rankedServersFor = (/** @type {string|null} */ sk) => {
        if (!sk) return allIdleServers;
        const cached = serversBySkill.get(sk);
        if (cached) return cached;
        const idle = isAnyType
          ? (helpers.idleOfAnySkill ? helpers.idleOfAnySkill(sk) : []) || []
          : allIdleServers.filter((/** @type {any} */ s) => helpers.hasSkillType(s.type, sk) || (Array.isArray(s.skills) && s.skills.includes(sk)));
        const ranked = [...idle].sort((/** @type {any} */ a, /** @type {any} */ b) => (b._skillPriority || 0) - (a._skillPriority || 0));
        serversBySkill.set(sk, ranked);
        return ranked;
      };

      // Without SCAN only the front entity is considered. With SCAN, walk the
      // queue (discipline order, optionally capped at N) and take the first
      // entity whose skill has an idle server.
      /** @type {any} */
      let cust = candidates[0] ?? null;
      let scannedPast = 0;
      if (scan && allIdleServers.length > 0) {
        const limit = scanLimit && scanLimit > 0 ? Math.min(scanLimit, candidates.length) : candidates.length;
        cust = null;
        for (let i = 0; i < limit; i++) {
          if (rankedServersFor(skillFor(candidates[i])).length > 0) { cust = candidates[i]; scannedPast = i; break; }
        }
        if (!cust) cust = candidates[0] ?? null;
      }
      const skill = skillFor(cust);
      const rankedServers = rankedServersFor(skill);

      /** @type {Record<string, any>|null} */
      const arbitration = !arbitrationTarget ? null : {
        type: "server",
        serverType: sType,
        skill: skill || undefined,
        discipline,
        queueName: matchedQ ? queueToken : null,
        candidates: candidates.map((/** @type {any} */ e) => ({
          entityId: e.id,
          type: e.type,
          key: "arrivalTime",
          value: e.arrivalTime || 0,
        })),
        idleServers: rankedServers.map((/** @type {any} */ s) => ({ serverId: s.id, type: s.type, skill: skill || undefined, priority: s._skillPriority || 0 })),
      };

      const srv = rankedServers[0] ?? null;

      if (cust && srv) {
        const queuedAt = cust.queue;

        // Container gate: check availability BEFORE claiming the server so
        // neither the server nor the container level changes on failure.
        let containerAmount = null;
        if (containerName) {
          const key = `__container_${containerName}`;
          if (!(key in state)) {
            msgs.push(`ASSIGN(${cType},${sType}): container '${containerName}' not declared in containerTypes`);
            return;
          }
          containerAmount = evalEntityExpr(rawContainerAmount, { state, clock, entity: cust });
          if (isNaN(containerAmount) || containerAmount <= 0) {
            msgs.push(`ASSIGN(${cType},${sType}): container amount (${rawContainerAmount}) must be a positive number`);
            ctx.markNoOp?.();
            return;
          }
          if (state[key] < containerAmount) {
            msgs.push(`ASSIGN(${cType},${sType}): container '${containerName}' guard failed — level ${state[key].toFixed(4)} < ${containerAmount}`);
            ctx.markNoOp?.();
            return;
          }
        }

        if (!claimServerForEntity(cust, srv, clock, ctx.index, ctx, skill)) {
          msgs.push(`ASSIGN(${cType},${sType}): claim failed`);
          return;
        }

        if (containerName) {
          flushContainerIntegral(state, clock, containerName);
          const key = `__container_${containerName}`;
          const newLevel = state[key] - containerAmount;
          state[key] = newLevel;
          updateContainerMinMax(state, containerName, newLevel);
          msgs.push(`ASSIGN: container '${containerName}' → ${newLevel.toFixed(4)}`);
          ctx.trace?.push?.({ event: "Drain", container: containerName, amount: containerAmount, level: newLevel, time: clock });
        }

        cust.lastQueue     = queuedAt ?? cust.lastQueue;
        cust.ceventName    = ctx.ceventName;
        setLastCustId(cust.id);
        setLastSrvId(srv.id);
        if (arbitration && arbitrationTarget) {
          arbitration.winner = { entityId: cust.id, serverId: srv.id, serverType: srv.type, skill: skill || undefined, skillSource: skillAttrName || undefined };
          arbitration.losers = candidates
            .filter(e => e.id !== cust.id)
            .map(e => ({ entityId: e.id, reason: "lower priority or later arrival" }));
          Object.assign(arbitrationTarget, arbitration);
        }
        const skillSuffix = skill ? ` (skill: ${skill}${skillAttrName ? ` ← Entity.${skillAttrName}` : ''})` : '';
        const scanSuffix = scannedPast > 0 ? ` (SCAN: passed ${scannedPast} ahead with no matching idle server)` : '';
        const servedByType = isAnyType ? srv.type : sType;
        msgs.push(
          `#${cust.id} (${cType}) → serving by #${srv.id} (${servedByType})${skillSuffix}${scanSuffix} ` +
          `[waited ${waitedSoFar(cust, clock).toFixed(3)} t]`
        );
      } else {
        if (arbitration && arbitrationTarget) {
          arbitration.noMatch = true;
          arbitration.candidateCount = candidates.length;
          arbitration.idleServerCount = allIdleServers.length;
          Object.assign(arbitrationTarget, arbitration);
        }
        const skillSuffix = skill ? ` (skill: ${skill})` : '';
        msgs.push(`ASSIGN(${cType},${sType}): no match — queue=${candidates.length} idle=${idleServerTotal()}${skillSuffix}`);
        // Nothing changed — report a no-op so Phase C doesn't restart its scan
        // for this firing. Without this, a condition like
        // `queue(Q).length > 0 AND idle(T).count > 0` that stays true while the
        // waiting entities' skills don't match the idle servers re-fired this
        // C-event until the Phase C pass limit on every clock tick.
        ctx.markNoOp?.();
      }
    },
  },

// ── DELAY(QueueName[, N]) — resource-free activity ─────────────────────────
// Removes entity from queue and marks it as serving without claiming any server.
// The C-Event cSchedules mechanism provides the delay duration; the completion
// B-Event handles routing via the standard conditional/probabilistic routing table.
// Optional N parameter: drain at most N entities (slot capacity). Default: drain all.
  {
    name:    "DELAY",
    pattern: /^DELAY\(([^,)]+)(?:\s*,\s*(\d+))?\)$/i,
    apply(match, ctx) {
      const queueToken = match[1].trim();
      const capacity = match[2] ? parseInt(match[2]) : null;
      const { entities, helpers, clock, setLastCustId, msgs } = ctx;

      const matchedQ   = helpers.findQueueConfig?.(queueToken);
      const discipline = matchedQ?.discipline || 'FIFO';
      const token      = matchedQ ? matchedQ.name : queueToken;

      const filterFn = ctx.entityFilter
        ? (/** @type {any} */ entity) => evaluatePredicate(ctx.entityFilter, { currentEntity: entity })
        : null;

      // DELAY has no server capacity — all waiting entities start simultaneously.
      // Process every entity in the queue in one Phase C invocation so N entities
      // need 1 pass rather than N passes.
      // When capacity is specified, drain at most N entities (slot booking pattern).
      let waiting = listWaiting(token, discipline, entities, filterFn, !!matchedQ, true, ctx.index);
      if (capacity !== null && capacity > 0) {
        waiting = waiting.slice(0, capacity);
      }

      if (waiting.length > 0) {
        const delayedIds = [];
        for (const cust of waiting) {
          const queuedAt = cust.queue;
          clearWaitingState(cust, ctx.index);
          cust.status       = "serving";
          cust.serviceStart = clock;
          cust.lastQueue    = queuedAt ?? cust.lastQueue;
          cust.ceventName   = ctx.ceventName;
          cust._isDelay     = true;
          delete cust.queue;
          delayedIds.push(cust.id);
          const capNote = capacity !== null ? ` [slot ${delayedIds.length}/${capacity}]` : '';
          msgs.push(
            `#${cust.id} (${cust.type}) → delay [queue: ${token}, waited ${waitedSoFar(cust, clock).toFixed(3)} t]${capNote}`
          );
        }
        setLastCustId(delayedIds[0]);
        ctx._delayedCustIds = delayedIds;
      } else {
        msgs.push(`DELAY(${queueToken}): no entity waiting`);
        ctx.markNoOp?.();
      }
    },
  },

  // ── COMPLETE() ─────────────────────────────────────────────────────────────
  {
    name:    "COMPLETE",
    pattern: /^COMPLETE\(\)$/i,
    apply(_match, ctx) {
      const { entities, felRef, getLastCustId, getLastSrvId, msgs } = ctx;
      const custId = felRef?._contextCustId ?? getLastCustId();
      const srvId  = felRef?._contextSrvId  ?? getLastSrvId();
      const cust   = findEntityById(ctx.index, entities, custId);
      const srv    = findEntityById(ctx.index, entities, srvId);

      if (!cust) {
        msgs.push(`COMPLETE skipped — context customer #${custId ?? "?"} not found`);
        return;
      }
      if (cust.status !== "serving" && !(cust.role === "batch" && cust.status === "waiting")) {
        msgs.push(`COMPLETE skipped — #${cust.id} is ${cust.status}, not serving`);
        return;
      }
      if (cust.status === "serving") {
        if (!srv && !cust._isDelay) {
          msgs.push(`COMPLETE skipped — #${cust.id} has no matching busy server`);
          return;
        }
        if (srv && !claimMatchesPair(cust, srv)) {
          msgs.push(`COMPLETE skipped — stale or contradictory claim for customer #${cust.id} and server #${srv.id}`);
          return;
        }
      }

      finishServiceForPair(cust, srv, ctx, { felRef, endedBy: "COMPLETE" });
    },
  },

  // ── FINISH(ServerType[, Criterion]) ────────────────────────────────────────
  // Ends the in-progress service of the entity currently held by a busy server of
  // ServerType, right now — for "activity of unknown duration" C-events where a
  // condition (not a sampled/scheduled B-event delay) determines when service ends.
  // Targets the server directly (like PREEMPT) rather than via felRef/getLastCustId,
  // since a bare C-event effect has no B-event context to inherit those from.
  // Optional Criterion selects which busy server's entity to finish when more than
  // one is busy: PRIORITY(attrName) (lowest value wins), LONGEST/SHORTEST (by
  // elapsed service time). Omitted or unrecognized criterion picks the first busy
  // server in filter order — today's behavior, unchanged.
  {
    name:    "FINISH",
    pattern: /^FINISH\(([^,)]+)(?:\s*,\s*(.+))?\)$/i,
    apply(match, ctx) {
      const sType = match[1].trim();
      const criterion = match[2] ? match[2].trim() : null;
      const { entities, msgs, setLastCustId, setLastSrvId } = ctx;
      const key = normName(sType);

      const busyServers = entities.filter((/** @type {any} */ e) =>
        e.role === "server" && normName(e.type) === key && !e._suspended && (e.status === "busy" || e.status === "serving")
      );
      if (busyServers.length === 0) {
        msgs.push(`FINISH(${sType}): no busy server found`);
        return;
      }

      const srv = selectVictimServer(busyServers, criterion, entities, ctx.index,
        (warning) => msgs.push(`FINISH(${sType}, ${criterion}): ${warning}`));
      const cust = findEntityById(ctx.index, entities, srv.currentCustId);
      if (!cust) {
        msgs.push(`FINISH(${sType}): server #${srv.id} has no customer`);
        return;
      }
      if (cust.status !== "serving" && !(cust.role === "batch" && cust.status === "waiting")) {
        msgs.push(`FINISH(${sType}): #${cust.id} is ${cust.status}, not serving`);
        return;
      }

      // The completion scheduled for this service is now stale (Sprint 99).
      noteServiceInterrupted(cust, ctx.clock, { countInterruption: false });
      finishServiceForPair(cust, srv, ctx, { endedBy: "FINISH" });
      setLastCustId(cust.id);
      setLastSrvId(srv.id);
      const criterionNote = criterion ? ` [by ${criterion}]` : '';
      msgs.push(`FINISH(${sType}): #${cust.id} service ended early by server #${srv.id}${criterionNote}`);
    },
  },

  // ── RELEASE(ServerType[, TargetQueue]) ────────────────────────────────────
  // Frees server, returns customer to waiting — preserves arrivalTime for sojourn
  {
    name:    "RELEASE",
    pattern: /^RELEASE\(([^,)]+)(?:\s*,\s*([^,)]+))?\)$/i,
    apply(match, ctx) {
      const srvType     = match[1].trim();
      const targetQueue = match[2]?.trim() || null;
      const { entities, clock, getLastCustId, getLastSrvId, felRef, msgs } = ctx;
      const custId = felRef?._contextCustId ?? getLastCustId();
      const srvId  = felRef?._contextSrvId  ?? getLastSrvId();

      let srv, cust;

      if (custId != null) {
        // A specific customer context is known — this event was scheduled bound to
        // one particular customer's service completion. Resolve THAT customer
        // directly and confirm they are still actually being served before ever
        // looking at a server. Neither PREEMPT nor FAIL cancels a preempted
        // customer's own pending completion/release FEL entry (CANCEL(EventName)
        // is the opt-in way to do that) — so without this guard, a stale event
        // surviving a preemption that already re-queued this customer would fall
        // through to whichever OTHER customer the shared server has since picked
        // up, and misapply itself to them instead.
        cust = findEntityById(ctx.index, entities, custId);
        if (!cust) {
          msgs.push(`RELEASE(${srvType}) skipped — context customer #${custId} not found`);
          return;
        }
        if (cust.status !== "serving") {
          msgs.push(`RELEASE(${srvType}) skipped — #${cust.id} is ${cust.status}, not serving`);
          return;
        }

        const srvById = findEntityById(ctx.index, entities, srvId);
        // Trust the cached context server id only if its type matches this
        // RELEASE(...) call's own type argument AND it is still actually claiming
        // THIS customer right now — otherwise (a COSEIZE B-event whose context id
        // points at a different co-seized type, or the same physical server having
        // moved on to a different customer since this event was scheduled) fall
        // through to a type-scoped lookup among the servers this specific
        // customer currently has claimed.
        const srvByIdIsMatch = srvById && srvById.role === "server" &&
          srvById.type.trim().toLowerCase() === srvType.trim().toLowerCase() &&
          srvById.currentCustId === custId;
        srv = srvByIdIsMatch
          ? srvById
          : serverRoster(ctx).find((/** @type {any} */ e) =>
              e.role === "server" &&
              e.type.trim().toLowerCase() === srvType.trim().toLowerCase() &&
              e.status === "busy" &&
              e.currentCustId === custId
            );
      } else {
        // No context customer known (e.g. a cSchedule without useEntityCtx, or a
        // bare condition-driven C-event effect) — preserved exactly as before: any
        // busy server of the given type, then resolve its customer from it.
        const srvById = findEntityById(ctx.index, entities, srvId);
        const srvByIdIsMatch = srvById && srvById.role === "server" &&
          srvById.type.trim().toLowerCase() === srvType.trim().toLowerCase();
        srv  = srvByIdIsMatch
          ? srvById
          : entities.find((/** @type {any} */ e) =>
              e.role === "server" &&
              e.type.trim().toLowerCase() === srvType.trim().toLowerCase() &&
              e.status === "busy"
            );
        cust = srv ? findEntityById(ctx.index, entities, srv.currentCustId) : null;
      }

      if (srv && cust) {
        if (!claimMatchesPair(cust, srv)) {
          msgs.push(`RELEASE(${srvType}) skipped — stale or contradictory claim for customer #${cust.id} and server #${srv.id}`);
          return;
        }
        if (!cust.stages) cust.stages = [];
        cust.stages.push(buildStageRecord(cust, srv, clock));
        cust.lastStageStart = clock;
        const destQueue = targetQueue || cust.lastQueue || cust.queue;
        delete cust.serviceStart;
        noteShiftCompletion(srv);
        releaseServerClaim(cust, srv, clock);
        const inTurnaround = beginTurnaround(srv, ctx) > 0;
        const joined = attemptQueueJoin(cust, destQueue, clock, ctx, releaseJoinOptions(targetQueue, felRef));
        const retired = retireIdleExcessServers(ctx, srv.type);
        if (joined) {
          msgs.push(`#${cust.id} released → waiting [queue: ${cust.queue}, stage ${cust.stages.length} done, srv #${srv.id} ${inTurnaround ? "in turnaround" : "idle"}]`);
        }
        if (retired > 0) {
          msgs.push(`Server capacity reconciliation: retired ${retired} idle ${srv.type} server(s)`);
        }
      } else if (cust && cust.status === "serving" && cust.serverId == null && consumeLostClaim(cust, srvType)) {
        // This entity's carried claim on srvType was lost to a failure or
        // preemption mid-journey (see isCarriedClaim): nothing to free, but
        // the entity still finishes this stage and moves on.
        if (!cust.stages) cust.stages = [];
        cust.stages.push(buildStageRecord(cust, null, clock));
        cust.lastStageStart = clock;
        const destQueue = targetQueue || cust.lastQueue || cust.queue;
        delete cust.serviceStart;
        if (attemptQueueJoin(cust, destQueue, clock, ctx, releaseJoinOptions(targetQueue, felRef))) {
          msgs.push(`#${cust.id} released → waiting [queue: ${cust.queue}] — its ${srvType} was lost earlier, nothing to free`);
        }
      } else {
        msgs.push(`RELEASE(${srvType}): no busy server+customer pair found`);
      }
    },
  },

  // ── RELEASE_COSEIZED([Type1, Type2, ...][, TargetQueue]) ───────────────────
  // Releases multiple co-seized servers atomically for the context customer and
  // returns the customer to waiting — the multi-resource counterpart to RELEASE.
  // Unlike stacking separate RELEASE() calls (which all resolve against the same
  // cached primary-server context id and silently leak the other resources), this
  // resolves each named type independently against whatever this customer actually
  // has claimed, and releases all of them or none.
  //
  // Quantity-agnostic by design: if COSEIZE seized N servers of a type (Type:N,
  // see COSEIZE below), this releases ALL N of them — every server of that type
  // currently claimed by the customer, however many were seized. There is no
  // partial-release syntax (release only some of the N units) — that is a
  // permanent scope boundary, not a "not yet". Type tokens are normalized
  // (stray "[Skill]"/":N" stripped) since the release side never needs a skill
  // or quantity — it just means "every server of this type I'm holding."
  {
    name:    "RELEASE_COSEIZED",
    pattern: /^RELEASE_COSEIZED\(\s*\[([^\]]+)\]\s*(?:,\s*([^,)]+))?\)$/i,
    apply(match, ctx) {
      const typeList     = match[1].split(",")
        .map(s => s.trim().replace(/\[[^\]]*\]/, "").replace(/:\s*\d+$/, "").trim())
        .filter(Boolean);
      const targetQueue  = match[2]?.trim() || null;
      const typeListLabel = typeList.join(", ");
      const { entities, clock, getLastCustId, felRef, msgs } = ctx;
      const custId = felRef?._contextCustId ?? getLastCustId();
      const cust   = findEntityById(ctx.index, entities, custId);

      if (!cust) {
        msgs.push(`RELEASE_COSEIZED([${typeListLabel}]): no context customer found`);
        return;
      }

      const claimedServers = [];
      const lostTypes = (cust._lostClaimTypes || []).slice();
      for (const t of typeList) {
        const matches = serverRoster(ctx).filter((/** @type {any} */ e) =>
          e.role === "server" &&
          e.currentCustId === cust.id &&
          e.type.trim().toLowerCase() === t.toLowerCase() &&
          (e.status === "busy" || e.status === "serving")
        );
        if (matches.length === 0) {
          // Lost to a failure/preemption while carried — nothing to free for this type.
          if (lostTypes.includes(t.toLowerCase())) continue;
          msgs.push(`RELEASE_COSEIZED([${typeListLabel}]): no claimed ${t} server for customer #${cust.id} — check it matches the scheduling COSEIZE(...) types`);
          return;
        }
        claimedServers.push(...matches);
      }

      for (const t of typeList) {
        if (!claimedServers.some(srv => srv.type.trim().toLowerCase() === t.toLowerCase())) consumeLostClaim(cust, t);
      }
      if (!cust.stages) cust.stages = [];
      cust.stages.push(buildStageRecord(cust, claimedServers, clock));
      cust.lastStageStart = clock;
      const destQueue = targetQueue || cust.lastQueue || cust.queue;
      delete cust.serviceStart;

      let retired = 0;
      // One job is one completion per server type, however many units of
      // that type it held.
      const countedTypes = new Set();
      for (const srv of claimedServers) {
        const typeKey = srv.type.trim().toLowerCase();
        if (!countedTypes.has(typeKey)) { countedTypes.add(typeKey); noteShiftCompletion(srv); }
        releaseServerClaim(cust, srv, clock);
        beginTurnaround(srv, ctx);
        retired += retireIdleExcessServers(ctx, srv.type);
      }
      const joined = attemptQueueJoin(cust, destQueue, clock, ctx, releaseJoinOptions(targetQueue, felRef));
      if (joined) {
        msgs.push(`#${cust.id} released [${claimedServers.map(s => `#${s.id} (${s.type})`).join(", ")}] → waiting [queue: ${cust.queue}, stage ${cust.stages.length} done]`);
      }
      if (retired > 0) {
        msgs.push(`Server capacity reconciliation: retired ${retired} idle server(s)`);
      }
    },
  },

  // ── RENEGE(ctx) ────────────────────────────────────────────────────────────
  {
    name:    "RENEGE",
    pattern: /^RENEGE\((\w+)\)$/i,
    apply(match, ctx) {
      const { entities, state, clock, felRef, getLastCustId, msgs } = ctx;
      const id  = match[1] === "ctx"
        ? (felRef?._contextCustId ?? getLastCustId())
        : parseInt(match[1]);
      const ent = findEntityById(ctx.index, entities, id);
      if (ent && ent.status === "waiting") {
        if (!ent.stages) ent.stages = [];
        ent.stages.push(buildStageRecord(ent, null, clock));
        clearWaitingState(ent, ctx.index);
        markTerminal(ctx.index, ent, "reneged");
        ent.renegeTime = clock;
        setOutcome(ent, {
          status: "reneged",
          routeId: `event:${felRef?.id || felRef?.name || "renege"}`,
          routeLabel: felRef?.name || "Reneged",
          endedBy: "RENEGE",
          endedAt: clock,
          sourceEventId: felRef?.id || null,
          sourceEventName: felRef?.name || null,
        });
        state.__reneged = (state.__reneged || 0) + 1;
        msgs.push(`#${ent.id} reneged after ${(clock - ent.arrivalTime).toFixed(3)} t`);
      } else if (ent) {
        msgs.push(`RENEGE skipped — #${id} already ${ent.status}`);
      }
    },
  },

  // ── BATCH(QueueName, batchSize|Entity.attrName) — C-Event macro ────────────
  // batchSize can be:
  //   - A literal integer: BATCH(QueueName, 5)
  //   - An entity attribute reference: BATCH(QueueName, Entity.batchSize)
  //     Reads the attribute from the first waiting entity in the queue
  {
    name:    "BATCH",
    pattern: /^BATCH\(([^,)]+)\s*,\s*(.+)\)$/i,
    apply(match, ctx) {
      const queueName = match[1].trim();
      const batchSizeArg = match[2].trim();
      const { entities, model, clock, msgs, nextId } = ctx;

      const qDef = (model.queues || []).find(
        (/** @type {any} */ q) => q.name?.trim().toLowerCase() === queueName.trim().toLowerCase()
      );
      if (!qDef) {
        msgs.push(`BATCH(${queueName},${batchSizeArg}): queue not found`);
        return;
      }
      const discipline = qDef.discipline || 'FIFO';

      const candidates = listWaiting(queueName, discipline, entities, null, true, false, ctx.index);

      // Resolve batch size: literal number or entity attribute reference
      let batchSize;
      const attrMatch = batchSizeArg.match(/^Entity\.(\w+)$/i);
      if (attrMatch) {
        const attrName = attrMatch[1];
        if (candidates.length === 0) {
          msgs.push(`BATCH(${queueName},${batchSizeArg}): no waiting entities to read attribute from`);
          ctx.markNoOp?.();
          return;
        }
        const firstEntity = candidates[0];
        const attrValue = firstEntity.attrs?.[attrName];
        if (attrValue == null) {
          msgs.push(`BATCH(${queueName},${batchSizeArg}): entity has no '${attrName}' attribute`);
          ctx.markNoOp?.();
          return;
        }
        batchSize = parseInt(attrValue, 10);
        if (!Number.isInteger(batchSize) || batchSize < 1) {
          msgs.push(`BATCH(${queueName},${batchSizeArg}): invalid batch size '${attrValue}' (must be integer >= 1)`);
          ctx.markNoOp?.();
          return;
        }
      } else {
        batchSize = parseInt(batchSizeArg, 10);
        if (!Number.isInteger(batchSize) || batchSize < 1) {
          msgs.push(`BATCH(${queueName},${batchSizeArg}): invalid batch size (must be integer >= 1)`);
          return;
        }
      }

      if (candidates.length < batchSize) {
        msgs.push(`BATCH(${queueName},${batchSize}): only ${candidates.length} waiting — insufficient`);
        ctx.markNoOp?.();
        return;
      }

      const batched = candidates.slice(0, batchSize);
      // Their wait for the batch ends here; without a stage record it was lost
      // from the queue's results once the entities were folded into the parent.
      for (const child of batched) {
        if (!child.stages) child.stages = [];
        child.stages.push({ ...buildStageRecord(child, null, clock), batched: true });
        child.lastStageStart = clock;
      }
      const ids = batched.map(e => e.id);
      const idSet = new Set(ids);
      // Direct splice bypasses clearWaitingState, so the waiting-queue index
      // (which tracks these entities by reference) must be updated explicitly.
      for (const child of batched) {
        if (child.status === "waiting" && child.queue) {
          indexRemove(ctx.index, child.queue, child);
        }
        indexUntrackEntity(ctx.index, child);
      }
      for (let i = entities.length - 1; i >= 0; i--) {
        if (idSet.has(entities[i].id)) {
          entities.splice(i, 1);
        }
      }

      const firstChild = batched[0];
      const parentId = nextId();
      const quantity = batched.reduce((/** @type {number} */ sum, /** @type {any} */ e) => sum + (ctx.quantityOf?.(e) || 0), 0);
      const quantityAttr = ctx.quantityAttrOf?.(firstChild.type);
      const parent = {
        id: parentId,
        type: firstChild.type,
        role: "batch",
        attrs: { ...(firstChild.attrs || {}) },
        arrivalTime: clock,
        stages: [],
        lastStageStart: null,
        loopCount: 0,
        batch: {
          children: batched.map((/** @type {any} */ e) => ({
            ...e,
            attrs: { ...(e.attrs || {}) },
            stages: e.stages ? e.stages.map((/** @type {any} */ s) => ({ ...s })) : [],
          })),
        },
        ...(quantity ? { _quantity: quantity, _quantityCopied: quantityAttr ? firstChild.attrs?.[quantityAttr] : undefined } : {}),
      };
      const joined = attemptQueueJoin(parent, queueName, clock, ctx);
      if (joined) {
        msgs.push(`BATCH: #${ids.join(', #')} → batch #${parentId} in "${queueName}" (size=${batchSize})`);
      }
    },
  },

  // ── UNBATCH(QueueName) — B-Event macro ──────────────────────────────────────
  {
    name:    "UNBATCH",
    pattern: /^UNBATCH\(([^,)]+)\)$/i,
    apply(match, ctx) {
      const targetQueue = match[1].trim();
      const { entities, clock, felRef, getLastCustId, msgs } = ctx;

      const parentId = felRef?._contextCustId ?? getLastCustId();
      const parent = findEntityById(ctx.index, entities, parentId);

      if (!parent || parent.role !== "batch" || !parent.batch?.children?.length) {
        msgs.push(`UNBATCH: #${parentId} is not a batch entity or has no children`);
        return;
      }

      const children = parent.batch.children;
      parent.batch.released = true; // the children carry their own history again
      const restoredIds = [];
      for (const child of children) {
        const restored = {
          ...child,
          attrs: { ...(child.attrs || {}) },
          lastStageStart: clock,
        };
        // Each restored child independently re-enters the queue-join check
        // (F11.1/F11.2/F11.3) — one child balking/blocking doesn't affect the others.
        if (attemptQueueJoin(restored, targetQueue, clock, ctx)) {
          restoredIds.push(child.id);
        }
      }

      clearWaitingState(parent, ctx.index);
      markTerminal(ctx.index, parent, "done");
      parent.completionTime = clock;
      setOutcome(parent, {
        status: MERGED,
        routeId: "macro:UNBATCH",
        routeLabel: "Unbatched",
        endedBy: "UNBATCH",
        endedAt: clock,
      });
      if (restoredIds.length > 0) {
        msgs.push(`UNBATCH: batch #${parentId} → restored #${restoredIds.join(', #')} to "${targetQueue}"`);
      } else {
        msgs.push(`UNBATCH: batch #${parentId} → all children balked/blocked at "${targetQueue}"`);
      }
    },
  },

  // ── RENEGE_OLDEST(Type) ────────────────────────────────────────────────────
  {
    name:    "RENEGE_OLDEST",
    pattern: /^RENEGE_OLDEST\(([^,)]+)\)$/i,
    apply(match, ctx) {
      const { helpers, entities, state, clock, msgs } = ctx;
      const cType = match[1].trim();
      const matchedQ = helpers.findQueueConfig?.(cType);
      const discipline = matchedQ?.discipline || 'FIFO';
      const queueToken = matchedQ ? matchedQ.name : cType;
      const ent = selectWaiting(queueToken, discipline, entities, null, !!matchedQ, ctx.index);
      if (!ent) {
        msgs.push(`RENEGE_OLDEST(${cType}): no entity waiting`);
        ctx.markNoOp?.();
        return;
      }
      if (!ent.stages) ent.stages = [];
      ent.stages.push(buildStageRecord(ent, null, clock));
      clearWaitingState(ent, ctx.index);
      markTerminal(ctx.index, ent, "reneged");
      ent.renegeTime = clock;
      setOutcome(ent, {
        status: "reneged",
        routeId: "macro:RENEGE_OLDEST",
        routeLabel: "Reneged oldest",
        endedBy: "RENEGE_OLDEST",
        endedAt: clock,
      });
      state.__reneged = (state.__reneged || 0) + 1;
      msgs.push(`#${ent.id} (${cType}) reneged after ${(clock - ent.arrivalTime).toFixed(3)} t`);
    },
  },

  // ── FILL(ContainerName, amount) — B-event macro ───────────────────────────
  // Adds `amount` to a named container level; clamps to capacity.
  {
    name:    "FILL",
    pattern: /^FILL\(([^,)]+)\s*,\s*([^)]+)\)$/i,
    apply(match, ctx) {
      const cName     = match[1].trim();
      const rawAmount = match[2].trim();
      const { state, clock, msgs } = ctx;
      const entity = resolveContextEntity(ctx);
      const amount = evalEntityExpr(rawAmount, { state, clock, entity });
      const key    = `__container_${cName}`;
      const capKey = `__containerCap_${cName}`;
      if (!(key in state)) {
        msgs.push(`FILL(${cName}): container '${cName}' not declared in containerTypes`);
        return;
      }
      if (isNaN(amount) || amount <= 0) {
        msgs.push(`FILL(${cName},${rawAmount}): amount must be a positive number`);
        return;
      }
      flushContainerIntegral(state, clock, cName);
      const cap      = state[capKey] ?? Infinity;
      const newLevel = Math.min(state[key] + amount, cap);
      state[key] = newLevel;
      updateContainerMinMax(state, cName, newLevel);
      msgs.push(`FILL(${cName},${amount}): level → ${newLevel.toFixed(4)}${newLevel >= cap ? ' [at capacity]' : ''}`);
      ctx.trace?.push?.({ event: "Fill", container: cName, amount, level: newLevel, time: clock });
    },
  },

  // ── DRAIN(ContainerName, amount) — C-event macro ──────────────────────────
  // Guard: level >= amount. Subtracts amount from container level.
  {
    name:    "DRAIN",
    pattern: /^DRAIN\(([^,)]+)\s*,\s*([^)]+)\)$/i,
    apply(match, ctx) {
      const cName     = match[1].trim();
      const rawAmount = match[2].trim();
      const { state, clock, msgs } = ctx;
      const entity = resolveContextEntity(ctx);
      const amount = evalEntityExpr(rawAmount, { state, clock, entity });
      const key = `__container_${cName}`;
      if (!(key in state)) {
        msgs.push(`DRAIN(${cName}): container '${cName}' not declared in containerTypes`);
        return;
      }
      if (isNaN(amount) || amount <= 0) {
        msgs.push(`DRAIN(${cName},${rawAmount}): amount must be a positive number`);
        return;
      }
      if (state[key] < amount) {
        msgs.push(`DRAIN(${cName},${amount}): guard failed — level ${state[key].toFixed(4)} < ${amount}`);
        ctx.markNoOp?.();
        return;
      }
      flushContainerIntegral(state, clock, cName);
      const newLevel = state[key] - amount;
      state[key] = newLevel;
      updateContainerMinMax(state, cName, newLevel);
      msgs.push(`DRAIN(${cName},${amount}): level → ${newLevel.toFixed(4)}`);
      ctx.trace?.push?.({ event: "Drain", container: cName, amount, level: newLevel, time: clock });
    },
  },

  // ── DRAIN_PARTIAL(ContainerName, amount[, ShortfallContainer]) ──────────────
  // Removes min(level, amount) — unlike DRAIN, which does nothing unless the
  // full amount is available. When a shortfall container is named, the part
  // that couldn't be drawn (amount − removed) is added to it (clamped to its
  // capacity), so unmet demand accumulates exactly, with no lot-size remainder.
  // Marked a no-op only when nothing changed (empty source, no shortfall
  // container), so it can't spin Phase C.
  {
    name:    "DRAIN_PARTIAL",
    pattern: /^DRAIN_PARTIAL\(([^,)]+)\s*,\s*([^,)]+)(?:\s*,\s*([^,)]+))?\)$/i,
    apply(match, ctx) {
      const cName     = match[1].trim();
      const rawAmount = match[2].trim();
      const shortName = match[3] ? match[3].trim() : null;
      const { state, clock, msgs } = ctx;
      const entity = resolveContextEntity(ctx);
      const amount = evalEntityExpr(rawAmount, { state, clock, entity });
      const key = `__container_${cName}`;
      if (!(key in state)) {
        msgs.push(`DRAIN_PARTIAL(${cName}): container '${cName}' not declared in containerTypes`);
        return;
      }
      const shortKey = shortName ? `__container_${shortName}` : null;
      if (shortKey && !(shortKey in state)) {
        msgs.push(`DRAIN_PARTIAL(${cName}): shortfall container '${shortName}' not declared in containerTypes`);
        return;
      }
      if (isNaN(amount) || amount <= 0) {
        msgs.push(`DRAIN_PARTIAL(${cName},${rawAmount}): amount must be a positive number`);
        return;
      }
      const removed = Math.min(Math.max(0, state[key]), amount);
      const shortfall = amount - removed;
      if (removed <= 0 && (!shortKey || shortfall <= 0)) {
        ctx.markNoOp?.();
        msgs.push(`DRAIN_PARTIAL(${cName},${amount}): '${cName}' is empty — nothing drawn`);
        return;
      }
      if (removed > 0) {
        flushContainerIntegral(state, clock, cName);
        const newLevel = state[key] - removed;
        state[key] = newLevel;
        updateContainerMinMax(state, cName, newLevel);
        ctx.trace?.push?.({ event: "Drain", container: cName, amount: removed, level: newLevel, time: clock });
      }
      let shortNote = '';
      if (shortKey && shortName && shortfall > 0) {
        flushContainerIntegral(state, clock, shortName);
        const cap = state[`__containerCap_${shortName}`] ?? Infinity;
        const newShort = Math.min(state[shortKey] + shortfall, cap);
        state[shortKey] = newShort;
        updateContainerMinMax(state, shortName, newShort);
        ctx.trace?.push?.({ event: "Fill", container: shortName, amount: shortfall, level: newShort, time: clock });
        shortNote = `; shortfall ${shortfall.toFixed(4)} → '${shortName}' (${newShort.toFixed(4)})`;
      } else if (shortfall > 0) {
        shortNote = `; shortfall ${shortfall.toFixed(4)} not recorded`;
      }
      msgs.push(`DRAIN_PARTIAL(${cName},${amount}): drew ${removed.toFixed(4)}, level → ${state[key].toFixed(4)}${shortNote}`);
    },
  },

  // ── PREEMPT(ServerType[, Criterion]) ────────────────────────────────────────
  // Interrupts a busy server, re-queues the current customer with remaining service.
  // Optional Criterion selects which busy server to interrupt when more than one is
  // busy: PRIORITY(attrName) (lowest value wins), LONGEST/SHORTEST (by elapsed
  // service time). Omitted or unrecognized criterion picks the first busy server in
  // filter order — today's behavior, unchanged.
  {
    name:    "PREEMPT",
    pattern: /^PREEMPT\(([^,)]+)(?:\s*,\s*(.+))?\)$/i,
    apply(match, ctx) {
      const sType = match[1].trim();
      const criterion = match[2] ? match[2].trim() : null;
      const { entities, clock, helpers, msgs, _arbitration } = ctx;
      const key = normName(sType);

      const busyServers = entities.filter((/** @type {any} */ e) =>
        e.role === "server" && normName(e.type) === key && !e._suspended && (e.status === "busy" || e.status === "serving")
      );

      if (busyServers.length === 0) {
        msgs.push(`PREEMPT(${sType}): no busy server found`);
        return;
      }

      const srv = selectVictimServer(busyServers, criterion, entities, ctx.index,
        (warning) => msgs.push(`PREEMPT(${sType}, ${criterion}): ${warning}`));
      const custId = srv.currentCustId;
      const cust = findEntityById(ctx.index, entities, custId);

      if (!cust) {
        msgs.push(`PREEMPT(${sType}): server #${srv.id} has no customer`);
        return;
      }

      const carried = isCarriedClaim(cust, srv, ctx);
      const remainingService = preemptCustomer(cust, srv, clock, ctx);

      if (_arbitration && typeof _arbitration === "object") {
        Object.assign(_arbitration, {
          type: "preemption",
          serverType: sType,
          serverId: srv.id,
          preemptedEntity: cust.id,
          remainingService: +remainingService.toFixed(4),
          reason: criterion ? `chosen by ${criterion} among ${busyServers.length} busy` : `first of ${busyServers.length} busy (no criterion)`,
          ...(carried ? { carried: true } : {}),
        });
      }

      const criterionNote = criterion ? ` [by ${criterion}]` : '';
      if (carried) return;
      msgs.push(
        `PREEMPT: server #${srv.id} (${sType}) interrupted #${cust.id} ` +
        `[remaining ${remainingService.toFixed(3)} t] → re-queued${criterionNote}`
      );
    },
  },

  // ── FAIL(ServerType[, N]) ───────────────────────────────────────────────────
  // Sets matching servers to failed state; busy servers' customers re-queued.
  // Optional N (default: all): fail at most N servers of the type. Selection
  // prefers idle servers first, then busy/serving ones only once idle
  // capacity is exhausted — least disruptive by default (a modeller writing
  // "take 1 Scanner down for maintenance" expects an idle unit, not an
  // interrupted scan, whenever one is available). An omitted or non-positive
  // N means "all", identical to today's behavior.
  {
    name:    "FAIL",
    pattern: /^FAIL\(([^,)]+)(?:\s*,\s*(\d+))?\)$/i,
    apply(match, ctx) {
      const sType = match[1].trim();
      const requestedN = match[2] ? parseInt(match[2], 10) : null;
      const { entities, clock, helpers, msgs } = ctx;
      const key = normName(sType);

      const idleServers = entities.filter((/** @type {any} */ e) =>
        e.role === "server" && normName(e.type) === key && e.status === "idle"
      );
      const busyServers = entities.filter((/** @type {any} */ e) =>
        e.role === "server" && normName(e.type) === key && !e._suspended && (e.status === "busy" || e.status === "serving")
      );
      // Servers in turnaround (B4) carry no entity, so they fail before any
      // busy server has its work cut short.
      const turnaroundServers = entities.filter((/** @type {any} */ e) =>
        e.role === "server" && normName(e.type) === key && e.status === "turnaround"
      );

      const servers = (requestedN != null && requestedN > 0)
        ? [...idleServers, ...turnaroundServers, ...busyServers].slice(0, requestedN)
        : [...idleServers, ...turnaroundServers, ...busyServers];

      let failedCount = 0;
      for (const srv of servers) {
        if (srv.status === "idle" && srv._starvationStart != null) {
          srv._starvationTime = (srv._starvationTime || 0) + Math.max(0, clock - srv._starvationStart);
          delete srv._starvationStart;
        }
        // A failure ends the turnaround; after REPAIR the server is idle.
        if (srv.status === "turnaround") endTurnaround(srv, clock);
        if (srv.status === "busy" || srv.status === "serving") {
          const custId = srv.currentCustId;
          const cust = findEntityById(ctx.index, entities, custId);
          if (cust) {
            const carried = isCarriedClaim(cust, srv, ctx);
            const remainingService = preemptCustomer(cust, srv, clock, ctx, "FAIL");
            if (!carried) msgs.push(`FAIL: server #${srv.id} (${sType}) failed — #${cust.id} re-queued [remaining ${remainingService.toFixed(3)} t]`);
          }
        }
        setServerStatus(srv, "failed");
        srv._failedAt = clock;
        failedCount++;
      }

      if (failedCount === 0) {
        msgs.push(`FAIL(${sType}): no matching servers found`);
      } else {
        const shortfall = requestedN != null && requestedN > 0 && failedCount < requestedN
          ? ` (requested ${requestedN}, only ${failedCount} available)` : '';
        msgs.push(`FAIL: ${failedCount} ${sType} server(s) set to failed${shortfall}`);
      }
    },
  },

  // ── REPAIR(ServerType[, N]) ─────────────────────────────────────────────────
  // Sets failed servers back to idle. Optional N (default: all): repair at
  // most N failed servers of the type, oldest failure first (by _failedAt) —
  // like a maintenance queue clearing its longest-outstanding tickets first.
  // An omitted or non-positive N means "all", identical to today's behavior.
  {
    name:    "REPAIR",
    pattern: /^REPAIR\(([^,)]+)(?:\s*,\s*(\d+))?\)$/i,
    apply(match, ctx) {
      const sType = match[1].trim();
      const requestedN = match[2] ? parseInt(match[2], 10) : null;
      const { entities, clock, msgs } = ctx;
      const key = normName(sType);

      const allFailed = entities.filter((/** @type {any} */ e) =>
        e.role === "server" && normName(e.type) === key && e.status === "failed"
      );
      const failedServers = (requestedN != null && requestedN > 0)
        ? [...allFailed].sort((/** @type {any} */ a, /** @type {any} */ b) => (a._failedAt ?? 0) - (b._failedAt ?? 0)).slice(0, requestedN)
        : allFailed;

      const repairedCount = repairServers(failedServers, clock);

      if (repairedCount === 0) {
        msgs.push(`REPAIR(${sType}): no failed servers found`);
      } else {
        const shortfall = requestedN != null && requestedN > 0 && repairedCount < requestedN
          ? ` (requested ${requestedN}, only ${repairedCount} failed)` : '';
        msgs.push(`REPAIR: ${repairedCount} ${sType} server(s) restored to idle${shortfall}`);
      }
    },
  },

  // ── SPLIT(EntityType, N, TargetQueue) ──────────────────────────────────────
  // Creates N-1 clones of the context entity, all placed in TargetQueue
  {
    name:    "SPLIT",
    pattern: /^SPLIT\(([^,)]+)\s*,\s*(\d+)\s*,\s*([^,)]+)\)$/i,
    apply(match, ctx) {
      const entityType = match[1].trim();
      const n = parseInt(match[2], 10);
      const targetQueue = match[3].trim();
      const { entities, clock, nextId, msgs, setLastCustId } = ctx;

      const custId = ctx.felRef?._contextCustId ?? ctx.getLastCustId?.();
      const cust = findEntityById(ctx.index, entities, custId);

      if (!cust) {
        msgs.push(`SPLIT(${entityType},${n},${targetQueue}): no context entity found`);
        return;
      }

      if (n < 2) {
        msgs.push(`SPLIT(${entityType},${n},${targetQueue}): N must be >= 2`);
        return;
      }

      // Each clone independently re-enters the queue-join check (F11.1/F11.2/F11.3) —
      // one clone balking/blocking doesn't affect the others.
      const childIds = [];
      for (let i = 1; i < n; i++) {
        const childId = nextId();
        const child = {
          id: childId,
          type: entityType,
          role: "customer",
          arrivalTime: clock,
          attrs: { ...cust.attrs },
          lastQueue: targetQueue,
          stages: [],
          loopCount: 0,
          _splitFrom: cust.id,
          _splitIndex: i,
        };
        if (attemptQueueJoin(child, targetQueue, clock, ctx)) {
          childIds.push(childId);
        }
      }

      cust._splitParent = true;
      cust._splitChildren = childIds;
      setLastCustId?.(cust.id);

      if (childIds.length > 0) {
        msgs.push(`SPLIT: #${cust.id} → ${childIds.length} clone(s) [${childIds.map(id => `#${id}`).join(', ')}] → "${targetQueue}"`);
      } else {
        msgs.push(`SPLIT: #${cust.id} → all ${n - 1} clone(s) balked/blocked at "${targetQueue}"`);
      }
    },
  },

  // ── JOIN(QueueName, TargetQueue) — fork/join rendezvous for SPLIT families ─
  // The consumer of SPLIT's lineage: holds split-family members (the original
  // parent plus its clones) as they arrive in QueueName, and once a family is
  // complete, merges it back into one surviving entity routed to TargetQueue.
  //
  // Completeness is lenient: a family is complete once every member that can
  // still arrive is waiting here — members that went terminal (done/reneged/
  // balked) along their branch are counted as "never coming", so one lost
  // clone degrades the join instead of deadlocking it. The ORIGINAL parent
  // survives when present (preserving its arrivalTime and stage history, so
  // sojourn spans the whole fork-join);
  // otherwise the earliest member to reach the rendezvous survives. Merged
  // members are terminated MATCH-style (visible in results with
  // endedBy: "JOIN") and snapshotted onto survivor.joined.children so branch
  // histories stay inspectable. Non-split entities waiting in QueueName are
  // never touched. Single-level families only — do not re-SPLIT a clone.
  {
    name:    "JOIN",
    pattern: /^JOIN\(([^,)]+)\s*,\s*([^,)]+)\)$/i,
    apply(match, ctx) {
      const queueName   = match[1].trim();
      const targetQueue = match[2].trim();
      const { entities, model, clock, msgs, setLastCustId } = ctx;

      const qDef = (model.queues || []).find(
        (/** @type {any} */ q) => q.name?.trim().toLowerCase() === queueName.trim().toLowerCase()
      );
      if (!qDef) {
        msgs.push(`JOIN(${queueName},${targetQueue}): queue not found`);
        ctx.markNoOp?.();
        return;
      }
      const discipline = qDef.discipline || 'FIFO';
      const waiting = listWaiting(queueName, discipline, entities, null, true, false, ctx.index);

      // Group arrived family members by family root. Entities without split
      // lineage — and survivors of a previous join (e.joined) — pass through.
      /** @type {Map<any, any[]>} */
      const arrivedByRoot = new Map();
      for (const e of waiting) {
        if (e.joined) continue;
        const rootId = e._splitFrom ?? (e._splitParent ? e.id : null);
        if (rootId == null) continue;
        let family = arrivedByRoot.get(rootId);
        if (!family) { family = []; arrivedByRoot.set(rootId, family); }
        family.push(e);
      }
      // JOIN's triggering condition (queue non-empty) stays true while a
      // family is still assembling, so do-nothing passes are the common case
      // — mark them so Phase C doesn't restart on a firing that changed
      // nothing (see applyEffect's no-op protocol).
      if (arrivedByRoot.size === 0) {
        ctx.markNoOp?.();
        return; // nothing join-relevant waiting — silent
      }

      // "balked" must count as terminal here too — otherwise a family member
      // who balked/was blocked mid-journey (now kept in `entities` with a
      // terminal status instead of being silently removed) would look like
      // it's still "pending", and JOIN would wait forever for an arrival
      // that will never come.
      const TERMINAL = new Set(["done", "reneged", "balked"]);
      const arrivedIds = new Set(waiting.map((/** @type {any} */ e) => e.id));
      let mergedFamilies = 0;

      for (const [rootId, arrived] of arrivedByRoot) {
        // Pending = live family members that haven't reached the rendezvous
        // yet. Scanning entities[] (rather than trusting only the parent's
        // _splitChildren ledger) keeps this correct even when the parent was
        // lost or pruned: clones are discoverable via _splitFrom alone.
        const pending = entities.filter((/** @type {any} */ e) =>
          !TERMINAL.has(e.status) &&
          !arrivedIds.has(e.id) &&
          (e.id === rootId ? e._splitParent === true : e._splitFrom === rootId)
        );
        if (pending.length > 0) continue; // family incomplete — keep waiting, no log spam

        // Lost members = expected (parent + its recorded clones — SPLIT only
        // records clones that actually joined at birth) minus those that arrived.
        const parentEntity = arrived.find((/** @type {any} */ e) => e.id === rootId)
          ?? findEntityById(ctx.index, entities, rootId);
        const expectedIds = new Set([rootId, ...(parentEntity?._splitChildren || [])]);
        arrived.forEach((/** @type {any} */ e) => expectedIds.add(e.id));
        const lostIds = [...expectedIds].filter(id => !arrived.some((/** @type {any} */ a) => a.id === id));

        // Survivor: the original parent when it made it here; otherwise the
        // earliest member to reach the rendezvous (lastStageStart is set when
        // a branch completion routes the member here; arrivalTime fallback).
        const survivor = arrived.find((/** @type {any} */ e) => e.id === rootId)
          ?? [...arrived].sort((/** @type {any} */ a, /** @type {any} */ b) =>
            (a.lastStageStart ?? a.arrivalTime ?? 0) - (b.lastStageStart ?? b.arrivalTime ?? 0))[0];

        const mergedSnapshots = [];
        for (const member of arrived) {
          if (member === survivor) continue;
          if (!member.stages) member.stages = [];
          member.stages.push(buildStageRecord(member, null, clock));
          mergedSnapshots.push({
            ...member,
            attrs: { ...(member.attrs || {}) },
            stages: member.stages.map((/** @type {any} */ s) => ({ ...s })),
          });
          clearWaitingState(member, ctx.index);
          markTerminal(ctx.index, member, "done");
          member.completionTime = clock;
          setOutcome(member, {
            status: MERGED,
            routeId: "macro:JOIN",
            // A stable, model-level label (the merge destination), not the
            // per-instance survivor id — outcomes are aggregated by routeId
            // across every JOIN completion, and only the first occurrence's
            // routeLabel is kept (see engine/index.js's outcomes builder), so
            // an id-bearing label would show one arbitrary merge's entity id
            // as if it represented the whole aggregate. Mirrors MATCH's
            // `Matched into ${targetQueue}` label below.
            routeLabel: `Joined into ${targetQueue}`,
            endedBy: "JOIN",
            endedAt: clock,
          });
          member._joinedInto = survivor.id;
        }

        if (!survivor.stages) survivor.stages = [];
        survivor.stages.push(buildStageRecord(survivor, null, clock));
        survivor.lastStageStart = clock;
        clearWaitingState(survivor, ctx.index);
        survivor.joined = { at: clock, children: mergedSnapshots, lostMemberIds: lostIds };
        const joinedOk = attemptQueueJoin(survivor, targetQueue, clock, ctx);
        setLastCustId(survivor.id);

        const lostNote = lostIds.length
          ? `, ${lostIds.length} lost en route: ${lostIds.map(id => `#${id}`).join(', ')}`
          : '';
        msgs.push(
          `JOIN: family #${rootId} → #${survivor.id} continues ` +
          `[${mergedSnapshots.length} member(s) merged${lostNote}] → "${targetQueue}"` +
          `${joinedOk ? '' : ' (blocked/balked at target)'}`
        );
        mergedFamilies++;
      }

      if (mergedFamilies === 0) ctx.markNoOp?.(); // every family still assembling
    },
  },

  // ── COSEIZE(Queue, ServerType1[Skill1]:N1, ServerType2[Skill2]:N2[, ...]) ──
  // Seizes one customer and multiple server types simultaneously.
  // Optional per-type bracket skill: Doctor[Surgery] filters idle pool by skill.
  // Optional trailing :N quantity (default 1, e.g. Nurse:2) claims N idle
  // servers of that type in the same atomic seize — "2 Nurses + 1 Doctor" is
  // COSEIZE(Q, Nurse:2, Doctor). A type may still appear as only one arg;
  // request more via :N, not by repeating the arg (see the duplicate-type
  // rejection below). Availability is checked for every listed type before
  // any server is claimed (check-all-before-claim-any), so a shortfall on one
  // type leaves every other type's servers untouched.
  {
    name:    "COSEIZE",
    pattern: /^COSEIZE\(([^,)]+)\s*,\s*(.+)\)$/i,
    apply(match, ctx) {
      const queueName = match[1].trim();
      const rawArgs = match[2].split(",").map(s => s.trim());
      const { entities, helpers, clock, setLastCustId, setLastSrvId, msgs } = ctx;

      // Parse each argument: "Type", "Type[Skill]", "Type:N", or "Type[Skill]:N"
      const serverDefs = rawArgs.map(arg => {
        const m = arg.match(/^([^\[:]+?)\s*(?:\[\s*([^\]]+?)\s*\])?\s*(?::\s*(\d+))?$/);
        if (!m) return { type: arg, skill: null, qty: 1 };
        const rawQty = m[3] ? parseInt(m[3], 10) : 1;
        return { type: m[1].trim(), skill: m[2] ? m[2].trim() : null, qty: rawQty > 0 ? rawQty : 1 };
      });

      const dupType = serverDefs.find((t, i) => serverDefs.some((d, j) => j !== i && d.type === t.type));
      if (dupType) {
        const typeList = serverDefs.map(d => d.skill ? `${d.type}[${d.skill}]` : d.type).join(', ');
        msgs.push(`COSEIZE(${queueName}, ${typeList}): duplicate server type "${dupType.type}" — each server type must appear once; request more than one via "Type:N" (e.g. ${dupType.type}:2), not by repeating the arg`);
        return;
      }

      const discipline = helpers.findQueueConfig?.(queueName)?.discipline || "FIFO";
      const queueCandidates = helpers.waitingInQueue?.(queueName, discipline) || [];
      const cust = queueCandidates[0];

      if (!cust) {
        const typeList = serverDefs.map(d => d.skill ? `${d.type}[${d.skill}]` : d.type).join(', ');
        msgs.push(`COSEIZE(${queueName}, ${typeList}): no waiting customer in "${queueName}"`);
        ctx.markNoOp?.();
        return;
      }

      // Check every type has at least `qty` idle matches before claiming
      // anything — a shortfall on any single type must leave every type's
      // servers untouched (all-or-nothing).
      /** @type {Record<string, any[]>} */
      const idleServersByType = {};
      for (const def of serverDefs) {
        const idle = helpers.idleOf(def.type) || [];
        const matched = def.skill
          ? idle.filter((/** @type {any} */ s) => helpers.hasSkillType(s.type, def.skill) || (Array.isArray(s.skills) && s.skills.includes(def.skill)))
          : idle;
        if (matched.length < def.qty) {
          const typeLabel = def.skill ? `${def.type}[${def.skill}]` : def.type;
          msgs.push(`COSEIZE(${queueName}, ...): only ${matched.length} idle ${typeLabel} (need ${def.qty})`);
          ctx.markNoOp?.();
          return;
        }
        idleServersByType[def.type] = matched.slice(0, def.qty);
      }

      // Flatten to one ordered list of individual server units across all
      // types×qty, preserving arg order and each type's idle-pool order.
      const claimUnits = [];
      for (const def of serverDefs) {
        for (const srv of idleServersByType[def.type]) {
          claimUnits.push({ type: def.type, skill: def.skill, srv });
        }
      }

      // Claim all servers atomically — first uses claimServerForEntity (sets customer to serving),
      // every other unit (same type or different) gets an auxiliary claim without re-checking
      // customer status.
      const primary = claimUnits[0];
      if (!claimServerForEntity(cust, primary.srv, clock, ctx.index, ctx, primary.skill)) {
        msgs.push(`COSEIZE: claim failed for ${primary.type} #${primary.srv.id}`);
        return;
      }

      for (let i = 1; i < claimUnits.length; i++) {
        const { srv, skill } = claimUnits[i];
        if (srv._starvationStart != null) {
          srv._starvationTime = (srv._starvationTime || 0) + Math.max(0, clock - srv._starvationStart);
          delete srv._starvationStart;
        }
        setServerStatus(srv, "busy");
        srv._busyStart = clock;
        // Co-seized units serve under the shift active now, same as the primary.
        if (ctx.state?.__currentShiftLabel?.[srv.type]) srv._shiftLabel = ctx.state.__currentShiftLabel[srv.type];
        srv._shiftSegStart = clock;
        srv._currentSkill = skill;
        srv.currentCustId = cust.id;
        srv._claimGroup = primary.srv._claimGroup;
        noteServerClaim(cust);
        srv.resourceClaim = {
          customerId: cust.id,
          customerType: cust.type,
          serverId: srv.id,
          serverType: srv.type,
          queueName: queueName,
          claimedAt: clock,
        };
      }

      cust.lastQueue = queueName;
      cust.ceventName = ctx.ceventName;
      setLastCustId(cust.id);
      setLastSrvId(primary.srv.id);

      const serverDesc = claimUnits
        .map(u => u.skill ? `#${u.srv.id} (${u.type}[${u.skill}])` : `#${u.srv.id} (${u.type})`)
        .join(', ');
      msgs.push(
        `#${cust.id} → serving by ${serverDesc} ` +
        `[waited ${waitedSoFar(cust, clock).toFixed(3)} t]`
      );
    },
  },

  // ── MATCH(TypeA, QueueA, TypeB, QueueB, TargetQueue[, "compatibility predicate"]) ──
  // Waits for one entity from each queue, pairs them, routes to TargetQueue.
  // Optional 6th argument: a quoted predicate string evaluated against both
  // candidates (Entity.<attr> = the QueueA candidate, Other.<attr> = the QueueB
  // candidate) — when present, scans for the first compatible pair instead of
  // always taking the front of each queue (e.g. blood-type or skill-requirement
  // compatibility matching).
  {
    name:    "MATCH",
    pattern: /^MATCH\(([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*([^,)]+)(?:\s*,\s*"([^"]+)")?\)$/i,
    apply(match, ctx) {
      const typeA = match[1].trim();
      const queueA = match[2].trim();
      const typeB = match[3].trim();
      const queueB = match[4].trim();
      const targetQueue = match[5].trim();
      const compatPredicate = match[6] ? match[6].trim() : null;
      const { helpers, clock, msgs, nextId, quantityOf } = ctx;

      const disciplineA = helpers.findQueueConfig?.(queueA)?.discipline || "FIFO";
      const disciplineB = helpers.findQueueConfig?.(queueB)?.discipline || "FIFO";

      const candidatesA = helpers.waitingInQueue?.(queueA, disciplineA) || [];
      const candidatesB = helpers.waitingInQueue?.(queueB, disciplineB) || [];

      let entityA = null;
      let entityB = null;
      let predicateError = null;
      if (compatPredicate) {
        // Unlike other predicate call sites (routing[].condition, C-event condition),
        // this text is free-form and typed directly into an effect string rather than
        // built by the structured condition UI — a malformed token (e.g. an unknown
        // variable namespace) would otherwise throw out of evaluatePredicate and crash
        // the whole run, since macro.apply() isn't wrapped in a try/catch upstream.
        // Treat a malformed predicate as "no compatible pair" instead.
        try {
          scanPairs:
          for (const a of candidatesA) {
            for (const b of candidatesB) {
              if (evaluatePredicate(compatPredicate, { currentEntity: a, otherEntity: b })) {
                entityA = a;
                entityB = b;
                break scanPairs;
              }
            }
          }
        } catch (/** @type {any} */ e) {
          predicateError = e.message;
        }
      } else {
        entityA = candidatesA[0];
        entityB = candidatesB[0];
      }

      if (!entityA || !entityB) {
        const reason = predicateError ? `predicate error: ${predicateError}` : compatPredicate ? "no compatible pair" : "";
        msgs.push(`MATCH(${typeA},${queueA},${typeB},${queueB},${targetQueue}): no match — A=${candidatesA.length} B=${candidatesB.length}${reason ? ` (${reason})` : ""}`);
        ctx.markNoOp?.();
        return;
      }

      const parentId = nextId();
      // The time each side waited for its partner ends here (as JOIN records it).
      for (const e of [entityA, entityB]) {
        if (!e.stages) e.stages = [];
        e.stages.push(buildStageRecord(e, null, clock));
      }

      clearWaitingState(entityA, ctx.index);
      markTerminal(ctx.index, entityA, "done");
      entityA.completionTime = clock;
      setOutcome(entityA, {
        status: MERGED,
        routeId: "macro:MATCH",
        routeLabel: `Matched into ${targetQueue}`,
        endedBy: "MATCH",
        endedAt: clock,
      });
      entityA._matchedInto = parentId;

      clearWaitingState(entityB, ctx.index);
      markTerminal(ctx.index, entityB, "done");
      entityB.completionTime = clock;
      setOutcome(entityB, {
        status: MERGED,
        routeId: "macro:MATCH",
        routeLabel: `Matched into ${targetQueue}`,
        endedBy: "MATCH",
        endedAt: clock,
      });
      entityB._matchedInto = parentId;

      const quantity = (quantityOf?.(entityA) || 0) + (quantityOf?.(entityB) || 0);
      const parent = {
        id: parentId,
        type: `${typeA}+${typeB}`,
        role: "batch",
        arrivalTime: clock,
        attrs: { ...entityA.attrs, ...entityB.attrs },
        stages: [],
        lastStageStart: null,
        loopCount: 0,
        _matchedFrom: [entityA.id, entityB.id],
        // "A+B" is not an entity type, so it has no quantity attribute of its
        // own: the pair carries what its two sides held.
        ...(quantity ? { _quantity: quantity } : {}),
      };
      // The pair enters its queue as any other entity does, so the queue's
      // capacity, balking, overflow and patience apply to it.
      const joined = attemptQueueJoin(parent, targetQueue, clock, ctx);

      msgs.push(`MATCH: #${entityA.id} (${typeA}) + #${entityB.id} (${typeB}) → #${parentId} → "${targetQueue}"${joined ? "" : " (blocked/balked at target)"}`);
    },
  },

  // ── SET(varName, expr) ────────────────────────────────────────────────────
  // Updates a state variable using a safe arithmetic expression.
  // expr may reference: Entity.<attr>, state variables, clock,
  // arithmetic (+,-,*,/), parentheses, and math functions
  // (min(a,b), max(a,b), abs(a), round(a), floor(a), ceil(a)).
  {
    name:    "SET",
    pattern: /^SET\((\w+)\s*,\s*(.+)\)$/i,
    apply(match, ctx) {
      const varName = match[1].trim();
      const expr    = match[2].trim();
      const { state, clock, msgs } = ctx;
      const entity  = resolveContextEntity(ctx);
      const value   = evalEntityExpr(expr, { state, clock, entity });
      const from    = state[varName];
      state[varName] = value;
      ctx.recordStateChange?.(varName, from, value);
      msgs.push(`SET ${varName} = ${value}`);
    },
  },

  // ── CANCEL(EventName) ──────────────────────────────────────────────────────
  // Removes the pending FEL entry named EventName that was scheduled for the
  // current context entity (e.g. a competing timeout scheduled by a prior
  // effect). No-op with a log message if no such entry is pending.
  {
    name:    "CANCEL",
    pattern: /^CANCEL\(([^)]+)\)$/i,
    apply(match, ctx) {
      const eventName = match[1].trim();
      const { fel, msgs } = ctx;
      const entity = resolveContextEntity(ctx);
      if (!entity) {
        msgs.push(`CANCEL(${eventName}): no context entity — use after ARRIVE, ASSIGN, or COSEIZE`);
        return;
      }
      if (!Array.isArray(fel)) {
        msgs.push(`CANCEL(${eventName}): no scheduling context available`);
        return;
      }
      let removed = 0;
      for (let i = fel.length - 1; i >= 0; i--) {
        const entry = fel[i];
        if ((entry.name === eventName || entry.id === eventName) && entry._contextCustId === entity.id) {
          fel.splice(i, 1);
          removed++;
        }
      }
      msgs.push(removed > 0
        ? `CANCEL(${eventName}): removed ${removed} pending event(s) for #${entity.id}`
        : `CANCEL(${eventName}): no pending event found for #${entity.id}`);
    },
  },

  // ── ROUND_ROBIN(StateVar, N) ───────────────────────────────────────────────
  // Advances StateVar to the next index in a 0..N-1 rotation (wrapping back to
  // 0 after N-1). Pair with routing[] rows that compare StateVar to each
  // literal index to cycle entities across N destinations.
  {
    name:    "ROUND_ROBIN",
    pattern: /^ROUND_ROBIN\((\w+)\s*,\s*(\d+)\)$/i,
    apply(match, ctx) {
      const varName = match[1].trim();
      const n = parseInt(match[2], 10);
      const { state, msgs } = ctx;
      if (!Number.isFinite(n) || n <= 0) {
        msgs.push(`ROUND_ROBIN(${varName}): N must be a positive integer`);
        return;
      }
      const current = Number.isFinite(state[varName]) ? state[varName] : -1;
      const next = (current + 1) % n;
      const from = state[varName];
      state[varName] = next;
      ctx.recordStateChange?.(varName, from, next);
      msgs.push(`ROUND_ROBIN ${varName} = ${next}`);
    },
  },

  // ── SET_ATTR(attrName, expr) / SET_ATTR(Entity.attrName, expr) ────────────
  // Mutates an attribute on the current context entity.
  // expr may reference: Entity.<attr>, state variables, clock,
  // arithmetic (+,-,*,/), parentheses, and math functions.
  {
    name:    "SET_ATTR",
    pattern: /^SET_ATTR\((?:Entity\.)?(\w+)\s*,\s*(.+)\)$/i,
    apply(match, ctx) {
      const attrName = match[1].trim();
      const expr     = match[2].trim();
      const { state, clock, msgs } = ctx;
      const entity   = resolveContextEntity(ctx);
      if (!entity) {
        msgs.push(`SET_ATTR(${attrName}): no context entity — use after ARRIVE, ASSIGN, or COSEIZE`);
        return;
      }
      const _et = (ctx.model?.entityTypes || []).find(
        (/** @type {any} */ t) => (t.name || '').trim().toLowerCase() === (entity.type || '').toLowerCase()
      );
      const _attrDef = (_et?.attrDefs || []).find((/** @type {any} */ a) => a.name === attrName);
      if (_attrDef?.mutable === false) {
        msgs.push(`SET_ATTR(${attrName}): attribute is immutable — write skipped`);
        return;
      }
      if (!entity.attrs) entity.attrs = {};
      const value = evalEntityExpr(expr, { state, clock, entity });
      entity.attrs[attrName] = value;
      msgs.push(`SET_ATTR #${entity.id}.${attrName} = ${value}`);
    },
  },

  // ── COST(expr) ────────────────────────────────────────────────────────────
  // Accumulates a cost amount to state.__totalCost. Uses the same safe
  // arithmetic evaluator as SET/SET_ATTR — supports Entity.attr, state vars,
  // clock, +−×÷, and math functions (min/max/abs/round/floor/ceil).
  {
    name:    "COST",
    pattern: /^COST\((.+)\)$/i,
    apply(match, ctx) {
      const { state, clock, entities, felRef, getLastCustId, msgs } = ctx;
      const expr   = match[1].trim();
      const custId = felRef?._contextCustId ?? getLastCustId();
      const entity = custId != null ? findEntityById(ctx.index, entities, custId) : null;
      const amount = evalEntityExpr(expr, { state, clock, entity });
      if (!Number.isFinite(amount)) {
        msgs.push(`COST: expression "${expr}" did not evaluate to a finite number (got ${amount})`);
        return;
      }
      state.__totalCost = (state.__totalCost || 0) + amount;
      if (entity) entity.attrs.__cost = (entity.attrs.__cost || 0) + amount;
      msgs.push(`COST += ${amount.toFixed(4)} (total ${state.__totalCost.toFixed(4)})`);
    },
  },
];

/**
 * The N in VAR+=N / VAR-=N: a number, or an expression over state variables and
 * clock (`total += batchSize`), which used to turn VAR into NaN.
 * @param {string} text
 * @param {Record<string, any>} state
 * @param {number} clock
 */
function scalarAmount(text, state, clock) {
  const literal = parseFloat(text);
  if (Number.isFinite(literal) && Number.isFinite(Number(text))) return literal;
  const value = Number(evalEntityExpr(text, { state, clock, entity: null }));
  return Number.isFinite(value) ? value : literal;
}

/**
 * Apply a single scalar effect part (VAR++, VAR--, VAR+=N, VAR=val).
 * Returns true if handled.
 * @param {string} part
 * @param {Record<string, any>} state
 * @param {number} clock
 * @param {(variable: string, from: any, to: any) => void} [recordChange]
 */
export function applyScalar(part, state, clock, recordChange) {
  const r1 = part.match(/^(\w+)\+\+$/);
  const r2 = part.match(/^(\w+)--$/);
  const r3 = part.match(/^(\w+)\s*\+=\s*(.+)$/);
  const r4 = part.match(/^(\w+)\s*-=\s*(.+)$/);
  const r5 = part.match(/^(\w+)\s*=\s*(.+)$/);

  if (r1) {
    const from = state[r1[1]];
    state[r1[1]] = (Number(state[r1[1]]) || 0) + 1;
    recordChange?.(r1[1], from, state[r1[1]]);
    return true;
  }
  if (r2) {
    const from = state[r2[1]];
    state[r2[1]] = (Number(state[r2[1]]) || 0) - 1;
    recordChange?.(r2[1], from, state[r2[1]]);
    return true;
  }
  if (r3) {
    const from = state[r3[1]];
    state[r3[1]] = (Number(state[r3[1]]) || 0) + scalarAmount(r3[2], state, clock);
    recordChange?.(r3[1], from, state[r3[1]]);
    return true;
  }
  if (r4) {
    const from = state[r4[1]];
    state[r4[1]] = (Number(state[r4[1]]) || 0) - scalarAmount(r4[2], state, clock);
    recordChange?.(r4[1], from, state[r4[1]]);
    return true;
  }
  if (r5) {
    let v = r5[2].trim();
    Object.keys(state).filter(k => !k.startsWith("__")).forEach((/** @type {string} */ k) => {
      v = v.replace(new RegExp(`\\b${k}\\b`, "g"),
        typeof state[k] === "string" ? `"${state[k]}"` : String(state[k]));
    });
    v = v.replace(/\bclock\b/g, String(clock));
    const from = state[r5[1]];
    state[r5[1]] = safeEvalScalar(v);
    recordChange?.(r5[1], from, state[r5[1]]);
    return true;
  }
  return false;
}

