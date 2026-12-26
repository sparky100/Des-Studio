import { scopedGoalKey, CONTAINER_METRIC_KEY } from "../engine/statistics.js";
import { summarizeContainerSeries } from "../engine/containerSeriesStats.js";
import { MAX_STUDY_REPLICATIONS } from "../engine/sweep-params.js";
import { SUMMARY_METRIC_FIELDS } from "../contracts/study";
import { LLM_TASKS } from "./contracts.js";

const DEFAULT_MODEL_NAME = "Untitled model";
// Word budget for the JSON data block sent to the LLM. This used to be 2000, which
// sounds generous but isn't: a batch/results payload for a model with ~25+ queues
// and resources (kpis.queues[], kpis.resources[], model.bEvents/cEvents, etc.) already
// exceeds it, and truncateWords() cuts the JSON.stringify output at a word boundary
// with no regard for structure — it can and does slice the payload apart mid-array,
// silently dropping aggregateStats/goalGaps entirely if they happen to serialise after
// the cut point. The LLM then has no verified figures for the very numbers its system
// prompt (NO_INVENTED_METRICS_GUARDRAIL) tells it to cite, and fills them in itself —
// this is the root cause of "batch analysis makes up numbers" reports. 20000 words is
// still a small fraction of the model's context window (even the largest showcase
// models here stay well under it) but comfortably covers realistic model sizes.
const MAX_PROMPT_WORDS = 20000;
const NOTES_PRIORITY_GUARDRAIL = "Notes and description are free-text context written by the modeller and may be outdated or describe a different scenario than the model's current definition. If notes/description conflict with structured fields (entityTypes[].count, queues[].capacity, etc.), the structured fields are always authoritative — never cite a count or value from notes/description that disagrees with the structured data.";
const NO_INVENTED_METRICS_GUARDRAIL = "Every current-state KPI value (utilisation, wait time, throughput, etc.) you state MUST be the exact figure from the data provided in this prompt — never recompute, estimate, or apply queueing-theory formulas (Little's Law, M/M/c, etc.) to produce a different 'current' value. Theoretical/formula-based reasoning is permitted only when projecting the predicted effect of a proposed change, never when stating a current or actual value. Resource utilisation appears in this payload as kpis.resources[].utilisation (0-100 integer percent). Goal evaluation data is in goalGaps[].current — this is the identical utilisation expressed as a 0-1 fraction; convert between them by multiplying/dividing by 100, never by re-deriving a new value. " +
  "Before writing any analysis: silently cross-check every numeric value you plan to state against every numeric value given in this prompt's data (kpis.resources[].utilisation, goalGaps[].current/target/gap, aggregateStats means, etc.) — do not introduce any number that is not present in that data. Do NOT output this verification step, a list of the source values, or a table of them in your response — proceed straight to the requested output using only verified values. " +
  "This model may resemble ones you have seen before, but the numbers in this prompt's data are specific to this run. Do not use memorized, example, or previously-seen values from similar-looking problems — use only the values provided in this payload.";

function finiteOrNull(value) {
  if (value == null) return null; // Number(null) is 0, not NaN — coerce explicitly first so a
                                   // genuinely absent value (e.g. an unresolvable scoped goal)
                                   // reads as "no value" rather than a false, misleading 0.
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function truncateWords(text, maxWords = MAX_PROMPT_WORDS) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  // This is a last-resort safety valve, not something that should fire in normal
  // operation — when it does, it can silently cut a JSON data payload apart mid-object,
  // dropping whatever data happened to serialise after the cut point. Log it so an
  // unexpectedly large model/result set shows up in the console instead of surfacing
  // only as "the AI made up a number" with no trace of why.
  console.warn(`[llm/prompts] Prompt payload truncated at ${maxWords} words (was ${words.length}) — some structured data was dropped before it reached the model.`);
  return `${words.slice(0, maxWords).join(" ")} ...`;
}

function getSummary(results = {}) {
  return results.summary || results.results?.summary || {};
}

function extractQueues(model = {}, results = {}) {
  const summary = getSummary(results);
  const queues = Array.isArray(model.queues) ? model.queues : [];
  const waitDist = results.waitDist || {};
  const perQueue = results.perQueue || {};

  if (!queues.length) {
    return [{
      name: "Overall",
      meanWait: finiteOrNull(summary.avgWait),
      maxWait: finiteOrNull(summary.maxWait),
      p95: null,
      p99: null,
      renegeRate: summary.total ? finiteOrNull((summary.reneged || 0) / summary.total) : null,
      blockingCount: null,
      balkCount: null,
    }];
  }

    return queues.map(queue => {
      const qName = queue.name || queue.id || "Queue";
      const wd = waitDist[qName] || {};
      const pq = perQueue[qName] || {};
      const entry = {
        name: qName,
        discipline: queue.discipline || "FIFO",
        capacity: queue.capacity ?? null,
        customerType: queue.customerType || null,
        overflowDestination: queue.overflowDestination || undefined,
        meanWait: finiteOrNull(wd.mean),
        maxWait: finiteOrNull(summary.maxWait),
        p50: finiteOrNull(wd.p50),
        p90: finiteOrNull(wd.p90),
        p95: finiteOrNull(wd.p95),
        p99: finiteOrNull(wd.p99),
        nServed: finiteOrNull(wd.n),
        renegeRate: summary.total ? finiteOrNull((summary.reneged || 0) / summary.total) : null,
        blockingCount: finiteOrNull(pq.blockingCount),
        balkCount: finiteOrNull(pq.balkCount),
      };
      // F11.2 — balking/reneging are queue-scoped fields, surfaced here for the LLM digest.
      if (queue.balkCondition) entry.balkMode = "condition";
      else if (queue.balkProbability != null) entry.balkMode = `probability:${queue.balkProbability}`;
      if (queue.renegeDist) entry.renegeDist = queue.renegeDist;
      return entry;
    });
}

function extractResources(model = {}, summary = {}) {
  const servers = (model.entityTypes || []).filter(entity => entity.role === "server");
  return servers.map(server => {
    const pr = summary.perResource?.[server.name];
    const result = {
      name: server.name || server.id || "Server",
      count: finiteOrNull(server.count),
      utilisation: (() => { const v = pr?.calendarUtilisation ?? pr?.utilisation ?? summary.resourceUtilisation?.[server.name] ?? summary.utilisation; return Number.isFinite(v) ? Math.round(v * 100) : null; })(),
      busyCount: finiteOrNull(pr?.busyCount ?? summary.busyCount),
      idleCount: finiteOrNull(pr?.idleCount),
      totalServers: finiteOrNull(pr?.total),
    };
    if (pr?.skillUtil && Object.keys(pr.skillUtil).length > 0) {
      result.skillUtil = Object.fromEntries(
        Object.entries(pr.skillUtil).map(([skill, util]) => [skill, Number.isFinite(util) ? Math.round(util * 100) : null])
      );
    }
    if (server.mtbfDist) {
      result.failureModel = {
        mtbfDist: server.mtbfDist,
        mtbfParams: server.mtbfDistParams || {},
        mttrDist: server.mttrDist || null,
        mttrParams: server.mttrDistParams || {},
        failureScope: server.failureScope || "unit",
      };
    }
    if (Array.isArray(server.shiftSchedule) && server.shiftSchedule.length > 0) {
      result.shiftSchedule = `${server.shiftSchedule.length} period(s)`;
      result.shiftWindows = server.shiftSchedule.map(p => ({
        time: parseInt(p.time, 10) || 0,
        capacity: parseInt(p.capacity, 10) || 1,
      }));
    }
    if (server.schedulePattern?.type === "weekly") {
      const days = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
      const mode = server.schedulePattern.mode || "absolute";
      const periodSummaries = (server.schedulePattern.periods || []).map(p =>
        mode === "multiplier"
          ? `${days[p.dayOfWeek] || p.dayOfWeek} ${p.start}-${p.end} (${Math.round(p.capacity * 100)}%)`
          : `${days[p.dayOfWeek] || p.dayOfWeek} ${p.start}-${p.end} (cap ${p.capacity})`
      );
      result.schedulePattern = {
        type: "weekly",
        mode,
        periodCount: (server.schedulePattern.periods || []).length,
        summary: periodSummaries.length ? periodSummaries.join("; ") : "No periods defined",
      };
      if (mode === "multiplier") {
        result.schedulePattern.baseCapacity = server.schedulePattern.baseCapacity;
      }
      if (pr?.scheduleAdherence != null) {
        result.scheduleAdherence = Math.round(pr.scheduleAdherence * 100);
      }
    }
    return result;
  });
}

// Shared by buildKpis() and the prompts that bypass it (buildPlanRefinementPrompt,
// buildReportRecommendationsPrompt) — merges capacity/initialLevel from the model's
// containerTypes into the run's summary.containerLevels, and, when the run
// recorded a time series, an `overTime` digest per container (trough and when,
// first time empty, times emptied, % of run empty, early/late mean, and a
// ~20-point level profile — see engine/containerSeriesStats.js). Returns null
// when the run has no container data at all.
function extractContainerLevels(model = {}, summary = {}, timeSeries = null) {
  const overTime = summarizeContainerSeries(timeSeries) || {};
  const ids = [...new Set([...Object.keys(summary.containerLevels || {}), ...Object.keys(overTime)])];
  if (!ids.length) return null;
  const containerMeta = Object.fromEntries((model.containerTypes || []).map(ct => [ct.id, ct]));
  return Object.fromEntries(
    ids.map(id => [
      id,
      {
        ...(summary.containerLevels?.[id] || {}),
        capacity: containerMeta[id]?.capacity ?? null,
        initialLevel: containerMeta[id]?.initialLevel ?? null,
        ...(overTime[id] ? { overTime: overTime[id] } : {}),
      },
    ])
  );
}

// Tells the model how to read containerLevels[*].overTime. Attached alongside
// containerLevels whenever any container carries an over-time digest.
export const CONTAINER_OVER_TIME_NOTE =
  "containerLevels[*].overTime is derived from the level recorded at each time-series sample " +
  "(the mean across replications for a batch run). trough is the lowest level and when it occurred; " +
  "firstEmptyAt / timesEmptied / pctTimeEmpty describe when the container sat at zero; earlyMean vs lateMean " +
  "(first vs last 20% of samples) shows whether it is being drawn down or building up; profile lists equal time " +
  "buckets with each bucket's minimum and closing level. For a stock that activities DRAIN from, time at zero " +
  "means a stockout (unmet demand) — cite these figures rather than inferring stockouts from min/avg alone.";

function hasOverTime(containerLevels) {
  return !!containerLevels && Object.values(containerLevels).some(c => c?.overTime);
}

// Builds a { resourceName: utilisationPercent } map from buildKpis().resources, for use
// with correctUtilisationFigures() — the LLM is told the real numbers but sometimes
// recomputes its own (via queueing-theory reasoning) instead of citing them verbatim.
export function buildUtilisationMap(kpisResources = []) {
  const map = {};
  for (const r of kpisResources) {
    if (r?.name && r.utilisation != null) map[r.name] = r.utilisation;
  }
  return map;
}

