// @ts-check
// engine/schedule-pattern.js — Recurring weekly capacity schedule expansion
// Pure functions: deterministic, no side effects, no React/DOM imports.

import { simToWall, wallToSim } from "./clockUtils.js";

export const MS_PER_DAY = 86400000;
export const MS_PER_WEEK = 604800000;

/** @type {Record<string, number>} */
const UNIT_MS = { seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000 };

/**
 * @typedef {{ dayOfWeek: number, start: string, end: string, capacity: number|string }} SchedulePeriod
 * @typedef {{ date: string, periods?: Array<{ start: string, end: string, capacity: number|string }> }} ScheduleException
 * @typedef {{
 *   type?: string,
 *   mode?: string,
 *   baseCapacity?: number|string,
 *   defaultCapacity?: number|string,
 *   periods?: SchedulePeriod[],
 *   exceptions?: ScheduleException[],
 * }} SchedulePattern
 */

// Cap on how many weeks of a recurring pattern to expand when maxSimTime is null/unbounded
// (a terminationCondition-driven run) — without this, maxWeeks becomes Infinity and the
// per-week loop below never terminates, hanging the engine. ~10 years is far beyond any
// realistic simulation horizon.
const MAX_WEEKS_CAP = 520;

// Read a pattern cell: a whole headcount, or an exact rate. 0 when it isn't a number.
/**
 * @param {number|string|null|undefined} value
 * @param {boolean} whole
 */
function patternValue(value, whole) {
  const n = whole ? parseInt(String(value), 10) : Number(value);
  return Number.isFinite(n) ? n : 0;
}

// Parse HH:MM string to minutes from midnight.
// Returns NaN for invalid input.
/** @param {any} str */
export function parseHHMM(str) {
  if (str == null) return NaN;
  const parts = String(str).match(/^(\d{1,2}):(\d{2})$/);
  if (!parts) return NaN;
  const hour = Number(parts[1]);
  const minute = Number(parts[2]);
  if (hour > 23 || minute > 59) return NaN;
  return hour * 60 + minute;
}

// Convert a calendar date string (YYYY-MM-DD) to simulation time offset from epoch.
// Returns null if date or epoch is invalid.
/**
 * @param {string} dateStr
 * @param {string|null|undefined} epoch
 * @param {string} [timeUnit]
 */
export function dateToSimDay(dateStr, epoch, timeUnit = "minutes") {
  if (!dateStr || epoch == null || epoch === "") return null;
  const ms = UNIT_MS[timeUnit] ?? UNIT_MS.minutes;
  const target = new Date(dateStr + "T00:00:00Z");
  if (isNaN(target.getTime())) return null;
  const epochDate = new Date(epoch + "T00:00:00Z");
  if (isNaN(epochDate.getTime())) return null;
  return (target.getTime() - epochDate.getTime()) / ms;
}

// Get the simulation time for a specific day-of-week at HH:MM within a given week.
/**
 * @param {number} dayOfWeek
 * @param {string} startHHMM
 * @param {number} weekOffset
 * @param {number} startDayOfWeek
 * @param {number} ms
 * @param {number} epochMs
 */
function periodToSimTime(dayOfWeek, startHHMM, weekOffset, startDayOfWeek, ms, epochMs) {
  const targetDayOffset = ((dayOfWeek - 1) - startDayOfWeek + 7) % 7;
  const dayMs = targetDayOffset * MS_PER_DAY + weekOffset * MS_PER_WEEK;
  const timeMinutes = parseHHMM(startHHMM);
  if (isNaN(timeMinutes)) return null;
  return (dayMs + timeMinutes * 60000) / ms;
}

// Generate a human-readable label for a period.
/** @param {SchedulePeriod} period */
export function periodLabel(period) {
  const days = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const dayName = days[period.dayOfWeek] || `Day${period.dayOfWeek}`;
  return `${dayName} ${period.start}-${period.end}`;
}

