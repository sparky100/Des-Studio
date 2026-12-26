// @ts-check
// engine/validation.js — Pre-run model validation
//
// validateModel(model) returns { errors, warnings }.
// errors   — blocking: run must be prevented
// warnings — non-blocking: run proceeds with a visible banner
//
// Each item: { code, message, tab, affectedIds? }
// affectedIds: { eventIds?: string[], queueIds?: string[], entityTypeIds?: string[], containerIds?: string[] }
// tab maps to ModelDetail tab IDs: 'entities' | 'state' | 'bevents' | 'cevents' | 'queues' | 'execute'

import { macroCalls } from "../model/macroParser.js";
import { normalizeDistributionName, getPiecewisePeriods } from "./distributions.js";
import { extractQueueNamesFromCondition, hasConditionDefinition, isMeaningfulRoutingBranch, migrateLegacyCondition } from "../model/conditionFormat.js";
import { getPatternInitialCapacity } from "./schedule-pattern.js";
import { evaluatePredicate, isResolvableExpression } from "./conditions.js";
import { applyEntityInheritance } from "./entity-inheritance.js";
import { backingRegisterWarnings } from "./backing-warnings.js";
import { PREEMPT_ASSIGN_PATTERN, parsePreemptOptions, preemptRankAttrs } from "./preemptAssign.js";

export const DEFAULT_MAX_SIM_TIME = 500;