// Deterministically overwrites any "<resource name> ... utilisation ... NN%" figure
// in LLM-generated text with the verified value from utilisationMap, since prose
// guardrails alone don't reliably stop the model from restating a recomputed number.
export function correctUtilisationFigures(text, utilisationMap = {}) {
  if (typeof text !== "string" || !text) return text;
  let corrected = text;
  for (const [name, pct] of Object.entries(utilisationMap)) {
    if (!name || pct == null) continue;
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(${escapedName}[^%]{0,40}?utilisation[^%]{0,20}?)(\\d{1,3}(?:\\.\\d+)?)%`, "gi");
    corrected = corrected.replace(re, (_match, prefix) => `${prefix}${Math.round(pct)}%`);
    // Fix Goal Status lines: "DNO Field Crew utilisation < 80%: current = 89%"
    const currentRe = new RegExp(`(${escapedName}[^=]{0,80}?current\\s*=\\s*)(\\d{1,3}(?:\\.\\d+)?)%`, "gi");
    corrected = corrected.replace(currentRe, (_match, prefix) => `${prefix}${Math.round(pct)}%`);
    // Fix reversed phrasing: "<name> ... at NN% utilisation" (number stated BEFORE the
    // word "utilisation" — the LLM's actual preferred phrasing in practice, e.g.
    // "PET-CT Scanner emerging as the binding bottleneck at 89% utilisation").
    const reversedRe = new RegExp(`(${escapedName}[^%]{0,60}?)(\\d{1,3}(?:\\.\\d+)?)(%[^a-zA-Z]{0,10}utilisation)`, "gi");
    corrected = corrected.replace(reversedRe, (_match, prefix, _oldNum, suffix) => `${prefix}${Math.round(pct)}${suffix}`);
  }
  return corrected;
}

// Deterministically overwrites a suggestion's `constraint`/`goalImpact` fields when its
// change.target matches a real goal's scope, instead of pattern-patching the LLM's own
// prose. Both fields are meant to restate facts that are already fully known
// (goalGaps[].label/current/target/met) — there is no reason to trust free-text
// generation for them, and `correctUtilisationFigures` can only ever detect/repair a
// *current-value* mention, never a corrupted *goal threshold* (e.g. the LLM substituting
// the current value in place of the goal's target, "under 64%" instead of "under 85%").
// Falls back to leaving the LLM's own text untouched when no matching goal is found (e.g.
// a suggestion about a parameter with no goal attached) — callers should still run
// correctUtilisationFigures over the result as a second-line defense in that case.
export function correctSuggestionGoalFields(suggestion, goalGaps = []) {
  if (!suggestion?.change?.target || !Array.isArray(goalGaps) || !goalGaps.length) return suggestion;
  const targetName = String(suggestion.change.target).trim().toLowerCase();
  const goal = goalGaps.find(g => g?.scope?.name && String(g.scope.name).trim().toLowerCase() === targetName);
  if (!goal || goal.current == null || goal.target == null) return suggestion;

  const isPercent = goal.metric === "resource.utilisation";
  const formatValue = (v) => isPercent ? `${Math.round(v * 100)}%` : `${v}`;
  const constraint = `${suggestion.change.target} ${isPercent ? "utilisation" : goal.metric} = ${formatValue(goal.current)} (goal: ${goal.operator} ${formatValue(goal.target)})`;
  const goalImpact = `${goal.label}: ${goal.met ? "MET" : "MISSED"}`;

  return { ...suggestion, constraint, goalImpact };
}

function extractOutcomes(summary = {}) {
  const outcomes = summary.outcomes && typeof summary.outcomes === "object"
    ? summary.outcomes
    : {};
  const rows = Object.entries(outcomes)
    .map(([routeId, outcome]) => ({
      routeId,
      routeLabel: outcome.routeLabel || routeId,
      status: outcome.status || null,
      endedBy: outcome.endedBy || null,
      count: finiteOrNull(outcome.count),
      avgWait: finiteOrNull(outcome.avgWait),
      avgSojourn: finiteOrNull(outcome.avgSojourn),
    }))
    .filter(row => row.count != null && row.count > 0)
    .sort((a, b) => b.count - a.count || a.routeLabel.localeCompare(b.routeLabel));
  return rows.length ? rows : undefined;
}

const JOURNEY_PATH_LEGEND =
  "Path format: queues/sections visited in order → completion label. " +
  "Named labels (e.g. 'Discharged', 'ExitA') = explicit named outcome. " +
  "'Reneged' = entity left before being served (abandoned or timed out). " +
  "'Incomplete' = entity was still in the system when the simulation ended — " +
  "these highlight where demand outstripped capacity or where bottlenecks caused entities to get stuck. " +
  "A path with no terminal label = generic completion with no named outcome (entity finished but was not routed to a named exit).";

function extractJourneyDigest(results, model = {}) {
  const summary = results?.summary || {};
  const out = {};

  const qj = summary.queueJourneys;
  if (qj && typeof qj === "object") {
    const rows = Object.entries(qj)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    const total = rows.reduce((s, [, c]) => s + c, 0);
    if (rows.length) {
      out.topQueuePaths = rows.map(([path, count]) => ({
        path,
        count,
        pct: total > 0 ? Math.round(count / total * 100) : 0,
      }));
      out.pathLegend = JOURNEY_PATH_LEGEND;
    }
  }

  const sj = summary.journeys;
  const sectionById = {};
  for (const s of model.sections || []) sectionById[s.id] = s.name || s.id;
  if (sj && typeof sj === "object" && Object.keys(sj).length) {
    const rows = Object.entries(sj)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    const total = rows.reduce((s, [, c]) => s + c, 0);
    if (rows.length) {
      out.topSectionPaths = rows.map(([key, count]) => ({
        path: key.split("→").map(id => sectionById[id] || id).join("→"),
        count,
        pct: total > 0 ? Math.round(count / total * 100) : 0,
      }));
      if (!out.pathLegend) out.pathLegend = JOURNEY_PATH_LEGEND;
    }
  }

  return Object.keys(out).length ? out : undefined;
}

function extractExperiment(experimentConfig = {}) {
  return {
    warmup: experimentConfig.warmupPeriod ?? experimentConfig.warmup ?? 0,
    runDuration: experimentConfig.maxSimTime ?? experimentConfig.runDuration ?? null,
    replications: experimentConfig.replications ?? 1,
    seed: experimentConfig.seed ?? null,
    terminationMode: experimentConfig.terminationMode ?? "time",
  };
}

function extractBEvents(model = {}, results = {}) {
  const bEvents = model.bEvents || [];
  if (!bEvents.length) return undefined;
  const eventCounts = results.snap?.eventCounts || {};
  const queues = model.queues || [];
  return bEvents.map(ev => {
    const effects = Array.isArray(ev.effect) ? ev.effect : (ev.effect ? [ev.effect] : []);
    const effectTypes = [...new Set(
      effects.map(e => String(e).match(/^\w+/)?.[0]?.toUpperCase()).filter(Boolean)
    )];
    const hasCond = Array.isArray(ev.routing) && ev.routing.length > 0;
    const hasProb = Array.isArray(ev.probabilisticRouting) && ev.probabilisticRouting.length > 0;
    // A bare defaultQueueName with no routing[]/probabilisticRouting[] is INERT — the
    // engine only consults defaultQueueName as a fallback inside the routing[] block
    // (see fireBEvent in src/engine/phases.js). Never label this "fixed" routing: that
    // implies it moves the entity, and it does not — the entity is left stuck forever.
    const routingType = hasProb ? "probabilistic" : hasCond ? "conditional"
      : ev.defaultQueueName ? "BROKEN — defaultQueueName with no routing[]/probabilisticRouting[] does nothing"
      : "none";
    const entry = {
      name: ev.name || ev.id || "Event",
      effectTypes: effectTypes.length ? effectTypes : ["(none)"],
      routing: routingType,
    };
    if (ev.defaultQueueName) entry.defaultQueue = ev.defaultQueueName;
    // F11.2 — balking is configured on the target queue, not the B-event; fall back to the
    // legacy B-event field only for pre-migration models that haven't gone through norm() yet.
    const arriveMatch = effects.map(e => String(e).match(/^ARRIVE\(([^,)]+)(?:\s*,\s*([^,)]+))?\)/i)).find(Boolean);
    const targetQueueName = arriveMatch ? (arriveMatch[2]?.trim() || (arriveMatch[1].trim() + "Queue")) : null;
    const targetQueue = targetQueueName
      ? queues.find(q => (q.name || "").trim().toLowerCase() === targetQueueName.trim().toLowerCase())
      : null;
    if (targetQueue?.balkCondition || ev.balkCondition) entry.balkMode = "condition";
    else if (targetQueue?.balkProbability != null) entry.balkMode = `probability:${targetQueue.balkProbability}`;
    else if (ev.balkProbability != null) entry.balkMode = `probability:${ev.balkProbability}`;
    if (ev.loopConfig?.maxLoopCount) {
      entry.loopGuard = `max ${ev.loopConfig.maxLoopCount}x${ev.loopConfig.exitQueueName ? ` → ${ev.loopConfig.exitQueueName}` : ""}`;
    }
    if (Array.isArray(ev.schedules) && ev.schedules.length > 0) {
      entry.arrivalStreams = ev.schedules.length;
      if (ev.schedules.some(s => s.isRenege)) entry.hasReneging = true;
      // ADR-016: timetable rows live in model_schedules, not inline.
      // externalSchedule: true → the bEvent uses a named schedule (scheduleRef UUID).
      // The rows are resolved at run-time from the selected model_schedule record.
      // inlineRows: true → legacy format; rows are still embedded in model JSON
      //   (user should migrate via the Schedules tab "Move to a named schedule" banner).
      const externalCount = ev.schedules.filter(s => s.scheduleRef && (!Array.isArray(s.rows) || s.rows.length === 0)).length;
      const inlineCount = ev.schedules.filter(s => Array.isArray(s.rows) && s.rows.length > 0 && !s.scheduleRef).length;
      if (externalCount > 0) entry.externalSchedule = true;
      if (inlineCount > 0) entry.inlineRows = true;
      // Include inter-arrival distribution so the LLM can suggest specific numeric param changes.
      // Only populated for single-stream events where the target is unambiguous.
      if (ev.schedules.length === 1) {
        const s = ev.schedules[0];
        if (s.dist && s.dist !== "schedule") {
          entry.dist = s.dist;
          entry.distParams = s.distParams || {};
        }
      }
    }
    if (eventCounts[ev.id]) entry.fireCount = eventCounts[ev.id];
    return entry;
  });
}

function extractCEvents(model = {}, results = {}) {
  const cEvents = model.cEvents || [];
  if (!cEvents.length) return undefined;
  const activityCounts = results.summary?.activityCounts || {};
  return cEvents.map(ev => {
    const effects = Array.isArray(ev.effect) ? ev.effect : (ev.effect ? [ev.effect] : []);
    const effectTypes = [...new Set(
      effects.map(e => String(e).match(/^\w+/)?.[0]?.toUpperCase()).filter(Boolean)
    )];
    const delayMatch = effects.map(e => typeof e === "string" ? e.match(/^DELAY\(([^)]+)\)/i) : null).find(Boolean);
    const entry = {
      name: ev.name || ev.id || "Event",
      effectTypes: effectTypes.length ? effectTypes : ["(none)"],
    };
    if (delayMatch) {
      // Delay activities: no resource claimed — flag explicitly so the LLM understands
      entry.activityType = "delay";
      entry.delayQueue = delayMatch[1].trim();
    }
    if (ev.priority != null) entry.priority = ev.priority;
    // Include service distribution so the LLM can suggest specific numeric param changes.
    // Only populated for single-schedule events where the target is unambiguous.
    const cScheds = ev.cSchedules || [];
    if (cScheds.length === 1 && cScheds[0].dist) {
      entry.dist = cScheds[0].dist;
      entry.distParams = cScheds[0].distParams || {};
    }
    if (activityCounts[ev.id]) entry.fireCount = activityCounts[ev.id].count;
    return entry;
  });
}

/**
 * Build a compact sections digest for LLM prompts.
 * Only included for large models (≥8 queues or ≥3 stages) or when sections
 * are already configured — small single-stage models don't need sections context.
 * Resolves queue IDs to names and notes if entry/exit queues are unset.
 */
function buildSectionsDigest(model = {}) {
  const sections = model.sections || [];
  const numQueues = (model.queues || []).length;
  const isLargeModel = numQueues >= 8 || sections.length >= 3;

  // Only include sections context for large or already-sectioned models
  if (!sections.length && !isLargeModel) return [];
  if (!sections.length) return [];   // don't suggest sections just because model is large; only report what's configured

  const queueNameById = {};
  for (const q of model.queues || []) {
    if (q.id && q.name) queueNameById[q.id] = q.name;
  }
  return sections.map(s => ({
    name: s.name || s.id,
    memberQueues: (s.memberIds || []).map(id => queueNameById[id] || id).filter(Boolean),
  }));
}

function extractEntityAnomalies(results = {}) {
  const entitySummary = results.entitySummary;
  if (!Array.isArray(entitySummary) || entitySummary.length === 0) return undefined;
  const meanWait = finiteOrNull(getSummary(results).avgWait);
  if (!meanWait || meanWait <= 0) return undefined;
  const threshold = meanWait * 3;
  const anomalies = entitySummary.filter(e => {
    const wait = Array.isArray(e.stages)
      ? e.stages.reduce((s, st) => s + (st.stageWait || 0), 0)
      : finiteOrNull(e.waitTime) ?? 0;
    return Number.isFinite(wait) && wait > threshold;
  });
  if (!anomalies.length) return undefined;
  const byType = {};
  anomalies.forEach(e => { const t = e.type || "unknown"; byType[t] = (byType[t] || 0) + 1; });
  const worstWait = Math.max(...anomalies.map(e =>
    Array.isArray(e.stages)
      ? e.stages.reduce((s, st) => s + (st.stageWait || 0), 0)
      : finiteOrNull(e.waitTime) ?? 0
  ));
  return {
    anomalyCount: anomalies.length,
    anomalyRate: +(anomalies.length / entitySummary.length).toFixed(1),
    worstWait: +worstWait.toFixed(1),
    byType,
    threshold: +threshold.toFixed(1),
  };
}

export function buildKpis(model = {}, results = {}) {
  const summary = getSummary(results);
  const outcomes = extractOutcomes(summary);
  const agg = results?.aggregateStats || {};

  // For batch runs, use per-run average from CI stats rather than inflated totals.
  const resolveCount = (field) => {
    const ci = agg[`summary.${field}`];
    return (ci?.n >= 2 && Number.isFinite(ci.mean)) ? ci.mean : summary[field];
  };
  const isMultiRep = (agg["summary.served"]?.n ?? 1) > 1;

  const kpis = {
    queues: extractQueues(model, results),
    resources: extractResources(model, summary),
    throughput: finiteOrNull(resolveCount("served") ?? summary.throughput),
    totalEntities: finiteOrNull(summary.total),
    served: finiteOrNull(resolveCount("served")),
    reneged: finiteOrNull(resolveCount("reneged")),
    balked: finiteOrNull(resolveCount("balked")),
    servedRatio: finiteOrNull(summary.servedRatio),
    renegedNote: (summary.reneged > 0) ? "Reneged entities abandoned the queue after waiting too long (see balked for entities that left without joining a queue at all)." : undefined,
    balkedNote: (summary.balked > 0) ? "Balked entities left without joining a queue at all — either voluntarily (a configured balk condition/probability) or because the queue was at capacity with no overflow destination." : undefined,
    avgWait: finiteOrNull(summary.avgWait),
    avgService: finiteOrNull(summary.avgSvc),
    avgSojourn: finiteOrNull(summary.avgSojourn),
    avgTimeInSystem: finiteOrNull(summary.avgTimeInSystem),
    maxSojourn: finiteOrNull(summary.maxSojourn),
    avgWIP: finiteOrNull(summary.avgWIP),
    ...(isMultiRep ? { _batchNote: `Per-run averages across ${agg["summary.served"]?.n} replications` } : {}),
  };
  if (outcomes) kpis.outcomes = outcomes;
  const journeys = extractJourneyDigest(results, model);
  if (journeys) kpis.journeys = journeys;
  if (summary.totalCost) kpis.totalCost = finiteOrNull(summary.totalCost);
  if (summary.costPerServed) kpis.costPerServed = finiteOrNull(summary.costPerServed);
  if (summary.maxWIP) kpis.maxWIP = finiteOrNull(summary.maxWIP);
  const containerLevels = extractContainerLevels(model, summary, results?.timeSeries);
  if (containerLevels) kpis.containerLevels = containerLevels;
  if (hasOverTime(containerLevels)) kpis.containerLevelsNote = CONTAINER_OVER_TIME_NOTE;
  // Parameter values this run used instead of the model's own — without this
  // an overridden run (e.g. a closure switched on) reads as a baseline run.
  const overrides = results?._experiment_config?.parameterOverrides;
  if (Array.isArray(overrides) && overrides.length) {
    kpis.parameterOverrides = overrides.map(o => ({ parameter: o.label ?? o.path, modelValue: o.baseValue, valueUsed: o.value }));
  }
  // Quantity (B1) — volume-weighted totals alongside entity counts, when an
  // entity type sets quantityAttr.
  if (summary.servedQuantity !== undefined) {
    const perResourceQty = Object.fromEntries(Object.entries(summary.perResource || {})
      .filter(([, r]) => r?.quantityProcessed !== undefined).map(([t, r]) => [t, r.quantityProcessed]));
    kpis.quantity = {
      attributes: summary.quantityAttrs || {},
      ...(summary.quantityAggregation ? { aggregation: summary.quantityAggregation } : {}),
      served: finiteOrNull(summary.servedQuantity),
      inSystemAtEnd: finiteOrNull(summary.quantityInSystem),
      reneged: finiteOrNull(summary.renegedQuantity),
      balked: finiteOrNull(summary.balkedQuantity),
      throughByQueue: summary.quantityThroughByQueue || {},
      processedByResource: perResourceQty,
      note: "Quantities sum the named attribute (e.g. volume) over entities; counts elsewhere count entities. Prefer quantities when entities differ in size.",
    };
  }
  if (summary.activityCounts) kpis.activityCounts = summary.activityCounts;
  if (summary.preemptCounts) kpis.preemptCounts = summary.preemptCounts;
  if (summary.phaseCTruncated) {
    kpis.warning_phaseCTruncated = true;
    if (summary.truncatedReplicationCount != null) kpis.warning_phaseCTruncatedCount = summary.truncatedReplicationCount;
    if (summary.numReplications != null) kpis.warning_phaseCTruncatedOfReplications = summary.numReplications;
  }
  if (summary.warnings?.length) kpis.warnings = summary.warnings;
  if (summary.terminatingState) {
    const ts = summary.terminatingState;
    const wipPct = ts.wipPct ?? (summary.total > 0 ? Math.round(((ts.waitingAtEnd + ts.servingAtEnd) / summary.total) * 100) : 0);
    kpis.terminatingState = {
      servingAtEnd: ts.servingAtEnd,
      waitingAtEnd: ts.waitingAtEnd,
      wipPct,
      note: wipPct > 10
        ? `WARNING: ${wipPct}% of entities were still in progress (${ts.servingAtEnd} serving, ${ts.waitingAtEnd} waiting) when the run ended. Service time and wait metrics may be understated — shorter tasks finish first. Review the model to identify where bottlenecks are forming. Consider increasing max simulation time or enabling the purge period.`
        : undefined,
    };
  }
  return kpis;
}

export function goalsToPrompt(model = {}) {
  const goals = model.goals || [];
  if (!goals.length) return null;
  return goals.filter(g => g.metric && g.target).map(g => {
    const scopeLabel = g.scope?.name ? `${g.scope.name} ` : "";
    return {
      metric: g.metric,
      target: parseFloat(g.target),
      operator: g.operator || "<",
      scope: g.scope || null,
      label: g.label || `${scopeLabel}${g.metric} ${g.operator} ${g.target}`,
    };
  });
}

function makeMessages(system, payload, instruction) {
  return [
    { role: "system", content: system },
    {
      role: "user",
      content: truncateWords(JSON.stringify(instruction ? { instruction, ...payload } : payload, null, 2)),
    },
  ];
}

export function buildNarrativePrompt(model = {}, experimentConfig = {}, results = {}) {
  const system = "You are an expert simulation analyst. Interpret the following discrete-event simulation results for a non-specialist audience. Be concise: 150-200 words. Use plain English. You have per-queue wait percentiles (p50, p90, p95, p99), per-resource utilisation and idle counts, per-queue blocking/balking counters, cost metrics, WIP, and container levels where applicable. Container levels include capacity and initialLevel — when capacity is present, reason about utilization (level/capacity) and flag overflow or stockout risk where relevant. " + NOTES_PRIORITY_GUARDRAIL + " " + NO_INVENTED_METRICS_GUARDRAIL;
  const waitDist = results.waitDist || {};
  const waitDistForPrompt = Object.keys(waitDist).length
    ? Object.fromEntries(Object.entries(waitDist).map(([q, w]) => [q, { n: w.n, mean: w.mean, p50: w.p50, p90: w.p90, p95: w.p95, p99: w.p99 }]))
    : undefined;
  const perQueue = results.perQueue || {};
  const stateVariables = (model.stateVariables || []).filter(v => v.name).map(v => ({
    name: v.name, initialValue: v.initialValue ?? null,
  }));

  const agg = results.aggregateStats || {};
  const confidenceIntervals = Object.entries(agg)
    .filter(([, s]) => s && s.n >= 2)
    .map(([name, s]) => ({
      metric: name,
      mean: finiteOrNull(s.mean),
      ci95Lower: finiteOrNull(s.lower),
      ci95Upper: finiteOrNull(s.upper),
      n: s.n,
    }));

  const experiment = extractExperiment(experimentConfig);

  // Shift schedule digest — extract actual windows so the LLM can reason about
  // time-varying capacity rather than just a generic "N period(s)" label.
  const shiftCapacity = (model.entityTypes || [])
    .filter(et => et.role === "server" && Array.isArray(et.shiftSchedule) && et.shiftSchedule.length > 0)
    .map(et => ({
      resource: et.name || et.id,
      totalCount: finiteOrNull(et.count),
      windows: et.shiftSchedule.map(w => ({ time: w.time, capacity: w.capacity })),
    }));

  // Build a sections digest so the LLM understands section entry/exit semantics
  const sectionsDigest = buildSectionsDigest(model);

  // Computed before payload assembly — see the comment on the equivalent line in
  // buildExplainResultsPrompt — so confidenceIntervals/goalGaps (small, fixed-size,
  // the exact figures NO_INVENTED_METRICS_GUARDRAIL requires) can be placed ahead of
  // kpis/waitDist/perQueue (which grow with model size) in the payload below.
  const goalGaps = buildGoalGaps(model, agg, { ...getSummary(results), waitDist: results?.waitDist, runtimeMetrics: results?.runtimeMetrics });
  const goalsInstr = goalGaps?.length
    ? ` Performance goals were set. For each goal use this format: "[goal label]: current = [value], target [op] [target] → MET / MISSED (gap: [gap])". Cite exact numbers from the goalGaps data.`
    : "";

  const payload = {
    model: {
      name: model.name || DEFAULT_MODEL_NAME,
      description: model.description || "",
      notes: model.notes || "",
      goals: goalsToPrompt(model),
      ...(stateVariables.length ? { stateVariables } : {}),
      ...(sectionsDigest.length ? { sections: sectionsDigest } : {}),
    },
    experiment,
    ...(confidenceIntervals.length ? { confidenceIntervals } : {}),
    ...(goalGaps?.length ? { goalGaps } : {}),
    kpis: buildKpis(model, results),
    waitDist: waitDistForPrompt,
    perQueue: Object.keys(perQueue).length ? perQueue : undefined,
    ...(shiftCapacity.length ? { shiftCapacity } : {}),
  };

  const warningsInstr = payload.kpis.warning_phaseCTruncated
    ? ` NOTE: This batch or individual run may contain unreliable results — conditional-event logic couldn't resolve within its pass limit${payload.kpis.warning_phaseCTruncatedCount != null && payload.kpis.warning_phaseCTruncatedOfReplications != null ? ` (${payload.kpis.warning_phaseCTruncatedCount} of ${payload.kpis.warning_phaseCTruncatedOfReplications} replications affected)` : ""}, so some events that should have fired may not have. Mention this caveat.`
    : "";

  const wipInstr = payload.kpis.terminatingState?.note
    ? ` WARNING: ${payload.kpis.terminatingState.note}`
    : "";

  const repInstr = experiment.replications > 1
    ? ` This was a ${experiment.replications}-replication study — reference the 95% CI ranges from confidenceIntervals rather than single-run point estimates when available.`
    : " This was a single-replication run — results are point estimates with no confidence intervals.";

  const planInstr = shiftCapacity.length
    ? " The model uses a shift-based capacity plan (shiftCapacity). Mention whether the plan appears to be adequately staffed relative to the observed demand. When suggesting capacity changes, recommend adjusting specific shift period(s) — mention the time and target capacity. Do not suggest changing the static count — shifts already control capacity."
    : "";

  return {
    kind: "narrative",
    messages: makeMessages(
      system,
      payload,
      "Highlight the most significant findings. Flag any queues where mean wait exceeds 2 x service time as possible overload. Use per-queue percentiles to distinguish typical from extreme waits. If cost or WIP data is present, comment on it briefly." + repInstr + planInstr + goalsInstr + wipInstr + warningsInstr
    ),
    max_tokens: 450,
  };
}

function diffModelStructure(modelA = {}, modelB = {}) {
  if (!modelA || !modelB) {
    return { identical: null, note: "Structural data is not available for one or both runs — focus comparison on KPI differences only." };
  }

  const differences = [];

  // Entity types
  const etA = (modelA.entityTypes || []).map(e => ({ name: e.name || e.id, role: e.role, count: e.count ?? null }));
  const etB = (modelB.entityTypes || []).map(e => ({ name: e.name || e.id, role: e.role, count: e.count ?? null }));
  const etNamesA = new Set(etA.map(e => e.name));
  const etNamesB = new Set(etB.map(e => e.name));
  for (const name of etNamesA) {
    if (!etNamesB.has(name)) { differences.push(`Entity type "${name}" present in Option A only`); continue; }
    const a = etA.find(e => e.name === name);
    const b = etB.find(e => e.name === name);
    if (a.count !== b.count) differences.push(`Entity "${name}" count: ${a.count} → ${b.count}`);
    if (a.role !== b.role) differences.push(`Entity "${name}" role: ${a.role} → ${b.role}`);
  }
  for (const name of etNamesB) {
    if (!etNamesA.has(name)) differences.push(`Entity type "${name}" present in Option B only`);
  }

  // Queues
  const qA = (modelA.queues || []).map(q => ({ name: q.name || q.id, discipline: q.discipline, capacity: q.capacity ?? null }));
  const qB = (modelB.queues || []).map(q => ({ name: q.name || q.id, discipline: q.discipline, capacity: q.capacity ?? null }));
  const qNamesA = new Set(qA.map(q => q.name));
  const qNamesB = new Set(qB.map(q => q.name));
  for (const name of qNamesA) {
    if (!qNamesB.has(name)) { differences.push(`Queue "${name}" present in Option A only`); continue; }
    const a = qA.find(q => q.name === name);
    const b = qB.find(q => q.name === name);
    if (a.discipline !== b.discipline) differences.push(`Queue "${name}" discipline: ${a.discipline} → ${b.discipline}`);
    if (a.capacity !== b.capacity) differences.push(`Queue "${name}" capacity: ${a.capacity} → ${b.capacity}`);
  }
  for (const name of qNamesB) {
    if (!qNamesA.has(name)) differences.push(`Queue "${name}" present in Option B only`);
  }

  // Arrival events — count + distribution params on first schedule
  const beCountA = (modelA.bEvents || []).length;
  const beCountB = (modelB.bEvents || []).length;
  if (beCountA !== beCountB) differences.push(`Arrival event count: ${beCountA} → ${beCountB}`);
  for (const ev of (modelA.bEvents || [])) {
    const evB = (modelB.bEvents || []).find(e => (e.name || e.id) === (ev.name || ev.id));
    if (!evB) continue;
    const sA = ev.schedules?.[0]; const sB = evB.schedules?.[0];
    if (!sA || !sB) continue;
    if (sA.dist !== sB.dist) differences.push(`"${ev.name}" arrival dist: ${sA.dist} → ${sB.dist}`);
    for (const k of Object.keys(sA.distParams || {})) {
      if ((sA.distParams[k]) !== (sB.distParams?.[k])) {
        differences.push(`"${ev.name}.${k}": ${sA.distParams[k]} → ${sB.distParams?.[k]}`);
      }
    }
  }

  // Service events — distribution params on first cSchedule
  for (const ev of (modelA.cEvents || [])) {
    const evB = (modelB.cEvents || []).find(e => (e.name || e.id) === (ev.name || ev.id));
    if (!evB) continue;
    const sA = ev.cSchedules?.[0]; const sB = evB.cSchedules?.[0];
    if (!sA || !sB) continue;
    if (sA.dist !== sB.dist) differences.push(`"${ev.name}" service dist: ${sA.dist} → ${sB.dist}`);
    for (const k of Object.keys(sA.distParams || {})) {
      if ((sA.distParams[k]) !== (sB.distParams?.[k])) {
        differences.push(`"${ev.name}.${k}": ${sA.distParams[k]} → ${sB.distParams?.[k]}`);
      }
    }
  }

  // Entity shift schedule capacities
  for (const et of etA) {
    const etBItem = (modelB.entityTypes || []).find(e => (e.name || e.id) === et.name);
    const ssA = (modelA.entityTypes || []).find(e => (e.name || e.id) === et.name)?.shiftSchedule;
    const ssB = etBItem?.shiftSchedule;
    if (!Array.isArray(ssA) || !Array.isArray(ssB)) continue;
    ssA.forEach((p, i) => {
      if (ssB[i] && p.capacity !== ssB[i].capacity) {
        differences.push(`"${et.name}" shift @t=${p.time}: capacity ${ssB[i].capacity} → ${p.capacity}`);
      }
    });
  }

  // State variables
  for (const sv of (modelA.stateVariables || [])) {
    const svB = (modelB.stateVariables || []).find(v => (v.name || v.id) === (sv.name || sv.id));
    if (svB && sv.initialValue !== svB.initialValue) {
      differences.push(`"${sv.name}" initialValue: ${svB.initialValue} → ${sv.initialValue}`);
    }
  }

  // Schedules
  const schedCountA = (modelA.schedules || []).length + (modelA.shiftSchedules || []).length;
  const schedCountB = (modelB.schedules || []).length + (modelB.shiftSchedules || []).length;
  if (schedCountA !== schedCountB) differences.push(`Schedule entry count: ${schedCountA} → ${schedCountB}`);

  if (differences.length === 0) {
    return { identical: true, note: "Both runs use identical model structure and parameter values — differences reflect seed variation only." };
  }
  return { identical: false, note: `Model structure differs between runs: ${differences.join("; ")}.` };
}

export function buildComparisonPrompt(modelName = DEFAULT_MODEL_NAME, runA = {}, runB = {}, modelA = null, modelB = null) {
  const structDiff = diffModelStructure(modelA, modelB);
  const structNote = structDiff.note;

  const system = [
    "You are an expert simulation analyst.",
    "Compare the two simulation runs below and explain the key differences to a non-specialist.",
    "Be concise: 200-250 words. Use an Option A / Option B frame.",
    structDiff.identical === true
      ? "The model structure is identical between runs — do not speculate about structural differences."
      : structDiff.identical === false
        ? "The model structure has changed between runs — factor structural differences into your explanation."
        : "Structural model data is unavailable — focus only on the KPI results provided.",
  ].join(" ");

  const payload = {
    modelName: modelName || DEFAULT_MODEL_NAME,
    structuralNote: structNote,
    runA,
    runB,
  };

  return {
    kind: "comparison",
    messages: makeMessages(
      system,
      payload,
      "Compare the two runs side by side. Identify meaningful differences, likely tradeoffs, and any result that is too uncertain to interpret confidently. If the model structure is identical, make that clear and focus on what the results tell us."
    ),
    max_tokens: 600,
  };
}

export function buildSensitivityPrompt(modelName = DEFAULT_MODEL_NAME, experimentConfig = {}, ciResults = []) {
  const system = "You are an expert simulation analyst. Explain the statistical uncertainty in the following simulation results. Identify which KPIs have wide confidence intervals and what this implies for decision-making. Be concise: 150-200 words.";
  const payload = {
    modelName: modelName || DEFAULT_MODEL_NAME,
    experiment: extractExperiment(experimentConfig),
    confidenceIntervals: ciResults,
  };

  return {
    kind: "sensitivity",
    messages: makeMessages(
      system,
      payload,
      "Focus on uncertainty, confidence interval width, and which conclusions are robust enough to act on."
    ),
    max_tokens: 450,
  };
}

// ── Goal gap analysis ────────────────────────────────────────────────────────

function resolveWaitDistEntry(waitDist, scopeName, scopeId) {
  if (!waitDist || typeof waitDist !== "object") return null;
  if (Array.isArray(waitDist)) return waitDist.find(w => w.queueId === scopeId || w.queue === scopeId || w.label === scopeName) ?? null;
  return waitDist[scopeName] || waitDist[scopeId] || Object.values(waitDist).find(w => w.queueId === scopeId || w.queue === scopeId) || null;
}

function resolveScopedGoalValue(metric, scope, aggregateStats = {}, summary = {}) {
  const aggKey = scopedGoalKey(metric, scope);
  if (aggKey && aggregateStats[aggKey]?.mean != null) return aggregateStats[aggKey].mean;
  if (scope?.type === "queue") {
    const qId = scope.id;
    // Quantity (B1) through this queue — keyed by queue name.
    if (metric === "summary.quantityThrough") {
      const byQ = summary.quantityThroughByQueue || {};
      return byQ[scope.name] ?? byQ[qId] ?? (summary.servedQuantity !== undefined ? 0 : null);
    }
    if (metric === "summary.maxWIP") {
      const maxLengths = summary.runtimeMetrics?.max_queue_length_by_queue;
      if (maxLengths && typeof maxLengths === "object") {
        if (maxLengths[scope.name] != null) return maxLengths[scope.name];
        const needle = String(scope.name || "").trim().toLowerCase();
        const hit = Object.entries(maxLengths).find(([k]) => k.trim().toLowerCase() === needle);
        if (hit) return hit[1];
      }
    }
    const q = resolveWaitDistEntry(summary.waitDist, scope.name, qId);
    if (q) {
      if (metric === "summary.avgWait") return q.mean;
      if (metric === "summary.served") return q.n == null ? null : (q.perReplicationN ?? q.n) - (q.reneged || 0);
      if (metric === "summary.reneged") return q.reneged;
      if (metric === "summary.avgWIP") return q.avgDepth;
    }
    if (summary.byQueue?.[qId]) {
      const bq = summary.byQueue[qId];
      if (metric === "summary.avgWait") return bq.avgWait;
      if (metric === "summary.avgWIP" || metric === "summary.maxWIP") return bq.avgWIP;
    }
  }
  if (scope?.type === "resource") {
    const rName = scope.name || scope.id;
    if (metric === "resource.quantityProcessed") {
      return summary.perResource?.[rName]?.quantityProcessed ?? null;
    }
    // Prefer the calendar-aware figure (open-hours-only denominator) for any
    // resource with a weekly schedulePattern — the plain `utilisation` field's
    // wall-clock denominator understates true busy-while-open utilisation.
    return summary.perResource?.[rName]?.calendarUtilisation
        ?? summary.perResource?.[rName]?.utilisation
        ?? null;
  }
  if (scope?.type === "container") {
    const cName = scope.name || scope.id;
    const rawKey = metric.replace("container.", "");
    const key = CONTAINER_METRIC_KEY[rawKey] || rawKey;
    return summary.containerLevels?.[cName]?.[key] ?? null;
  }
  return null;
}

// Maps goal metric names (without summary. prefix for legacy) to aggregateStats keys
export const GOAL_STAT_KEY = {
  avgWait:    "summary.avgWait",
  avgSvc:     "summary.avgSvc",
  avgSojourn: "summary.avgSojourn",
  avgTimeInSystem: "summary.avgTimeInSystem",
  avgWIP:     "summary.avgWIP",
  maxWIP:     "summary.maxWIP",
  served:     "summary.served",
  servedRatio: "summary.servedRatio",
  reneged:    "summary.reneged",
  balked:     "summary.balked",
  totalCost:  "summary.totalCost",
  costPerServed: "summary.costPerServed",
};

// Goal metric paths (as stored in model.goals[].metric) → key in the single-run summary
const GOAL_SUMMARY_KEY = {
  'summary.avgWait':    'avgWait',
  'summary.avgSvc':     'avgSvc',
  'summary.avgSojourn': 'avgSojourn',
  'summary.avgTimeInSystem': 'avgTimeInSystem',
  'summary.avgWIP':     'avgWIP',
  'summary.maxWIP':     'maxWIP',
  'summary.served':     'served',
  'summary.servedQuantity': 'servedQuantity',
  'summary.servedRatio': 'servedRatio',
  'summary.reneged':    'reneged',
  'summary.balked':     'balked',
  'summary.totalCost':  'totalCost',
  'summary.costPerServed': 'costPerServed',
  avgWait:    'avgWait',
  avgSvc:     'avgSvc',
  avgSojourn: 'avgSojourn',
  avgTimeInSystem: 'avgTimeInSystem',
  avgWIP:     'avgWIP',
  maxWIP:     'maxWIP',
  served:     'served',
  servedRatio: 'servedRatio',
  reneged:    'reneged',
  balked:     'balked',
  totalCost:  'totalCost',
  costPerServed: 'costPerServed',
};

function resolvePercentileValue(operator, summary = {}, scope) {
  const p = parseInt(operator.replace("p", ""), 10);
  if (!p) return null;
  if (scope?.type === "queue") {
    const q = resolveWaitDistEntry(summary.waitDist, scope.name, scope.id);
    if (q) return q[`p${p}`] ?? null;
  }
  const wdEntries = summary.waitDist && typeof summary.waitDist === "object" && !Array.isArray(summary.waitDist)
    ? Object.values(summary.waitDist)
    : Array.isArray(summary.waitDist) ? summary.waitDist : [];
  const allValues = wdEntries.flatMap(w => w.values || []);
  if (!allValues.length) return null;
  allValues.sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * allValues.length) - 1;
  return allValues[Math.max(0, idx)] ?? null;
}

