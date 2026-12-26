// weeklyPatternTools — quick-entry helpers for the weekly pattern editor.
// Pure functions, no React. Days are numbered 1 (Mon) to 7 (Sun), as in a
// pattern's `dayOfWeek`. Values are kept exactly as typed (a rate may be 8.9).

import { mergePeriods } from "../../engine/schedule-pattern.js";

export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const FULL_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const WEEKDAYS = [1, 2, 3, 4, 5];
export const WEEKEND = [6, 7];

const hh = (h) => `${String(h).padStart(2, "0")}:00`;

/** Hourly values (24 numbers, null = no period) for one day of a pattern. */
export function dayToHourly(periods, day) {
  const out = Array(24).fill(null);
  for (const p of periods || []) {
    if (p.dayOfWeek !== day) continue;
    const s = parseInt(p.start, 10);
    const e = p.end === "24:00" || p.end === "23:59" ? 24 : parseInt(p.end, 10);
    for (let h = s; h < e && h < 24; h++) out[h] = p.capacity;
  }
  return out;
}

/** Hourly values to periods for one day; equal neighbouring hours are joined later by mergePeriods. */
function hourlyToDayPeriods(hourly, day) {
  const periods = [];
  hourly.forEach((cap, h) => {
    if (cap === null || cap === undefined) return;
    periods.push({ dayOfWeek: day, start: hh(h), end: hh(h + 1), capacity: cap });
  });
  return periods;
}

/** Replace the given days of a pattern's periods with hourly values. `byDay` is { [day]: number[24] }. */
export function setDays(periods, byDay) {
  const days = Object.keys(byDay).map(Number);
  const kept = (periods || []).filter(p => !days.includes(p.dayOfWeek));
  const added = days.flatMap(d => hourlyToDayPeriods(byDay[d], d));
  return mergePeriods([...kept, ...added]);
}

/** Copy one day's periods onto other days, replacing whatever those days held. */
export function copyDay(periods, fromDay, toDays) {
  const hourly = dayToHourly(periods, fromDay);
  const targets = toDays.filter(d => d !== fromDay);
  const byDay = {};
  for (const d of targets) byDay[d] = hourly;
  return setDays(periods, byDay);
}

/**
 * Parse text pasted from a spreadsheet. Accepts one column of 24 values (one
 * day), or 24 rows by up to 7 columns (Mon..Sun). A header row of day names
 * and a first column of hour labels (0-23 or 00:00) are recognised and skipped.
 * Cells are separated by tabs, commas, semicolons or spaces.
 * Returns { columns: number[][], error?: string } with 24 values per column.
 */
export function parseHourlyTable(text) {
  const lines = String(text ?? "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return { columns: [], error: "Nothing to paste." };
  let rows = lines.map(l => l.split(/[\t,;\s]+/).filter(c => c !== ""));
  if (rows[0].some(c => DAY_NAMES.some(d => c.toLowerCase().startsWith(d.toLowerCase())))) rows = rows.slice(1);
  if (rows.length !== 24) return { columns: [], error: `Expected 24 hourly rows, found ${rows.length}.` };
  // A first column of hour labels (0 to 23, or 00:00 to 23:00) is skipped when more columns follow it.
  const hourLabel = (cell, i) => (/^\d{1,2}:00$/.test(cell) ? parseInt(cell, 10) === i : cell !== "" && Number(cell) === i);
  if (rows.every((r, i) => r.length > 1 && hourLabel(r[0], i))) rows = rows.map(r => r.slice(1));
  const width = rows[0].length;
  if (width < 1 || width > 7 || rows.some(r => r.length !== width)) {
    return { columns: [], error: "Each row needs the same number of values, one to seven (Monday to Sunday)." };
  }
  const columns = [];
  for (let c = 0; c < width; c++) {
    const col = [];
    for (let r = 0; r < 24; r++) {
      const raw = rows[r][c];
      const n = Number(raw);
      if (raw === "" || !Number.isFinite(n) || n < 0) return { columns: [], error: `"${raw}" (hour ${r}) is not a number of zero or more.` };
      col.push(n);
    }
    columns.push(col);
  }
  return { columns };
}

/**
 * Apply parsed columns to a pattern. One column fills every day in `toDays`;
 * several columns fill Monday onward, one per column.
 */
export function applyHourlyColumns(periods, columns, toDays) {
  const byDay = {};
  if (columns.length === 1) {
    for (const d of toDays) byDay[d] = columns[0];
  } else {
    columns.forEach((col, i) => { byDay[i + 1] = col; });
  }
  return setDays(periods, byDay);
}

/**
 * Multiply a pattern's values. Staff are whole people, so they are rounded;
 * arrival rates keep two decimals. Off-window default is scaled the same way.
 */
export function scalePattern(entry, factor, whole) {
  const f = Number.isFinite(Number(factor)) && Number(factor) >= 0 ? Number(factor) : 1;
  const sc = (v) => (whole ? Math.round(Number(v) * f) : Math.round(Number(v) * f * 100) / 100);
  return {
    defaultCapacity: sc(entry.defaultCapacity ?? 0),
    periods: mergePeriods((entry.periods || []).map(p => ({ ...p, capacity: sc(p.capacity) }))),
  };
}