// Summarise a weekly pattern into a short string (e.g. "Mon-Fri 09:00-17:00").
/** @param {SchedulePattern} pattern */
export function summarizePattern(pattern) {
  if (!pattern?.periods?.length) return "";
  const days = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  // Group by (start, end, capacity)
  /** @type {Record<string, number[]>} */
  const bySlot = {};
  for (const p of pattern.periods) {
    const key = `${p.start}|${p.end}|${p.capacity}`;
    if (!bySlot[key]) bySlot[key] = [];
    bySlot[key].push(p.dayOfWeek);
  }
  const parts = [];
  for (const [key, dayNums] of Object.entries(bySlot)) {
    dayNums.sort((a, b) => a - b);
    // Collapse consecutive days into ranges
    const ranges = [];
    let rangeStart = dayNums[0];
    let prev = dayNums[0];
    for (let i = 1; i <= dayNums.length; i++) {
      if (i < dayNums.length && dayNums[i] === prev + 1) {
        prev = dayNums[i];
      } else {
        ranges.push(rangeStart === prev ? days[rangeStart] : `${days[rangeStart]}-${days[prev]}`);
        if (i < dayNums.length) { rangeStart = dayNums[i]; prev = dayNums[i]; }
      }
    }
    const [start, end, cap] = key.split("|");
    parts.push(`${ranges.join(",")} ${start}-${end} (${cap})`);
  }
  return parts.join("; ");
}

// Expand a weekly schedule pattern into SHIFT_CHANGE event descriptors.
//
// Returns: { events: Array<{scheduledTime, serverTypeName, newCapacity}>, warnings: string[] }
//
// A pattern value is a headcount for server capacity, so it is read as a whole
// number; an arrival pattern holds a rate, where 8.9 an hour or 0.5 an hour is
// meaningful, and callers pass `whole = false` to keep it exact.
// The caller (buildEngine) wraps each event into the proper FEL event shape and
// merges with manually-defined shiftSchedule events.
/**
 * @param {SchedulePattern} pattern
 * @param {string|null|undefined} epoch
 * @param {number|null} [maxSimTime]
 * @param {string} [timeUnit]
 * @param {boolean} [whole]
 */