// Convenience wrapper for callers (e.g. AiAssistantPanel.jsx) that only have a raw
// `results` object handy, sparing them from replicating the summary/waitDist/runtimeMetrics
// composition every buildXPrompt() function in this file already does inline.
export function buildGoalGapsFromResults(model = {}, results = {}) {
  return buildGoalGaps(model, results.aggregateStats || {}, {
    ...getSummary(results),
    waitDist: results?.waitDist,
    runtimeMetrics: results?.runtimeMetrics,
  });
}

export function buildGoalGaps(model = {}, aggregateStats = {}, summary = {}) {
  const goals = model.goals || [];
  if (!goals.length) return null;
  return goals.filter(g => g.metric && g.target != null).map(g => {
    const isPercentile = typeof g.operator === "string" && g.operator.startsWith("p");
    let current = null;
    if (isPercentile) {
      current = finiteOrNull(resolvePercentileValue(g.operator, summary, g.scope));
    } else if (g.scope) {
      current = finiteOrNull(resolveScopedGoalValue(g.metric, g.scope, aggregateStats, summary));
    } else {
      current = finiteOrNull(aggregateStats[g.metric]?.mean)
             ?? finiteOrNull(summary[GOAL_SUMMARY_KEY[g.metric] ?? g.metric]);
    }
    const target = parseFloat(g.target);
    const op = g.operator || "<";
    let met = false;
    if (current != null) {
      if (isPercentile) {
        met = current < target;
      } else if (op === "<")  met = current < target;
      else if (op === "<=") met = current <= target;
      else if (op === ">")  met = current > target;
      else if (op === ">=") met = current >= target;
      else if (op === "==") met = Math.abs(current - target) < 0.001;
    }
    const gap = current != null ? +(current - target).toFixed(1) : null;
    return {
      metric: g.metric,
      label: g.label || (g.scope?.name ? `${g.scope.name} — ${g.metric} ${op} ${target}` : `${g.metric} ${op} ${target}`),
      scope: g.scope || null,
      operator: op,
      target,
      current,
      gap,
      met,
    };
  });
}

