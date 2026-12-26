// Smart pattern: a trial run of a proposed model, before anything is put into the user's model.
//
// The AI can produce a model that passes the model rules and still does nothing useful (for
// example, customers arrive and nobody is ever served). So the proposal is run once on a copy,
// for a short while, and the result is checked in plain terms. The user's own model is never
// touched, and nothing here is saved.

import { buildEngine } from "../../../engine/index.js";
import { validateModel } from "../../../engine/validation.js";
import { resolveSchedulePattern } from "../../../engine/schedule-pattern.js";
import { simToWall } from "../../../engine/clockUtils.js";
import { describeChanges } from "./smartPatternChanges.js";

const UNIT_MS = { seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000 };
const WEEK_MS = 7 * 86400000;
const TRIAL_SEEDS = [101, 102];
const MAX_CYCLES = 200000;

const hasWeekly = (model) =>
  (model.entityTypes || []).some(e => e?.schedulePattern?.type === "weekly")
  || JSON.stringify(model.bEvents || []).includes("SchedulePattern");

/** How long the trial runs, in the model's own time unit: one week if anything is on a weekly pattern. */
export function trialHorizon(model) {
  if (hasWeekly(model)) return WEEK_MS / (UNIT_MS[model.timeUnit] || UNIT_MS.minutes);
  return 1000;
}

const toMinutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Is anyone on shift (capacity above zero) at this wall-clock moment, under a weekly pattern? */
export function onShiftAt(pattern, date) {
  const { pattern: p } = resolveSchedulePattern(pattern);
  const day = date.getDay() === 0 ? 7 : date.getDay(); // 1 = Monday ... 7 = Sunday
  const minute = date.getHours() * 60 + date.getMinutes();
  let found = null;
  for (const period of p.periods || []) {
    const start = toMinutes(period.start);
    const end = toMinutes(period.end);
    if (start == null || end == null) continue;
    const d = Number(period.dayOfWeek);
    const inside = end > start
      ? d === day && minute >= start && minute < end
      : (d === day && minute >= start) || (d === (day === 1 ? 7 : day - 1) && minute < end); // runs past midnight
    if (inside) found = Number(period.capacity);
  }
  if (found == null) found = Number(p.defaultCapacity ?? 0);
  return found > 0;
}

// A service is recorded against the first staff type only, so a rule that seizes several at once
// (COSEIZE) is looked up here: the other staff it takes started at the same moment.
const effectText = (effect) => (Array.isArray(effect) ? effect.join(" ") : String(effect || ""));
function coSeizedWith(model, type) {
  const together = new Set([type]);
  let plainUse = false;
  for (const rule of model.cEvents || []) {
    const text = effectText(rule.effect);
    const co = /COSEIZE\(\s*[^,)]+,([^)]*)\)/i.exec(text);
    if (co) {
      const types = co[1].split(",").map(t => t.replace(/:\d+\s*$/, "").trim()).filter(Boolean);
      if (types[0] === type) types.forEach(t => together.add(t));
    } else if (new RegExp(`ASSIGN\\([^)]*,\\s*${type.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[,)]`, "i").test(text)) {
      plainUse = true;
    }
  }
  // If the same staff type also starts services on its own, it can't be said which this one was.
  return plainUse ? new Set([type]) : together;
}

/**
 * Services that started at a moment the staff type had nobody on shift.
 * @returns {{ type: string, started: number, outside: number }[]}
 */
export function servicesOutsideShifts(model, entities) {
  const out = [];
  if (!model.epoch) return out;
  const unit = model.timeUnit || "minutes";
  const shifted = (model.entityTypes || []).filter(e => e.role === "server" && e.schedulePattern?.type === "weekly");
  const tally = new Map(shifted.map(t => [t.name, { type: t.name, started: 0, outside: 0 }]));
  for (const entity of entities || []) {
    for (const stage of entity.stages || []) {
      if (typeof stage.serviceStartedAt !== "number" || !stage.serverType) continue;
      const wall = simToWall(stage.serviceStartedAt, model.epoch, unit);
      if (!wall) continue;
      for (const name of coSeizedWith(model, stage.serverType)) {
        const row = tally.get(name);
        if (!row) continue;
        row.started += 1;
        if (!onShiftAt(shifted.find(t => t.name === name).schedulePattern, wall)) row.outside += 1;
      }
    }
  }
  return [...tally.values()].filter(r => r.started > 0 || shifted.some(t => t.name === r.type)).map(r => r);
}

const names = (list) => list.map(x => x.name);

/**
 * Check a proposed model. Returns plain-words findings; `blocking` is true when the proposal
 * should not be offered for Apply.
 * @param {Record<string, any>} before
 * @param {Record<string, any>} after
 * @param {{ run?: (model: any, seed: number, horizon: number) => any }} [options]
 */