export function expandWeeklyPatternToEvents(pattern, epoch, maxSimTime = null, timeUnit = "minutes", whole = true) {
  /** @type {string[]} */
  const warnings = [];
  if (!pattern?.periods?.length) {
    return { events: [], warnings };
  }
  if (epoch == null || epoch === "") {
    warnings.push("schedulePattern requires an epoch (real-world start date) — skipping pattern expansion");
    return { events: [], warnings };
  }
  const ms = UNIT_MS[timeUnit] ?? UNIT_MS.minutes;
  const epochDate = new Date(epoch);
  if (isNaN(epochDate.getTime())) {
    warnings.push("Invalid epoch date for schedulePattern — skipping pattern expansion");
    return { events: [], warnings };
  }

  // Get the day of the week at simulation time 0 (0=Sun, 1=Mon, ... 6=Sat)
  const startDayOfWeek = epochDate.getDay();
  // Convert to our convention: 0=Mon, 1=Tue, ... 6=Sun
  const startDay = startDayOfWeek === 0 ? 6 : startDayOfWeek - 1;

  const defaultCapacity = Math.max(0, patternValue(pattern.defaultCapacity, whole));
  const simWeek = MS_PER_WEEK / ms;
  const simDay = MS_PER_DAY / ms;
  const maxTime = (maxSimTime != null && Number.isFinite(maxSimTime)) ? maxSimTime : Infinity;

  // Phase 1: Generate events from weekly periods
  /** @type {Array<{ time: number, capacity: number }>} */
  const rawEvents = [];

  if (maxTime <= 0) {
    // At time 0 only, generate the initial capacity event
    for (const period of pattern.periods) {
      const startTime = periodToSimTime(period.dayOfWeek, period.start, 0, startDay, ms, epochDate.getTime());
      if (startTime == null) continue;
      if (startTime <= maxTime + 1e-9) {
        rawEvents.push({ time: Math.max(0, startTime), capacity: patternValue(period.capacity, whole) });
        const endTime = periodToSimTime(period.dayOfWeek, period.end, 0, startDay, ms, epochDate.getTime());
        if (endTime != null && endTime <= maxTime + 1e-9) {
          rawEvents.push({ time: Math.max(0, endTime), capacity: defaultCapacity });
        }
      }
    }
    return { events: mergeConsecutive(rawEvents), warnings };
  }

  const maxWeeks = Number.isFinite(maxTime) ? Math.ceil(maxTime / simWeek) + 1 : MAX_WEEKS_CAP;

  for (let week = 0; week < maxWeeks; week++) {
    const weekStart = week * simWeek;
    if (weekStart > maxTime) break;
    for (const period of pattern.periods) {
      const startTime = periodToSimTime(period.dayOfWeek, period.start, week, startDay, ms, epochDate.getTime());
      if (startTime == null) continue;
      if (startTime <= maxTime + 1e-9) {
        rawEvents.push({ time: Math.max(0, startTime), capacity: patternValue(period.capacity, whole) });
        const endTime = periodToSimTime(period.dayOfWeek, period.end, week, startDay, ms, epochDate.getTime());
        if (endTime != null && endTime <= maxTime + 1e-9) {
          rawEvents.push({ time: Math.max(0, endTime), capacity: defaultCapacity });
        }
      }
    }
  }

  // Phase 2: Apply exceptions — strip events on exception dates, inject exception periods
  if (Array.isArray(pattern.exceptions)) {
    for (const exc of pattern.exceptions) {
      const excDayStart = dateToSimDay(exc.date, epoch, timeUnit);
      if (excDayStart == null) {
        warnings.push(`Exception date '${exc.date}' could not be resolved — skipping`);
        continue;
      }
      if (excDayStart > maxTime) continue; // exception is after run end — skip
      // Remove any events within this exception day
      const excEnd = excDayStart + simDay;
      const before = rawEvents.filter(e => e.time < excDayStart || e.time >= excEnd);
      const removed = rawEvents.length - before.length;
      rawEvents.length = 0;
      rawEvents.push(...before);
      // Insert exception periods
      if (Array.isArray(exc.periods)) {
        for (const ep of exc.periods) {
          const startOff = parseHHMM(ep.start);
          const endOff = parseHHMM(ep.end);
          if (isNaN(startOff) || isNaN(endOff)) {
            warnings.push(`Exception date '${exc.date}' has invalid period start/end — skipping period`);
            continue;
          }
          const epStart = excDayStart + startOff * 60000 / ms;
          const epEnd = excDayStart + endOff * 60000 / ms;
          const epCap = patternValue(ep.capacity, whole);
          if (epStart <= maxTime + 1e-9) {
            rawEvents.push({ time: Math.max(0, epStart), capacity: epCap });
          }
          if (epEnd <= maxTime + 1e-9) {
            rawEvents.push({ time: Math.max(0, epEnd), capacity: defaultCapacity });
          }
        }
      }
      if (removed > 0) {
        warnings.push(`Exception date '${exc.date}': overrode ${removed} event(s) from weekly pattern`);
      }
    }
  }

  // Phase 3: Merge consecutive events at the same time (last wins), sort, trim
  const merged = mergeConsecutive(rawEvents);
  const sorted = merged.sort((a, b) => a.time - b.time);
  const trimmed = sorted.filter(e => e.time <= maxTime);

  return { events: trimmed, warnings };
}