// Resolve one goal's "current" value from a sweep point's aggregateStats.
// Percentile goals aren't resolvable here — a sweep point doesn't retain
// each replication's raw wait-time sample, only the CI-summarized means
// engine/sweep-runner.js populates — so they return null and are excluded
// from feasibility below, same as any other un-evaluable goal.
export function resolveSweepGoalCurrent(g, aggregateStats) {
  const isPercentile = typeof g.operator === "string" && g.operator.startsWith("p");
  if (isPercentile) return null;
  if (g.scope) return finiteOrNull(resolveScopedGoalValue(g.metric, g.scope, aggregateStats, {}));
  return finiteOrNull(aggregateStats[g.metric]?.mean) ?? finiteOrNull(aggregateStats[GOAL_STAT_KEY[g.metric]]?.mean);
}

// Evaluate whether a single sweep point's aggregateStats satisfies all goals.
// A goal with no resolvable current value doesn't count against feasibility
// (met stays null, not false) — only a goal that IS evaluable and misses its
// target makes the point infeasible. If none of the point's goals were
// evaluable, feasible is null ("unknown"), not true.
export function evaluateSweepPointGoals(goals = [], aggregateStats = {}) {
  if (!goals.length) return { feasible: null, gaps: [] };
  let evaluated = false;
  const gaps = goals.filter(g => g.metric && g.target != null).map(g => {
    const current = resolveSweepGoalCurrent(g, aggregateStats);
    const target = parseFloat(g.target);
    const op = g.operator || "<";
    let met = null;
    if (current != null) {
      evaluated = true;
      if (op === "<")  met = current < target;
      else if (op === "<=") met = current <= target;
      else if (op === ">")  met = current > target;
      else if (op === ">=") met = current >= target;
      else met = Math.abs(current - target) < 0.001;
    }
    return { metric: g.metric, label: g.label || (g.scope?.name ? `${g.scope.name} — ${g.metric} ${op} ${target}` : `${g.metric} ${op} ${target}`), scope: g.scope || null, operator: op, target, current, met };
  });
  const feasible = evaluated ? gaps.every(g => g.met !== false) : null;
  return { feasible, gaps };
}

export function buildSuggestionPrompt(model = {}, experimentConfig = {}, results = {}) {
  const system = [
    "You are a queueing systems expert and simulation analyst.",
    "Your role is to give specific, actionable, quantified improvement recommendations based on discrete-event simulation results.",
    "You have access to: per-queue wait percentiles (p50/p90/p95/p99), per-resource utilisation with failure/repair distributions,",
    "replication confidence intervals (CI 95%), per-queue blocking and balking counts,",
    "model event structure (B-event/C-event digest with routing types, loop guards, balking modes, arrival streams),",
    "state variables, cost metrics, WIP (Little's Law), container levels (with capacity/initialLevel — reason about utilization and overflow/stockout risk when capacity is present), entity anomaly counts,",
    "and when set, performance goals with their current gaps.",
    "Timetable schedules (Schedule distribution) are stored as named records in model_schedules — referenced via scheduleRef UUID on bEvents.",
    "When a bEvent shows externalSchedule:true, arrivals follow the named timetable rows loaded at run time.",
    "When a bEvent shows inlineRows:true, the rows are legacy inline data — advise moving to the Schedules tab.",
    "You MUST follow the 6-step chain-of-thought framework: binding constraint → cause → specific change → predicted effect → goal impact → ranking.",
    "Never give vague advice like 'consider increasing capacity' — always name the exact parameter and specific value.",
    "When the model has a failure/repair model on a resource, factor availability into capacity calculations. If failureScope is 'unit', only one server is affected per failure event; if 'pool', all servers of that type fail together.",
    "When a cEvent's effect contains PREEMPT or ASSIGN(..., PREEMPT, ...), remember the interrupted entity's remaining service time is preserved automatically (not resampled, unless the ASSIGN names RESTART, RESAMPLE or DROP:Queue), its original completion never fires, and its wait/service figures already count service before the interruption as service — do not suggest a 'fix lost service time' change, and when estimating the impact of adding/removing preemption capacity, account for the preempted entity re-entering its queue ahead of fresh arrivals under FIFO/PRIORITY discipline. If a model builds preemptive priority from a PREEMPT cEvent plus a counter state variable, suggest replacing it with ASSIGN(UrgentQueue, ServerType, PREEMPT, PRIORITY(attr)), which only interrupts lower-ranked work and hands the server straight over.",
    "When a loop guard is present, consider whether the loop count limit is causing premature exits.",
    "When state variables are present, they may represent conditions that affect routing or service rates.",
    "A cEvent with activityType:'delay' uses the DELAY macro — the entity is held for a sampled duration but NO server is claimed.",
    "Delay activities have no resource utilisation to report; focus on queue wait time and delay duration distribution when analysing them.",
    NOTES_PRIORITY_GUARDRAIL,
    NO_INVENTED_METRICS_GUARDRAIL,
  ].join(" ");

  const entityTypes = (model.entityTypes || []).map(e => {
    const entry = {
      name: e.name, role: e.role, count: e.count,
      attrDefs: (e.attrDefs || []).filter(a => a.name).map(a => ({ name: a.name, dist: a.dist })),
    };
    if (e.role === "server") {
      if (e.mtbfDist) entry.failureModel = { mtbfDist: e.mtbfDist, mtbfParams: e.mtbfDistParams, mttrDist: e.mttrDist, mttrParams: e.mttrDistParams, failureScope: e.failureScope || "unit" };
      if (e.turnaroundDist) entry.turnaround = { dist: e.turnaroundDist, params: e.turnaroundDistParams };
      if (Array.isArray(e.shiftSchedule) && e.shiftSchedule.length > 0) entry.shiftSchedule = `${e.shiftSchedule.length} period(s)`;
    }
    return entry;
  });
  const queues = (model.queues || []).map(q => ({
    name: q.name, discipline: q.discipline, capacity: q.capacity ?? null, customerType: q.customerType,
    ...(q.overflowDestination ? { overflowDestination: q.overflowDestination } : {}),
  }));

  const kpis = buildKpis(model, results);
  const goalGaps = buildGoalGaps(model, results.aggregateStats || {}, { ...getSummary(results), waitDist: results?.waitDist, runtimeMetrics: results?.runtimeMetrics });

  // CI data from aggregateStats (replications)
  const agg = results.aggregateStats || {};
  const confidenceIntervals = Object.entries(agg)
    .filter(([, s]) => s && s.n >= 2)
    .map(([name, s]) => ({
      metric: name,
      mean: finiteOrNull(s.mean),
      ci95Lower: finiteOrNull(s.lower),
      ci95Upper: finiteOrNull(s.upper),
      n: s.n,
      ciWidth: (s.upper != null && s.lower != null) ? +(s.upper - s.lower).toFixed(1) : null,
    }));

  const bEvents = extractBEvents(model, results);
  const cEvents = extractCEvents(model, results);
  const stateVariables = (model.stateVariables || []).filter(v => v.name).map(v => ({
    name: v.name, initialValue: v.initialValue ?? null,
  }));
  const entityAnomalies = extractEntityAnomalies(results);

  const payload = {
    model: {
      name: model.name || DEFAULT_MODEL_NAME,
      description: model.description || "",
      notes: model.notes || "",
      entityTypes,
      queues,
      stateVariables: (model.stateVariables || []).map(v => ({ name: v.name, initialValue: v.initialValue })),
      flowSummary: queues
        .filter(q => q.customerType)
        .map(q => `${q.customerType} entities wait in queue '${q.name}'`)
        .join("; ") || "No explicit queue-entity associations.",
      ...(bEvents ? { bEvents } : {}),
      ...(cEvents ? { cEvents } : {}),
      ...(stateVariables.length ? { stateVariables } : {}),
      ...(goalGaps?.length ? { goalGaps } : {}),
      ...(() => { const sd = buildSectionsDigest(model); return sd.length ? { sections: sd } : {}; })(),
    },
    experiment: extractExperiment(experimentConfig),
    kpis,
    confidenceIntervals: confidenceIntervals.length ? confidenceIntervals : undefined,
    // perQueue already contains p50/p90/p95/p99 — omit waitDist to avoid sending duplicate percentile data
    perQueue: results.perQueue || {},
    ...(entityAnomalies ? { entityAnomalies } : {}),
  };

  const highLoadWarning = kpis.resources.some(r => r.utilisation != null && r.utilisation > 85)
    ? " NOTE: At least one resource has utilisation > 85% — this is the HIGH LOAD REGIME where wait times are non-linearly sensitive to capacity; small capacity increases have outsized impact."
    : "";

  const goalInstruction = goalGaps?.length
    ? ` GOALS are defined — your primary objective is to identify changes that close the goal gaps. Address each unmet goal explicitly using the goalGaps data provided (field: current, target, gap, met).`
    : " No performance goals are set — prioritise reducing the most extreme waiting time or highest-utilisation bottleneck.";

  const instruction = [
    "Current-state KPI values (utilisation, wait times, throughput) MUST be read from the kpis.* data provided — these are the measured simulation results. bEvents/cEvents distribution data is provided ONLY for formulating param-change suggestions (bEventDistParam/cEventDistParam). Never re-derive current utilisation or other KPIs from distribution data.",
    "",
    "Apply this 6-step framework for EVERY suggestion:",
    "1. BINDING CONSTRAINT: State which metric is farthest from its goal (or most critical). Give exact current value and target.",
    "2. CAUSE: Trace to root cause using utilisation, arrival rate, service time, percentile data, and blocking/balking counts. Name the specific resource or queue.",
    "3. PROPOSED CHANGE: Name the exact parameter, its current value, and a specific proposed value — never use vague 'increase/decrease' without a number.",
    "4. PREDICTED EFFECT: Use queueing theory (Little's Law, M/M/c) or CI extrapolation to quantify the expected improvement as a range. State uncertainty when CIs are wide.",
    "5. GOAL IMPACT: For each suggestion, state which goals would be met, which remain missed, which are unaffected.",
    "6. RANKING: If multiple suggestions, rank by expected impact on the binding constraint and explain the trade-off.",
    "",
    "OUTPUT FORMAT — output ONLY a single JSON block wrapped in ```json ... ``` fences — no other text before or after the fences:",
    '{ "analysis": "<narrative>", "suggestions": [ { "rank": 1, "constraint": "<KPI=value (goal: op target)>", "cause": "<mechanism>", "change": { "type": "<entityTypeCount|queueCapacity|stateVariable|bEventDistParam|cEventDistParam|manual>", "target": "<name>", "from": <number>, "to": <number> }, "predicted": "<new KPI range>", "goalImpact": "<goal label MET|MISSED>", "confidence": "<high|moderate|low>" } ] }',
    "AUTOMATABLE types — Run Comparison will apply this exact change to the model:",
    "  entityTypeCount  — change a server/entity type's numeric count. 'from' = exact current count from the model data, 'to' = exact new count. Works for shifted resources too — the engine automatically scales all shift period capacities proportionally.",
    "  queueCapacity    — change a queue's numeric capacity limit. 'from' = exact current cap, 'to' = exact new cap.",
    "  stateVariable    — change a state variable's numeric initialValue. 'from' = exact current value, 'to' = exact new value.",
    "  bEventDistParam  — change a numeric parameter of a bEvent's inter-arrival distribution. 'target' = '<bEventName>.<paramKey>' (e.g. 'Arrivals.rate'). Only use when the bEvent has a single arrival stream — read dist and distParams from the model data provided.",
    "  cEventDistParam  — change a numeric parameter of a cEvent's service distribution. 'target' = '<cEventName>.<paramKey>' (e.g. 'ServiceComplete.mean'). Only use when the cEvent has a single schedule — read dist and distParams from the model data provided.",
    "  HARD REQUIREMENTS for ANY automatable type:",
    "  1. 'target' MUST exactly match the name from the model data (entityTypes, queues, stateVariables, or bEvents/cEvents).",
    "  2. 'from' MUST be the exact current numeric value — read it from the model data above. Do not guess.",
    "  3. 'to' MUST be a specific number, not a range, not null. e.g. from 3 to 4, not 'more', not null.",
    "  If the exact current value cannot be read from the model data, use 'manual'.",
    "MANUAL type — user must implement this change in the model editor:",
    "  Use type 'manual' for EVERY other kind of change, including:",
    "  - Resource suggestions phrased without specific from/to numbers ('add resources', 'redistribute capacity')",
    "  - Queue discipline changes (FIFO → Priority, shortest-job-first, etc.)",
    "  - Routing or priority rule changes (add priority queuing, bypass logic, conditional routing)",
    "  - Distribution type changes (e.g. switching from Fixed to Exponential)",
    "  - Distribution parameter changes on bEvents with multiple arrival streams",
    "  - Shift period timing, time window, or staffing pattern changes (NOT a simple count change — changing only the count of a shifted resource uses entityTypeCount)",
    "  - Balking, reneging, or renege-condition modifications",
    "  - Adding a new entity type, queue, or event that does not yet exist in the model",
    "  - Any structural change that cannot be expressed as a single exact numeric field update.",
    "When in doubt, use 'manual'. A grayed-out button is far better than a comparison that makes no actual change.",
    "",
    goalInstruction,
    highLoadWarning,
  ].join("\n");

  return {
    kind: "suggestion",
    messages: makeMessages(system, payload, instruction),
    max_tokens: 1400,
  };
}