/** @param {Record<string, any>} model */
export function validateModel(model) {
  /** @type {Array<{ code: string, message: string, tab?: string, affectedIds?: Record<string, any> }>} */
  const errors   = [];
  /** @type {Array<{ code: string, message: string, tab?: string, affectedIds?: Record<string, any> }>} */
  const warnings = [];
  /**
   * @param {string} code
   * @param {string} message
   * @param {string} [tab]
   * @param {Record<string, any>} [affectedIds]
   */
  const err  = (code, message, tab, affectedIds) => errors.push({ code, message, tab, affectedIds });
  /**
   * @param {string} code
   * @param {string} message
   * @param {string} [tab]
   * @param {Record<string, any>} [affectedIds]
   */
  const warn = (code, message, tab, affectedIds) => warnings.push({ code, message, tab, affectedIds });

  /** @type {Record<string, any>[]} */
  const entityTypes = model.entityTypes    || [];
  // Skill/attribute lookups (V-SKILL-*) must see a child entity type's inherited
  // attrDefs/skills/skillProfiles, not just its own — otherwise a valid model
  // using ASSIGN with a skill declared only on the parent type would be
  // incorrectly blocked. Structural checks on a type's own declarations (V1-V3)
  // deliberately keep using the raw `entityTypes` above.
  /** @type {Record<string, any>[]} */
  const mergedEntityTypes = applyEntityInheritance(/** @type {any} */ (model)).entityTypes || [];
  /** @type {Record<string, any>[]} */
  const bEvents     = model.bEvents        || [];
  /** @type {Record<string, any>[]} */
  const cEvents     = model.cEvents        || [];
  /** @type {Record<string, any>[]} */
  const queues      = model.queues         || [];
  /**
   * @param {any} effect
   * @returns {string}
   */
  const effectText = (effect) => {
    if (Array.isArray(effect)) return effect.map(effectText).filter(Boolean).join(';');
    if (effect && typeof effect === 'object') {
      if (typeof effect.effect === 'string') return effect.effect;
      const macro = String(effect.macro || effect.type || effect.name || '').trim();
      if (!macro) return '';
      const args = Array.isArray(effect.args)
        ? effect.args
        : [effect.entityType || effect.customerType || effect.queue || effect.resourceType || effect.serverType, effect.serverType || effect.resourceType].filter(Boolean);
      return `${macro}(${args.join(',')})`;
    }
    return String(effect || '');
  };
  const hasCompleteEffect = (/** @type {string} */ text) => /COMPLETE\s*\(/i.test(text);
  const hasAnyRenegeEffect = (/** @type {string} */ text) => /\bRENEGE\(\s*([^)]+)\s*\)/i.test(text);
  const hasExactRenegeCtxEffect = (/** @type {string} */ text) => /\bRENEGE\(\s*ctx\s*\)/i.test(text);
  const hasReleaseEffect = (/** @type {string} */ text) => /RELEASE(?:_COSEIZED)?\s*\(/i.test(text);
  const hasReleaseTargetQueue = (/** @type {string} */ text) => /RELEASE\s*\([^,)]+,\s*[^)]+\)/i.test(text)
    || /RELEASE_COSEIZED\(\s*\[[^\]]+\]\s*,\s*[^)]+\)/i.test(text);
  const countTerminalSinkEffects = (/** @type {string} */ text) => {
    let sinks = 0;
    if (hasCompleteEffect(text)) sinks += 1;
    if (hasExactRenegeCtxEffect(text)) sinks += 1;
    return sinks;
  };

  // ── V1: Entity class unique non-empty name ──────────────────────────────────
  const seen1 = new Set();
  entityTypes.forEach((et, i) => {
    const name = (et.name || '').trim();
    if (!name) {
      err('V1', `Entity class at position ${i + 1} has an empty name.`, 'entities',
        { entityTypeIds: [et.id] });
    } else if (seen1.has(name)) {
      err('V1', `Duplicate entity class name: '${name}'.`, 'entities',
        { entityTypeIds: [et.id] });
    } else {
      seen1.add(name);
    }
  });

  // ── V2: Attribute names unique within entity class ──────────────────────────
  entityTypes.forEach(et => {
    const seen2 = new Set();
    (et.attrDefs || []).forEach((/** @type {any} */ a) => {
      const name = (a.name || '').trim();
      if (!name) return;
      if (seen2.has(name)) {
        err('V2', `Duplicate attribute '${name}' in entity class '${et.name || '?'}'.`, 'entities',
          { entityTypeIds: [et.id] });
      }
      seen2.add(name);
    });
  });

  // ── V3: Every defaultValue matches its declared valueType ───────────────────
  entityTypes.forEach(et => {
    (et.attrDefs || []).forEach((/** @type {any} */ a) => {
      if (a.defaultValue === undefined || a.defaultValue === '') return; // Default values can be empty
      const val = a.defaultValue;
      const type = a.valueType;

      if (type === 'number') {
        if (isNaN(parseFloat(val)) || !isFinite(val)) {
          err('V3', `Attribute '${a.name || '?'}' in '${et.name || '?'}': default value '${val}' is not a valid number.`, 'entities',
            { entityTypeIds: [et.id] });
        }
      } else if (type === 'boolean') {
        if (val !== 'true' && val !== 'false') {
          err('V3', `Attribute '${a.name || '?'}' in '${et.name || '?'}': default value '${val}' is not 'true' or 'false'.`, 'entities',
            { entityTypeIds: [et.id] });
        }
      }
      // String type always matches, no specific validation needed for its content
    });
  });

  // ── V4: PRIORITY queue discipline requires a numeric 'priority' attribute ──
  queues.forEach(q => {
    if ((q.discipline || 'FIFO').toUpperCase() !== 'PRIORITY') return;
    const ct = entityTypes.find(et =>
      (et.name || '').trim().toLowerCase() === (q.customerType || '').trim().toLowerCase()
    );
    if (!ct) {
      err('V4',
        `Queue '${q.name}' uses PRIORITY discipline but entity class '${q.customerType || '?'}' was not found.`,
        'queues',
        { queueIds: [q.id] });
    } else {
      const priorityAttr = (ct.attrDefs || []).find((/** @type {any} */ a) => (a.name || '').trim().toLowerCase() === 'priority');
      if (!priorityAttr) {
        err('V4',
          `Queue '${q.name}' uses PRIORITY discipline but entity class '${ct.name}' has no 'priority' attribute.`,
          'queues',
          { queueIds: [q.id] });
      } else if (priorityAttr.valueType !== 'number') {
        err('V4',
          `Queue '${q.name}' uses PRIORITY discipline but entity class '${ct.name}' must define 'priority' as a number.`,
          'queues',
          { queueIds: [q.id] });
      }
    }
  });

  // ── V5: Distribution parameters in valid bounds (+ V11 warning) ────────────
  function checkDist(/** @type {any} */ dist, /** @type {any} */ params, /** @type {any} */ context, /** @type {any} */ tab) {
    const distName = normalizeDistributionName(dist);
    if (!distName || distName === 'ServerAttr' || distName === 'EntityAttr' || distName === 'Distance') return;
    const p = params || {};
    if (distName === 'Piecewise') {
      const periods = getPiecewisePeriods(p);
      if (!periods.length) {
        err('V12', `${context}: Piecewise distribution requires at least one period.`, tab);
        return;
      }
      let previous = -Infinity;
      periods.forEach((period, idx) => {
        const startTime = parseFloat(period.startTime ?? period.time);
        if (!Number.isFinite(startTime)) {
          err('V12', `${context}: Piecewise period ${idx + 1} requires a numeric startTime.`, tab);
        } else {
          if (idx === 0 && startTime !== 0) {
            err('V12', `${context}: Piecewise distribution must start at time 0.`, tab);
          }
          if (startTime < previous) {
            err('V13', `${context}: Piecewise periods are not sorted by start time.`, tab);
          }
          previous = startTime;
        }
        const raw = period.distribution || period;
        const nestedDist = raw.dist || raw.type || 'Fixed';
        const nestedParams = { ...(raw.distParams || raw.params || {}) };
        if (nestedParams.mean == null && raw.rate != null && normalizeDistributionName(nestedDist) === 'Exponential') {
          const rate = parseFloat(raw.rate);
          nestedParams.mean = Number.isFinite(rate) && rate > 0 ? String(1 / rate) : '';
        }
        for (const key of ['value', 'mean', 'min', 'max', 'mode', 'stddev', 'k', 'attr']) {
          if (nestedParams[key] == null && raw[key] != null) nestedParams[key] = raw[key];
        }
        if (normalizeDistributionName(nestedDist) === 'Piecewise') {
          err('V12', `${context}: Nested piecewise distributions are not supported.`, tab);
        } else {
          checkDist(nestedDist, nestedParams, `${context} period ${idx + 1}`, tab);
        }
      });
      // V71: cycleLength, if present, must be a positive finite number
      // NaN when absent: every check below is guarded by Number.isFinite.
      const cycleLength = p.cycleLength != null && p.cycleLength !== '' ? parseFloat(p.cycleLength) : NaN;
      if (p.cycleLength != null && p.cycleLength !== '' && !(Number.isFinite(cycleLength) && cycleLength > 0)) {
        err('V71', `${context}: cycleLength, if set, must be a positive number (got '${p.cycleLength}').`, tab);
      }
      // V72: every period's startTime must be strictly less than cycleLength — else unreachable
      if (Number.isFinite(cycleLength) && cycleLength > 0) {
        periods.forEach((period, idx) => {
          const startTime = parseFloat(period.startTime ?? period.time);
          if (Number.isFinite(startTime) && startTime >= cycleLength) {
            err('V72', `${context}: Piecewise period ${idx + 1} startTime (${startTime}) must be less than cycleLength (${cycleLength}) — this period would never be reached.`, tab);
          }
        });
      }
      return;
    }
    switch (distName) {
      case 'Exponential': {
        const m = parseFloat(p.mean);
        if (isNaN(m) || m <= 0)
          err('V5', `${context}: Exponential mean must be > 0 (got '${p.mean ?? ''}').`, tab);
        break;
      }
      case 'Uniform': {
        const lo = parseFloat(p.min), hi = parseFloat(p.max);
        if (isNaN(lo) || isNaN(hi))
          err('V5', `${context}: Uniform requires numeric min and max.`, tab);
        else if (hi <= lo)
          err('V5', `${context}: Uniform max (${hi}) must be greater than min (${lo}).`, tab);
        break;
      }
      case 'Normal': {
        const m = parseFloat(p.mean), s = parseFloat(p.stddev);
        if (isNaN(m) || isNaN(s) || s <= 0) {
          err('V5', `${context}: Normal stddev must be > 0 (got '${p.stddev ?? ''}').`, tab);
        } else if (m < 2 * s) {
          warn('V11',
            `${context}: Normal(mean=${m}, stddev=${s}) — mean < 2 × stddev, negative samples likely (will be clamped to 0).`,
            tab);
        }
        break;
      }
      case 'Triangular': {
        const a = parseFloat(p.min), c = parseFloat(p.mode), b = parseFloat(p.max);
        if (isNaN(a) || isNaN(c) || isNaN(b))
          err('V5', `${context}: Triangular requires numeric min, mode, and max.`, tab);
        else if (!(a <= c && c <= b))
          err('V5', `${context}: Triangular requires min ≤ mode ≤ max (got ${a}, ${c}, ${b}).`, tab);
        break;
      }
      case 'Fixed': {
        const v = parseFloat(p.value);
        if (p.value === undefined || p.value === '' || isNaN(v))
          err('V5', `${context}: Fixed distribution requires a numeric value (got '${p.value ?? ''}').`, tab);
        break;
      }
      case 'Erlang': {
        const k = parseInt(p.k), m = parseFloat(p.mean);
        if (isNaN(k) || k < 1)
          err('V5', `${context}: Erlang k must be a positive integer (got '${p.k ?? ''}').`, tab);
        if (isNaN(m) || m <= 0)
          err('V5', `${context}: Erlang mean must be > 0 (got '${p.mean ?? ''}').`, tab);
        break;
      }
      case 'Lognormal': {
        const s = parseFloat(p.logStdDev);
        if (isNaN(s) || s <= 0)
          err('V5', `${context}: Lognormal logStdDev must be > 0 (got '${p.logStdDev ?? ''}').`, tab);
        break;
      }
      case 'Categorical': {
        const options = Array.isArray(p.options) ? p.options : [];
        if (!options.length) {
          err('V5', `${context}: Categorical distribution requires at least one option.`, tab);
          break;
        }
        const hasPositiveWeight = options.some((/** @type {any} */ o) => Math.max(0, Number(o.weight) || 0) > 0);
        if (!hasPositiveWeight) {
          err('V5', `${context}: Categorical distribution must have at least one option with weight > 0.`, tab);
        }
        const hasNegativeWeight = options.some((/** @type {any} */ o) => Number(o.weight) < 0);
        if (hasNegativeWeight) {
          err('V5', `${context}: Categorical distribution option weights must be non-negative.`, tab);
        }
        break;
      }
      default:
        break;
    }
  }

  // ── Shared structural checks for a weekly schedulePattern object ───────────
  // Used by both the entity-type capacity pattern (V50-V56 below, which layers
  // its own capacity/mutual-exclusion/initial-capacity checks on top) and the
  // dist-level SchedulePattern arrival-rate pattern (checkSchedulePatternDist,
  // which layers its own rate checks on top). Structural rules — non-empty
  // periods, valid dayOfWeek/HH:MM, non-overlapping periods per day, valid
  // exception dates — are identical in both cases and shared here rather than
  // re-derived, so V50/V51/V53/V54 mean exactly the same thing everywhere they
  // are raised. Returns false (having already raised V50) when there are no
  // periods to check further, true otherwise.
  function parseHHMM(/** @type {any} */ str) {
    if (str == null) return NaN;
    const parts = String(str).match(/^(\d{1,2}):(\d{2})$/);
    if (!parts) return NaN;
    return Number(parts[1]) * 60 + Number(parts[2]);
  }
  function checkSchedulePatternShape(/** @type {any} */ pat, /** @type {string} */ label, /** @type {any} */ tab, /** @type {any} */ affectedIds = undefined) {
    if (!Array.isArray(pat.periods) || pat.periods.length === 0) {
      err('V50', `${label} schedulePattern must have at least one period.`, tab, affectedIds);
      return false;
    }
    /** @type {Record<number, any[]>} */
    const periodsByDay = {};
    pat.periods.forEach((/** @type {any} */ period, /** @type {any} */ pi) => {
      const day = parseInt(period.dayOfWeek, 10);
      if (!Number.isInteger(day) || day < 1 || day > 7) {
        err('V53', `${label} period ${pi + 1}: dayOfWeek must be 1 (Mon) to 7 (Sun), got '${period.dayOfWeek}'.`, tab, affectedIds);
        return;
      }
      if (!period.start || !period.end) {
        err('V50', `${label} period ${pi + 1} (day ${day}): start and end times are required (HH:MM format).`, tab, affectedIds);
        return;
      }
      const startMin = parseHHMM(period.start);
      const endMin = parseHHMM(period.end);
      if (isNaN(startMin) || isNaN(endMin)) {
        err('V50', `${label} period ${pi + 1} (day ${day}): start '${period.start}' and/or end '${period.end}' are not valid HH:MM times.`, tab, affectedIds);
        return;
      }
      if (startMin >= endMin) {
        err('V50', `${label} period ${pi + 1} (day ${day}): start time ${period.start} must be before end time ${period.end}.`, tab, affectedIds);
        return;
      }
      if (!periodsByDay[day]) periodsByDay[day] = [];
      periodsByDay[day].forEach((/** @type {any} */ other) => {
        const oStart = parseHHMM(other.start);
        const oEnd = parseHHMM(other.end);
        if (isNaN(oStart) || isNaN(oEnd)) return;
        if (startMin < oEnd && endMin > oStart) {
          err('V51', `${label} has overlapping schedule periods on day ${day}: ${other.start}-${other.end} and ${period.start}-${period.end}.`, tab, affectedIds);
        }
      });
      periodsByDay[day].push(period);
    });
    if (Array.isArray(pat.exceptions)) {
      pat.exceptions.forEach((/** @type {any} */ exc) => {
        if (!exc.date || isNaN(new Date(exc.date).getTime())) {
          err('V54', `${label} exception date '${exc.date}' is not a valid ISO date.`, tab, affectedIds);
        }
      });
    }
    return true;
  }

  // ── V73-V75: SchedulePattern arrival-rate distribution (B-event/C-event) ───
  function checkSchedulePatternDist(/** @type {any} */ schedule, /** @type {string} */ label, /** @type {any} */ tab) {
    if (normalizeDistributionName(schedule.dist) !== 'SchedulePattern') return;
    const pattern = schedule.distParams?.schedulePattern;
    if (!pattern) {
      err('V50', `${label}: SchedulePattern distribution requires a schedulePattern object.`, tab);
      return;
    }
    if (!model.epoch || String(model.epoch).trim() === '') {
      err('V55', `${label} defines a SchedulePattern distribution but no epoch is configured. Set a Real-world start date in experiment settings.`, tab);
      return;
    }
    if (pattern.mode === 'multiplier') {
      err('V75', `${label}: SchedulePattern arrival distribution does not support multiplier mode in v1 — use absolute arrival-rate values.`, tab);
      return;
    }
    if (Array.isArray(pattern.exceptions) && pattern.exceptions.length) {
      warn('V54', `${label}: date exceptions on a SchedulePattern arrival distribution are ignored (not yet supported) — the weekly pattern repeats every week including exception dates.`, tab);
    }
    if (!checkSchedulePatternShape(pattern, label, tab)) return;
    (pattern.periods || []).forEach((/** @type {any} */ period, /** @type {any} */ pi) => {
      const rate = Number(period.capacity);
      if (!Number.isFinite(rate) || rate < 0) {
        err('V73', `${label} period ${pi + 1}: arrival rate must be a number ≥ 0, got '${period.capacity}'.`, tab);
      } else if (rate === 0) {
        warn('V74', `${label} period ${pi + 1}: arrival rate is 0 — no arrivals will occur during this window.`, tab);
      }
    });
  }

  bEvents.forEach(b => {
    const scheduledTime = b.scheduledTime === undefined || b.scheduledTime === null || b.scheduledTime === ""
      ? 0
      : parseFloat(b.scheduledTime);
    if (!Number.isFinite(scheduledTime)) {
      err('V26',
        `B-Event '${b.name || b.id}' scheduledTime '${b.scheduledTime}' is not numeric.`,
        'bevents',
        { eventIds: [b.id] });
    }
    (b.schedules || []).forEach((/** @type {any} */ s, /** @type {any} */ j) => {
      if (s.rows || s.times) return; // rows/times entries have no distribution
      checkDist(s.dist, s.distParams,
        `B-Event '${b.name || b.id}' schedule ${j + 1}`, 'bevents');
      checkSchedulePatternDist(s, `B-Event '${b.name || b.id}' schedule ${j + 1}`, 'bevents');
    });
  });

  entityTypes.forEach(et => {
    (et.attrDefs || []).forEach((/** @type {any} */ a) => {
      if (a.name && a.dist)
        checkDist(a.dist, a.distParams,
          `Entity '${et.name}' attr '${a.name}'`, 'entities');
    });
  });

  const maxSimTimeRaw = model.maxSimTime ?? model.experimentDefaults?.maxSimTime;
  const maxSimTime = maxSimTimeRaw === undefined || maxSimTimeRaw === null || maxSimTimeRaw === ""
    ? DEFAULT_MAX_SIM_TIME
    : parseFloat(maxSimTimeRaw);
  const terminationMode = model.terminationMode ?? model.experimentDefaults?.terminationMode ?? 'time';
  const warmupPeriodRaw = model.warmupPeriod ?? model.experimentDefaults?.warmupPeriod;
  const warmupPeriod = warmupPeriodRaw === undefined || warmupPeriodRaw === null || warmupPeriodRaw === ""
    ? 0
    : parseFloat(warmupPeriodRaw);
  const replicationsRaw = model.replications ?? model.experimentDefaults?.replications;
  const replications = replicationsRaw === undefined || replicationsRaw === null || replicationsRaw === ""
    ? 1
    : Number(replicationsRaw);

  // ── V34: Replication count must be a positive integer ─────────────────────
  if (!Number.isInteger(replications) || replications < 1) {
    err('V34', 'Replication count must be a whole number of 1 or more.', 'execute');
  }

  // ── V35: Warm-up must be shorter than the run duration in time mode ───────
  if (terminationMode === 'time' && Number.isFinite(warmupPeriod) && Number.isFinite(maxSimTime) && warmupPeriod >= maxSimTime) {
    err('V35', 'Warm-up time must be shorter than the run duration.', 'execute');
  }

  const VALID_PREDICATE_OPERATORS = new Set(['==', '!=', '<', '>', '<=', '>=']);
  const stateVarNamesForShift = new Set((model.stateVariables || []).map((/** @type {any} */ sv) => String(sv.name || '').trim()).filter(Boolean));
  entityTypes.forEach(et => {
    if (et.role !== 'server' || !Array.isArray(et.shiftSchedule) || et.shiftSchedule.length === 0) return;
    let previous = -Infinity;
    et.shiftSchedule.forEach((period, idx) => {
      const hasWhen = !!period.when;
      const time = parseFloat(period.time ?? period.startTime);
      const capacity = Number(period.capacity);

      // ── V48: condition-triggered (`when`) shift entries ────────────────────
      if (hasWhen) {
        if (period.time !== undefined && period.time !== null && period.time !== '') {
          err('V48', `shiftSchedule entry on '${et.name || '?'}' has both 'time' and 'when' — use one or the other.`, 'entities',
            { entityTypeIds: [et.id] });
        }
        const variable = period.when.variable;
        const isValidVariable = typeof variable === 'string' && variable.trim().length > 0
          && (variable.startsWith('state.') || variable.startsWith('Queue.'));
        if (!isValidVariable) {
          err('V48', `shiftSchedule 'when' on '${et.name || '?'}' uses variable '${variable}' — only 'state.*' and 'Queue.*' variables are supported.`, 'entities',
            { entityTypeIds: [et.id] });
        }
        if (!VALID_PREDICATE_OPERATORS.has(period.when.operator)) {
          err('V48', `shiftSchedule 'when' on '${et.name || '?'}' has invalid operator '${period.when.operator}'.`, 'entities',
            { entityTypeIds: [et.id] });
        }
        if (period.when.value === undefined) {
          err('V48', `shiftSchedule 'when' on '${et.name || '?'}' is missing a 'value'.`, 'entities',
            { entityTypeIds: [et.id] });
        }

        // ── V49: `state.X` references a state variable not defined in the model ──
        if (isValidVariable && variable.startsWith('state.')) {
          const name = variable.slice('state.'.length);
          if (!stateVarNamesForShift.has(name)) {
            warn('V49', `shiftSchedule 'when' on '${et.name || '?'}' references state variable '${name}' which is not defined in this model. The condition will never become true.`, 'entities',
              { entityTypeIds: [et.id] });
          }
        }
      } else if (!Number.isFinite(time)) {
        err('V14', `Server '${et.name || '?'}' shift period ${idx + 1} requires a numeric time.`, 'entities',
          { entityTypeIds: [et.id] });
      } else {
        if (idx === 0 && time !== 0) {
          err('V14', `Server '${et.name || '?'}' shift schedule must start at time 0.`, 'entities',
            { entityTypeIds: [et.id] });
        }
        if (time < previous) {
          err('V14', `Server '${et.name || '?'}' shift times must be sorted ascending.`, 'entities',
            { entityTypeIds: [et.id] });
        }
        if (Number.isFinite(maxSimTime) && maxSimTime > 0 && time > maxSimTime) {
          warn('V15', `Server '${et.name || '?'}' shift at t=${time} is after the run duration.`, 'entities',
            { entityTypeIds: [et.id] });
        }
        previous = time;
      }
      if (!Number.isInteger(capacity) || capacity < 1) {
        err('V14', `Server '${et.name || '?'}' shift capacity must be a positive integer.`, 'entities',
          { entityTypeIds: [et.id] });
      }
    });
  });

  cEvents.forEach(c => {
    (c.cSchedules || []).forEach((/** @type {any} */ s, /** @type {any} */ j) => {
      checkDist(s.dist, s.distParams,
        `C-Event '${c.name || c.id}' schedule ${j + 1}`, 'cevents');
      checkSchedulePatternDist(s, `C-Event '${c.name || c.id}' schedule ${j + 1}`, 'cevents');
    });
  });

  // ── V36 / V37: Server failure model validation ────────────────────────────
  const hasField = (/** @type {any} */ value) => value !== undefined && value !== null;
  entityTypes.forEach(et => {
    const mtbfDist = et.mtbfDist ?? et.failureDist;
    const mtbfParams = et.mtbfDistParams ?? et.failureDistParams;
    const mttrDist = et.mttrDist ?? et.repairDist;
    const mttrParams = et.mttrDistParams ?? et.repairDistParams;
    const hasFailureFields = [mtbfDist, mtbfParams, mttrDist, mttrParams].some(hasField);

    if (!hasFailureFields) return;

    if (et.role !== 'server') {
      err('V36',
        `Entity class '${et.name || '?'}' defines server failure settings, but only server entity types can use MTBF/MTTR.`,
        'entities',
        { entityTypeIds: [et.id] });
      return;
    }

    if (!hasField(mtbfDist) || !hasField(mtbfParams)) {
      err('V37',
        `Server '${et.name || '?'}' must include both MTBF distribution and MTBF parameters.`,
        'entities',
        { entityTypeIds: [et.id] });
    } else {
      checkDist(mtbfDist, mtbfParams, `Server '${et.name || '?'}' MTBF`, 'entities');
    }

    if (!hasField(mttrDist) || !hasField(mttrParams)) {
      err('V37',
        `Server '${et.name || '?'}' must include both MTTR distribution and MTTR parameters.`,
        'entities',
        { entityTypeIds: [et.id] });
    } else {
      checkDist(mttrDist, mttrParams, `Server '${et.name || '?'}' MTTR`, 'entities');
    }

    if (hasField(et.failureScope) && et.failureScope !== 'unit' && et.failureScope !== 'pool') {
      err('V36',
        `Server '${et.name || '?'}' failureScope must be "unit" or "pool" (got "${et.failureScope}").`,
        'entities',
        { entityTypeIds: [et.id] });
    }

    const poolSize = parseInt(et.count, 10) || 1;
    if (et.failureScope === 'pool' && poolSize > 1) {
      warn('W-FAIL-01',
        `Server '${et.name || '?'}' uses "pool" failure scope with ${poolSize} servers — a single failure will take the entire pool offline. Consider "unit" for per-server failures.`,
        'entities',
        { entityTypeIds: [et.id] });
    }
  });

  // ── V80: server turnaround (B4) — unavailable for a sampled time after each release ──
  entityTypes.forEach(et => {
    const dist = et.turnaroundDist;
    const params = et.turnaroundDistParams;
    if (!hasField(dist) && !hasField(params)) return;
    const label = `Entity class '${et.name || '?'}'`;
    if (et.role !== 'server') {
      err('V80', `${label} sets a turnaround time, but turnaround applies only to resources (server types) — the time a resource is unavailable after it releases an entity.`, 'entities', { entityTypeIds: [et.id] });
      return;
    }
    if (!hasField(dist) || !hasField(params) || typeof params !== 'object') {
      err('V80', `${label} must set both turnaroundDist and turnaroundDistParams.`, 'entities', { entityTypeIds: [et.id] });
      return;
    }
    const distName = normalizeDistributionName(dist);
    if (!distName || ['Schedule', 'ServerAttr', 'EntityAttr', 'Distance'].includes(distName)) {
      err('V80', `${label} turnaroundDist must be a sampling distribution (Fixed, Exponential, Triangular, Uniform, Normal, Erlang, Empirical, Piecewise…) — got '${dist}'.`, 'entities', { entityTypeIds: [et.id] });
      return;
    }
    const nonString = Object.entries(params).filter(([, v]) => typeof v === 'number');
    if (nonString.length) {
      err('V80', `${label} turnaroundDistParams values must be strings (e.g. "20", not 20): ${nonString.map(([k]) => k).join(', ')}.`, 'entities', { entityTypeIds: [et.id] });
    }
    checkDist(dist, params, `${label} turnaround`, 'entities');
  });

  // ── V6: B-Event schedule references must point to existing event IDs ────────
  const bEventIds = new Set(bEvents.map(b => b.id));

  cEvents.forEach(c => {
    (c.cSchedules || []).forEach((/** @type {any} */ s) => {
      if (s.eventId && !bEventIds.has(s.eventId)) {
        err('V6',
          `C-Event '${c.name || c.id}' schedules unknown B-Event ID '${s.eventId}'.`,
          'cevents',
          { eventIds: [c.id] });
      }
    });
  });

  bEvents.forEach(b => {
    (b.schedules || []).forEach((/** @type {any} */ s) => {
      if (s.eventId && !bEventIds.has(s.eventId)) {
        err('V6',
          `B-Event '${b.name || b.id}' schedule references unknown event ID '${s.eventId}'.`,
          'bevents',
          { eventIds: [b.id] });
      }
    });
  });

  // ── V8: Model must have at least one arrival source and at least one sink ──
  // A routing/probabilisticRouting branch with a falsy queueName exits the entity
  // directly (applyRoute in engine/phases.js calls completeEntity() for exactly
  // this case) — a first-class exit mechanism alongside a literal COMPLETE()/
  // RENEGE() macro call, just expressed structurally instead of in the effect
  // string. Mirrors hasAnyNullRoutingExit in simulation/modelChecker.js's CHK-002
  // check, which has the same "does this model have a sink" question to answer.
  const hasArrive = bEvents.some(b => /ARRIVE\s*\(/i.test(effectText(b.effect)));
  const hasNullRoutingExit = (/** @type {any} */ bEvent) =>
    [...(bEvent.routing || []), ...(bEvent.probabilisticRouting || [])].some(branch => !branch.queueName);
  const hasSinkMacro = bEvents.some(b => {
    const text = effectText(b.effect);
    return /COMPLETE\s*\(/i.test(text) || /RENEGE\s*\(/i.test(text) || hasNullRoutingExit(b);
  });

  if (!hasArrive && !hasSinkMacro) {
    err('V8',
      'Model has no arrival source and no sink: add an ARRIVE(Type) effect and a COMPLETE() or RENEGE() effect before running.',
      'bevents');
  } else if (!hasArrive) {
    warn('V8',
      'No B-Event with an ARRIVE(Type) effect was found — the simulation will have no entity arrivals.',
      'bevents');
  }

  // A "sink" is effectively an entity reaching a terminal status (done or reneged)
  // This check is a heuristic based on event effects that lead to termination.
  // Product decision (Sprint 35 / M3 review): individual missing source/sink is intentionally
  // a warning, not a blocker — valid one-way flows and custom termination conditions exist.
  // Only the complete absence of both source AND sink is blocked.
  if (hasArrive && !hasSinkMacro) {
    warn('V8',
      'No B-Event with a COMPLETE() or RENEGE() effect was found — entities may never leave the system.',
      'bevents');
  }

  // ── V38: RELEASE immediately followed by COMPLETE in same effect ─────────────
  // RELEASE puts the entity into "waiting" state. If COMPLETE follows in the same
  // effect string, it will always be skipped (COMPLETE requires "serving" status).
  // COMPLETE already releases the server internally — the RELEASE is redundant and
  // breaks the completion. Flag as a warning so the user can remove the RELEASE.
  bEvents.forEach(b => {
    const text = effectText(b.effect);
    const parts = text.split(';').map(s => s.trim()).filter(Boolean);
    for (let i = 0; i < parts.length - 1; i++) {
      if (/^RELEASE(_COSEIZED)?\s*\(/i.test(parts[i]) && /^COMPLETE\s*\(\s*\)/i.test(parts[i + 1])) {
        warn('V38',
          `B-Event '${b.name || b.id}': RELEASE() followed immediately by COMPLETE() — COMPLETE will always be skipped because RELEASE sets the entity to "waiting" state. Remove the RELEASE(); COMPLETE() releases the server automatically.`,
          'bevents',
          { eventIds: [b.id] });
        break;
      }
    }
  });

  // ── V38b: COMPLETE immediately followed by RELEASE in same effect ────────────
  // COMPLETE marks the entity "done" and releases the server. If RELEASE follows,
  // claimMatchesPair returns true (all claim fields are now null) and the entity
  // is re-queued — causing an infinite loop. Use only COMPLETE(); it releases the
  // server automatically.
  bEvents.forEach(b => {
    const text = effectText(b.effect);
    const parts = text.split(';').map(s => s.trim()).filter(Boolean);
    for (let i = 0; i < parts.length - 1; i++) {
      if (/^COMPLETE\s*\(\s*\)/i.test(parts[i]) && /^RELEASE\s*\(/i.test(parts[i + 1])) {
        warn('V38b',
          `B-Event '${b.name || b.id}': COMPLETE() followed immediately by RELEASE() — the RELEASE will re-queue the completed entity, causing an infinite loop. Remove the RELEASE(); COMPLETE() releases the server automatically.`,
          'bevents',
          { eventIds: [b.id] });
        break;
      }
    }
  });

  // ── V38c / V38d: RELEASE / RELEASE_COSEIZED consistency with scheduling COSEIZE ──
  // Map each B-event id to the co-seized server types of any C-event whose cSchedules
  // fire it via a COSEIZE(...) effect — the same detection BEventEditor.jsx uses to
  // build the effect-picker dropdown.
  const coseizeTypesByBEventId = new Map();
  cEvents.forEach(c => {
    const cText = effectText(c.effect);
    const m = cText.match(/COSEIZE\s*\(([^)]+)\)/i);
    if (!m) return;
    // Strip both the optional per-type skill bracket ("Doctor[Surgery]") and
    // the optional trailing quantity suffix ("Nurse:2", Sprint 95) so the
    // comparison sets below are built from bare type names either way.
    const types = m[1].split(",").map(s => s.trim()).filter(Boolean).slice(1)
      .map(s => s.replace(/\[[^\]]*\]/, '').replace(/:\s*\d+$/, '').trim())
      .filter(Boolean);
    if (types.length === 0) return;

    // V38f: COSEIZE listing the same server type as more than one arg fails at
    // runtime ("duplicate server type") — surface it at authoring time too,
    // mirroring the engine's own rejection (Sprint 95). Requesting more than
    // one of a type is Type:N, not a repeated arg.
    const seenTypes = new Set();
    const dupType = types.find(t => {
      const key = t.toLowerCase();
      if (seenTypes.has(key)) return true;
      seenTypes.add(key);
      return false;
    });
    if (dupType) {
      warn('V38f',
        `C-Event '${c.name || c.id}' calls COSEIZE(...) listing server type "${dupType}" more than once — COSEIZE seizes one server per listed type; request more than one via "Type:N" (e.g. ${dupType}:2), not by repeating the arg. This will fail at runtime with "duplicate server type".`,
        'cevents',
        { eventIds: [c.id] });
    }

    (c.cSchedules || []).forEach((/** @type {any} */ cs) => {
      if (!cs.eventId) return;
      const existing = coseizeTypesByBEventId.get(cs.eventId) || new Set();
      types.forEach(t => existing.add(t.toLowerCase()));
      coseizeTypesByBEventId.set(cs.eventId, existing);
    });
  });

  bEvents.forEach(b => {
    const coseizeTypes = coseizeTypesByBEventId.get(b.id);
    if (!coseizeTypes || coseizeTypes.size < 2) return;
    const bLabel = `B-Event '${b.name || b.id}'`;
    const text = effectText(b.effect);
    const parts = text.split(';').map(s => s.trim()).filter(Boolean);

    // V38c: stacked separate RELEASE(Type) calls for co-seized types all resolve
    // against the same cached context server, so only the first actually releases
    // anything and the rest silently leave their resource stuck busy.
    const releasedSingleTypes = /** @type {RegExpMatchArray[]} */ (parts
      .map(p => p.match(/^RELEASE\(([^,)]+)/i))
      .filter(Boolean))
      .map(m => m[1].trim().toLowerCase())
      .filter(t => coseizeTypes.has(t));
    if (releasedSingleTypes.length >= 2) {
      warn('V38c',
        `${bLabel} is scheduled by a COSEIZE(...) C-event but stacks separate RELEASE() calls for co-seized types (${releasedSingleTypes.join(', ')}) — each resolves against the same cached server context, so only the first release actually happens and the rest leave their resource stuck busy forever. Use a single RELEASE_COSEIZED([${releasedSingleTypes.join(', ')}]) call, or COMPLETE() to end the entity's lifecycle.`,
        'bevents',
        { eventIds: [b.id] });
    }

    // V38d: RELEASE_COSEIZED([...]) whose bracketed types aren't part of the
    // scheduling COSEIZE(...) types will fail to find a claimed server at runtime.
    parts.forEach(p => {
      const rcMatch = p.match(/^RELEASE_COSEIZED\(\s*\[([^\]]+)\]/i);
      if (!rcMatch) return;
      // RELEASE_COSEIZED is quantity-agnostic (Sprint 95: releases all
      // claimed servers of a type regardless of how many were seized) — its
      // type list never carries "[Skill]"/":N", but strip defensively in
      // case a user pasted seize-side syntax here by mistake.
      const listedTypes = rcMatch[1].split(",")
        .map(s => s.trim().replace(/\[[^\]]*\]/, '').replace(/:\s*\d+$/, '').trim())
        .filter(Boolean);
      const mismatched = listedTypes.filter(t => !coseizeTypes.has(t.toLowerCase()));
      if (mismatched.length > 0) {
        warn('V38d',
          `${bLabel} calls RELEASE_COSEIZED([${listedTypes.join(', ')}]) but '${mismatched.join(', ')}' ${mismatched.length === 1 ? 'is' : 'are'} not among the types co-seized by the scheduling COSEIZE(...) C-event (${[...coseizeTypes].join(', ')}) — this will fail at runtime with "no claimed ... server".`,
          'bevents',
          { eventIds: [b.id] });
      }
    });

    // V38e: `RELEASE_COSEIZE(...)` (missing the trailing "D") is not a registered
    // macro — an easy typo since COSEIZE itself has no trailing D. It silently
    // falls through to "Unknown effect" at runtime, so the co-seized servers are
    // never released and the entity never routes onward.
    parts.forEach(p => {
      if (/RELEASE_COSEIZE\(/i.test(p) && !/RELEASE_COSEIZED\(/i.test(p)) {
        warn('V38e',
          `${bLabel} calls RELEASE_COSEIZE(...) — this macro doesn't exist (missing the trailing "D"). It will silently no-op at runtime as an "Unknown effect": the co-seized servers (${[...coseizeTypes].join(', ')}) will never be released and the entity will never route onward. Did you mean RELEASE_COSEIZED(...)?`,
          'bevents',
          { eventIds: [b.id] });
      }
    });
  });

  // ── V9: C-Event conditions must reference defined queues ────────────────────
  const queueNamesLower = new Set(
    queues.map(q => (q.name || '').trim().toLowerCase()).filter(Boolean)
  );
  cEvents.forEach(c => {
    if (!c.condition) return;
    const queueRefs = extractQueueNamesFromCondition(c.condition);
    queueRefs.forEach((/** @type {any} */ ref) => {
      const lref = ref.trim().toLowerCase();
      if (!queueNamesLower.has(lref)) {
        err('V9',
          `C-Event '${c.name || c.id}' condition references unknown queue '${ref}'.`,
          'cevents',
          { eventIds: [c.id] });
      }
    });
  });

  // ── V10: Attribute names must not collide with built-in namespaces ──────────
  entityTypes.forEach(et => {
    (et.attrDefs || []).forEach((/** @type {any} */ a) => {
      const name = (a.name || '').trim();
      if (!name) return;
      if (/^(Resource|Queue)\b/i.test(name)) {
        err('V10',
          `Attribute '${name}' in entity class '${et.name || '?'}' conflicts with the built-in 'Resource' or 'Queue' namespace.`,
          'entities',
          { entityTypeIds: [et.id] });
      }
    });
  });

  // ── V17: Routing table validation (F10.1) ─────────────────────────────────
  bEvents.forEach(b => {
    const routingBranches = Array.isArray(b.routing) ? b.routing.filter(isMeaningfulRoutingBranch) : [];
    const hasConditionalRouting = routingBranches.length > 0;
    if (!hasConditionalRouting) return;
    const bLabel = `B-Event '${b.name || b.id}'`;

    // queueName (in effect string) and routing are mutually exclusive
    const effectStr = effectText(b.effect);
    const releaseHasQueue = hasReleaseTargetQueue(effectStr);
    if (releaseHasQueue) {
      err('V17',
        `${bLabel} specifies both a RELEASE target queue (in effect) and a routing table — they are mutually exclusive.`,
        'bevents',
        { eventIds: [b.id] });
    }

    // Each routing entry must reference a valid queue, or null/"" meaning "exit system"
    routingBranches.forEach((branch, idx) => {
      const qName = branch.queueName == null ? null : String(branch.queueName).trim();
      if (qName === null || qName === '') return; // null = exit system — valid
      if (!queueNamesLower.has(qName.toLowerCase())) {
        err('V17',
          `${bLabel} routing entry ${idx + 1} references unknown queue '${qName}'.`,
          'bevents',
          { eventIds: [b.id] });
      }
    });

    // defaultQueueName must exist
    if (hasConditionalRouting && b.defaultQueueName !== undefined && b.defaultQueueName !== null) {
      const defQ = String(b.defaultQueueName || '').trim();
      if (!queueNamesLower.has(defQ.toLowerCase())) {
        err('V17',
          `${bLabel} defaultQueueName '${defQ}' does not match any defined queue.`,
          'bevents',
          { eventIds: [b.id] });
      }
    }

    const hasNullRoutingBranch = routingBranches.some(branch => {
      const qName = branch.queueName == null ? null : String(branch.queueName).trim();
      return qName === null || qName === '';
    });
    const isDelayFollowOnConditional = parseFloat(b.scheduledTime) >= 900 && !hasReleaseEffect(effectStr);
    if (hasNullRoutingBranch && !isDelayFollowOnConditional && !(hasCompleteEffect(effectStr) || hasExactRenegeCtxEffect(effectStr) || hasReleaseEffect(effectStr))) {
      err('V31',
        `${bLabel} routes entities to exit (null queue) but does not explicitly end the lifecycle with COMPLETE(), RENEGE(ctx), or RELEASE().`,
        'bevents',
        { eventIds: [b.id] });
    }
    if (countTerminalSinkEffects(effectStr) > 1) {
      err('V32',
        `${bLabel} has multiple terminal lifecycle sinks. Choose one clear terminal action: COMPLETE() or RENEGE(ctx).`,
        'bevents',
        { eventIds: [b.id] });
    }
  });

  // ── V61: defaultQueueName is only consulted as a fallback inside a routing[] table
  // (see fireBEvent in engine/phases.js) — a bare defaultQueueName with no routing[]
  // or probabilisticRouting[] does nothing at runtime. If nothing else resolves the
  // entity (no COMPLETE()/RENEGE(ctx)/RELEASE with an explicit queue arg), the entity
  // is left stuck in "serving"/"waiting" status forever — a silent, total pathway
  // blockage past this event.
  bEvents.forEach(b => {
    if (!b.defaultQueueName) return;
    const hasConditionalRouting = Array.isArray(b.routing) && b.routing.some(isMeaningfulRoutingBranch);
    const hasProbabilisticRouting = Array.isArray(b.probabilisticRouting) && b.probabilisticRouting.length > 0;
    if (hasConditionalRouting || hasProbabilisticRouting) return; // legitimate fallback usage
    const bLabel = `B-Event '${b.name || b.id}'`;
    const effectStr = effectText(b.effect);
    const resolvesEntity = hasCompleteEffect(effectStr) || hasExactRenegeCtxEffect(effectStr) || hasReleaseTargetQueue(effectStr);
    if (!resolvesEntity) {
      err('V61',
        `${bLabel} sets defaultQueueName ('${b.defaultQueueName}') but has no routing[] or probabilisticRouting[] table — defaultQueueName only takes effect as a fallback inside one of those, so it does nothing here. The entity is never routed anywhere and is stuck forever. Use probabilisticRouting: [{ probability: 1.0, queueName: '${b.defaultQueueName}' }] for a single fixed destination, add a routing[] table, or RELEASE(Server, '${b.defaultQueueName}') if a server is held.`,
        'bevents',
        { eventIds: [b.id] });
    } else {
      warn('V61',
        `${bLabel} sets defaultQueueName ('${b.defaultQueueName}') but has no routing[] or probabilisticRouting[] table, so the field is unused dead configuration (the entity is already resolved another way). Remove defaultQueueName, or add a routing[] table that uses it.`,
        'bevents',
        { eventIds: [b.id] });
    }
  });

  // ── V19: Server entity type count must be integer >= 1 (F10.3) ─────────────
  entityTypes.forEach(et => {
    if (et.role !== "server") return;
    const raw = et.count;
    if (raw === undefined || raw === null || raw === "") return; // defaults to 1 in engine
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
      err('V19',
        `Server type '${et.name || et.id}' count must be an integer >= 1 (got ${JSON.stringify(raw)}).`,
        'entities',
        { entityTypeIds: [et.id] });
    }
  });

  // ── V18: Probabilistic routing validation (F10.2) ─────────────────────────
  bEvents.forEach(b => {
    const hasProbabilisticRouting = Array.isArray(b.probabilisticRouting) && b.probabilisticRouting.length > 0;
    if (!hasProbabilisticRouting) return;
    const bLabel = `B-Event '${b.name || b.id}'`;

    // Mutually exclusive with routing and literal RELEASE queue arg
    const hasConditionalRouting = Array.isArray(b.routing) && b.routing.some(isMeaningfulRoutingBranch);
    if (hasConditionalRouting) {
      err('V18', `${bLabel} has both routing and probabilisticRouting — they are mutually exclusive.`, 'bevents',
        { eventIds: [b.id] });
    }
    const effectStr = effectText(b.effect);
    if (hasReleaseTargetQueue(effectStr)) {
      err('V18', `${bLabel} specifies a RELEASE target queue and probabilisticRouting — mutually exclusive.`, 'bevents',
        { eventIds: [b.id] });
    }

    // Probabilities must sum to 1.0 (± 0.001)
    const sum = b.probabilisticRouting.reduce((/** @type {any} */ s, /** @type {any} */ branch) => s + (parseFloat(branch.probability) || 0), 0);
    if (Math.abs(sum - 1.0) > 0.001) {
      err('V18', `${bLabel} probabilisticRouting probabilities sum to ${sum.toFixed(4)}, must be 1.0 (±0.001).`, 'bevents',
        { eventIds: [b.id] });
    }

    // Each branch must reference a valid queue, or null/"" meaning "exit system"
    let hasNullRouting = false;
    b.probabilisticRouting.forEach((/** @type {any} */ branch, /** @type {any} */ idx) => {
      const qName = branch.queueName == null ? null : String(branch.queueName).trim();
      if (qName === null || qName === '') {
        hasNullRouting = true; // null = exit system
      } else if (!queueNamesLower.has(qName.toLowerCase())) {
        err('V18', `${bLabel} probabilisticRouting entry ${idx + 1} references unknown queue '${qName}'.`, 'bevents',
          { eventIds: [b.id] });
      }
    });

    // V30: If probabilisticRouting has null queue, effect must include COMPLETE() or exact RENEGE(ctx)
    // Exception: scheduled follow-on B-events (scheduledTime >= 900) with no RELEASE are DELAY
    // completion events — their exit branch calls completeEntity internally via applyRoute(null).
    const isDelayFollowOn = parseFloat(b.scheduledTime) >= 900 && !hasReleaseEffect(effectStr);
    if (hasNullRouting && !isDelayFollowOn && !(hasCompleteEffect(effectStr) || hasExactRenegeCtxEffect(effectStr) || hasReleaseEffect(effectStr))) {
      err('V30',
        `${bLabel} routes entities to exit (null queue) but has no COMPLETE(), RENEGE(ctx), or RELEASE() effect — entities will not be counted as served.`,
        'bevents',
        { eventIds: [b.id] });
    }
    const isSingleNullExit = b.probabilisticRouting.length === 1 && Math.abs((parseFloat(b.probabilisticRouting[0]?.probability) || 0) - 1) <= 0.001;
    const onlyRoute = b.probabilisticRouting[0];
    const onlyRouteQueue = onlyRoute?.queueName == null ? null : String(onlyRoute.queueName).trim();
    if (isSingleNullExit && (onlyRouteQueue === null || onlyRouteQueue === '') && hasCompleteEffect(effectStr) && !hasExactRenegeCtxEffect(effectStr)) {
      warn('V33',
        `${bLabel} uses probabilisticRouting with a single 100% null exit. Prefer explicit COMPLETE() without routing for a simple terminal completion.`,
        'bevents',
        { eventIds: [b.id] });
    }
    if (countTerminalSinkEffects(effectStr) > 1) {
      err('V32',
        `${bLabel} has multiple terminal lifecycle sinks. Choose one clear terminal action: COMPLETE() or RENEGE(ctx).`,
        'bevents',
        { eventIds: [b.id] });
    }

    // V39: ARRIVE + probabilisticRouting is invalid — ARRIVE routes via its effect argument
    if (/ARRIVE\s*\(/i.test(effectStr)) {
      err('V39',
        `${bLabel} has an ARRIVE effect and probabilisticRouting — ARRIVE events route entities via their effect argument "ARRIVE(Type, QueueName)". Remove probabilisticRouting. Use separate ARRIVE events with proportional rates to split arrivals.`,
        'bevents',
        { eventIds: [b.id] });
    }
  });

  // ── V20: Queue capacity must be integer >= 1 when set (F11.1) ───────────────
  queues.forEach(q => {
    if (q.capacity === undefined || q.capacity === null || q.capacity === '') return;
    const n = parseInt(q.capacity, 10);
    if (!Number.isInteger(n) || n < 1) {
      err('V20', `Queue '${q.name || q.id}' capacity '${q.capacity}' must be an integer >= 1.`, 'queues',
        { queueIds: [q.id] });
    }
    if (q.overflowDestination && q.overflowDestination !== null) {
      const dest = String(q.overflowDestination).trim();
      if (!queueNamesLower.has(dest.toLowerCase())) {
        err('V20', `Queue '${q.name || q.id}' overflowDestination '${dest}' does not match any defined queue.`, 'queues',
          { queueIds: [q.id] });
      }
    }
  });

  // ── V21: balkProbability must be 0–1 (F11.2) — balking is configured on the queue ──
  queues.forEach(q => {
    if (q.balkProbability != null) {
      const p = parseFloat(q.balkProbability);
      if (!Number.isFinite(p) || p < 0 || p > 1) {
        err('V21', `Queue '${q.name || q.id}' balkProbability '${q.balkProbability}' must be between 0 and 1.`, 'queues',
          { queueIds: [q.id] });
      }
    }
  });

  // ── V22: BATCH batchSize must be integer >= 2 ───────────────────────────────
  const batchRefs = [];
  const unbatchRefs = [];
  bEvents.forEach(b => {
    const text = effectText(b.effect);
    const bMatch = text.match(/BATCH\s*\(\s*([^,)]+)\s*,\s*(\d+)\s*\)/i);
    if (bMatch) {
      const qName = bMatch[1].trim();
      const size = parseInt(bMatch[2], 10);
      if (size < 2) {
        err('V22', `B-Event '${b.name || b.id}' uses BATCH with batchSize=${size}, must be >= 2.`, 'bevents',
          { eventIds: [b.id] });
      }
      if (!queueNamesLower.has(qName.toLowerCase())) {
        err('V22', `B-Event '${b.name || b.id}' BATCH references unknown queue '${qName}'.`, 'bevents',
          { eventIds: [b.id] });
      }
      batchRefs.push({ b, qName, size });
    }
    const uMatch = text.match(/UNBATCH\s*\(\s*([^,)]+)\s*\)/i);
    if (uMatch) {
      const qName = uMatch[1].trim();
      if (!queueNamesLower.has(qName.toLowerCase())) {
        err('V23', `B-Event '${b.name || b.id}' UNBATCH references unknown queue '${qName}'.`, 'bevents',
          { eventIds: [b.id] });
      }
      unbatchRefs.push({ b, qName });
    }
  });

  cEvents.forEach(c => {
    const text = effectText(c.effect);
    const bMatch = text.match(/BATCH\s*\(\s*([^,)]+)\s*,\s*(\d+)\s*\)/i);
    if (bMatch) {
      const qName = bMatch[1].trim();
      const size = parseInt(bMatch[2], 10);
      if (size < 2) {
        err('V22', `C-Event '${c.name || c.id}' uses BATCH with batchSize=${size}, must be >= 2.`, 'cevents',
          { eventIds: [c.id] });
      }
      if (!queueNamesLower.has(qName.toLowerCase())) {
        err('V22', `C-Event '${c.name || c.id}' BATCH references unknown queue '${qName}'.`, 'cevents',
          { eventIds: [c.id] });
      }
      batchRefs.push({ c, qName, size });
    }
  });

  // ── V47: DELAY must reference a declared queue; nudge useEntityCtx on its cSchedule ──
  cEvents.forEach(c => {
    const text = effectText(c.effect);
    const delayHits = [...text.matchAll(/DELAY\s*\(\s*([^,)]+)(?:\s*,\s*(\d+))?\s*\)/gi)];
    delayHits.forEach(m => {
      const qName = m[1].trim();
      const capacity = m[2] ? parseInt(m[2]) : null;
      if (!queueNamesLower.has(qName.toLowerCase())) {
        err('V47', `C-Event '${c.name || c.id}' DELAY references unknown queue '${qName}'.`, 'cevents',
          { eventIds: [c.id] });
      }
      // V-SLOT-1: DELAY capacity must be a positive integer
      if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1)) {
        err('V-SLOT-1', `C-Event '${c.name || c.id}' DELAY capacity must be a positive integer (got '${m[2]}').`, 'cevents',
          { eventIds: [c.id] });
      }
    });
    if (delayHits.length > 0) {
      (c.cSchedules || []).forEach((/** @type {any} */ cs) => {
        if (!cs.useEntityCtx) {
          warn('V47', `C-Event '${c.name || c.id}' uses DELAY but a cSchedule (targeting '${cs.eventId || '?'}') does not have "Pass entity context" (useEntityCtx) enabled — the completion B-event will not know which entity to route.`, 'cevents',
            { eventIds: [c.id] });
        }
        if (cs.dist === 'ServerAttr') {
          warn('V47', `C-Event '${c.name || c.id}' uses DELAY but its cSchedule (targeting '${cs.eventId || '?'}') samples the delay from "Server attribute" — no server is claimed by a DELAY activity, so this always falls back to a fixed delay of 1.`, 'cevents',
            { eventIds: [c.id] });
        }
        const targetB = bEvents.find(b => b.id === cs.eventId);
        const targetText = targetB ? effectText(targetB.effect) : '';
        const targetResolvesContextEntity = hasCompleteEffect(targetText) || hasExactRenegeCtxEffect(targetText) || hasReleaseEffect(targetText)
          || (Array.isArray(targetB?.routing) && targetB.routing.length > 0)
          || (Array.isArray(targetB?.probabilisticRouting) && targetB.probabilisticRouting.length > 0);
        // ARRIVE alongside RELEASE()/COMPLETE()/routing is a legitimate pattern (e.g. spawning
        // a derived audit/log entity while the delayed entity is separately resolved) — only
        // flag when ARRIVE is the *only* thing the B-event does, leaving the delayed entity
        // permanently stuck in "serving" status with nothing to ever resolve it.
        if (targetB && /ARRIVE\s*\(/i.test(targetText) && !targetResolvesContextEntity) {
          err('V47', `C-Event '${c.name || c.id}' DELAY completion B-Event '${targetB.name || targetB.id}' only has an ARRIVE effect — ARRIVE always creates a brand-new entity and never resolves the entity that was delayed, which is left stuck in "serving" status forever. Add COMPLETE(), RELEASE(), or routing/probabilisticRouting to resolve the delayed entity (ARRIVE is fine alongside one of those, e.g. to also spawn a derived entity).`, 'cevents',
            { eventIds: [c.id, targetB.id] });
        }
      });
    }
  });

  // ── V24: Loop guard configuration validation ─────────────────────────────────
  bEvents.forEach(b => {
    if (!b.loopConfig) return;
    const maxCount = parseInt(b.loopConfig.maxLoopCount, 10);
    if (!Number.isInteger(maxCount) || maxCount < 1) {
      err('V24', `B-Event '${b.name || b.id}' loopConfig.maxLoopCount must be an integer >= 1.`, 'bevents',
        { eventIds: [b.id] });
    }
    if (b.loopConfig.exitQueueName) {
      const exitQ = String(b.loopConfig.exitQueueName).trim();
      if (!queueNamesLower.has(exitQ.toLowerCase())) {
        err('V24', `B-Event '${b.name || b.id}' loopConfig.exitQueueName '${exitQ}' does not match any defined queue.`, 'bevents',
          { eventIds: [b.id] });
      }
    }
  });

  // ── V16: Termination check (Sprint 3.2) ─────────────────────────────────────
  const hasTermination = (Number.isFinite(maxSimTime) && maxSimTime > 0) ||
    model.terminationCondition ||
    model.experimentDefaults?.terminationCondition;
  if (!hasTermination && hasArrive) {
    warn('V16',
      'No simulation time limit or termination condition set. Model may run until cycle limit (5000) if arrivals continue indefinitely.',
      'execute');
  }


  // ── V25: RENEGE() argument must be exactly 'ctx' ───────────────────────────
  // RENEGE(TypeName) silently fails because parseInt("TypeName") = NaN.
  // The correct form is always RENEGE(ctx), which uses the context entity ID from the FEL.
  bEvents.forEach(b => {
    const text = effectText(b.effect);
    const m = text.match(/\bRENEGE\(\s*([^)]+)\s*\)/i);
    if (m) {
      const arg = m[1].trim();
      if (arg.toLowerCase() !== 'ctx') {
        err('V25',
          `B-Event '${b.name || b.id}' uses RENEGE('${arg}') which is invalid. ` +
          `Use exactly RENEGE(ctx) to reference the current entity.`,
          'bevents',
          { eventIds: [b.id] });
      }
    }
  });
  cEvents.forEach(c => {
    const text = effectText(c.effect);
    const m = text.match(/\bRENEGE\(\s*([^)]+)\s*\)/i);
    if (m) {
      const arg = m[1].trim();
      if (arg.toLowerCase() !== 'ctx') {
        err('V25',
          `C-Event '${c.name || c.id}' uses RENEGE('${arg}') which is invalid. ` +
          `Use exactly RENEGE(ctx) to reference the current entity.`,
          'cevents',
          { eventIds: [c.id] });
      }
    }
  });

  // ── V26: Container types — valid id/capacity/initialLevel ──────────────────
  const containerTypes = model.containerTypes || [];
  const containerIds = new Set();
  containerTypes.forEach((/** @type {any} */ ct, /** @type {any} */ i) => {
    const id = (ct.id || '').trim();
    if (!id) {
      err('V26', `Container at position ${i + 1} has an empty id.`, 'containers');
    } else if (containerIds.has(id.toLowerCase())) {
      err('V26', `Duplicate container id: '${id}'.`, 'containers');
    } else {
      containerIds.add(id.toLowerCase());
    }
    const cap = parseFloat(ct.capacity);
    if (!isNaN(cap) && cap <= 0) {
      err('V26', `Container '${id || i + 1}': capacity must be > 0.`, 'containers');
    }
    const init = parseFloat(ct.initialLevel);
    if (!isNaN(init)) {
      if (init < 0) {
        err('V26', `Container '${id || i + 1}': initialLevel must be >= 0.`, 'containers');
      }
      if (!isNaN(cap) && cap > 0 && init > cap) {
        err('V26', `Container '${id || i + 1}': initialLevel (${init}) exceeds capacity (${cap}).`, 'containers');
      }
    }
  });

  // ── V27: FILL/DRAIN must reference a declared container, with a sane amount ─
  const containerIdsLower = new Set([...containerIds]);
  const stateVarNamesLower = new Set((model.stateVariables || []).map((/** @type {any} */ sv) => String(sv.name || '').trim().toLowerCase()).filter(Boolean));
  const checkContainerRefs = (/** @type {any} */ events, /** @type {any} */ tab) => {
    events.forEach((/** @type {any} */ ev) => {
      const text = effectText(ev.effect);
      const hits = text.match(/\b(FILL|DRAIN)\([^)]+\)/gi) || [];
      hits.forEach(hit => {
        const inner = hit.match(/\b(FILL|DRAIN)\(([^,)]+)\s*,\s*([^)]+)\)/i);
        if (!inner) return;
        const macro = inner[1].toUpperCase();
        const name  = inner[2].trim();
        const amountRaw = inner[3].trim();
        if (!containerIdsLower.has(name.toLowerCase())) {
          err('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' ${macro} references undeclared container '${name}'.`, tab,
            { eventIds: [ev.id] });
        }
        const isBareNumeric = /^-?\d+(\.\d+)?$/.test(amountRaw);
        const looksLikeExpression = /[\s+\-*/()]/.test(amountRaw);
        if (isBareNumeric) {
          if (parseFloat(amountRaw) <= 0) {
            err('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' ${macro} amount (${amountRaw}) must be a positive number.`, tab,
              { eventIds: [ev.id] });
          }
        } else if (!looksLikeExpression && !stateVarNamesLower.has(amountRaw.toLowerCase())) {
          warn('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' ${macro} amount '${amountRaw}' is not a number and not a declared state variable reference — verify this is intentional.`, tab,
            { eventIds: [ev.id] });
        }
      });

      // ── V27 also covers DRAIN_PARTIAL(c, amount[, shortfallContainer]) ──
      const partialHits = text.match(/\bDRAIN_PARTIAL\([^)]+\)/gi) || [];
      partialHits.forEach(hit => {
        const inner = hit.match(/^DRAIN_PARTIAL\(([^,)]+)\s*,\s*([^,)]+)(?:\s*,\s*([^,)]+))?\)$/i);
        if (!inner) {
          err('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' ${hit} — expected DRAIN_PARTIAL(Container, amount[, ShortfallContainer]).`, tab,
            { eventIds: [ev.id] });
          return;
        }
        for (const name of [inner[1], inner[3]].filter(Boolean).map(n => n.trim())) {
          if (!containerIdsLower.has(name.toLowerCase())) {
            err('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' DRAIN_PARTIAL references undeclared container '${name}'.`, tab,
              { eventIds: [ev.id] });
          }
        }
        if (inner[3] && inner[1].trim().toLowerCase() === inner[3].trim().toLowerCase()) {
          err('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' DRAIN_PARTIAL uses '${inner[1].trim()}' as both source and shortfall container.`, tab,
            { eventIds: [ev.id] });
        }
        const amountRaw = inner[2].trim();
        if (/^-?\d+(\.\d+)?$/.test(amountRaw) && parseFloat(amountRaw) <= 0) {
          err('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' DRAIN_PARTIAL amount (${amountRaw}) must be a positive number.`, tab,
            { eventIds: [ev.id] });
        }
      });

      const assignHits = text.match(/\bASSIGN\([^)]+\)/gi) || [];
      assignHits.forEach(hit => {
        // ── V77: SCAN look-ahead (B2) needs a skill argument and a positive N ──
        const scanArg = hit.match(/,\s*SCAN\b\s*(?::\s*([^,)]*))?/i);
        if (scanArg) {
          const hasSkillArg = /^ASSIGN\([^,)]+,\s*[^,)]+,\s*(?:"[^"]+"|Entity\.\w+)\s*,\s*SCAN\b/i.test(hit);
          if (!hasSkillArg) {
            err('V77', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' uses SCAN without a skill argument — SCAN looks past entities whose required skill has no idle server, so it needs ASSIGN(Queue, ServerType, "Skill" or Entity.attr, SCAN).`, tab,
              { eventIds: [ev.id] });
          }
          if (scanArg[1] !== undefined && !/^[1-9]\d*$/.test(scanArg[1].trim())) {
            err('V77', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' SCAN:${scanArg[1].trim()} — the look-ahead limit must be a positive whole number (e.g. SCAN:10).`, tab,
              { eventIds: [ev.id] });
          }
        }
        const inner = hit.match(/^ASSIGN\(([^,)]+)\s*,\s*([^,)]+)(?:\s*,\s*"[^"]+"|\s*,\s*Entity\.\w+)?(?:\s*,\s*SCAN(?::\d+)?)?(?:\s*,\s*([A-Za-z_]\w*):([^)]+))?\)$/i);
        if (!inner || !inner[3] || /^SCAN$/i.test(inner[3].trim())) return;
        const name = inner[3].trim();
        const amountRaw = inner[4].trim();
        if (!containerIdsLower.has(name.toLowerCase())) {
          err('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' ASSIGN references undeclared container '${name}'.`, tab,
            { eventIds: [ev.id] });
        }
        const isBareNumeric = /^-?\d+(\.\d+)?$/.test(amountRaw);
        const looksLikeExpression = /[\s+\-*/()]/.test(amountRaw);
        if (isBareNumeric) {
          if (parseFloat(amountRaw) <= 0) {
            err('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' ASSIGN container amount (${amountRaw}) must be a positive number.`, tab,
              { eventIds: [ev.id] });
          }
        } else if (!looksLikeExpression && !stateVarNamesLower.has(amountRaw.toLowerCase())) {
          warn('V27', `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}' ASSIGN container amount '${amountRaw}' is not a number and not a declared state variable reference — verify this is intentional.`, tab,
            { eventIds: [ev.id] });
        }
      });
    });
  };
  checkContainerRefs(bEvents, 'bevents');
  checkContainerRefs(cEvents, 'cevents');

  // ── V82: an element belongs to at most one section ──
  {
    /** @type {Map<string, string[]>} */
    const homes = new Map();
    for (const sec of /** @type {Record<string, any>[]} */ (model.sections || [])) {
      for (const id of sec.memberIds || []) {
        homes.set(id, [...(homes.get(id) || []), sec.name || sec.id]);
      }
    }
    for (const [id, names] of homes) {
      if (names.length > 1)
        warn('V82', `'${id}' is in more than one section (${names.join(', ')}). Keep it in one section so section views and results stay unambiguous.`, 'sections');
    }
  }

  // ── V81: ASSIGN(Queue, ServerType, PREEMPT, …) and plain PREEMPT (Sprint 99) ──
  const findQueueByName = (/** @type {string} */ name) => queues.find(q => String(q.name || '').trim().toLowerCase() === String(name).trim().toLowerCase());
  const checkPreemptAssign = (/** @type {Record<string, any>[]} */ events, /** @type {string} */ tab) => {
    events.forEach(ev => {
      const label = `${tab === 'bevents' ? 'B' : 'C'}-Event '${ev.name || ev.id}'`;
      const text = effectText(ev.effect);
      for (const part of text.split(';').map(t => t.trim()).filter(Boolean)) {
        const m = part.match(PREEMPT_ASSIGN_PATTERN);
        if (!m) continue;
        const opts = parsePreemptOptions(m[3]);
        opts.errors.forEach(e => err('V81', `${label} ${part}: ${e}.`, tab, { eventIds: [ev.id] }));
        if (opts.dropQueue && !findQueueByName(opts.dropQueue)) {
          err('V81', `${label} ${part}: DROP sends interrupted jobs to queue '${opts.dropQueue}', which doesn't exist.`, tab, { eventIds: [ev.id] });
        }
        const q = findQueueByName(m[1]);
        if (!q) continue;
        const rankAttrs = preemptRankAttrs(q.discipline, opts.criterion);
        if (!rankAttrs) {
          warn('V81', `${label} ${part}: queue '${q.name}' (${q.discipline || 'FIFO'}) doesn't rank jobs, so this never interrupts anything. Give the queue a PRIORITY(attr) discipline or add PRIORITY(attr) after PREEMPT.`, tab, { eventIds: [ev.id] });
          continue;
        }
        const usesNamedAttr = opts.criterion?.kind === 'priority' || /^PRIORITY\(/i.test(String(q.discipline || ''));
        const et = mergedEntityTypes.find(t => String(t.name || '').trim().toLowerCase() === String(q.customerType || '').trim().toLowerCase());
        if (usesNamedAttr && et && !(et.attrDefs || []).some((/** @type {any} */ a) => String(a.name || '').toLowerCase() === rankAttrs[0].toLowerCase())) {
          warn('V81', `${label} ${part}: jobs are ranked by '${rankAttrs[0]}', but entity type '${et.name}' has no such attribute — every job ranks equal and none is interrupted.`, tab, { eventIds: [ev.id] });
        }
      }
    });
  };
  checkPreemptAssign(bEvents, 'bevents');
  checkPreemptAssign(cEvents, 'cevents');
  // A C-event that fires PREEMPT(Type) without checking idle(Type) can
  // interrupt a job while a server of that type stands idle.
  cEvents.forEach(ev => {
    const preempts = [...effectText(ev.effect).matchAll(/\bPREEMPT\(\s*([^,)]+)/gi)].map(m => m[1].trim());
    const condition = JSON.stringify(ev.condition ?? '').toLowerCase();
    for (const type of preempts) {
      if (!condition.includes(`idle(${type.toLowerCase()})`)) {
        warn('V81', `C-Event '${ev.name || ev.id}' fires PREEMPT(${type}) without checking idle(${type}) in its condition, so it can interrupt a job while a ${type} is idle. ASSIGN(Queue, ${type}, PREEMPT) uses an idle server first and only interrupts a lower-ranked job.`, 'cevents', { eventIds: [ev.id] });
      }
    }
  });

  // ── V28: epoch must be a valid ISO 8601 datetime when set ─────────────────────
  if (model.epoch != null && model.epoch !== '') {
    const d = new Date(model.epoch);
    if (isNaN(d.getTime())) {
      err('V28', `Model epoch '${model.epoch}' is not a valid ISO 8601 datetime. Use the Settings tab to correct it.`, 'overview');
    }
  }

  // ── V29: cSchedule list with all `when` entries but no fallback ─────────────
  for (const ce of (model.cEvents || [])) {
    const css = ce.cSchedules || [];
    if (css.length > 0 && css.every((/** @type {any} */ cs) => cs.when)) {
      warn('V29', `C-event '${ce.name || ce.id}' has attribute-conditional cSchedules but no fallback entry (one without a 'when' condition). Entities that don't match any condition will receive no service.`, 'cevents',
        { eventIds: [ce.id] });
    }
  }

  // ── W-CEV-01: filtered pick + a state change in one effect ─────────────────
  // An entity filter is invisible to the C-event's condition, so the pick can find nobody
  // while the condition stays true. A pick that finds nobody does nothing and Phase C moves
  // on, but any other macro in the same effect (SET, COST, ARRIVE, ...) still counts as a
  // change, so the rule is fired again and again until the pass limit stops the run.
  const MAY_DO_NOTHING = new Set(["ASSIGN", "ASSIGN_PREEMPT", "BATCH", "COSEIZE", "DELAY", "DRAIN", "DRAIN_PARTIAL", "JOIN", "MATCH", "RENEGE_OLDEST"]);
  for (const ce of (model.cEvents || [])) {
    if (!ce.entityFilter) continue;
    const calls = macroCalls(ce.effect);
    if (!calls.some(call => MAY_DO_NOTHING.has(call.macro))) continue;
    const changes = [...new Set(calls.filter(call => !MAY_DO_NOTHING.has(call.macro)).map(call => call.macro))];
    if (!changes.length) continue;
    warn('W-CEV-01',
      `C-event '${ce.name || ce.id}' picks only entities that match its entity filter, but its effect also does ${changes.join(', ')}. When no waiting entity matches, the pick does nothing yet the ${changes.join(', ')} still counts as a change, so the rule keeps firing until the run hits its pass limit and the results are unreliable. Put the ${changes.join(', ')} in the completion B-event instead, or make the condition true only when a matching entity is waiting.`,
      'cevents',
      { eventIds: [ce.id] });
  }

  // ── W-CAP-01: Multi-class resource contention ──────────────────────────────
  // Two or more C-events SEIZE() the same server type — results may be sensitive
  // to C-event priority ordering.
  const serverTypesSeizedByCEvent = new Map();
  cEvents.forEach(c => {
    const text = effectText(c.effect);
    const seizes = [...text.matchAll(/(?:SEIZE|ASSIGN)\s*\(\s*[^,)]+\s*,\s*([^)]+)\)/gi)];
    seizes.forEach(m => {
      const serverType = m[1].trim();
      if (!serverType) return;
      const key = serverType.toLowerCase();
      if (!serverTypesSeizedByCEvent.has(key)) {
        serverTypesSeizedByCEvent.set(key, []);
      }
      serverTypesSeizedByCEvent.get(key).push(c.id);
    });
  });
  for (const [serverType, cEventIds] of serverTypesSeizedByCEvent) {
    if (cEventIds.length >= 2) {
      warn('W-CAP-01',
        `Complex multi-class resource contention detected: ${cEventIds.length} C-events compete for server type '${serverType}'. Results may be sensitive to C-event priority ordering.`,
        'cevents',
        { eventIds: cEventIds });
    }
  }

  // ── W-CAP-02: Very high arrival rate (suggests continuous flow) ────────────
  // Any B-Event has a schedule with mean interval < 0.001 time units.
  bEvents.forEach(b => {
    (b.schedules || []).forEach((/** @type {any} */ s, /** @type {any} */ j) => {
      const distName = normalizeDistributionName(s.dist);
      if (!distName || distName === 'ServerAttr' || distName === 'EntityAttr' || distName === 'Distance') return;
      const p = s.distParams || {};
      if (distName === 'Exponential') {
        const mean = parseFloat(p.mean);
        if (Number.isFinite(mean) && mean < 0.001) {
          warn('W-CAP-02',
            `B-Event '${b.name || b.id}' schedule ${j + 1}: Exponential mean interval = ${mean} (< 0.001). flow models discrete individual entities. For continuous flow or aggregate quantities, consider SD Studio.`,
            'bevents',
            { eventIds: [b.id] });
        }
      }
    });
  });

  // ── V40: SET_ATTR targets undeclared attribute (warning) ──────────────────
  // ── V41: SET_ATTR targets immutable attribute (error) ─────────────────────
  // ── V44: SET_ATTR with no preceding context macro (warning) ───────────────
  {
    const allAttrDefs = (entityTypes).flatMap(et => (et.attrDefs || []));
    const declaredNames = new Set(allAttrDefs.map(a => (a.name || '').trim()).filter(Boolean));
    const immutableNames = new Set(
      allAttrDefs.filter(a => a.mutable === false).map(a => (a.name || '').trim()).filter(Boolean)
    );
    const CTX_MACRO_RE = /(?:ARRIVE|ASSIGN|SEIZE|COSEIZE|BATCH|SPLIT|JOIN)\s*\(/i;

    // A bEvent can also receive its context entity externally: any cEvent whose
    // cSchedules entry targets this bEvent's id with useEntityCtx:true seeds
    // felRef._contextCustId before the bEvent's own effect ever runs (see
    // phases.js `lastCustId = felRef?._contextCustId ?? null`) — e.g. the
    // sanctioned "DELAY completion does nothing but SET_ATTR" shape (schema
    // doc §6.2). Only bEvents can be scheduling targets, so this set is never
    // consulted for cEvents' own effects.
    const bEventIdsWithEntityCtxSchedule = new Set(
      (cEvents || [])
        .flatMap((/** @type {any} */ c) => c.cSchedules || [])
        .filter((/** @type {any} */ cs) => cs?.useEntityCtx && cs?.eventId)
        .map((/** @type {any} */ cs) => cs.eventId)
    );

    const checkEffects = (/** @type {any} */ events, /** @type {any} */ tab, /** @type {Set<string>} */ externalCtxIds) => {
      events.forEach((/** @type {any} */ ev) => {
        const text = effectText(ev.effect);
        if (!text) return;
        const parts = text.split(';').map(s => s.trim()).filter(Boolean);
        let hasCtx = externalCtxIds.has(ev.id);
        parts.forEach(part => {
          if (CTX_MACRO_RE.test(part)) { hasCtx = true; return; }
          const m = part.match(/^SET_ATTR\s*\(\s*(?:Entity\.)?(\w+)/i);
          if (!m) return;
          const attrName = m[1];
          if (immutableNames.has(attrName)) {
            err('V41', `SET_ATTR(${attrName}) in '${ev.name || ev.id}': attribute is immutable.`, tab,
              { eventIds: [ev.id] });
          } else if (!declaredNames.has(attrName)) {
            warn('V40', `SET_ATTR(${attrName}) in '${ev.name || ev.id}': attribute '${attrName}' is not declared on any entity class.`, tab,
              { eventIds: [ev.id] });
          }
          if (!hasCtx) {
            warn('V44', `SET_ATTR(${attrName}) in '${ev.name || ev.id}' has no preceding ARRIVE/ASSIGN/COSEIZE — write will be skipped at runtime.`, tab,
              { eventIds: [ev.id] });
          }
        });
      });
    };
    checkEffects(bEvents, 'bevents', bEventIdsWithEntityCtxSchedule);
    checkEffects(cEvents, 'cevents', new Set());
  }

  // ── V42: SPT discipline but entity has no serviceTime / processingTime ─────
  // ── V43: EDD discipline but entity has no dueDate ─────────────────────────
  queues.forEach(q => {
    const d = (q.discipline || '').toUpperCase();
    const ct = entityTypes.find(et =>
      (et.name || '').trim().toLowerCase() === (q.customerType || '').trim().toLowerCase()
    );
    if (d === 'SPT') {
      if (ct) {
        const hasAttr = (ct.attrDefs || []).some((/** @type {any} */ a) => {
          const n = (a.name || '').trim().toLowerCase();
          return n === 'servicetime' || n === 'processingtime';
        });
        if (!hasAttr) {
          warn('V42', `Queue '${q.name}' uses SPT discipline but entity class '${ct.name}' has no 'serviceTime' or 'processingTime' attribute.`, 'queues',
            { queueIds: [q.id] });
        }
      }
    } else if (d === 'EDD') {
      if (ct) {
        const hasDueDate = (ct.attrDefs || []).some((/** @type {any} */ a) => (a.name || '').trim().toLowerCase() === 'duedate');
        if (!hasDueDate) {
          warn('V43', `Queue '${q.name}' uses EDD discipline but entity class '${ct.name}' has no 'dueDate' attribute.`, 'queues',
            { queueIds: [q.id] });
        }
      }
    }
  });

  // ── V45: Detect orphaned queues (disconnected model fragments) ───────────────
  // A queue that is never referenced as a routing destination will never receive
  // entities. Guards against LLM-generated fragment patterns where extra queues
  // and C-events are included without connecting them to the main model path.
  // Only fires when at least one queue IS reachable (avoids false positives on
  // models that use single-arg ARRIVE with implicit default routing).
  {
    const reachableNames = new Set();
    const ARRIVE_QUEUE_G  = /ARRIVE\s*\([^,)]+,\s*([^)]+)\)/gi;
    const RELEASE_QUEUE_G = /RELEASE\s*\([^,)]+,\s*([^)]+)\)/gi;
    // RELEASE_COSEIZED([Type1, Type2, ...], TargetQueue) names its destination queue after
    // the bracketed type list — RELEASE_QUEUE_G's `[^,)]+` for the first arg can't span the
    // comma-separated bracket contents, so it needs its own bracket-aware pattern.
    const RELEASE_COSEIZED_QUEUE_G = /RELEASE_COSEIZED\s*\(\s*\[[^\]]+\]\s*,\s*([^)]+)\)/gi;
    // MATCH(TypeA, QueueA, TypeB, QueueB, TargetQueue) and SPLIT(EntityType, N, TargetQueue)
    // both route into a queue named in their final argument — same as ARRIVE/RELEASE.
    const MATCH_QUEUE_G = /MATCH\s*\([^,)]+,\s*[^,)]+,\s*[^,)]+,\s*[^,)]+,\s*([^)]+)\)/gi;
    const SPLIT_QUEUE_G = /SPLIT\s*\([^,)]+,\s*\d+\s*,\s*([^)]+)\)/gi;
    // JOIN(RendezvousQueue, TargetQueue) routes the merged survivor into its
    // second argument — a queue fed only by JOIN is reachable.
    const JOIN_QUEUE_G = /JOIN\s*\([^,)]+,\s*([^)]+)\)/gi;

    // UNBATCH(TargetQueue) puts the batch's members into its only argument.
    const UNBATCH_QUEUE_G = /UNBATCH\s*\(\s*([^)]+)\)/gi;
    // ASSIGN(..., PREEMPT, DROP:Queue) sends the interrupted job to that queue.
    const DROP_QUEUE_G = /\bDROP\s*:\s*([^,)]+)/gi;

    const collectFromEffect = (/** @type {any} */ text) => {
      for (const m of text.matchAll(ARRIVE_QUEUE_G))  reachableNames.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(RELEASE_QUEUE_G)) reachableNames.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(RELEASE_COSEIZED_QUEUE_G)) reachableNames.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(MATCH_QUEUE_G))   reachableNames.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(SPLIT_QUEUE_G))   reachableNames.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(JOIN_QUEUE_G))    reachableNames.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(UNBATCH_QUEUE_G)) reachableNames.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(DROP_QUEUE_G))    reachableNames.add(m[1].trim().toLowerCase());
    };

    bEvents.forEach(b => {
      collectFromEffect(effectText(b.effect));
      if (b.defaultQueueName)
        reachableNames.add(b.defaultQueueName.toLowerCase());
      (b.routing || []).forEach((/** @type {any} */ r) => r.queueName && reachableNames.add(r.queueName.toLowerCase()));
      (b.probabilisticRouting || []).forEach((/** @type {any} */ r) => r.queueName && reachableNames.add(r.queueName.toLowerCase()));
      if (b.loopConfig?.exitQueueName)
        reachableNames.add(b.loopConfig.exitQueueName.toLowerCase());
    });
    cEvents.forEach(c => {
      collectFromEffect(effectText(c.effect));
    });
    queues.forEach(q => {
      if (q.overflowDestination) reachableNames.add(q.overflowDestination.toLowerCase());
    });

    if (reachableNames.size > 0) {
      queues.forEach(q => {
        if (!reachableNames.has((q.name || '').toLowerCase())) {
          err('V45',
            `Queue "${q.name}" is never used as a routing destination — it may be a disconnected fragment. Add an ARRIVE or RELEASE routing that targets it, or remove it.`,
            'queues',
            { queueIds: [q.id] });
        }
      });
    }
  }

  // ── V68: Service sequence enforcement (requiredSequence) ───────────────────
  // An entity type's requiredSequence declares the queues it should visit in
  // order. This reuses V45's destination-extraction idea plus a parallel
  // source-extraction pass, then traces C-event → scheduled B-event edges
  // (via cSchedules) to approximate the model's actual queue-to-queue flow —
  // most services are an ASSIGN in a C-event followed by a RELEASE/routing
  // table in the B-event it schedules, so source and destination usually live
  // on two different events. Warning-only: rework/retry loops that
  // intentionally revisit an earlier stage are a legitimate DES pattern, so
  // this must never block a run — it's a nudge to double-check, not a rule.
  {
    const SOURCE_QUEUE_G  = /\b(?:ASSIGN|DELAY|COSEIZE|BATCH|JOIN)\s*\(\s*([^,)]+)/gi;
    const MATCH_SOURCES_G = /\bMATCH\s*\(\s*[^,)]+,\s*([^,)]+)\s*,\s*[^,)]+,\s*([^,)]+)\s*,/gi;
    const QUEUE_TOKEN_G   = /\bqueue\(\s*([^)]+?)\s*\)/gi;
    const ARRIVE_QUEUE_G2  = /ARRIVE\s*\([^,)]+,\s*([^)]+)\)/gi;
    const RELEASE_QUEUE_G2 = /RELEASE\s*\([^,)]+,\s*([^)]+)\)/gi;
    const RELEASE_COSEIZED_QUEUE_G2 = /RELEASE_COSEIZED\s*\(\s*\[[^\]]+\]\s*,\s*([^)]+)\)/gi;
    const MATCH_QUEUE_G2 = /MATCH\s*\([^,)]+,\s*[^,)]+,\s*[^,)]+,\s*[^,)]+,\s*([^)]+)\)/gi;
    const SPLIT_QUEUE_G2 = /SPLIT\s*\([^,)]+,\s*\d+\s*,\s*([^)]+)\)/gi;
    const JOIN_QUEUE_G2 = /JOIN\s*\([^,)]+,\s*([^)]+)\)/gi;

    const extractSources = (/** @type {any} */ ev) => {
      const names = new Set();
      const text = effectText(ev.effect);
      for (const m of text.matchAll(SOURCE_QUEUE_G)) names.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(MATCH_SOURCES_G)) { names.add(m[1].trim().toLowerCase()); names.add(m[2].trim().toLowerCase()); }
      const condText = typeof ev.condition === 'string' ? ev.condition : JSON.stringify(ev.condition || {});
      for (const m of condText.matchAll(QUEUE_TOKEN_G)) names.add(m[1].trim().toLowerCase());
      return names;
    };
    const extractDestinations = (/** @type {any} */ ev) => {
      const names = new Set();
      const text = effectText(ev.effect);
      for (const m of text.matchAll(ARRIVE_QUEUE_G2))  names.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(RELEASE_QUEUE_G2)) names.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(RELEASE_COSEIZED_QUEUE_G2)) names.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(MATCH_QUEUE_G2))   names.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(SPLIT_QUEUE_G2))   names.add(m[1].trim().toLowerCase());
      for (const m of text.matchAll(JOIN_QUEUE_G2))    names.add(m[1].trim().toLowerCase());
      (ev.routing || []).forEach((/** @type {any} */ r) => r.queueName && names.add(r.queueName.toLowerCase()));
      (ev.probabilisticRouting || []).forEach((/** @type {any} */ r) => r.queueName && names.add(r.queueName.toLowerCase()));
      if (ev.defaultQueueName) names.add(ev.defaultQueueName.toLowerCase());
      if (ev.loopConfig?.exitQueueName) names.add(ev.loopConfig.exitQueueName.toLowerCase());
      return names;
    };

    const bEventById = new Map(bEvents.map(b => [b.id, b]));
    const bEventIds = new Set(bEvents.map(b => b.id));
    /** @type {Array<{ from: any, to: any, eventId: any, eventName: any }>} */
    const edges = [];
    const addEdges = (/** @type {any} */ srcSet, /** @type {any} */ destSet, /** @type {any} */ ev) => {
      for (const src of srcSet) for (const dest of destSet) {
        if (src && dest && src !== dest) edges.push({ from: src, to: dest, eventId: ev.id, eventName: ev.name });
      }
    };

    [...bEvents, ...cEvents].forEach(ev => addEdges(extractSources(ev), extractDestinations(ev), ev));
    cEvents.forEach(ce => {
      const src = extractSources(ce);
      if (src.size === 0) return;
      (ce.cSchedules || []).forEach((/** @type {any} */ cs) => {
        const be = bEventById.get(cs.eventId);
        if (be) addEdges(src, extractDestinations(be), be);
      });
    });

    entityTypes
      .filter(et => et.role === 'customer' && Array.isArray(et.requiredSequence) && et.requiredSequence.length > 0)
      .forEach(et => {
        const sequence = et.requiredSequence.map((/** @type {any} */ s) => String(s || '').trim());
        sequence.forEach((/** @type {any} */ qName, /** @type {any} */ idx) => {
          if (!qName) return;
          const exists = queues.some(q => (q.name || '').trim().toLowerCase() === qName.toLowerCase());
          if (!exists) {
            err('V68', `Entity class '${et.name}' requiredSequence[${idx + 1}] ('${qName}') does not match any defined queue.`, 'entities',
              { entityTypeIds: [et.id] });
          }
        });
        const indexOf = new Map(sequence.map((/** @type {any} */ q, /** @type {any} */ i) => [q.toLowerCase(), i]));
        const seenWarnings = new Set();
        edges.forEach(edge => {
          const i = indexOf.get(edge.from);
          const j = indexOf.get(edge.to);
          if (i == null || j == null || j >= i) return;
          const dedupeKey = `${edge.eventId}:${edge.from}:${edge.to}`;
          if (seenWarnings.has(dedupeKey)) return;
          seenWarnings.add(dedupeKey);
          warn('V68',
            `Entity class '${et.name}': event '${edge.eventName || edge.eventId}' routes from '${sequence[i]}' (stage ${i + 1}) backward to '${sequence[j]}' (stage ${j + 1}) in the declared sequence [${sequence.join(' → ')}]. If this is an intentional rework/retry loop, this warning can be ignored.`,
            bEventIds.has(edge.eventId) ? 'bevents' : 'cevents',
            { entityTypeIds: [et.id], eventIds: [edge.eventId] });
        });
      });
  }

  // ── V50–V56: Weekly Schedule Pattern validation ───────────────────────────
  {
    entityTypes.forEach(et => {
      const pat = et.schedulePattern;
      if (!pat) return;
      // V55: schedulePattern requires epoch
      if (!model.epoch || String(model.epoch).trim() === '') {
        err('V55', `Entity class '${et.name}' defines a schedulePattern but no epoch is configured. Set a Real-world start date in experiment settings.`, 'entities',
          { entityTypeIds: [et.id] });
        return; // skip further checks — without epoch the pattern can't function
      }
      // schedulePattern and manual shiftSchedule are mutually exclusive
      if (Array.isArray(et.shiftSchedule) && et.shiftSchedule.length > 0) {
        err('V50', `Entity class '${et.name}' has both a weekly schedule pattern and a manual shift schedule — remove one.`, 'entities',
          { entityTypeIds: [et.id] });
      }
      // V50/V51/V53/V54: shared structural checks (non-empty periods, valid
      // dayOfWeek/HH:MM, non-overlapping periods per day, valid exception dates).
      if (!checkSchedulePatternShape(pat, `Entity class '${et.name}'`, 'entities', { entityTypeIds: [et.id] })) return;
      // V52: capacity must be integer ≥ 0 (capacity-specific, not part of the
      // shape shared with the arrival-rate SchedulePattern distribution).
      // Multiplier mode holds fractions of baseCapacity instead (V58/V59).
      const wholeOrFraction = (/** @type {any} */ value) =>
        value == null || value === '' ? NaN : pat.mode === 'multiplier' ? parseInt(value, 10) : Number(value);
      pat.periods.forEach((/** @type {any} */ period, /** @type {any} */ pi) => {
        const cap = wholeOrFraction(period.capacity);
        if (!Number.isInteger(cap) || cap < 0) {
          err('V52', `Entity class '${et.name}' period ${pi + 1} capacity must be integer ≥ 0, got '${period.capacity}'.`, 'entities',
            { entityTypeIds: [et.id] });
        }
      });
      if (pat.defaultCapacity != null && pat.defaultCapacity !== '') {
        const defaultCap = wholeOrFraction(pat.defaultCapacity);
        if (!Number.isInteger(defaultCap) || defaultCap < 0) {
          err('V52', `Entity class '${et.name}' default off-shift capacity must be integer ≥ 0, got '${pat.defaultCapacity}'.`, 'entities',
            { entityTypeIds: [et.id] });
        }
      }
      // Exception-period overrides (capacity-specific — not shared, since the
      // arrival-rate SchedulePattern distribution ignores exceptions entirely).
      if (Array.isArray(pat.exceptions)) {
        pat.exceptions.forEach((/** @type {any} */ exc, /** @type {any} */ ei) => {
          if (Array.isArray(exc.periods)) {
            exc.periods.forEach((/** @type {any} */ ep, /** @type {any} */ epi) => {
              const eStart = parseHHMM(ep.start);
              const eEnd = parseHHMM(ep.end);
              if (isNaN(eStart) || isNaN(eEnd)) {
                err('V50', `Entity class '${et.name}' exception ${ei + 1} period ${epi + 1}: start '${ep.start}' and/or end '${ep.end}' are not valid HH:MM times.`, 'entities',
                  { entityTypeIds: [et.id] });
                return;
              }
              const eCap = wholeOrFraction(ep.capacity);
              if (!Number.isInteger(eCap) || eCap < 0) {
                err('V52', `Entity class '${et.name}' exception ${ei + 1} period ${epi + 1}: capacity must be integer ≥ 0, got '${ep.capacity}'.`, 'entities',
                  { entityTypeIds: [et.id] });
              }
            });
          }
        });
      }
      // V56: initial capacity is 0 warning
      const initialCap = getPatternInitialCapacity(pat, model.epoch, model.timeUnit || 'minutes', false);
      if (initialCap === 0) {
        warn('V56', `Entity class '${et.name}' has a schedule pattern with initial capacity 0 — no servers exist at simulation time 0 (the epoch falls outside every period). This is expected if the schedule intentionally starts closed (e.g. before opening hours); arrivals during this time will simply queue until the first period begins. If unintended, check that 'dayOfWeek'/'start'/'end' align with the model's epoch.`, 'entities',
          { entityTypeIds: [et.id] });
      }
    });
  }

  // ── V57–V60: Multiplier mode validation ─────────────────────────────────────
  {
    entityTypes.forEach(et => {
      const pat = et.schedulePattern;
      if (!pat || pat.mode !== 'multiplier') return;
      // V57: baseCapacity is required and must be a positive number
      const baseCap = Number(pat.baseCapacity);
      if (!Number.isFinite(baseCap) || baseCap < 0) {
        err('V57', `Entity class '${et.name}' schedulePattern uses multiplier mode but baseCapacity is missing or invalid. Set baseCapacity to a positive number.`, 'entities',
          { entityTypeIds: [et.id] });
        return;
      }
      // V58: period capacities must be numbers 0.0–1.0
      (pat.periods || []).forEach((/** @type {any} */ period, /** @type {any} */ pi) => {
        const mult = Number(period.capacity);
        if (!Number.isFinite(mult) || mult < 0 || mult > 1) {
          err('V58', `Entity class '${et.name}' period ${pi + 1}: multiplier mode requires capacity between 0.0 and 1.0, got '${period.capacity}'.`, 'entities',
            { entityTypeIds: [et.id] });
        }
      });
      // V59: defaultCapacity must be a number 0.0–1.0
      const defMult = Number(pat.defaultCapacity);
      if (pat.defaultCapacity != null && (!Number.isFinite(defMult) || defMult < 0 || defMult > 1)) {
        err('V59', `Entity class '${et.name}' schedulePattern: multiplier mode requires defaultCapacity between 0.0 and 1.0, got '${pat.defaultCapacity}'.`, 'entities',
          { entityTypeIds: [et.id] });
      }
      // V60: exception period capacities must be 0.0–1.0
      (pat.exceptions || []).forEach((/** @type {any} */ exc, /** @type {any} */ ei) => {
        (exc.periods || []).forEach((/** @type {any} */ ep, /** @type {any} */ epi) => {
          const mult = Number(ep.capacity);
          if (!Number.isFinite(mult) || mult < 0 || mult > 1) {
            err('V60', `Entity class '${et.name}' exception ${ei + 1} period ${epi + 1}: multiplier mode requires capacity between 0.0 and 1.0, got '${ep.capacity}'.`, 'entities',
              { entityTypeIds: [et.id] });
          }
        });
      });
    });
  }

  // ── V46: Detect overflowDestination cycles (F11.3) ────────────────────────
  // At runtime, attemptQueueJoin() recursively reroutes a blocked entity through
  // overflowDestination chains and is guarded against cycles (it falls back to
  // "exit system" rather than looping). A cycle is still a design error — flag it
  // here so it's caught before run, not silently swallowed at runtime.
  {
    const destByName = new Map();
    queues.forEach(q => {
      if (q.overflowDestination) {
        destByName.set((q.name || '').trim().toLowerCase(), String(q.overflowDestination).trim().toLowerCase());
      }
    });
    queues.forEach(q => {
      const startKey = (q.name || '').trim().toLowerCase();
      if (!destByName.has(startKey)) return;
      const seen = new Set();
      let cur = startKey;
      while (destByName.has(cur)) {
        if (seen.has(cur)) {
          err('V46',
            `Queue overflow chain starting at "${q.name}" cycles back to "${cur}" — entities would loop instead of reaching a terminal queue or exiting the system.`,
            'queues',
            { queueIds: [q.id] });
          break;
        }
        seen.add(cur);
        cur = destByName.get(cur);
      }
    });
  }

  // ── Skills validation ──────────────────────────────────────────────────────
  const modelSkills = model.skills || [];
  /** @type {Record<string, any>} */
  const serverTypeMap = {};
  mergedEntityTypes.filter(et => et.role === 'server').forEach(et => {
    serverTypeMap[(et.name || '').trim().toLowerCase()] = et;
  });

  // V-SKILL-1: Server type skills must exist in the global skills list
  entityTypes.filter(et => et.role === 'server').forEach(et => {
    if (!Array.isArray(et.skills)) return;
    et.skills.forEach(skill => {
      if (!modelSkills.includes(skill)) {
        err('V-SKILL-1',
          `Entity class '${et.name}' references skill '${skill}' which is not defined in the model's skill registry. Add '${skill}' in Model Settings → Skills.`,
          'entities',
          { entityTypeIds: [et.id] });
      }
    });
  });

  // V-SKILL-2: Skills referenced in ASSIGN/COSEIZE effects must exist on the target server type
  [...bEvents, ...cEvents].forEach(ev => {
    const text = effectText(ev.effect);
    // ASSIGN(Queue, ServerType, "Skill")
    const assignMatch = text.match(/ASSIGN\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*"([^"]+)"\s*\)/gi);
    if (assignMatch) {
      assignMatch.forEach(m => {
        const parts = m.match(/ASSIGN\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*"([^"]+)"\s*\)/i);
        if (!parts) return;
        const sType = parts[2].trim();
        const skill = parts[3].trim();
        const stKey = sType.toLowerCase();
        const serverType = serverTypeMap[stKey];
        if (serverType && (!Array.isArray(serverType.skills) || !serverType.skills.includes(skill))) {
          err('V-SKILL-2',
            `Effect '${m.trim()}' references skill '${skill}' but server type '${sType}' does not have that skill assigned.`,
            ev.effect ? 'cevents' : 'bevents',
            { eventIds: [ev.id] });
        }
      });
    }
    // COSEIZE with bracket skill syntax: COSEIZE(Q, Doctor[Surgery], Nurse[Triage])
    const coseizeMatch = text.match(/COSEIZE\s*\(([^)]+)\)/gi);
    if (coseizeMatch) {
      coseizeMatch.forEach(m => {
        const inner = m.match(/COSEIZE\s*\(([^)]+)\)/i);
        if (!inner) return;
        const args = inner[1].split(',').map(a => a.trim());
        for (let i = 1; i < args.length; i++) {
          // Strip a trailing quantity suffix ("Doctor[Surgery]:2", Sprint 95)
          // before the bracket match — the bracket regex anchors on "]$" and
          // would otherwise fail to match at all on a quantified arg,
          // silently skipping skill validation for it.
          const argNoQty = args[i].replace(/:\s*\d+$/, '').trim();
          const bracketMatch = argNoQty.match(/^([^\[]+)\[([^\]]+)\]$/);
          if (bracketMatch) {
            const sType = bracketMatch[1].trim();
            const skill = bracketMatch[2].trim();
            const stKey = sType.toLowerCase();
            const serverType = serverTypeMap[stKey];
            if (serverType && (!Array.isArray(serverType.skills) || !serverType.skills.includes(skill))) {
              err('V-SKILL-2',
                `Effect '${m.trim()}' references skill '${skill}' for server type '${sType}' which does not have that skill assigned.`,
                ev.effect ? 'cevents' : 'bevents',
                { eventIds: [ev.id] });
            }
          }
        }
      });
    }
  });

  // V-SKILL-3: ASSIGN(QueueName, ServerType, Entity.attrName) — attrName must exist
  // on a customer entity type reachable via the queue
  /** @type {Record<string, any>} */
  const customerTypeMap = {};
  mergedEntityTypes.filter(et => et.role === 'customer').forEach(et => {
    customerTypeMap[(et.name || '').trim().toLowerCase()] = et;
  });

  // Build queue-to-entity-type reverse map
  /** @type {Record<string, Set<string>>} */
  const queueToCustomerTypes = {};
  queues.forEach(q => {
    const qName = (q.name || '').trim().toLowerCase();
    if (!queueToCustomerTypes[qName]) queueToCustomerTypes[qName] = new Set();
    const matchingTypes = entityTypes
      .filter(et => et.role === 'customer' && (!q.customerType || (q.customerType || '').trim().toLowerCase() === (et.name || '').trim().toLowerCase()));
    matchingTypes.forEach(et => {
      queueToCustomerTypes[qName].add((et.name || '').trim().toLowerCase());
    });
  });

  cEvents.forEach(ev => {
    const text = effectText(ev.effect);
    const entitySkillAssign = text.match(/ASSIGN\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*Entity\.(\w+)\s*\)/gi);
    if (entitySkillAssign) {
      entitySkillAssign.forEach(m => {
        const parts = m.match(/ASSIGN\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*Entity\.(\w+)\s*\)/i);
        if (!parts) return;
        const queueOrType = parts[1].trim().toLowerCase();
        const attrName = parts[3].trim();

        // Check if attrName exists on any customer type reachable from this queue
        const reachableTypes = queueToCustomerTypes[queueOrType]
          || new Set([queueOrType]);
        let attrFound = false;
        let attrValueType = null;
        for (const typeName of reachableTypes) {
          const et = customerTypeMap[typeName];
          if (!et) continue;
          const attrDef = (et.attrDefs || []).find((/** @type {any} */ a) => (a.name || '').trim().toLowerCase() === attrName.toLowerCase());
          if (attrDef) {
            attrFound = true;
            attrValueType = attrDef.valueType || 'number';
            break;
          }
        }

        if (!attrFound) {
          err('V-SKILL-3',
            `Effect '${m.trim()}' references Entity.${attrName} but attribute '${attrName}' is not defined on any entity type using queue/type '${parts[1].trim()}'.`,
            'cevents',
            { eventIds: [ev.id] });
        } else if (attrValueType !== 'string') {
          warn('V-SKILL-3',
            `Effect '${m.trim()}' references Entity.${attrName} as a skill but attribute '${attrName}' has valueType '${attrValueType}'. Non-string values will never match server skill names.`,
            'cevents',
            { eventIds: [ev.id] });
        }
      });
    }
  });

  // V-SKILL-4: Profile skills must exist in model-level skills registry
  entityTypes.filter(et => et.role === 'server' && Array.isArray(et.skillProfiles)).forEach(et => {
    et.skillProfiles.forEach((/** @type {any} */ profile, /** @type {any} */ pi) => {
      (profile.skills || []).forEach((/** @type {any} */ skill) => {
        if (!modelSkills.includes(skill)) {
          err('V-SKILL-4',
            `Entity class '${et.name}' profile '${profile.name || `#${pi + 1}`}' references skill '${skill}' which is not in the model's skill registry. Add '${skill}' in Model Settings → Skills.`,
            'entities',
            { entityTypeIds: [et.id] });
        }
      });
    });
  });

  // V-SKILL-5: Count-based profiles must not exceed server count
  entityTypes.filter(et => et.role === 'server' && Array.isArray(et.skillProfiles)).forEach(et => {
    const count = Math.max(1, parseInt(et.count) || 1);
    const countProfiles = et.skillProfiles.filter((/** @type {any} */ p) => p.count != null && p.count > 0);
    const totalCount = countProfiles.reduce((/** @type {any} */ sum, /** @type {any} */ p) => sum + (parseInt(p.count) || 0), 0);
    if (totalCount > count) {
      err('V-SKILL-5',
        `Entity class '${et.name}' has ${count} servers but count-based profiles sum to ${totalCount}. Reduce profile counts to not exceed server count.`,
        'entities',
        { entityTypeIds: [et.id] });
    } else if (totalCount < count && countProfiles.length > 0) {
      warn('V-SKILL-5',
        `Entity class '${et.name}' has ${count} servers but count-based profiles only cover ${totalCount}. The remaining ${count - totalCount} servers will have no instance skills.`,
        'entities',
        { entityTypeIds: [et.id] });
    }
  });

  // V-SKILL-6: Weight-based profiles — warn if all weights are zero
  entityTypes.filter(et => et.role === 'server' && Array.isArray(et.skillProfiles)).forEach(et => {
    const weightProfiles = et.skillProfiles.filter((/** @type {any} */ p) => (p.weight != null || p.weight === 0) && !(p.count != null && p.count > 0));
    if (weightProfiles.length > 0 && weightProfiles.every((/** @type {any} */ p) => (Number(p.weight) || 0) <= 0)) {
      warn('V-SKILL-6',
        `Entity class '${et.name}' has weight-based profiles but all weights are 0 — no servers will receive instance skills from weight-based profiles.`,
        'entities',
        { entityTypeIds: [et.id] });
    }
  });

  // V-SKILL-7: Entity-side Categorical skill requirements should be coverable by
  // at least one server instance (type-level skills[] or any skillProfiles entry).
  // Otherwise entities requiring that value will queue forever with no server ever
  // able to serve them (silent starvation/deadlock).
  cEvents.forEach(ev => {
    const text = effectText(ev.effect);
    const entitySkillAssign = text.match(/ASSIGN\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*Entity\.(\w+)\s*\)/gi);
    if (!entitySkillAssign) return;
    entitySkillAssign.forEach(m => {
      const parts = m.match(/ASSIGN\s*\(\s*([^,)]+)\s*,\s*([^,)]+)\s*,\s*Entity\.(\w+)\s*\)/i);
      if (!parts) return;
      const queueOrType = parts[1].trim().toLowerCase();
      const sType = parts[2].trim();
      const attrName = parts[3].trim();
      const serverType = serverTypeMap[sType.toLowerCase()];
      if (!serverType) return;

      const reachableTypes = queueToCustomerTypes[queueOrType] || new Set([queueOrType]);
      let attrDef = null;
      for (const typeName of reachableTypes) {
        const et = customerTypeMap[typeName];
        if (!et) continue;
        const found = (et.attrDefs || []).find((/** @type {any} */ a) => (a.name || '').trim().toLowerCase() === attrName.toLowerCase());
        if (found) { attrDef = found; break; }
      }
      if (!attrDef || attrDef.dist !== 'Categorical') return;

      const options = Array.isArray(attrDef.distParams?.options) ? attrDef.distParams.options : [];
      const requiredValues = [...new Set(
        options.filter((/** @type {any} */ o) => (Number(o.weight) || 0) > 0 && typeof o.value === 'string').map((/** @type {any} */ o) => o.value)
      )];
      if (!requiredValues.length) return;

      const coverage = new Set(Array.isArray(serverType.skills) ? serverType.skills : []);
      (serverType.skillProfiles || []).forEach((/** @type {any} */ p) => (p.skills || []).forEach((/** @type {any} */ s) => coverage.add(s)));

      requiredValues.forEach(val => {
        if (!coverage.has(val)) {
          warn('V-SKILL-7',
            `Entity class arriving via '${parts[1].trim()}' can require skill '${val}' (via Entity.${attrName}), but server type '${sType}' has no instance — type-level or per-profile — with that skill. Entities requiring '${val}' will wait indefinitely.`,
            'cevents',
            { eventIds: [ev.id], entityTypeIds: [serverType.id] });
        }
      });
    });
  });

  // V-SKILL-2b: ASSIGN(Queue, ANY, "Skill") — skill must exist on at least one server type,
  // otherwise the cross-type pool is guaranteed empty and the effect will never match.
  [...bEvents, ...cEvents].forEach(ev => {
    const text = effectText(ev.effect);
    const anyAssignMatch = text.match(/ASSIGN\s*\(\s*([^,)]+)\s*,\s*ANY\s*,\s*"([^"]+)"\s*\)/gi);
    if (anyAssignMatch) {
      anyAssignMatch.forEach(m => {
        const parts = m.match(/ASSIGN\s*\(\s*([^,)]+)\s*,\s*ANY\s*,\s*"([^"]+)"\s*\)/i);
        if (!parts) return;
        const skill = parts[2].trim();
        const coveredByAnyType = mergedEntityTypes.some(et => {
          if (et.role !== 'server') return false;
          if (Array.isArray(et.skills) && et.skills.includes(skill)) return true;
          return (et.skillProfiles || []).some((/** @type {any} */ p) => (p.skills || []).includes(skill));
        });
        if (!coveredByAnyType) {
          warn('V-SKILL-2',
            `Effect '${m.trim()}' uses ASSIGN(..., ANY, "${skill}") but no server type has skill '${skill}' assigned. This will never match.`,
            ev.effect ? 'cevents' : 'bevents',
            { eventIds: [ev.id] });
        }
      });
    }
  });

  // V62: Entity type literally named "ANY" collides with the ASSIGN cross-type-pooling sentinel
  entityTypes.filter(et => et.role === 'server' && (et.name || '').trim().toUpperCase() === 'ANY').forEach(et => {
    warn('V62',
      `Server type '${et.name}' is named 'ANY', which collides with the reserved ASSIGN(..., ANY, ...) cross-type pooling token. Rename this server type to avoid ambiguous ASSIGN behavior.`,
      'entities',
      { entityTypeIds: [et.id] });
  });

  // V63: CANCEL(EventName) must reference a real B-Event or C-Event name
  const knownEventNames = new Set([...bEvents, ...cEvents].map(e => (e.name || '').trim()).filter(Boolean));
  [...bEvents, ...cEvents].forEach(ev => {
    const text = effectText(ev.effect);
    const cancelMatches = text.match(/CANCEL\s*\(\s*(\w+)\s*\)/gi);
    if (cancelMatches) {
      cancelMatches.forEach(m => {
        const parts = m.match(/CANCEL\s*\(\s*(\w+)\s*\)/i);
        if (!parts) return;
        const eventName = parts[1].trim();
        if (!knownEventNames.has(eventName)) {
          err('V63',
            `Effect '${m.trim()}' references event '${eventName}' which does not match any B-Event or C-Event name in this model.`,
            ev.effect ? 'cevents' : 'bevents',
            { eventIds: [ev.id] });
        }
      });
    }
  });

  // V64: ROUND_ROBIN(StateVar, N) — N must be a positive integer
  [...bEvents, ...cEvents].forEach(ev => {
    const text = effectText(ev.effect);
    const rrMatches = text.match(/ROUND_ROBIN\s*\(\s*\w+\s*,\s*(-?\d+)\s*\)/gi);
    if (rrMatches) {
      rrMatches.forEach(m => {
        const parts = m.match(/ROUND_ROBIN\s*\(\s*\w+\s*,\s*(-?\d+)\s*\)/i);
        if (!parts) return;
        const n = parseInt(parts[1], 10);
        if (!Number.isFinite(n) || n <= 0) {
          err('V64',
            `Effect '${m.trim()}' — ROUND_ROBIN's N must be a positive integer, got '${parts[1]}'.`,
            ev.effect ? 'cevents' : 'bevents',
            { eventIds: [ev.id] });
        }
      });
    }
  });

  // V65: SkillProfile.priority, if present, must be numeric
  entityTypes.filter(et => et.role === 'server' && Array.isArray(et.skillProfiles)).forEach(et => {
    et.skillProfiles.forEach((/** @type {any} */ profile, /** @type {any} */ pi) => {
      if (profile.priority != null && !Number.isFinite(Number(profile.priority))) {
        err('V65',
          `Entity class '${et.name}' profile '${profile.name || `#${pi + 1}`}' has a non-numeric priority '${profile.priority}'.`,
          'entities',
          { entityTypeIds: [et.id] });
      }
    });
  });

  // V66: MATCH's optional compatibility predicate (6th arg) must parse and evaluate
  // without throwing. Unlike routing[].condition/C-event condition (built by the
  // structured UI), this text is typed directly into an effect string, so a typo'd
  // variable namespace would otherwise only surface as a silent "no match" at
  // runtime (the engine catches the throw defensively, but gives no design-time signal).
  [...bEvents, ...cEvents].forEach(ev => {
    const text = effectText(ev.effect);
    const matchCalls = text.match(/MATCH\s*\([^)]*\)/gi);
    if (!matchCalls) return;
    matchCalls.forEach(m => {
      const parts = m.match(/MATCH\s*\(\s*[^,)]+\s*,\s*[^,)]+\s*,\s*[^,)]+\s*,\s*[^,)]+\s*,\s*[^,)]+\s*,\s*"([^"]+)"\s*\)/i);
      if (!parts) return;
      const predicateText = parts[1].trim();
      try {
        evaluatePredicate(predicateText, { currentEntity: {}, otherEntity: {} });
      } catch (/** @type {any} */ e) {
        err('V66',
          `Effect '${m.trim()}' — MATCH's compatibility predicate '${predicateText}' failed to evaluate: ${e.message}`,
          ev.effect ? 'cevents' : 'bevents',
          { eventIds: [ev.id] });
      }
    });
  });

  // V67: parentTypeId must reference a real, same-role, non-self entity type,
  // and the inheritance chain must not contain a cycle. Build-time inheritance
  // merge (applyEntityInheritance in engine/index.js) assumes an acyclic,
  // role-consistent chain — a cycle would otherwise infinite-loop at load time.
  const entityTypeById = new Map(entityTypes.map(et => [et.id, et]));
  entityTypes.forEach(et => {
    if (!et.parentTypeId) return;
    if (et.parentTypeId === et.id) {
      err('V67', `Entity class '${et.name || et.id}' cannot set itself as its own parent type.`, 'entities',
        { entityTypeIds: [et.id] });
      return;
    }
    const parent = entityTypeById.get(et.parentTypeId);
    if (!parent) {
      err('V67', `Entity class '${et.name || et.id}' has parentTypeId '${et.parentTypeId}' which does not match any defined entity type.`, 'entities',
        { entityTypeIds: [et.id] });
      return;
    }
    if (parent.role !== et.role) {
      err('V67', `Entity class '${et.name}' (role '${et.role}') cannot inherit from '${parent.name}' (role '${parent.role}') — parent and child must have the same role.`, 'entities',
        { entityTypeIds: [et.id, parent.id] });
    }
    // Walk the chain looking for a cycle.
    const seen = new Set([et.id]);
    /** @type {Record<string, any>|undefined} */
    let current = parent;
    while (current?.parentTypeId) {
      if (seen.has(current.id)) {
        err('V67', `Entity class '${et.name || et.id}' has a circular parentTypeId chain (through '${current.name || current.id}').`, 'entities',
          { entityTypeIds: [et.id, current.id] });
        break;
      }
      seen.add(current.id);
      current = entityTypeById.get(current.parentTypeId);
    }
  });

  // ── V69: Distance registry — valid id/fromQueue/toQueue/distance ───────────
  const distanceEntries = model.distances || [];
  const distanceIds = new Set();
  const distancePairs = new Set();
  distanceEntries.forEach((/** @type {any} */ d, /** @type {any} */ i) => {
    const id = (d.id || '').trim();
    if (!id) {
      err('V69', `Distance at position ${i + 1} has an empty id.`, 'containers');
    } else if (distanceIds.has(id.toLowerCase())) {
      err('V69', `Duplicate distance id: '${id}'.`, 'containers');
    } else {
      distanceIds.add(id.toLowerCase());
    }
    const from = (d.fromQueue || '').trim();
    const to = (d.toQueue || '').trim();
    if (!from || !queueNamesLower.has(from.toLowerCase())) {
      err('V69', `Distance '${id || i + 1}': fromQueue '${d.fromQueue || ''}' does not match any defined queue.`, 'containers');
    }
    if (!to || !queueNamesLower.has(to.toLowerCase())) {
      err('V69', `Distance '${id || i + 1}': toQueue '${d.toQueue || ''}' does not match any defined queue.`, 'containers');
    }
    if (from && to && from.toLowerCase() === to.toLowerCase()) {
      err('V69', `Distance '${id || i + 1}': fromQueue and toQueue must be different queues.`, 'containers');
    }
    const dist = parseFloat(d.distance);
    if (isNaN(dist) || dist <= 0) {
      err('V69', `Distance '${id || i + 1}': distance must be a positive number (got '${d.distance ?? ''}').`, 'containers');
    }
    if (from && to) {
      const pairKey = [from.toLowerCase(), to.toLowerCase()].sort().join('::');
      if (distancePairs.has(pairKey)) {
        err('V69', `Distance '${id || i + 1}': duplicate entry for the pair '${from}' ↔ '${to}' — distances are undirected, only one entry is needed per pair.`, 'containers');
      } else {
        distancePairs.add(pairKey);
      }
    }
  });

  // ── V70: Distance distribution usage — cross-reference distParams ──────────
  // Reuses the same undirected-pair matching the engine applies at runtime
  // (findDistancePair in phases.js) so validation and execution agree on what
  // counts as "declared."
  const findDeclaredDistancePair = (/** @type {any} */ from, /** @type {any} */ to) => {
    const a = String(from ?? '').trim().toLowerCase();
    const b = String(to ?? '').trim().toLowerCase();
    return distanceEntries.some((/** @type {any} */ d) => {
      const df = String(d.fromQueue ?? '').trim().toLowerCase();
      const dt = String(d.toQueue ?? '').trim().toLowerCase();
      return (df === a && dt === b) || (df === b && dt === a);
    });
  };
  const checkDistanceSchedules = (/** @type {any} */ schedules, /** @type {any} */ ev, /** @type {any} */ tab) => {
    (schedules || []).forEach((/** @type {any} */ s) => {
      if (s.dist !== 'Distance') return;
      const { from, to, speedAttr, speedSource } = s.distParams || {};
      const label = tab === 'bevents' ? 'B' : 'C';
      if (!from || !queueNamesLower.has(String(from).trim().toLowerCase())) {
        err('V70', `${label}-Event '${ev.name || ev.id}': Distance's 'from' ('${from || ''}') does not match any defined queue.`, tab, { eventIds: [ev.id] });
      }
      if (!to || !queueNamesLower.has(String(to).trim().toLowerCase())) {
        err('V70', `${label}-Event '${ev.name || ev.id}': Distance's 'to' ('${to || ''}') does not match any defined queue.`, tab, { eventIds: [ev.id] });
      }
      if (speedSource !== 'entity' && speedSource !== 'server') {
        err('V70', `${label}-Event '${ev.name || ev.id}': Distance's 'speedSource' must be "entity" or "server" (got '${speedSource ?? ''}').`, tab, { eventIds: [ev.id] });
      }
      if (!speedAttr || !String(speedAttr).trim()) {
        err('V70', `${label}-Event '${ev.name || ev.id}': Distance requires a non-empty 'speedAttr'.`, tab, { eventIds: [ev.id] });
      }
      if (from && to && !findDeclaredDistancePair(from, to)) {
        warn('V70', `${label}-Event '${ev.name || ev.id}': no declared distance entry for '${from}' ↔ '${to}' — this will fall back to a duration of 0 at run time.`, tab, { eventIds: [ev.id] });
      }
      if (speedAttr && (speedSource === 'entity' || speedSource === 'server')) {
        const roleTypes = mergedEntityTypes.filter(et => et.role === speedSource);
        const covered = roleTypes.some(et => (et.attrDefs || []).some((/** @type {any} */ a) => (a.name || '').trim().toLowerCase() === String(speedAttr).trim().toLowerCase()));
        if (!covered) {
          warn('V70', `${label}-Event '${ev.name || ev.id}': Distance's speedAttr '${speedAttr}' is not declared on any ${speedSource} entity type — this will always fall back to a duration of 0.`, tab, { eventIds: [ev.id] });
        }
      }
    });
  };
  cEvents.forEach(c => checkDistanceSchedules(c.cSchedules, c, 'cevents'));
  bEvents.forEach(b => checkDistanceSchedules(b.schedules, b, 'bevents'));

  // V-CAL-1: Calendar conditions require epoch
  const calendarVars = ['isWeekday', 'isWeekend', 'hourOfDay', 'dayOfWeek'];
  const hasEpoch = !!(model.epoch && model.epoch.trim());
  cEvents.forEach(c => {
    const condText = typeof c.condition === 'string' ? c.condition : JSON.stringify(c.condition || {});
    const usesCalendar = calendarVars.some(v => condText.includes(v));
    if (usesCalendar && !hasEpoch) {
      warn('V-CAL-1',
        `C-Event '${c.name || c.id}' uses calendar conditions (${calendarVars.filter(v => condText.includes(v)).join(', ')}) but the model has no epoch set. Calendar variables will return defaults (isWeekday=true, hourOfDay=0). Set a Real-world start date in Model Settings.`,
        'cevents',
        { eventIds: [c.id] });
    }
  });

  // ── V78 / V79: quantityAttr (B1) — checked on the inheritance-merged types,
  // so a child type can rely on its parent's attribute (or quantityAttr).
  mergedEntityTypes.forEach((/** @type {any} */ et) => {
    const attr = typeof et.quantityAttr === 'string' ? et.quantityAttr.trim() : '';
    if (!attr) return;
    const label = `Entity type '${et.name || et.id || '?'}'`;
    if (et.role === 'server') {
      err('V78', `${label} is a resource — quantityAttr applies to entities that flow through the model, not to servers.`, 'entities', { entityTypeIds: [et.id] });
      return;
    }
    const defs = Array.isArray(et.attrDefs) ? et.attrDefs : [];
    const def = defs.find((/** @type {any} */ a) => String(a?.name || '').trim() === attr);
    if (!def) {
      err('V78', `${label} sets quantityAttr '${attr}', but has no attribute of that name. Add a numeric attribute '${attr}' or pick an existing one.`, 'entities', { entityTypeIds: [et.id] });
      return;
    }
    const numeric = def.valueType === 'number' || (def.valueType == null && def.dist);
    if (!numeric) {
      err('V78', `${label} quantityAttr '${attr}' must be a number attribute (it is '${def.valueType || 'untyped'}').`, 'entities', { entityTypeIds: [et.id] });
      return;
    }
    const hasDefault = def.defaultValue !== undefined && def.defaultValue !== null && def.defaultValue !== '';
    if (!hasDefault && !def.dist) {
      warn('V79', `${label} quantityAttr '${attr}' has no default value and no distribution, so every entity's quantity is 0 unless an effect sets it.`, 'entities', { entityTypeIds: [et.id] });
    }
  });

  // ── V76: non-numeric literal on the right of a numeric comparison ─────────
  // A condition's right-hand side is a literal unless it is one of the dynamic
  // references (queue()/idle()/busy()/container()/attr(), `state.<name>`, or a
  // declared state-variable name — see conditions.js). A misspelt variable on
  // the right is therefore compared as the literal text, and a numeric
  // comparison against text is silently false — e.g. `clock >= closureStrat`.
  const declaredStateVars = new Map((model.stateVariables || [])
    .filter((/** @type {any} */ sv) => sv?.name)
    .map((/** @type {any} */ sv) => [String(sv.name).trim(), sv]));
  const NUMERIC_LHS_RE = /^(queue\(.+\)\.(length|count|size)|idle\(.+\)\.count|busy\(.+\)\.count|container\(.+\)\.(level|capacity|min|max)|clock|served|reneged|balked|loopCount|hourOfDay|dayOfWeek|(Queue|Resource)\.\w+\.\w+)$/i;
  const ORDERING_OPS = new Set(['<', '>', '<=', '>=']);
  const isNumericStateVar = (/** @type {string} */ name) => {
    const sv = declaredStateVars.get(name);
    return !!sv && (sv.valueType === 'number' || typeof sv.initialValue === 'number'
      || (sv.valueType == null && sv.initialValue !== '' && Number.isFinite(Number(sv.initialValue))));
  };
  /** @param {any} cond @param {(leaf: any) => void} visit */
  const eachLeaf = (cond, visit) => {
    let normalized;
    try { normalized = migrateLegacyCondition(cond); } catch { return; }
    if (!normalized) return;
    if (normalized.operator === 'AND' || normalized.operator === 'OR') (normalized.clauses || []).forEach((/** @type {any} */ c) => eachLeaf(c, visit));
    else visit(normalized);
  };
  /** @param {any} cond @param {string} where @param {string} tab @param {any} extra */
  const checkRhsLiterals = (cond, where, tab, extra) => {
    eachLeaf(cond, leaf => {
      const rhs = leaf.value;
      if (typeof rhs !== 'string') return;
      const text = rhs.trim();
      if (text === '' || Number.isFinite(Number(text)) || isResolvableExpression(text)) return;
      const stateName = text.startsWith('state.') ? text.slice('state.'.length) : text;
      if (declaredStateVars.has(stateName)) return; // resolved dynamically (B3)
      const lhs = String(leaf.variable || '').trim();
      const lhsNumeric = NUMERIC_LHS_RE.test(lhs) || isNumericStateVar(lhs.startsWith('state.') ? lhs.slice(6) : lhs);
      if (!ORDERING_OPS.has(leaf.operator) && !lhsNumeric) return;
      warn('V76', `${where} compares '${lhs}' ${leaf.operator} '${text}', but '${text}' is not a number, a state variable, or a queue/resource/container reference — it is read as literal text and the comparison will always be false. Check the spelling, or declare '${text}' as a state variable.`, tab, extra);
    });
  };
  cEvents.forEach(c => {
    if (c.condition) checkRhsLiterals(c.condition, `C-Event '${c.name || c.id}' condition`, 'cevents', { eventIds: [c.id] });
  });
  bEvents.forEach(b => {
    (Array.isArray(b.routing) ? b.routing : []).forEach((/** @type {any} */ branch, /** @type {number} */ idx) => {
      if (branch?.condition) checkRhsLiterals(branch.condition, `B-Event '${b.name || b.id}' routing rule ${idx + 1}`, 'bevents', { eventIds: [b.id] });
    });
  });

  // V-CAL-2: hourOfDay comparison value should be 0-23
  cEvents.forEach(c => {
    const condText = typeof c.condition === 'string' ? c.condition : JSON.stringify(c.condition || {});
    const hourMatches = [...condText.matchAll(/hourOfDay\s*(==|!=|<|>|<=|>=)\s*(\d+)/gi)];
    hourMatches.forEach(m => {
      const val = parseInt(m[2]);
      if (val < 0 || val > 23) {
        warn('V-CAL-2',
          `C-Event '${c.name || c.id}' compares hourOfDay to ${val}, which is outside the valid range 0-23.`,
          'cevents',
          { eventIds: [c.id] });
      }
    });
  });

  // V-BACK-01 to V-BACK-05: evidence and assumptions registers (warnings only).
  for (const w of backingRegisterWarnings(model)) warnings.push(w);

  return { errors, warnings };
}