// Merge events at the same simulation time — last capacity wins.
/** @param {Array<{ time: number, capacity: number }>} events */
function mergeConsecutive(events) {
  if (!events.length) return [];
  /** @type {Record<string, number>} */
  const grouped = {};
  for (const ev of events) {
    const key = ev.time;
    grouped[key] = ev.capacity; // last wins
  }
  return Object.entries(grouped).map(([t, cap]) => ({ time: Number(t), capacity: cap }));
}

// Get the initial capacity for a server type with a schedule pattern.
// Returns the period capacity if any period covers t=0, or defaultCapacity otherwise.
/**
 * @param {SchedulePattern} pattern
 * @param {string|null|undefined} epoch
 * @param {string} [timeUnit]
 * @param {boolean} [whole] false for a rate, which may be fractional
 */
export function getPatternInitialCapacity(pattern, epoch, timeUnit = "minutes", whole = true) {
  if (!pattern?.periods?.length) return null;
  if (epoch == null || epoch === "") return null;
  const ms = UNIT_MS[timeUnit] ?? UNIT_MS.minutes;
  const epochDate = new Date(epoch);
  if (isNaN(epochDate.getTime())) return null;
  const startDayOfWeek = epochDate.getDay();
  const startDay = startDayOfWeek === 0 ? 6 : startDayOfWeek - 1;

  for (const period of pattern.periods) {
    const startTime = periodToSimTime(period.dayOfWeek, period.start, 0, startDay, ms, epochDate.getTime());
    const endTime = periodToSimTime(period.dayOfWeek, period.end, 0, startDay, ms, epochDate.getTime());
    if (startTime != null && endTime != null) {
      // Check if t=0 falls within [start, end)
      if (startTime <= 1e-9 && endTime > 1e-9) {
        return patternValue(period.capacity, whole);
      }
    }
  }
  return Math.max(0, patternValue(pattern.defaultCapacity, whole));
}

// Resolve a schedule pattern from multiplier mode to absolute capacities.
// Pure function — never mutates the input pattern.
//
// If mode === "multiplier": multiplies each period.capacity and defaultCapacity
// by baseCapacity, rounds to nearest integer, returns a new pattern with mode: "absolute".
// If mode === "absolute" or absent: returns pattern unchanged (identity).
//
// Returns: { pattern: SchedulePattern, warnings: string[] }
/** @param {SchedulePattern} pattern */
export function resolveSchedulePattern(pattern) {
  /** @type {string[]} */
  const warnings = [];
  if (!pattern || pattern.type !== "weekly") {
    return { pattern, warnings };
  }
  const mode = pattern.mode || "absolute";
  if (mode === "absolute") {
    return { pattern, warnings };
  }
  if (mode !== "multiplier") {
    warnings.push(`Unknown schedulePattern mode '${mode}' — treating as absolute`);
    return { pattern, warnings };
  }
  const baseCapacity = Number(pattern.baseCapacity);
  if (!Number.isFinite(baseCapacity) || baseCapacity < 0) {
    warnings.push(`Invalid baseCapacity '${pattern.baseCapacity}' — cannot resolve multiplier pattern`);
    return { pattern, warnings };
  }
  const resolvedPeriods = (pattern.periods || []).map(p => {
    const mult = Number(p.capacity);
    const absCap = Number.isFinite(mult) ? Math.round(baseCapacity * mult) : 0;
    return { ...p, capacity: absCap };
  });
  const resolvedDefault = Number.isFinite(Number(pattern.defaultCapacity))
    ? Math.round(baseCapacity * Number(pattern.defaultCapacity))
    : 0;
  const resolvedExceptions = (pattern.exceptions || []).map(exc => ({
    ...exc,
    periods: (exc.periods || []).map(ep => {
      const mult = Number(ep.capacity);
      const absCap = Number.isFinite(mult) ? Math.round(baseCapacity * mult) : 0;
      return { ...ep, capacity: absCap };
    })
  }));
  return {
    pattern: {
      ...pattern,
      mode: "absolute",
      baseCapacity: undefined,
      defaultCapacity: resolvedDefault,
      periods: resolvedPeriods,
      exceptions: resolvedExceptions
    },
    warnings
  };
}