export function buildExplainResultsPrompt(model = {}, experimentConfig = {}, results = {}, ciResults = []) {
  const system = [
    "You are an expert simulation analyst and queueing systems expert.",
    "Interpret the following discrete-event simulation results and produce a structured JSON response.",
    "The response must be a single JSON block — no narrative text outside the JSON.",
    "The 'analysis' field contains a brief plain-English markdown narrative (under 200 words). The 'suggestions' array contains specific, actionable improvement recommendations.",
    "Use plain English in the analysis. Technical terms should appear only after a plain-English explanation.",
    NOTES_PRIORITY_GUARDRAIL,
    NO_INVENTED_METRICS_GUARDRAIL,
  ].join(" ");

  const perQueue = results.perQueue || {};
  const stateVariables = (model.stateVariables || []).filter(v => v.name).map(v => ({
    name: v.name, initialValue: v.initialValue ?? null,
  }));
  const entityTypes = (model.entityTypes || []).map(e => ({
    name: e.name, role: e.role, count: e.count ?? null,
  }));
  const queues = (model.queues || []).map(q => ({
    name: q.name, discipline: q.discipline, capacity: q.capacity ?? null,
  }));
  const bEvents = extractBEvents(model, results);
  const cEvents = extractCEvents(model, results);
  // Strip distribution params from Explain prompt — the LLM must read KPI values
  // from kpis and goalGaps, not recompute them from raw arrival/service distributions.
  if (bEvents) for (const ev of bEvents) { delete ev.dist; delete ev.distParams; }
  if (cEvents) for (const ev of cEvents) { delete ev.dist; delete ev.distParams; }

  const agg = results.aggregateStats || {};
  const confidenceIntervals = Object.entries(agg)
    .filter(([, s]) => s && s.n >= 2)
    .map(([name, s]) => ({
      metric: name,
      mean: finiteOrNull(s.mean),
      ci95Lower: finiteOrNull(s.lower),
      ci95Upper: finiteOrNull(s.upper),
      n: s.n,
      ciWidth: (s.upper != null && s.lower != null) ? +(s.upper - s.lower).toFixed(1) : null,
    }));

  // Computed before payload assembly (rather than appended after) so aggregateStats/
  // goalGaps/confidenceIntervals — the statistically-validated figures
  // NO_INVENTED_METRICS_GUARDRAIL requires the model to cite verbatim — can be placed
  // ahead of kpis/perQueue in the payload below. Those grow with model size (one entry
  // per queue/resource); if the word budget is ever exceeded, it's their tail that gets
  // clipped, not the small fixed-size validated data. See MAX_PROMPT_WORDS.
  const goalGaps = buildGoalGaps(model, results.aggregateStats || {}, { ...getSummary(results), waitDist: results?.waitDist, runtimeMetrics: results?.runtimeMetrics });

  const payload = {
    model: {
      name: model.name || DEFAULT_MODEL_NAME,
      description: model.description || "",
      notes: model.notes || "",
      goals: goalsToPrompt(model),
      ...(entityTypes.length ? { entityTypes } : {}),
      ...(queues.length ? { queues } : {}),
      ...(stateVariables.length ? { stateVariables } : {}),
      ...(bEvents ? { bEvents } : {}),
      ...(cEvents ? { cEvents } : {}),
    },
    experiment: extractExperiment(experimentConfig),
    aggregateStats: results.aggregateStats || {},
    confidenceIntervals: confidenceIntervals.length ? confidenceIntervals : undefined,
    ...(goalGaps?.length ? { goalGaps } : {}),
    kpis: buildKpis(model, results),
    // perQueue already contains p50/p90/p95/p99 — omit waitDist to avoid sending duplicate percentile data
    perQueue: Object.keys(perQueue).length ? perQueue : undefined,
  };

  // Deliberately NOT asking the model to restate exact MET/MISSED status, current
  // value, target, or gap here — a deterministic Goal Status checklist (computed
  // directly from goalGaps, no LLM involvement) is rendered alongside this prose,
  // so asking the model to also produce those exact figures only gave it a second
  // chance to get them wrong. Keep this instruction qualitative.
  const goalsInstr = goalGaps?.length
    ? ` Do not restate exact goal thresholds, current values, or MET/MISSED status — those are shown separately in a Goal Status checklist. If a binding bottleneck is close to or over a goal, you may note that qualitatively (e.g. "approaching its utilisation goal").`
    : "";

  const warningsInstr = payload.kpis.warning_phaseCTruncated
    ? ` NOTE: This batch or individual run may contain unreliable results — conditional-event logic couldn't resolve within its pass limit${payload.kpis.warning_phaseCTruncatedCount != null && payload.kpis.warning_phaseCTruncatedOfReplications != null ? ` (${payload.kpis.warning_phaseCTruncatedCount} of ${payload.kpis.warning_phaseCTruncatedOfReplications} replications affected)` : ""}, so some events that should have fired may not have. Mention this caveat.`
    : "";

  const sensitivityReady = ciResults.some(item => item.n >= 5);
  const sensitivityInstr = sensitivityReady
    ? " In the 'How Reliable' section, identify which KPIs have wide confidence intervals and what this means for decision-making."
    : " Note that replication count is low, so confidence intervals may be wide and conclusions less certain.";

  const highLoadWarning = payload.kpis.resources.some(r => r.utilisation != null && r.utilisation > 85)
    ? " NOTE: One or more resources has utilisation above 85% — this is a common cause of queue instability. Factor this into your recommendations."
    : "";

  const wipInstr = payload.kpis.terminatingState?.note
    ? ` WARNING: ${payload.kpis.terminatingState.note}`
    : "";

  const goalInstruction = goalGaps?.length
    ? ` The model has performance goals. For each suggestion, state which goals would be met, which remain missed, and which are unaffected.`
    : "";

  const instruction = [
    "CRITICAL: Your ENTIRE response must be a single JSON code block wrapped in ```json ... ``` fences. No text before or after.",
    '{ "analysis": "## What Happened\\n<2–4 sentences: binding bottleneck, utilisation highlights, queue percentile data>\\n\\n## What to Change\\n<1–3 plain-English recommendations, one sentence each>", "suggestions": [ { "rank": 1, "constraint": "<KPI=value (goal: op target)>", "cause": "<mechanism>", "change": { "type": "entityTypeCount|queueCapacity|stateVariable|bEventDistParam|cEventDistParam|manual", "target": "<name>", "from": 0, "to": 0 }, "predicted": "<new KPI range>", "goalImpact": "<goal label MET|MISSED>", "confidence": "high|moderate|low" } ] }',
    "",
    "The 'analysis' value is a markdown string with exactly two headings (total under 200 words):",
    "  Heading '## What Happened': 2–4 sentences — binding bottleneck, utilisation highlights, queue percentile data." + goalsInstr + warningsInstr + wipInstr,
    "  Heading '## What to Change': 1–3 plain-English recommendations, one sentence each. Each must correspond to a suggestion object in the array.",
    "",
    "AUTOMATABLE types — Run Comparison will apply this exact change to the model:",
    "  entityTypeCount  — change a server/entity type's numeric count. Works for shifted resources too — the engine scales shift period capacities proportionally.",
    "  queueCapacity    — change a queue's numeric capacity limit.",
    "  stateVariable    — change a state variable's numeric initialValue.",
    "  bEventDistParam  — change a numeric distribution param on a bEvent (single stream). target='EventName.paramKey'.",
    "  cEventDistParam  — change a numeric distribution param on a cEvent (single schedule). target='EventName.paramKey'.",
    "  HARD REQUIREMENTS for ANY automatable type:",
    "  1. 'target' MUST exactly match the name from model.entityTypes, model.queues, or model.stateVariables.",
    "  2. 'from' MUST be the exact current numeric value — read it from model.entityTypes[n].count, model.queues[n].capacity, or model.stateVariables[n].initialValue. Do not guess.",
    "  3. 'to' MUST be a specific number, not a range, not null.",
    "  If the exact current value cannot be confirmed from the model data, use 'manual'.",
    "MANUAL type — use for everything else: discipline changes, routing, distribution type changes, structural additions, multi-stream events, shift period timing or pattern changes.",
    "When in doubt, use 'manual'. A grayed-out button is far better than a comparison that makes no actual change.",
    "Never give vague advice — always name the exact parameter and specific value.",
    "When the model has a failure/repair model, factor availability into capacity calculations.",
    "When state variables are present, they may represent conditions that affect routing or service rates.",
    goalInstruction,
    highLoadWarning,
  ].join("\n");

  return {
    kind: "explainResults",
    messages: makeMessages(system, payload, instruction),
    max_tokens: 2400,
  };
}

// Repair a specific LLM formatting slip seen on the very first key of a JSON
// response: the model emits the key's opening quote immediately followed by its
// value, with no closing quote/colon/opening quote in between — e.g.
// `{ "analysis## What Happened\n...` instead of `{ "analysis": "## What Happened\n...`.
// The value itself is otherwise well-formed and properly closed later in the string,
// so inserting the missing `": "` right after the key name is enough to make the
// whole thing valid JSON again. Scoped to the start of the object and to the
// caller's known first key(s), so it never touches an already-valid response or
// rewrites legitimate content that happens to contain the same word elsewhere.
function repairMissingKeyColon(json, keys = ["analysis"]) {
  let out = json;
  for (const key of keys) {
    out = out.replace(new RegExp(`^(\\s*\\{\\s*)"${key}(?!"\\s*:)`), `$1"${key}": "`);
  }
  return out;
}

const INCOMPLETE_SUGGESTION_MESSAGE = "The AI response was incomplete or could not be read. Please try again.";