// ── Structural Change Detection ───────────────────────────────────────────────
//
// detectStructuralChanges(oldModel, newModel) returns { isStructural, changes }.
// Structural changes = topology changes (entity types, events, queues, conditions, graph).
// Parameter changes = distribution params, server counts, experiment defaults, name/description.

const STRUCTURAL_KEYS = ["entityTypes", "bEvents", "cEvents", "queues", "graph"];
const PARAMETER_KEYS = ["experimentDefaults", "goals", "name", "description"];

/**
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
function deepEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object") {
    const keysA = Object.keys(a).sort();
    const keysB = Object.keys(b).sort();
    if (keysA.length !== keysB.length) return false;
    if (!keysA.every((k, i) => k === keysB[i])) return false;
    return keysA.every(k => deepEqual(a[k], b[k]));
  }
  return false;
}

function countItems(/** @type {any} */ arr) { return Array.isArray(arr) ? arr.length : 0; }

function diffArrays(/** @type {any} */ oldArr, /** @type {any} */ newArr, idKey = "id") {
  const oldIds = new Set((oldArr || []).map((/** @type {any} */ x) => x[idKey]));
  const newIds = new Set((newArr || []).map((/** @type {any} */ x) => x[idKey]));
  const added = [...newIds].filter(id => !oldIds.has(id));
  const removed = [...oldIds].filter(id => !newIds.has(id));
  const common = [...newIds].filter(id => oldIds.has(id));
  const modified = common.filter(id => {
    const oldItem = (oldArr || []).find((/** @type {any} */ x) => x[idKey] === id);
    const newItem = (newArr || []).find((/** @type {any} */ x) => x[idKey] === id);
    return !deepEqual(oldItem, newItem);
  });
  return { added, removed, modified };
}