// Build per-shift period labels from a pattern for utilisation tracking.
// Returns a map of "shift period key" → human-readable label.
/** @param {SchedulePattern} pattern */
export function buildShiftPeriodLabels(pattern) {
  if (!pattern?.periods?.length) return {};
  /** @type {Record<string, string>} */
  const labels = {};
  for (const p of pattern.periods) {
    const key = `${p.dayOfWeek}:${p.start}`;
    labels[key] = periodLabel(p);
  }
  return labels;
}

// ── SchedulePattern-driven B-event/C-event arrival rates ────────────────────
// A weekly schedulePattern can also drive a B-event's arrival rate (or a
// C-event's service rate) — the "SchedulePattern" distribution in
// distributions.js. Unlike server capacity (a headcount, expanded into
// SHIFT_CHANGE events consumed by the FEL), an arrival rate needs to be
// sampled at arbitrary future clock values by the self-chaining B-event, so
// the pattern is compiled ONCE per buildEngine() call into a cyclic,
// Piecewise-equivalent periods list (see getActivePiecewisePeriod's
// cycleLength support) rather than expanded into absolute-time FEL events.

// Convert an hourly arrival rate into the mean inter-arrival time in the
// model's own timeUnit. Exact for Exponential (mean = 1/rate); the standard
// representation of a time-varying-rate Poisson process.
/**
 * @param {number|string} ratePerHour
 * @param {string} [timeUnit]
 * @returns {number|null} null means "closed" — caller must not build an Exponential from this
 */
export function rateToMean(ratePerHour, timeUnit = "minutes") {
  const rate = Number(ratePerHour);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const unitsPerHour = UNIT_MS.hours / (UNIT_MS[timeUnit] ?? UNIT_MS.minutes);
  return unitsPerHour / rate;
}

// Merge contiguous periods sharing the same "state" (both closed, or both
// open with the same mean) into one — so a whole closed stretch (however
// many grid cells it spans) becomes exactly one period. Without this, every
// internal boundary between adjacent closed cells would still fire one
// spurious arrival (sample() only controls delay, never whether the
// *current* firing's effect executes — see distributions.js's
// DISTRIBUTIONS.SchedulePattern.sample for the full explanation), multiplying
// bogus arrivals per closed cell instead of per closed window.
/** @param {Array<{startTime: string, distribution?: {distParams:{mean:string}}, _closed?: boolean}>} periods */
export function collapseSameState(periods) {
  /** @type {typeof periods} */
  const out = [];
  for (const p of periods) {
    const prev = out[out.length - 1];
    const same = prev && (!!prev._closed === !!p._closed) &&
      (p._closed || prev.distribution?.distParams?.mean === p.distribution?.distParams?.mean);
    if (same) continue;
    out.push(p);
  }
  return out;
}

// Compile a weekly schedulePattern into an arrival-rate Piecewise-equivalent
// representation: a sorted, gap-free, cyclic list of periods covering
// [0, cycleLength) in the model's timeUnit, each either an Exponential
// period (rate > 0) or a `_closed: true` sentinel period (rate === 0), with
// all contiguous same-state periods merged (collapseSameState). Reuses
// expandWeeklyPatternToEvents/getPatternInitialCapacity — the same proven
// epoch/day-of-week alignment already used for server shift changes —
// rather than re-deriving week-rotation math for this new caller.
//
// Date exceptions are intentionally NOT applied: a date-specific exception
// cannot be faithfully represented once folded into a cyclic (not
// absolute-sim-time) week. Multiplier mode is also not supported for v1 —
// the grid's cell value is a rate, not a headcount/multiplier pair.
/**
 * @param {SchedulePattern} pattern
 * @param {string|null|undefined} epoch
 * @param {string} [timeUnit]
 */