// Best-effort recovery of the analysis text when the surrounding JSON envelope
// is malformed or truncated, without ever showing the raw JSON to the user.
function extractLooseAnalysis(text = "") {
  const match = String(text).match(/"analysis"\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (!match) return "";
  try {
    return JSON.parse(`"${match[1]}"`);
  } catch {
    return match[1]
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
}

export function parseSuggestionResponse(text = "") {
  const rawInput = String(text ?? "");
  const stripStructuredBlock = (value = "") => value
    .replace(/<json>[\s\S]*?(?:<\/json>|$)/gi, "")
    .replace(/```json[\s\S]*?(?:```|$)/gi, "")
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .trim();

  // Support multiple JSON wrapper formats:
  //   1. ```json ... ```  (markdown fences - original prompt format), including
  //      a fence left unclosed by truncation.
  //   2. <json> ... </json>  (Claude 4.x XML-style tags), including unclosed.
  //   3. Raw JSON as fallback
  const closedFence = rawInput.match(/```(?:json)?\s*\r?\n?([\s\S]*?)```/i);
  const closedTag = !closedFence && rawInput.match(/<json>\s*([\s\S]*?)<\/json>/i);
  const openFence = !closedFence && !closedTag && rawInput.match(/```(?:json)?\s*\r?\n?([\s\S]*)$/i);
  const openTag = !closedFence && !closedTag && !openFence && rawInput.match(/<json>\s*([\s\S]*)$/i);
  const wrapperMatch = closedFence || closedTag || openFence || openTag || null;
  const rawJson = wrapperMatch ? wrapperMatch[1].trim() : rawInput.trim();

  // Strip the matched block from the text to get the narrative portion
  // (the LLM sometimes outputs narrative text before/after the JSON block)
  const jsonBlock = wrapperMatch ? wrapperMatch[0] : null;
  const narrativeOnly = jsonBlock
    ? rawInput.replace(jsonBlock, "").trim()
    : null;

  // Repair common LLM structural error: premature } closes a suggestion object before
  // predicted/goalImpact/confidence are written, leaving them as stray array properties.
  // e.g. { ..., "to": 4 }, "predicted": "..." → { ..., "to": 4, "predicted": "..."
  const tryRepair = (json) => json
    .replace(/([\d"'true|false|null])\s*\}\s*,\s*"predicted"\s*:/g, '$1, "predicted":')
    .replace(/([\d"'true|false|null])\s*\}\s*,\s*"goalImpact"\s*:/g, '$1, "goalImpact":')
    .replace(/([\d"'true|false|null])\s*\}\s*,\s*"confidence"\s*:/g, '$1, "confidence":');

  // Recover partial suggestions when the last entry is truncated/malformed — walk
  // backwards through },  boundaries and close the array at the first valid one.
  const tryTruncate = (json) => {
    const sugStart = json.indexOf('"suggestions"');
    if (sugStart === -1) return json;
    let cursor = json.lastIndexOf('},');
    while (cursor > sugStart) {
      const candidate = json.substring(0, cursor + 1) + '] }';
      try { JSON.parse(candidate); return candidate; } catch { /* try earlier boundary */ }
      cursor = json.lastIndexOf('},', cursor - 1);
    }
    return json;
  };

  // Normalise a suggestion that has type/target/from/to at the top level (no change wrapper).
  const normaliseSuggestion = (s) => {
    if (s.change) return s;
    const type = s.type || s.changeType;
    if (!type) return s;
    return {
      ...s,
      change: { type, target: s.target ?? s.changeTarget ?? null, from: s.from ?? s.changeFrom ?? null, to: s.to ?? s.changeTo ?? null },
    };
  };

  const parseSuggestions = (parsed) => Array.isArray(parsed.suggestions)
    ? parsed.suggestions
        .filter(s => s && typeof s === "object")
        .map(normaliseSuggestion)
        .filter(s => typeof s.rank === "number" && s.change && typeof s.change.type === "string")
    : [];

  const colonFixed = repairMissingKeyColon(rawJson);
  const repaired = tryRepair(colonFixed);
  for (const candidate of [colonFixed, repaired, tryTruncate(colonFixed), tryTruncate(repaired)]) {
    try {
      const parsed = JSON.parse(candidate);
      const analysis = typeof parsed.analysis === "string" ? parsed.analysis : (narrativeOnly || "");
      return { analysis, suggestions: parseSuggestions(parsed), incomplete: false };
    } catch { /* try next candidate */ }
  }

  // Both parse attempts failed. Prefer any narrative outside the JSON block,
  // then try to salvage the analysis string without exposing raw JSON.
  if (narrativeOnly) {
    return { analysis: narrativeOnly, suggestions: [], incomplete: false };
  }
  const recovered = extractLooseAnalysis(colonFixed) || extractLooseAnalysis(rawInput);
  if (recovered.trim()) {
    return { analysis: recovered.trim(), suggestions: [], incomplete: true };
  }
  const cleaned = stripStructuredBlock(rawInput);
  if (cleaned && !/^\s*[{[]/.test(cleaned)) {
    return { analysis: cleaned, suggestions: [], incomplete: false };
  }
  if (!jsonBlock && rawInput.trim() && !/^\s*[{[]/.test(rawInput)) {
    return { analysis: rawInput.trim(), suggestions: [], incomplete: false };
  }
  return { analysis: INCOMPLETE_SUGGESTION_MESSAGE, suggestions: [], incomplete: true };
}

export function applySuggestionPatch(model, change) {
  const clone = JSON.parse(JSON.stringify(model));
  if (!change || !change.type) return clone;

  if (change.type === "entityTypeCount") {
    const entities = clone.entityTypes || [];
    const found = entities.find(e => e.name === change.target || e.id === change.target);
    if (!found) return clone;
    const oldCount = Number(found.count) || 1;
    const newCount = Number.isInteger(change.to) ? change.to : parseInt(change.to, 10);
    found.count = newCount;
    // Engine overwrites count with shiftSchedule[0].capacity — scale all shift periods too.
    if (Array.isArray(found.shiftSchedule) && found.shiftSchedule.length > 0 && oldCount > 0) {
      const scale = newCount / oldCount;
      found.shiftSchedule = found.shiftSchedule.map(p => ({
        ...p,
        capacity: Math.max(1, Math.round(p.capacity * scale)),
      }));
    }
    return clone;
  }

  if (change.type === "queueCapacity") {
    const queues = clone.queues || [];
    const found = queues.find(q => q.name === change.target || q.id === change.target);
    if (!found) return clone;
    found.capacity = change.to;
    return clone;
  }

  if (change.type === "stateVariable") {
    const vars = clone.stateVariables || [];
    const found = vars.find(v => v.name === change.target || v.id === change.target);
    if (!found) return clone;
    found.initialValue = change.to;
    return clone;
  }

  if (change.type === "bEventDistParam") {
    const [eventName, paramKey] = (change.target || "").split(".");
    const ev = (clone.bEvents || []).find(e => e.name === eventName || e.id === eventName);
    const sched = ev?.schedules?.[0];
    if (sched?.distParams && paramKey && paramKey in sched.distParams) {
      sched.distParams[paramKey] = change.to;
    }
    return clone;
  }

  if (change.type === "cEventDistParam") {
    const [eventName, paramKey] = (change.target || "").split(".");
    const ev = (clone.cEvents || []).find(e => e.name === eventName || e.id === eventName);
    const sched = ev?.cSchedules?.[0];
    if (sched?.distParams && paramKey && paramKey in sched.distParams) {
      sched.distParams[paramKey] = change.to;
    }
    return clone;
  }

  if (change.type === "shiftPeriodCapacity") {
    const dotIdx = (change.target || "").lastIndexOf(".");
    if (dotIdx === -1) return clone;
    const entityName = change.target.slice(0, dotIdx);
    const periodTime = Number(change.target.slice(dotIdx + 1));
    const et = (clone.entityTypes || []).find(e => e.name === entityName || e.id === entityName);
    if (!et || !Array.isArray(et.shiftSchedule)) return clone;
    const period = et.shiftSchedule.find(p => Number(p.time) === periodTime);
    if (!period) return clone;
    period.capacity = change.to;
    if (periodTime === 0) et.count = change.to;
    return clone;
  }

  return clone;
}

export function promptWordEstimate(prompt) {
  const text = (prompt?.messages || []).map(message => message.content).join(" ");
  return Math.ceil(text.split(/\s+/).filter(Boolean).length * 1.3);
}

export function buildResultsQueryPrompt(question, model = {}, results = {}, conversationHistory = [], options = {}) {
  const system = "You are a simulation results analyst. Answer questions about the simulation run using only the provided KPI data. You have per-queue wait percentiles (p50, p90, p95, p99), per-resource utilisation and idle counts, and per-queue blocking/balking counters. Be concise and specific — always cite exact KPI values. If the data does not contain the answer, say so clearly. Never invent numbers. " + NOTES_PRIORITY_GUARDRAIL;

  // Resend the full data context on every turn, not just the first — a follow-up
  // question may ask about a fact (e.g. a resource count) that the LLM's own prior
  // answer never restated, and conversation history alone is not a reliable source
  // of truth for numeric data. The payload is small enough that resending it each
  // turn is cheap and removes the risk of the model fabricating an unsupported number.
  const summary = getSummary(results);
  const kpis = buildKpis(model, results);
  const entityTypes = (model.entityTypes || []).map(e => ({ name: e.name, role: e.role }));
  const queues = (model.queues || []).map(q => ({
    name: q.name,
    discipline: q.discipline,
    capacity: q.capacity,
    customerType: q.customerType,
  }));
  const perQueue = results.perQueue || {};
  const dataPayload = {
    model: {
      name: model.name || DEFAULT_MODEL_NAME,
      description: model.description || "",
      notes: model.notes || "",
      entityTypes,
      queues,
      stateVariables: (model.stateVariables || []).map(v => ({ name: v.name, initialValue: v.initialValue })),
    },
    kpis,
    summary: {
      warmupPeriod: summary.warmupPeriod,
      maxSimTime: summary.maxSimTime,
      totalEntities: summary.total,
      served: summary.served,
      reneged: summary.reneged,
      balked: summary.balked,
      avgWait: summary.avgWait,
      avgService: summary.avgSvc,
      avgSojourn: summary.avgSojourn,
    },
    perQueue: Object.keys(perQueue).length ? perQueue : null,
    timeSeriesAvailable: !!(Array.isArray(results.timeSeries) && results.timeSeries.length > 0),
  };
  const userContent = truncateWords(JSON.stringify({ question, data: dataPayload }));

  const messages = [
    { role: "system", content: system },
    ...conversationHistory.map(msg => ({ role: msg.role, content: msg.content })),
    { role: "user", content: userContent },
  ];

  return {
    kind: "query",
    messages,
    max_tokens: 600,
  };
}

// ── Sprint 70 — Constrained Plan Refinement ─────────────────────────────────

function extractScheduleDigest(model = {}) {
  const entries = [];
  const schedules = Array.isArray(model.schedules) ? model.schedules : [];
  const shiftSchedules = Array.isArray(model.shiftSchedules) ? model.shiftSchedules : [];
  for (const s of schedules) {
    entries.push({
      eventId: s.eventId || s.id,
      startTime: s.startTime ?? s.start ?? null,
      endTime: s.endTime ?? s.end ?? null,
      resourceType: s.resourceType || s.entityTypeName || null,
      count: s.count ?? null,
      shiftPattern: s.shiftPattern || null,
    });
  }
  for (const s of shiftSchedules) {
    entries.push({
      eventId: s.eventId || s.id,
      startTime: s.startTime ?? s.start ?? null,
      endTime: s.endTime ?? s.end ?? null,
      resourceType: s.resourceType || s.entityTypeName || null,
      count: s.count ?? null,
      shiftPattern: s.shiftPattern || s.pattern || null,
    });
  }
  // ADR-016: arrival timetable schedules linked via scheduleRef on bEvents.
  // Include a digest entry per linked schedule so the LLM knows the event name
  // and how many timetabled arrivals are defined.
  for (const be of model.bEvents || []) {
    for (const s of be.schedules || []) {
      if (!s.scheduleRef) continue;
      entries.push({
        eventId: be.id,
        eventName: be.name || be.id,
        type: "arrivalTimetable",
        scheduleRef: s.scheduleRef,
        rowCount: Array.isArray(s.rows) && s.rows.length > 0 ? s.rows.length : null,
      });
    }
  }
  return entries;
}

function extractCapacityEnvelope(model = {}) {
  const servers = (model.entityTypes || []).filter(e => e.role === "server");
  return servers.map(s => {
    const shiftWindows = Array.isArray(s.shiftSchedule) ? s.shiftSchedule : [];
    return {
      name: s.name || s.id,
      totalCount: finiteOrNull(s.count),
      shiftWindows: shiftWindows.map(w => ({ time: w.time, capacity: w.capacity })),
    };
  });
}

export function buildPlanRefinementPrompt(model = {}, experimentConfig = {}, results = {}) {
  const system = [
    "You are an expert discrete-event simulation analyst specialising in constrained scheduling.",
    "The user has run a simulation with a fixed plan — either a resource capacity plan (shift windows) or an arrival timetable, or both.",
    "Your task is to recommend tactical adjustments to the schedule that improve goal attainment without increasing total resource capacity.",
    "You must not recommend adding servers, increasing staff counts, or any other capacity increase.",
    "Treat resource counts and shift windows as hard constraints.",
    "When the scheduleDigest contains arrivalTimetable entries, the plan is a fixed arrival timetable — recommend timing adjustments to smooth demand rather than adding capacity.",
    "Distinguish clearly between recommendations that are within current capacity and any constraints that make full goal attainment infeasible.",
    NOTES_PRIORITY_GUARDRAIL,
    NO_INVENTED_METRICS_GUARDRAIL,
  ].join(" ");

  const goalGaps = buildGoalGaps(model, results.aggregateStats || {}, { ...getSummary(results), waitDist: results?.waitDist, runtimeMetrics: results?.runtimeMetrics });
  const queues = extractQueues(model, results);
  const kpiSummary = queues.map(q => ({
    name: q.name,
    meanWait: q.meanWait,
    p90Wait: q.p90,
    utilisation: null,
    balkCount: q.balkCount,
    blockingCount: q.blockingCount,
  }));

  const summary = getSummary(results);
  const resources = extractResources(model, summary);
  for (const r of resources) {
    const kq = kpiSummary.find(k => k.name === r.name);
    if (kq) kq.utilisation = r.utilisation;
    else kpiSummary.push({ name: r.name, meanWait: null, p90Wait: null, utilisation: r.utilisation });
  }

  const containerLevels = extractContainerLevels(model, summary, results?.timeSeries);

  const payload = {
    model: {
      name: model.name || DEFAULT_MODEL_NAME,
      description: model.description || "",
      notes: model.notes || "",
    },
    scheduleDigest: extractScheduleDigest(model),
    capacityEnvelope: extractCapacityEnvelope(model),
    goalGaps: goalGaps || [],
    kpiSummary,
    ...(containerLevels ? { containerLevels } : {}),
    ...(hasOverTime(containerLevels) ? { containerLevelsNote: CONTAINER_OVER_TIME_NOTE } : {}),
    constraintStatement: "Resource counts and shift windows are fixed. Recommend schedule timing and sequencing changes only.",
  };

  const outputSchema = JSON.stringify({
    analysis: "string — 100–150 word plain-English summary of the scheduling situation and what is and is not achievable",
    recommendations: [
      {
        rank: 1,
        targetScheduleId: "id of the schedule entry to modify",
        change: "plain-English description of the proposed change",
        rationale: "why this change closes the goal gap",
        goalImpact: "which goals are expected to improve and by how much",
        feasible: true,
        revisedEntry: { "...": "revised schedule object" },
      },
    ],
    infeasibleGoals: [
      { goalLabel: "string", reason: "why this goal cannot be met within current capacity" },
    ],
  }, null, 2);

  const instruction = `Respond with a fenced \`\`\`json block using this exact schema:\n${outputSchema}`;

  return {
    kind: "plan-refinement",
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: truncateWords(JSON.stringify({ instruction, ...payload }, null, 2)),
      },
    ],
    max_tokens: 1800,
  };
}