export function detectStructuralChanges(/** @type {any} */ oldModel, /** @type {any} */ newModel) {
  const changes = [];

  // Entity types
  const etDiff = diffArrays(oldModel?.entityTypes, newModel?.entityTypes, "id");
  if (etDiff.added.length) changes.push(`Entity type(s) added: ${etDiff.added.join(", ")}`);
  if (etDiff.removed.length) changes.push(`Entity type(s) removed: ${etDiff.removed.join(", ")}`);
  if (etDiff.modified.length) changes.push(`Entity type(s) modified: ${etDiff.modified.join(", ")}`);

  // B-Events
  const bDiff = diffArrays(oldModel?.bEvents, newModel?.bEvents, "id");
  if (bDiff.added.length) changes.push(`B-Event(s) added: ${bDiff.added.join(", ")}`);
  if (bDiff.removed.length) changes.push(`B-Event(s) removed: ${bDiff.removed.join(", ")}`);
  if (bDiff.modified.length) changes.push(`B-Event(s) modified: ${bDiff.modified.join(", ")}`);

  // C-Events
  const cDiff = diffArrays(oldModel?.cEvents, newModel?.cEvents, "id");
  if (cDiff.added.length) changes.push(`C-Event(s) added: ${cDiff.added.join(", ")}`);
  if (cDiff.removed.length) changes.push(`C-Event(s) removed: ${cDiff.removed.join(", ")}`);
  if (cDiff.modified.length) changes.push(`C-Event(s) modified: ${cDiff.modified.join(", ")}`);

  // Queues
  const qDiff = diffArrays(oldModel?.queues, newModel?.queues, "id");
  if (qDiff.added.length) changes.push(`Queue(s) added: ${qDiff.added.join(", ")}`);
  if (qDiff.removed.length) changes.push(`Queue(s) removed: ${qDiff.removed.join(", ")}`);
  if (qDiff.modified.length) changes.push(`Queue(s) modified: ${qDiff.modified.join(", ")}`);

  // Graph structure
  const oldGraph = oldModel?.graph;
  const newGraph = newModel?.graph;
  if (!deepEqual(oldGraph, newGraph)) {
    const oldNodeCount = oldGraph?.nodes?.length || 0;
    const newNodeCount = newGraph?.nodes?.length || 0;
    const oldEdgeCount = oldGraph?.edges?.length || 0;
    const newEdgeCount = newGraph?.edges?.length || 0;
    if (oldNodeCount !== newNodeCount || oldEdgeCount !== newEdgeCount) {
      changes.push(`Graph structure changed (${oldNodeCount}→${newNodeCount} nodes, ${oldEdgeCount}→${newEdgeCount} edges)`);
    }
  }

  return {
    isStructural: changes.length > 0,
    changes,
  };
}