export function compileArrivalRatePeriods(pattern, epoch, timeUnit = "minutes") {
  /** @type {string[]} */
  const warnings = [];
  if (!pattern?.periods?.length) return { periods: [], cycleLength: null, warnings };
  if (pattern.mode === "multiplier") {
    warnings.push("SchedulePattern arrival distribution does not support multiplier mode — treat as unconfigured");
    return { periods: [], cycleLength: null, warnings };
  }
  const ms = UNIT_MS[timeUnit] ?? UNIT_MS.minutes;
  const cycleLength = MS_PER_WEEK / ms;
  const initialRate = getPatternInitialCapacity(pattern, epoch, timeUnit, false) ?? 0;
  const { events, warnings: pw } = expandWeeklyPatternToEvents(
    { ...pattern, exceptions: undefined }, epoch, cycleLength, timeUnit, false
  );
  warnings.push(...pw);
  const raw = [{ time: 0, capacity: initialRate }, ...events.filter(ev => ev.time > 1e-9)];
  const periods = raw.map(ev => {
    const rate = Math.max(0, Number(ev.capacity) || 0);
    const mean = rateToMean(rate, timeUnit);
    return mean != null
      ? { startTime: String(ev.time), distribution: { dist: "Exponential", distParams: { mean: String(mean) } } }
      : { startTime: String(ev.time), _closed: true };
  });
  return { periods: collapseSameState(periods), cycleLength, warnings };
}

/**
 * Normalise weekly periods after a weekly-grid editor's drag-select "Apply"
 * (capacity `WeeklyPatternEditor` and arrival-rate `WeeklyPatternRateEditor`
 * share the `{dayOfWeek,start,end,capacity}` shape, so they share this).
 *
 * Later periods win: each period overwrites whatever earlier periods cover
 * the same hours on that day (the earlier ones are trimmed or split), so
 * callers pass `[...existing, ...applied]` and re-applying a different value
 * to cells replaces it instead of leaving two overlapping periods (V51).
 * Afterwards, touching or overlapping periods with the same value are merged.
 * Periods whose times don't parse are passed through untouched.
 * @param {Array<{dayOfWeek:number,start:string,end:string,capacity:number}>} periods
 */
export function mergePeriods(periods) {
  /** @param {string} t */
  const toMin = (t) => (t === "24:00" ? 1440 : parseHHMM(t));
  /** @type {Record<number, any[]>} */
  const byDay = {};
  /** @type {any[]} */
  const invalid = [];
  for (const p of periods) {
    const s = toMin(p.start);
    const e = toMin(p.end);
    if (isNaN(s) || isNaN(e) || s >= e) { invalid.push(p); continue; }
    const segs = (byDay[p.dayOfWeek] ||= []);
    // Trim or split every earlier segment that this period overlaps.
    const kept = [];
    for (const seg of segs) {
      if (seg.e <= s || seg.s >= e) { kept.push(seg); continue; }
      if (seg.s < s) kept.push({ ...seg, e: s, end: p.start });
      if (seg.e > e) kept.push({ ...seg, s: e, start: p.end });
    }
    kept.push({ s, e, start: p.start, end: p.end, capacity: p.capacity });
    byDay[p.dayOfWeek] = kept;
  }
  const result = [];
  for (const [dayStr, segs] of Object.entries(byDay)) {
    const day = Number(dayStr);
    segs.sort((a, b) => a.s - b.s);
    const merged = [];
    for (const seg of segs) {
      const last = merged[merged.length - 1];
      if (last && seg.s <= last.e && last.capacity === seg.capacity) {
        if (seg.e > last.e) { last.e = seg.e; last.end = seg.end; }
        continue;
      }
      merged.push({ ...seg });
    }
    result.push(...merged.map(m => ({ dayOfWeek: day, start: m.start, end: m.end, capacity: m.capacity })));
  }
  return [...result, ...invalid];
}