export function parsePlanRefinementResponse(text = "") {
  // Match complete fenced block, or an incomplete one (truncated before closing ```)
  const fenceMatch = text.match(/```json\s*([\s\S]*?)```/);
  const incompleteFence = !fenceMatch && text.match(/```json\s*([\s\S]+)$/);
  const tagMatch = !fenceMatch && !incompleteFence && text.match(/<json>\s*([\s\S]*?)<\/json>/i);
  const rawJson = repairMissingKeyColon(
    fenceMatch ? fenceMatch[1].trim()
    : incompleteFence ? incompleteFence[1].trim()
    : tagMatch ? tagMatch[1].trim()
    : text.trim()
  );

  const mapRecommendations = (arr) => Array.isArray(arr)
    ? arr.filter(r => r && typeof r === "object").map(r => ({
        rank: r.rank ?? 1,
        targetScheduleId: r.targetScheduleId || null,
        change: r.change || "",
        rationale: r.rationale || "",
        goalImpact: r.goalImpact || "",
        feasible: Boolean(r.feasible),
        revisedEntry: r.revisedEntry || null,
      }))
    : [];

  try {
    const parsed = JSON.parse(rawJson);
    return {
      analysis: typeof parsed.analysis === "string" ? parsed.analysis : "",
      recommendations: mapRecommendations(parsed.recommendations),
      infeasibleGoals: Array.isArray(parsed.infeasibleGoals)
        ? parsed.infeasibleGoals.map(g => ({ goalLabel: g.goalLabel || "", reason: g.reason || "" }))
        : [],
    };
  } catch {
    // No JSON structure detected — treat the whole response as a plain-text analysis
    if (!fenceMatch && !incompleteFence && !tagMatch) {
      return { analysis: text.trim(), recommendations: [], infeasibleGoals: [] };
    }

    // Truncated JSON — try to salvage the analysis field and any complete recommendation objects
    const analysisMatch = rawJson.match(/"analysis"\s*:\s*"((?:[^"\\]|\\.)*)"/);;
    const analysis = analysisMatch
      ? analysisMatch[1].replace(/\\n/g, "\n").replace(/\\"/g, '"')
      : "";

    // Attempt to extract complete recommendation objects from partial JSON
    const recs = [];
    const recPattern = /\{[^{}]*"rank"\s*:\s*(\d+)[^{}]*"change"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = recPattern.exec(rawJson)) !== null) {
      recs.push({ rank: Number(m[1]), targetScheduleId: null, change: m[2].replace(/\\n/g, "\n"), rationale: "", goalImpact: "", feasible: true, revisedEntry: null });
    }

    return { analysis: analysis || "Analysis incomplete — response was truncated. Try again.", recommendations: recs, infeasibleGoals: [] };
  }
}

export function applySchedulePatch(model, card) {
  const clone = JSON.parse(JSON.stringify(model));
  if (!card || !card.targetScheduleId) {
    throw new Error("applySchedulePatch: card.targetScheduleId is required");
  }
  const id = card.targetScheduleId;

  const schedules = Array.isArray(clone.schedules) ? clone.schedules : [];
  const shiftSchedules = Array.isArray(clone.shiftSchedules) ? clone.shiftSchedules : [];

  const schedIdx = schedules.findIndex(s => (s.id || s.eventId) === id);
  if (schedIdx !== -1) {
    clone.schedules[schedIdx] = { ...clone.schedules[schedIdx], ...card.revisedEntry };
    return clone;
  }

  const shiftIdx = shiftSchedules.findIndex(s => (s.id || s.eventId) === id);
  if (shiftIdx !== -1) {
    clone.shiftSchedules[shiftIdx] = { ...clone.shiftSchedules[shiftIdx], ...card.revisedEntry };
    return clone;
  }

  throw new Error(`applySchedulePatch: no schedule entry found with id "${id}"`);
}

export function buildCiResults(aggregateStats = {}) {
  return Object.entries(aggregateStats)
    .filter(([, stat]) => stat && stat.n >= 2)
    .map(([name, stat]) => ({
      name,
      mean: finiteOrNull(stat.mean),
      ci95Lower: finiteOrNull(stat.lower),
      ci95Upper: finiteOrNull(stat.upper),
      stdDev: finiteOrNull(stat.stdDev),
      n: stat.n,
    }));
}

export function buildModelDescriptionPrompt(model = {}, results = {}) {
  const hasCost = [
    ...(model.bEvents || []),
    ...(model.cEvents || []),
  ].some(ev => {
    const effects = Array.isArray(ev.effect) ? ev.effect : [ev.effect || ''];
    return effects.some(e => String(e).includes('COST('));
  });
  const hasShifts = (model.entityTypes || []).some(
    et => et.role === 'server' && Array.isArray(et.shiftSchedule) && et.shiftSchedule.length > 0
  );
  const hasContainers = Array.isArray(model.containerTypes) && model.containerTypes.length > 0;
  const hasFailures = (model.entityTypes || []).some(et => et.role === 'server' && et.mtbfDist);
  const hasPriority = (model.queues || []).some(q => q.discipline && q.discipline !== 'FIFO');
  const summary = getSummary(results);
  const isPlanBased = summary.avgPlanDeviation != null ||
    (model.bEvents || []).some(be =>
      (be.schedules || []).some(s => s.scheduleRef || (Array.isArray(s.rows) && s.rows.length > 0))
    );

  const context = {
    name: model.name || DEFAULT_MODEL_NAME,
    entityTypes: (model.entityTypes || []).map(et => ({
      name: et.name,
      role: et.role,
      ...(et.role === 'server' ? { count: et.count } : {}),
    })),
    queues: (model.queues || []).map(q => ({ name: q.name, discipline: q.discipline || 'FIFO' })),
    goals: (model.goals || []).filter(g => g.label || g.metric).map(g => ({ label: g.label || (g.scope?.name ? `${g.scope.name} — ${g.metric}` : g.metric), target: g.target })),
    features: { hasCost, hasShifts, hasContainers, hasFailures, hasPriority, isPlanBased },
  };

  const system = [
    "You are writing a plain-English description of a discrete-event simulation model for inclusion in a professional client report.",
    "Your audience is a non-technical reader — a manager or board member, not a simulation practitioner.",
    "Write 100–160 words.",
    "Describe what real-world system this model represents (inferred from the entity and queue names).",
    "Explain what flows through the system, where congestion or waiting can occur, and what the key capacity constraints are.",
    isPlanBased
      ? "The model is driven by a pre-planned timetable or schedule — mention that results are based on the planned service timetable."
      : "",
    "If notable features are present (priority queuing, equipment failures, shift patterns, cost tracking), mention them in plain language.",
    "Do NOT interpret results — this is a description of what is modelled, not what the results show.",
    "Do NOT use technical simulation terms such as B-event, C-event, macro, ARRIVE, COMPLETE, FEL, DES, or entity.",
    "Tone: professional, clear, suitable for a board-level management report.",
  ].filter(Boolean).join(" ");

  return {
    kind: "model-description",
    messages: makeMessages(system, context, "Write the model description now."),
    max_tokens: 400,
  };
}

export function buildReportRecommendationsPrompt(model = {}, results = {}) {
  const summary = getSummary(results);
  const system = [
    "You are a queueing systems expert producing a structured recommendations section for a simulation analysis report.",
    "Produce exactly 3 recommendations based on the data provided. If fewer than 3 meaningful recommendations exist, produce fewer — do not pad with weak suggestions.",
    "Respond with a fenced ```json block containing ONLY a JSON array and nothing else.",
    "Each element must have: priority (integer 1-3), headline (max 10 words, imperative), finding (1-2 sentences with specific numbers), action (1-2 sentences, concrete and specific), expectedImpact (1 sentence), confidence (HIGH | MEDIUM | LOW).",
    "confidence is HIGH when supported by replicated CI data, MEDIUM for single-run results, LOW when inferred.",
  ].join(" ");

  const goalGaps = buildGoalGaps(model, results.aggregateStats || {}, { ...getSummary(results), waitDist: results?.waitDist, runtimeMetrics: results?.runtimeMetrics });
  const entityAnomalies = extractEntityAnomalies(results);
  const queues = extractQueues(model, results);
  const resources = extractResources(model, summary);
  const outcomes = extractOutcomes(summary);
  const containerLevels = extractContainerLevels(model, summary, results?.timeSeries);

  const payload = {
    model: { name: model.name || DEFAULT_MODEL_NAME, goals: goalsToPrompt(model) },
    kpis: { avgWait: finiteOrNull(summary.avgWait), avgSvc: finiteOrNull(summary.avgSvc), served: finiteOrNull(summary.served), reneged: finiteOrNull(summary.reneged), balked: finiteOrNull(summary.balked), avgWIP: finiteOrNull(summary.avgWIP), ...(outcomes ? { outcomes } : {}) },
    aggregateStats: results.aggregateStats || {},
    ...(goalGaps ? { goalGaps } : {}),
    // queues/resources scale with model size — placed after the small fixed-size
    // validated data above so truncation (see MAX_PROMPT_WORDS), if it ever fires,
    // clips these instead.
    queues,
    resources,
    ...(entityAnomalies ? { entityAnomalies } : {}),
    ...(containerLevels ? { containerLevels } : {}),
    ...(hasOverTime(containerLevels) ? { containerLevelsNote: CONTAINER_OVER_TIME_NOTE } : {}),
  };

  return {
    kind: "report-recommendations",
    messages: makeMessages(system, payload, "Produce the recommendations JSON array now."),
    max_tokens: 700,
  };
}

export function parseReportRecommendations(text) {
  try {
    const raw = String(text || "").trim();
    const fenced  = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const tagged  = !fenced && raw.match(/<json>\s*([\s\S]*?)<\/json>/i);
    const jsonStr = fenced ? fenced[1].trim() : tagged ? tagged[1].trim() : raw;
    const parsed = JSON.parse(jsonStr);
    if (Array.isArray(parsed)) return parsed;
    return [];
  } catch {
    return [];
  }
}

// ── AI Sidebar: design-context model Q&A ──────────────────────────────────────

// context.forceModelContext (set by callers when the model changed since the
// last turn) no longer changes anything here — the full model digest and the
// system guidance are both resent unconditionally on every turn regardless —
// but is left as an accepted, harmless no-op field rather than requiring
// call-site changes.
export function buildModelQueryPrompt(question, model = {}, history = [], context = {}) {
  // Resend the full model digest on every turn, not just the first — a follow-up
  // question may ask about a fact (e.g. an entity count) that the LLM's own prior
  // answer never restated, and conversation history alone is not a reliable source
  // of truth for numeric data.
  let userContent, systemContent;
  {
    const entityTypes = (model.entityTypes || []).map(et => {
      const entry = { name: et.name || et.id, role: et.role || 'customer' };
      if (et.role === 'server') entry.count = et.count ?? 1;
      const attrs = (et.attrDefs || []).filter(a => a.name).map(a => ({
        name: a.name,
        valueType: a.valueType || 'number',
        ...(a.defaultValue != null && a.defaultValue !== '' ? { defaultValue: a.defaultValue } : {}),
      }));
      if (attrs.length) entry.attributes = attrs;
      if (et.mtbfDist) entry.failureModel = { mtbfDist: et.mtbfDist, mttrDist: et.mttrDist, failureScope: et.failureScope || "unit" };
      if (et.turnaroundDist) entry.turnaround = { dist: et.turnaroundDist, params: et.turnaroundDistParams };
      return entry;
    });

    const queues = (model.queues || []).map(q => ({
      name: q.name || q.id,
      discipline: q.discipline || 'FIFO',
      capacity: q.capacity ?? null,
      customerType: q.customerType || null,
    }));

    const bEvents = (model.bEvents || []).slice(0, 12).map(ev => {
      const effects = Array.isArray(ev.effect) ? ev.effect : (ev.effect ? [ev.effect] : []);
      const effectTypes = [...new Set(
        effects.map(e => String(e).match(/^\w+/)?.[0]?.toUpperCase()).filter(Boolean)
      )];
      return { name: ev.name || ev.id, effectTypes: effectTypes.length ? effectTypes : ['none'] };
    });

    const cEvents = (model.cEvents || []).slice(0, 12).map(ev => {
      const effects = Array.isArray(ev.effect) ? ev.effect : (ev.effect ? [ev.effect] : []);
      const effectTypes = [...new Set(
        effects.map(e => String(e).match(/^\w+/)?.[0]?.toUpperCase()).filter(Boolean)
      )];
      return { name: ev.name || ev.id, priority: ev.priority ?? null, effectTypes: effectTypes.length ? effectTypes : ['none'] };
    });

    const goals = (model.goals || []).filter(g => g.metric && g.target).map(g => ({
      label: g.label || g.metric,
      metric: g.metric,
      operator: g.operator || '<',
      target: parseFloat(g.target),
    }));

    const sectionsDigest = buildSectionsDigest(model);
    const stateVariables = (model.stateVariables || []).filter(v => v.name).map(v => ({
      name: v.name, initialValue: v.initialValue ?? null,
    }));

    const modelDigest = {
      name: model.name || 'Unnamed',
      description: model.description || '',
      notes: model.notes || '',
      entityTypes,
      queues,
      bEvents: bEvents.length ? bEvents : undefined,
      cEvents: cEvents.length ? cEvents : undefined,
      goals: goals.length ? goals : undefined,
      sections: sectionsDigest.length ? sectionsDigest : undefined,
      stateVariables: stateVariables.length ? stateVariables : undefined,
    };

    if (context.currentTab) modelDigest._currentTab = context.currentTab;
    if (context.workflowMode) modelDigest._workflowMode = context.workflowMode;

    systemContent = [
      "You are assisting a simulation modeller in flow. You have full knowledge of the model structure below.",
      "Give concrete, specific answers that reference the model's actual entities, queues, events, and attributes by name.",
      "When asked to review a specific editor tab (entity types, queues, B-events, C-events, sections, state variables), focus your analysis on that area.",
      "If the model has C-events, you can reason about conditional event logic and whether the conditions and effects are correctly wired.",
      "Each C-event (Activity) is one of: Service — claims a resource for a sampled duration via ASSIGN, optionally co-seizing several resource types at once via COSEIZE; Delay — holds the entity for a sampled duration without claiming any resource, via the DELAY macro; or an advanced effect such as JOIN/MATCH/BATCH/SPLIT/UNBATCH (merging or splitting entities) or PREEMPT/FAIL/REPAIR (resource interruption and failure modelling). A Service activity may also preempt: ASSIGN(Queue, ServerType, PREEMPT, ...) takes a resource from lower-ranked work when none is idle. Don't assume every C-event claims a resource.",
      "A Delay-type C-event's completion B-event must leave its effect EMPTY when that B-event uses conditional or probabilistic routing — do NOT add COMPLETE() alongside a routing table. COMPLETE() marks the entity fully done immediately, and the routing table only fires for an entity still in a 'waiting' state, so adding COMPLETE() silently skips the routing table entirely rather than erroring. Use COMPLETE() only when the entity always exits with no routing at all; the exit/null-queue routing branch already ends the entity's journey on its own.",
      "Balking and reneging are configured on the Queue itself (a queue's balkProbability/balkCondition and renegeDist/renegeDistParams fields), not as a B-event effect. A queue with neither field set has no balking or reneging.",
      "If the model has performance goals, you can assess whether the model structure is sufficient to measure them.",
      "If a question requires running the simulation to answer definitively (e.g. 'what is the average wait?'), say so — you can only reason about the model definition, not predict results.",
      "Do not invent data not present in the model context above.",
      NOTES_PRIORITY_GUARDRAIL,
    ].join('\n\n');

    userContent = truncateWords(JSON.stringify({ question, model: modelDigest }, null, 2));
  }

  // The detailed, model-design-aware systemContent built above used to be
  // discarded — only a short generic string ("You are assisting..." on the
  // first turn, an even thinner "Continue assisting..." on every turn after)
  // ever reached the model, so the DELAY/COMPLETE() routing gotcha, the
  // Activity Type distinction, and the balking/reneging-lives-on-Queue fact
  // were computed but never sent. Sent unconditionally now — every turn, not
  // just the first — since userContent already resends the full model digest
  // on every turn for the same reason (conversation history alone isn't a
  // reliable source of truth), and a follow-up question can just as easily
  // turn on one of these app-design facts as a first question can. A single,
  // unchanging system message across a conversation is also exactly what
  // prompt caching wants, which the old first-turn/follow-up wording split
  // would have defeated.
  const messages = [
    { role: 'system', content: systemContent },
    ...history.slice(-8),
    { role: 'user', content: userContent },
  ];

  // 600 was too low for a multi-part ask like "give me an overview of this
  // model's structure — entities, queues, events, and flow": Anthropic would
  // hit stop_reason: max_tokens and cut the reply off mid-sentence for any
  // non-trivial model. 4000 gives comparable headroom to
  // buildExplainResultsPrompt's 2400.
  return { kind: 'model_query', messages, max_tokens: 4000 };
}

// ── Explore: adaptive batch analysis with opportunity identification ──────────

/**
 * Builds a prompt that asks the LLM to identify bottlenecks, quick wins, and
 * investment opportunities from a statistically validated batch result.
 *
 * @param {Object} model
 * @param {Object} combinedResult  - output of makeBatchResult
 * @param {Object} aggregateStats  - output of summarizeReplicationResults (CI per metric path)
 * @param {Object} ciSummary       - { kpiPath, ci, converged, finalReps, relativeHalfWidth }
 * @param {string} tier            - 'free' | 'standard' | 'pro'
 * @returns {{ kind: string, messages: Array, max_tokens: number }}
 */