export function checkProposal(before, after, options = {}) {
  const findings = [];
  const add = (level, title, text) => findings.push({ level, title, text });
  const changes = describeChanges(before, after);

  // 1. The model rules.
  const rules = validateModel(after);
  if (rules.errors?.length) {
    add("error", "Model rules", `${rules.errors.length} problem${rules.errors.length === 1 ? "" : "s"}: ${rules.errors.slice(0, 3).map(e => e.message).join(" ")}`);
  } else {
    add("ok", "Model rules", rules.warnings?.length ? `Passes, with ${rules.warnings.length} warning${rules.warnings.length === 1 ? "" : "s"}.` : "Passes.");
    for (const w of (rules.warnings || []).slice(0, 3)) add("warn", "Warning", w.message);
  }
  // 2. Anything removed is said out loud.
  if (changes.removed.length) {
    add("warn", "Removes things", `This would remove ${names(changes.removed).join(", ")}. You didn't necessarily ask for that.`);
  }
  if (rules.errors?.length) return { findings, blocking: true, stats: null, changes };

  // 3. The trial run.
  const horizon = trialHorizon(after);
  const run = options.run || defaultRun;
  const results = [];
  try {
    for (const seed of TRIAL_SEEDS) results.push(run(after, seed, horizon));
  } catch (err) {
    add("error", "Trial run", `The trial run failed: ${err?.message || err}`);
    return { findings, blocking: true, stats: null, changes };
  }

  const sum = (pick) => results.reduce((n, r) => n + (Number(pick(r)) || 0), 0);
  const arrived = sum(r => r.summary?.total);
  const served = sum(r => r.summary?.served);
  const reneged = sum(r => r.summary?.reneged);
  const balked = sum(r => r.summary?.balked);
  const cut = results.some(r => r.cycleLimitReached || r.summary?.cycleLimitReached);
  const unstable = results.some(r => r.phaseCTruncated || r.summary?.phaseCTruncated);
  const stats = { arrived, served, reneged, balked, runs: results.length, horizon };

  if (unstable) {
    add("error", "Trial run", "The model got stuck repeating a rule, so its results can't be trusted.");
  } else if (arrived > 0 && served === 0) {
    add("error", "Nobody was served", `${arrived} customers arrived in the trial and none were served. The model would run, but not do its job.`);
  } else {
    add("ok", "Trial run", `${served} of ${arrived} customers served over ${results.length} short trial runs${cut ? " (stopped early to keep the check quick)" : ""}.`);
  }

  // 4. Is every new or changed staff type used?
  if (!unstable && arrived > 0 && served > 0) {
    const touched = new Set([...changes.added, ...changes.changed].filter(c => c.section === "entityTypes").map(c => c.name));
    for (const type of after.entityTypes || []) {
      if (type.role !== "server" || !touched.has(type.name)) continue;
      const busy = results.reduce((s, r) => s + (r.summary?.perResource?.[type.name]?.utilisation || 0), 0) / results.length;
      if (!(busy > 0)) add("warn", `${type.name} did no work`, `${type.name} was never busy in the trial. It may be closed when customers arrive, or never asked for.`);
    }
    // Giving up and turning people away: if it was asked for, some should show.
    const queuesTouched = [...changes.added, ...changes.changed].filter(c => c.section === "queues").map(c => c.name);
    for (const q of (after.queues || []).filter(q => queuesTouched.includes(q.name))) {
      if (q.renegeDist && reneged === 0) add("warn", "Nobody gave up", `No one gave up waiting in ${q.name} during the trial. That is fine if the wait is short, but check the time.`);
      if ((q.balkCondition || q.balkProbability) && balked === 0) add("warn", "Nobody was turned away", `No one was turned away from ${q.name} in the trial. Check the limit.`);
    }
  }

  // 5. Do services start only when staff are on shift?
  if (!unstable && after.epoch) {
    const entities = results.flatMap(r => r.entities || []);
    for (const row of servicesOutsideShifts(after, entities)) {
      if (!row.started) continue;
      if (row.outside > 0) add("error", "Services outside shift hours", `${row.outside} of ${row.started} ${row.type} services started when nobody from ${row.type} was on shift.`);
      else add("ok", "Shift hours", `All ${row.started} ${row.type} services started during a shift.`);
    }
  }

  const blocking = findings.some(f => f.level === "error");
  return { findings, blocking, stats, changes };
}

function defaultRun(model, seed, horizon) {
  const eng = buildEngine(model, seed, 0, horizon, null, MAX_CYCLES, 5000);
  eng.runAll();
  const result = eng.buildResult();
  return { ...result, entities: eng.getEntitySummary() };
}