export function buildBatchAnalysisPrompt(model, combinedResult, aggregateStats, ciSummary, tier) {
  const system =
    "You are an expert discrete-event simulation analyst. You have been given statistically " +
    "validated batch simulation results. Identify improvement opportunities in a structured format. " +
    "Be specific: cite queue names, utilisation percentages, and CI ranges from aggregateStats. " +
    "Keep each point to one sentence. Use only the data provided — do not invent figures. " +
    NOTES_PRIORITY_GUARDRAIL + " " + NO_INVENTED_METRICS_GUARDRAIL;

  const kpis = buildKpis(model, combinedResult);
  const goals = goalsToPrompt(model);

  const rwhText = ciSummary.relativeHalfWidth != null
    ? `±${ciSummary.relativeHalfWidth.toFixed(1)}%`
    : "unknown";

  const goalGaps = buildGoalGaps(model, aggregateStats, { ...getSummary(combinedResult), waitDist: combinedResult?.waitDist, runtimeMetrics: combinedResult?.runtimeMetrics });
  const bEvents = extractBEvents(model, combinedResult);
  const cEvents = extractCEvents(model, combinedResult);
  const payload = {
    model: {
      name: model.name || DEFAULT_MODEL_NAME,
      description: model.description ? truncateWords(model.description, 60) : undefined,
      notes: model.notes ? truncateWords(model.notes, 60) : undefined,
      goals,
      entityTypes: (model.entityTypes || []).map(e => ({ name: e.name, role: e.role, count: e.count })),
      queues: (model.queues || []).map(q => ({ name: q.name, capacity: q.capacity ?? null })),
      stateVariables: (model.stateVariables || []).filter(v => v.name).map(v => ({ name: v.name, initialValue: v.initialValue ?? null })),
      ...(bEvents ? { bEvents } : {}),
      ...(cEvents ? { cEvents } : {}),
    },
    statisticalContext: {
      finalReplications: ciSummary.finalReps,
      converged: ciSummary.converged,
      relativeHalfWidth: rwhText,
      tier,
      primaryKpi: ciSummary.kpiPath,
      ci: ciSummary.ci
        ? {
            mean: finiteOrNull(ciSummary.ci.mean),
            lower: finiteOrNull(ciSummary.ci.lower),
            upper: finiteOrNull(ciSummary.ci.upper),
            halfWidth: finiteOrNull(ciSummary.ci.halfWidth),
          }
        : null,
    },
    // aggregateStats and goalGaps are the statistically-validated figures the system
    // prompt (NO_INVENTED_METRICS_GUARDRAIL) requires the model to cite verbatim, and
    // they're small and fixed-size (one entry per tracked metric/goal). kpis is placed
    // after them, not before: it grows with the model (one entry per queue/resource),
    // so if the word budget above is ever exceeded for an unusually large model, it's
    // kpis' tail that gets clipped — not the compact validated data the guardrail
    // depends on. See MAX_PROMPT_WORDS.
    aggregateStats: Object.fromEntries(
      Object.entries(aggregateStats || {})
        .filter(([, v]) => v && v.n > 0)
        .map(([k, v]) => [k, { n: v.n, mean: finiteOrNull(v.mean), lower: finiteOrNull(v.lower), upper: finiteOrNull(v.upper) }])
    ),
    ...(goalGaps?.length ? { goalGaps } : {}),
    kpis,
  };

  // Deliberately not asking for exact current/target/gap/MET-MISSED restatement here —
  // a deterministic Goal Status checklist (built directly from goalGaps, no LLM
  // involvement) is rendered alongside this section in the UI, so this prose should
  // stay qualitative rather than give the model a second chance to misstate a figure.
  const goalsSection = goalGaps?.length
    ? "### Goals\nIn 1–2 sentences per goal, describe qualitatively whether performance is trending toward or away from each goal and why. " +
      "Do not restate the goal's exact current value, target, gap, or MET/MISSED status — that is shown separately in a Goal Status checklist.\n"
    : "";

  const truncatedInstr = kpis.warning_phaseCTruncated
    ? ` NOTE: This batch or individual run may contain unreliable results — conditional-event logic couldn't resolve within its pass limit${kpis.warning_phaseCTruncatedCount != null && kpis.warning_phaseCTruncatedOfReplications != null ? ` (${kpis.warning_phaseCTruncatedCount} of ${kpis.warning_phaseCTruncatedOfReplications} replications affected)` : ""}, so some events that should have fired may not have. Mention this caveat in the Confidence Summary.`
    : "";

  const sectionList = goalGaps?.length
    ? "Bottlenecks, Quick Wins, Investment Opportunities, Goals, Automatable Changes, Confidence Summary"
    : "Bottlenecks, Quick Wins, Investment Opportunities, Automatable Changes, Confidence Summary";

  const instruction =
    `Produce a structured analysis with exactly these sections: ${sectionList}.\n` +
    "### Bottlenecks\nRank the top 3 bottlenecks by impact on throughput or wait time. " +
    "For each state the queue/resource name, utilisation or wait metric, and why it is a bottleneck.\n" +
    "### Quick Wins\nIn 2–3 sentences of prose (NO numbered list), describe the most impactful policy or scheduling change achievable without adding resources (e.g. priority rules, routing, warmup period). Do NOT use numbered list items in this section.\n" +
    "### Investment Opportunities\nIn 1–2 sentences of prose (NO numbered list), describe structural improvements requiring additional resources or redesign. Do NOT use numbered list items in this section.\n" +
    goalsSection +
    "### Automatable Changes\nList up to 3 changes that can be expressed as a single numeric parameter update to the existing model. " +
    "Allowed types: (a) server/entity-type count, (b) queue capacity limit, (c) state variable initial value, (d) a numeric distribution parameter on a bEvent (inter-arrival) or cEvent (service) that has a single schedule — cite the event name, param key, current value, and proposed value from the model data. " +
    "For each item cite the exact current value from the model data and propose a specific new number — no ranges, no vague directions. " +
    "Format each as a numbered item, e.g. '1. Increase Nurse count from 2 to 3 — expected to reduce avgWait by ~30%' or '2. Reduce Arrivals inter-arrival rate from 0.5 to 0.4'. " +
    "If no such changes are warranted by the data, omit this section entirely.\n" +
    "### Confidence Summary\nOne paragraph: state whether results are statistically robust, " +
    "cite the CI and replication count, and flag any caveats from non-convergence or warnings.\n\n" +
    "NUMBER FORMAT: Express all numeric values to at most 1 decimal place. Express all utilisation values as integer percentages (e.g. '57%' not '57.3%' or '0.57'). Express all time values to at most 1 decimal place." +
    truncatedInstr;

  return {
    kind: "batch_analysis",
    messages: makeMessages(system, payload, instruction),
    max_tokens: 2000,
  };
}

/**
 * Converts a free-text improvement opportunity into a single structured change object,
 * using the same schema as buildSuggestionPrompt so applySuggestionPatch can apply it.
 */
export function buildApplyOpportunityPrompt(opportunityText, model = {}, results = {}) {
  const system = [
    "You are a queueing systems expert. Given a simulation improvement opportunity and the current model,",
    "produce a single structured change in the exact JSON format specified.",
    "Be specific: name the exact parameter, its current value from the model, and the proposed new value.",
    "If the improvement is directional (e.g. 'increase doctors') but no specific number is given,",
    "choose a sensible increment (+1 server, or the smallest change expected to improve the KPI) and explain in 'predicted'.",
    "Use type 'manual' ONLY if the change cannot be expressed as a single numeric field update.",
  ].join(" ");

  const entityTypes = (model.entityTypes || []).map(e => {
    const entry = { name: e.name, role: e.role, count: e.count };
    if (e.role === "server" && Array.isArray(e.shiftSchedule) && e.shiftSchedule.length > 0) {
      entry.shiftSchedule = `${e.shiftSchedule.length} period(s)`;
    }
    return entry;
  });
  const queues = (model.queues || []).map(q => ({
    name: q.name, capacity: q.capacity ?? null,
  }));
  const stateVariables = (model.stateVariables || []).filter(v => v.name).map(v => ({
    name: v.name, initialValue: v.initialValue ?? null,
  }));
  const bEvents = extractBEvents(model, results || {});
  const cEvents = extractCEvents(model, results || {});
  const kpis = buildKpis(model, results || {});

  const payload = {
    opportunity: opportunityText,
    model: {
      name: model.name || DEFAULT_MODEL_NAME,
      entityTypes,
      queues,
      stateVariables,
      ...(bEvents ? { bEvents } : {}),
      ...(cEvents ? { cEvents } : {}),
    },
    kpis,
  };

  const instruction = [
    "Convert this improvement opportunity into a single structured change.",
    "Output one JSON block wrapped in ```json ... ``` fences with this schema:",
    '{ "analysis": "<one sentence explaining what will change and why>", "suggestions": [ { "rank": 1, "constraint": "<metric=value>", "cause": "<brief cause>", "change": { "type": "<entityTypeCount|queueCapacity|stateVariable|bEventDistParam|cEventDistParam|manual>", "target": "<exact name from model>", "from": <current number or null>, "to": <proposed number or null> }, "predicted": "<expected improvement>", "goalImpact": "<MET|MISSED|N/A>", "confidence": "<high|moderate|low>" } ] }',
    "AUTOMATABLE types — Run Comparison will apply this exact change to the model:",
    "  entityTypeCount  — change a server/entity type's numeric count. 'from' = exact current count from the model data, 'to' = exact new count. Works for shifted resources too — the engine automatically scales all shift period capacities proportionally.",
    "  queueCapacity    — change a queue's numeric capacity limit. 'from' = exact current cap, 'to' = exact new cap.",
    "  stateVariable    — change a state variable's numeric initialValue. 'from' = exact current value, 'to' = exact new value.",
    "  bEventDistParam  — change a numeric distribution parameter on a bEvent. 'target' = '<bEventName>.<paramKey>' (e.g. 'Arrivals.rate'). Only use when the bEvent has a single arrival stream with dist and distParams visible in the model data.",
    "  cEventDistParam  — change a numeric distribution parameter on a cEvent. 'target' = '<cEventName>.<paramKey>' (e.g. 'ServiceComplete.mean'). Only use when the cEvent has a single schedule with dist and distParams visible in the model data.",
    "  HARD REQUIREMENTS for ANY automatable type:",
    "  1. 'target' MUST exactly match the name from the model data.",
    "  2. 'from' MUST be the exact current numeric value — read it from the model data above. Do not guess.",
    "  3. 'to' MUST be a specific number, not a range, not null.",
    "  If the exact current value cannot be read from the model, use 'manual'.",
    "MANUAL type — user must implement this change in the model editor:",
    "  Use type 'manual' for EVERY other kind of change, including:",
    "  - Resource suggestions phrased without specific from/to numbers ('add resources', 'redistribute capacity')",
    "  - Queue discipline changes (FIFO → Priority, shortest-job-first, etc.)",
    "  - Routing or priority rule changes",
    "  - Distribution type changes (e.g. switching from Fixed to Exponential)",
    "  - Distribution parameter changes on bEvents with multiple arrival streams",
    "  - Shift period timing, time window, or staffing pattern changes (NOT a simple count change — changing only the count of a shifted resource uses entityTypeCount)",
    "  - Balking, reneging, or renege-condition modifications",
    "  - Adding a new entity type, queue, or event that does not yet exist in the model",
    "  - Any structural change that cannot be expressed as a single exact numeric field update.",
    "When in doubt, use 'manual'. A grayed-out button is far better than a comparison that makes no actual change.",
  ].join("\n");

  return {
    kind: "suggestion",
    messages: makeMessages(system, payload, instruction),
    max_tokens: 800,
  };
}

// ── Study proposals (Phase 3) ────────────────────────────────────────────────
//
// Both prompts below produce a StudyProposalPayload (src/contracts/study.ts)
// — the AI is only asked for the technical core of a Study (name/planType/
// parameters/objective/runBudget); `goals`/`baseSeed`/`origin` are always
// bound locally from context and never requested from or echoed by the AI
// (see the design note on StudyProposalPayload for why). Callers MUST run
// the response through validateStudyProposal() before trusting it, and MUST
// treat the result as a review/edit-only proposal — nothing runs until the
// user clicks Run.
//
// Objective metrics are restricted to the "summary.*" fields, matching the
// existing Studies-tab objective picker's own scope cut (see study.ts's
// Phase-1 note on this) — proposing a perResource/perQueue objective would
// require exposing resourceTypeId/queueId to the AI, which is out of scope
// here.

function sweepableParamsForPrompt(sweepableParams = []) {
  return sweepableParams.map(p => ({
    type: p.type,
    targetId: p.targetId,
    label: p.label,
    description: p.description,
    currentValue: p.currentValue,
    ...(p.scheduleIndex != null ? { scheduleIndex: p.scheduleIndex } : {}),
    ...(p.periodIndex != null ? { periodIndex: p.periodIndex } : {}),
    ...(p.paramKey != null ? { paramKey: p.paramKey } : {}),
  }));
}

const STUDY_PROPOSAL_PARAM_RULE = `Only propose parameters that appear in the "sweepableParams" list provided, referenced by their exact "type" and "targetId" (and "scheduleIndex"/"periodIndex"/"paramKey" when the listed parameter has them) — never invent a parameter, path, or id that is not listed.`;
const STUDY_PROPOSAL_OBJECTIVE_RULE = `Only propose an objective metric from this fixed list of summary metric fields: ${SUMMARY_METRIC_FIELDS.join(", ")}. objective.metricRef must be exactly { "kind": "summary", "field": "<one of those>" }, or objective may be null if no single metric should be optimised.`;
// A function, not a top-level constant: reads MAX_STUDY_REPLICATIONS lazily
// at prompt-build time rather than at module-import time, so importing this
// module never touches sweep-params.js's exports unless a Study-proposal
// prompt is actually built — tests that mock sweep-params.js without that
// export (most do; it predates this Phase-3 dependency) keep working.
function studyProposalBudgetRule() {
  return `runBudget.points * runBudget.replicationsPerPoint must not exceed ${MAX_STUDY_REPLICATIONS}. Prefer replicationsPerPoint of 5-10 for confidence-interval stability and spend the remaining budget on points.`;
}
const STUDY_PROPOSAL_SCHEMA = '{ "name": "<short study name>", "planType": "<plan type — see rule above>", "parameters": [ { "type": "<param type from sweepableParams>", "targetId": "<targetId from sweepableParams>", "range": { "min": <number>, "max": <number>, "step": <number> } } ], "objective": { "metricRef": { "kind": "summary", "field": "<summary field>" }, "direction": "min"|"max" } | null, "runBudget": { "points": <integer>, "replicationsPerPoint": <integer> } }';

/**
 * propose-study: input = an AI diagnosis result (DiagnosticsTab.jsx's
 * `diagnosisResult`) + the model's sweepable-parameter list; output = a
 * StudyDefinition proposal grounded in the diagnosis's findings.
 */
export function buildProposeStudyPrompt(diagnosisResult = {}, sweepableParams = []) {
  const system = [
    "You are a discrete-event simulation experiment designer.",
    "You are given an AI diagnosis of why a simulation model behaved unexpectedly, and a list of the model's sweepable parameters.",
    "Propose a Study: a plan to vary one or more of these parameters across a RANGE and evaluate the effect on a chosen metric — not a single fixed change.",
    STUDY_PROPOSAL_PARAM_RULE,
    STUDY_PROPOSAL_OBJECTIVE_RULE,
    'planType must be "grid1d" (exactly one parameter, a simple sweep), "grid2d" (exactly two parameters, a full grid), or "sampled" (one or more parameters, sampled together via Latin hypercube) — never "sequential" here, since that plan type requires seeding from a specific prior point, which a diagnosis does not provide.',
    studyProposalBudgetRule(),
    "Ground every proposed range in the diagnosis findings: if a finding points at a specific resource or queue as a bottleneck or cause, prefer a parameter that changes that resource/queue's capacity, with a range that plausibly resolves the finding without being wastefully wide.",
    "Respond ONLY with a single JSON object — no markdown fences, no preamble, no trailing commentary.",
    `Schema: ${STUDY_PROPOSAL_SCHEMA}`,
  ].join(" ");

  const payload = {
    diagnosis: diagnosisResult,
    sweepableParams: sweepableParamsForPrompt(sweepableParams),
  };

  return {
    kind: LLM_TASKS.PROPOSE_STUDY,
    messages: makeMessages(system, payload),
    max_tokens: 1200,
  };
}

/**
 * propose-next-study: input = a finished study's definition, its points
 * (params/metrics/feasible — never per-replication detail), and its
 * sensitivity ranking; output = a StudyDefinition with narrowed ranges
 * around the most promising region found, plus a short plain-language
 * rationale.
 */
export function buildProposeNextStudyPrompt(study = {}, points = [], sensitivity = null, sweepableParams = []) {
  const system = [
    "You are a discrete-event simulation experiment designer planning the NEXT Study in a sequence, given a completed Study's results.",
    "You are given: the finished Study's definition (parameters/ranges studied, objective, goals), its points (each point's parameter values, resulting metrics, and whether it met all goals), and a sensitivity ranking of which parameters most affect the objective.",
    "Propose a follow-up Study that narrows the parameter ranges around the most promising region found so far (the point(s) closest to or best satisfying the objective/goals) — a tighter, more targeted search, not a repeat of the same ranges.",
    "If the sensitivity ranking shows a parameter has little effect on the objective, consider dropping it or narrowing it more aggressively than a highly sensitive parameter.",
    "If no point in the finished study is close to feasible/optimal, you may instead propose a broader or shifted range — use judgement, and explain your reasoning in `rationale`.",
    STUDY_PROPOSAL_PARAM_RULE,
    STUDY_PROPOSAL_OBJECTIVE_RULE,
    'planType should usually be "sequential" (narrowing around the best point found) but may be "sampled" if you are deliberately broadening the search again — never "grid1d"/"grid2d" here, since Study parameters here come from a multi-parameter sampled/sequential lineage.',
    studyProposalBudgetRule(),
    "Respond ONLY with a single JSON object — no markdown fences, no preamble, no trailing commentary.",
    `Schema: ${STUDY_PROPOSAL_SCHEMA.replace(/\}$/, ', "rationale": "<1-3 sentence plain-language explanation of why these ranges, in terms a non-statistician modeller can follow>" }')}`,
  ].join(" ");

  const payload = {
    previousStudy: {
      name: study?.name,
      planType: study?.planType,
      parameters: study?.parameters,
      objective: study?.objective,
      goals: study?.goals,
    },
    points: (points || []).map(p => ({
      params: p.params,
      metrics: p.metrics,
      feasible: p.feasible,
    })),
    sensitivity,
    sweepableParams: sweepableParamsForPrompt(sweepableParams),
  };

  return {
    kind: LLM_TASKS.PROPOSE_NEXT_STUDY,
    messages: makeMessages(system, payload),
    max_tokens: 1400,
  };
}
