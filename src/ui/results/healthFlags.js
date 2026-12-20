// Deterministic health flags evaluated from simulation results — no LLM required.
// Returns a sorted array of { code, severity, resource?, message, suggestion } objects.
// severity: "critical" | "warning"

import { summarizeContainerSeries } from "../../engine/containerSeriesStats.js";

export function evaluateResultsHealth(results = {}, model = {}, repCount = 1) {
  const flags = [];
  const summary = results?.summary || {};
  const timeSeries = Array.isArray(results?.timeSeries) ? results.timeSeries : [];
  // A handful of summary/perQueue fields (blockingCount, balkCount, total arrivals)
  // are stored as raw sums across all replications in a batch — divide by the
  // replication count so Key Findings reports the same per-run average as the
  // rest of the results view, not a batch-wide total.
  const n = Number.isFinite(repCount) && repCount > 0 ? repCount : 1;
  const isMultiRep = n > 1;
  const perRun = (total) => (isMultiRep && Number.isFinite(total) ? Math.round(total / n) : total);
  const perRunSuffix = isMultiRep ? " per run" : "";
  // Measured (post-warm-up) run length and warm-up cut-off. Batch summaries
  // carry maxSimTime; a single run's length is its final clock.
  const warmup = Number(summary.warmupPeriod) || 0;
  const runEnd = Number(summary.maxSimTime ?? results?.finalTime ?? results?.snap?.clock);
  const measuredLength = Number.isFinite(runEnd) && runEnd > warmup ? runEnd - warmup : null;
  // A "sustained" stretch has to outlast several back-to-back services —
  // otherwise a single-server resource trips it on every job longer than
  // the floor.
  const avgSvcAll = Number(summary.avgSvc);
  const sustainedFloor = Math.max(15, Number.isFinite(avgSvcAll) && avgSvcAll > 0 ? 10 * avgSvcAll : 0);

  // H1 — Resource utilisation ≥ 85% / ≥ 90% / ≥ 95%
  // Prefer the calendar-aware figure for scheduled resources — the plain
  // wall-clock `utilisation` understates true busy-while-open load and would
  // under-flag a genuinely saturated clinic-hours resource.
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const util = Number(stats?.calendarUtilisation ?? stats?.utilisation);
    if (!Number.isFinite(util)) continue;
    if (util >= 0.95) {
      flags.push({ code: "H1", severity: "critical", resource: typeName,
        message: `${typeName} at ${Math.round(util * 100)}% utilisation — queue is growing unbounded.`,
        suggestion: "Reduce arrival rate or add more servers — the system cannot sustain this load." });
    } else if (util >= 0.9) {
      flags.push({ code: "H1", severity: "critical", resource: typeName,
        message: `${typeName} at ${Math.round(util * 100)}% utilisation — saturated, queue will grow without more capacity.`,
        suggestion: "Add more servers or reduce arrival rate to prevent unbounded queue growth." });
    } else if (util >= 0.85) {
      flags.push({ code: "H1", severity: "warning", resource: typeName,
        message: `${typeName} at ${Math.round(util * 100)}% utilisation — approaching saturation, expect queue build-up.`,
        suggestion: "Monitor utilisation — may need additional capacity for longer runs or higher loads." });
    }
  }

  // H5 — Resource starvation: idle server-time while a queue this resource
  // serves (via a plain ASSIGN) had work waiting. null = not tracked.
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const starvPct = Number(stats?.starvationPct);
    if (!Number.isFinite(starvPct) || starvPct <= 0.2) continue;
    flags.push({ code: "H5", severity: "warning", resource: typeName,
      message: `${typeName} had idle servers while work was waiting in a queue it serves for ${Math.round(starvPct * 100)}% of its server time.`,
      suggestion: "Check routing rules or entity-to-server assignment — servers are idle when work is available." });
  }

  // H9 — Longest continuous stretch of starvation exceeding 2× mean service time
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const maxStarv = Number(stats?.maxStarvationDuration);
    if (!Number.isFinite(maxStarv) || maxStarv <= 0) continue;
    const avgSvc = Number(summary?.avgSvc);
    if (!Number.isFinite(avgSvc) || avgSvc <= 0) continue;
    if (maxStarv > avgSvc * 2) {
      flags.push({ code: "H9", severity: "warning", resource: typeName,
        message: isMultiRep
          ? `${typeName}'s longest stretch with idle servers while work was waiting averaged ${maxStarv.toFixed(1)} time units per run — more than 2× the mean service time of ${avgSvc.toFixed(1)}.`
          : `${typeName} had idle servers while work was waiting for ${maxStarv.toFixed(1)} time units in a row — more than 2× the mean service time of ${avgSvc.toFixed(1)}.`,
        suggestion: `Check upstream delivery to ${typeName} — work is not reaching this resource, suggesting a routing or blocking issue.` });
    }
  }

  // H10 — Sustained high utilisation (≥90% for at least 10 mean service
  // times, and never less than 15 time units)
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const highDur = Number(stats?.maxSustainedHighUtil);
    if (!Number.isFinite(highDur) || highDur < sustainedFloor) continue;
    flags.push({ code: "H10", severity: "warning", resource: typeName,
      message: isMultiRep
        ? `${typeName}'s longest stretch with ≥90% of its servers busy averaged ${highDur.toFixed(0)} time units per run — the system is running at a level where delays compound rapidly.`
        : `${typeName} had ≥90% of its servers busy for ${highDur.toFixed(0)} consecutive time units — the system is running at a level where delays compound rapidly.`,
      suggestion: `Add capacity to ${typeName} or throttle arrivals — sustained high utilisation means the queue will not recover naturally.` });
  }

  // H11 — Zombie asset (no work at all, and idle for an extended period while
  // arrivals were active)
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const zeroDur = Number(stats?.maxSustainedZeroUtil);
    if (!Number.isFinite(zeroDur) || zeroDur <= 0) continue;
    // A resource that demonstrably served work is not a zombie asset. A long
    // quiet stretch on a resource with spare capacity is ordinary (the
    // bottleneck is elsewhere), so only flag resources that stayed unused
    // overall. Missing utilisation (older results) falls through to the
    // stretch test below.
    const util = Number(stats?.calendarUtilisation ?? stats?.utilisation);
    if (Number.isFinite(util) && util > 0) continue;
    // summary.total is summed across all replications in a batch — bring it back
    // down to a single run's arrival count before pairing it with maxSimTime
    // (a single run's duration) to get a per-run average inter-arrival time.
    // (Run length used to come from summary.terminatingState.finalTime, which
    // doesn't exist, so it fell back to 100 and the threshold collapsed to a
    // fraction of a time unit.)
    const totalArrivedPerRun = Number(summary.total ?? summary.arrived ?? summary.totalArrived ?? 0) / n;
    const avgInterArrival = totalArrivedPerRun > 0 && measuredLength != null
      ? measuredLength / totalArrivedPerRun
      : null;
    if (avgInterArrival == null) continue;
    // The longest gap in a random arrival stream grows with the number of
    // arrivals, not just the mean: for N arrivals the expected longest gap is
    // about mean × (ln N + 0.577). A flat 5× mean trips on ordinary quiet
    // stretches once a run has a few hundred arrivals, so scale the threshold
    // with ln N, keeping 5× as the floor for short runs.
    const gapFactor = Math.max(5, Math.log(totalArrivedPerRun) + 2);
    if (zeroDur > avgInterArrival * gapFactor) {
      flags.push({ code: "H11", severity: "warning", resource: typeName,
        message: `${typeName} idle for ${zeroDur.toFixed(0)} consecutive time units while arrivals were active — work may have lost its routing path to this resource.`,
        suggestion: `Check entity routing and B-event destinations — ${typeName} may be unreachable or blocked by an upstream queue.` });
    }
  }

  // H12 — Low resource availability due to failures
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const failureCount = Number(stats?.failureCount);
    const availability = Number(stats?.availability);
    if (!Number.isFinite(failureCount) || failureCount <= 0) continue;
    if (!Number.isFinite(availability)) continue;
    const sampleCaveat = failureCount <= 2
      ? ` (only ${failureCount} failure${failureCount !== 1 ? "s" : ""} observed — treat as a small sample, not a stable rate)`
      : "";
    if (availability < 0.8) {
      flags.push({ code: "H12", severity: "critical", resource: typeName,
        message: `${typeName} available only ${Math.round(availability * 100)}% of the run — ${failureCount} failure${failureCount !== 1 ? "s" : ""} caused significant downtime${sampleCaveat}.`,
        suggestion: `Review MTBF/MTTR settings for ${typeName}, or add redundant capacity — frequent/long failures are likely degrading throughput and inflating queues.` });
    } else if (availability < 0.9) {
      flags.push({ code: "H12", severity: "warning", resource: typeName,
        message: `${typeName} available ${Math.round(availability * 100)}% of the run — ${failureCount} failure${failureCount !== 1 ? "s" : ""} recorded${sampleCaveat}.`,
        suggestion: `Downtime from failures may be contributing to utilisation/queue pressure on ${typeName} — check if this matches expected reliability targets.` });
    }
  }

  // H2 — Growing queue (last 20% of run mean > 1.5× first 20%) — requires timeSeries
  // Compare after warm-up only: a model that starts empty always looks like
  // it is "growing" if the warm-up transient sits in the early window.
  const measuredSeries = warmup > 0 ? timeSeries.filter(pt => Number(pt?.t) >= warmup) : timeSeries;
  if (measuredSeries.length >= 10) {
    const splitAt = Math.max(1, Math.floor(measuredSeries.length * 0.2));
    const queueNames = Object.keys(measuredSeries[0]?.byQueue || {});
    for (const q of queueNames) {
      const avg = (slice) => {
        const sum = slice.reduce((s, pt) => s + (pt.byQueue?.[q]?.waiting ?? 0), 0);
        return slice.length > 0 ? sum / slice.length : 0;
      };
      const earlyMean = avg(measuredSeries.slice(0, splitAt));
      const lateMean  = avg(measuredSeries.slice(-splitAt));
      if (lateMean > earlyMean * 1.5 && lateMean > 2) {
        flags.push({ code: "H2", severity: "warning", resource: q,
          message: `${q} queue trending up (avg ${earlyMean.toFixed(1)} → ${lateMean.toFixed(1)} waiting) — the system may not reach steady state.`,
          suggestion: "Check upstream constraints — the queue is growing faster than it's being drained, suggesting a capacity shortfall or an arrival surge." });
      }
    }
  }

  // H14 / H15 — Container stock ran empty / is being drawn down — requires
  // timeSeries[].byContainer. Container semantics vary (a product stock running
  // dry is bad; a backlog buffer emptying is fine), so these stay warnings and
  // the wording leaves the judgement to the modeller.
  const containerDigest = summarizeContainerSeries(timeSeries);
  const levelScope = isMultiRep ? ` (mean level across ${n} replications)` : "";
  for (const [id, d] of Object.entries(containerDigest || {})) {
    if (d.timesEmptied > 0 && d.peak.level > 0) {
      flags.push({ code: "H14", severity: "warning", resource: id,
        message: `${id} ran empty ${d.timesEmptied} time${d.timesEmptied !== 1 ? "s" : ""} — empty for ${d.pctTimeEmpty}% of the run, first at t = ${d.firstEmptyAt}${levelScope}.`,
        suggestion: `If activities DRAIN from ${id}, demand went unmet while it was empty — consider a higher initial level, faster or larger FILLs, or more capacity.` });
    } else if (d.samples >= 10 && d.earlyMean > 0 && d.lateMean < d.earlyMean * 0.5) {
      flags.push({ code: "H15", severity: "warning", resource: id,
        message: `${id} level trending down (avg ${d.earlyMean} → ${d.lateMean})${levelScope} — it is being drawn down faster than it is replenished.`,
        suggestion: `A longer run may see ${id} run empty — check the balance between FILL and DRAIN rates.` });
    }
  }

  // H3 — Low completion rate (high WIP at end of run)
  const ts = summary.terminatingState;
  const totalWip = (ts?.waitingAtEnd ?? 0) + (ts?.servingAtEnd ?? 0);
  const wipPct = ts?.wipPct;
  if (Number.isFinite(wipPct) && wipPct > 0) {
    const tsServing = ts?.servingAtEnd ?? 0;
    const tsWaiting = ts?.waitingAtEnd ?? 0;
    const splitNote = totalWip > 0 && (tsServing > 0 || tsWaiting > 0)
      ? ` (${tsServing} serving, ${tsWaiting} waiting)`
      : "";
    if (wipPct >= 20) {
      flags.push({ code: "H3", severity: "critical",
        message: `${wipPct}% of arrivals (≈${totalWip} entities${splitNote}) still in system at end of run — large unfinished backlog, results may be unreliable.`,
        suggestion: "Identify and relieve capacity constraints — arriving entities are backing up faster than the system can serve them." });
    } else if (wipPct >= 15) {
      flags.push({ code: "H3", severity: "warning",
        message: `${wipPct}% of arrivals (≈${totalWip} entities${splitNote}) still in system at end of run.`,
        suggestion: "Check for capacity constraints — a portion of arrivals could not complete before the run ended." });
    }
  }

  // H7 — Very low completion rate (system cannot process demand)
  const totalArrived = Number(summary.total ?? summary.arrived ?? summary.totalArrived ?? 0);
  const served = Number(summary.served ?? 0);
  const servedRatio = summary.servedRatio != null
    ? Number(summary.servedRatio)
    : (totalArrived > 0 ? served / totalArrived : null);
  if (servedRatio != null && servedRatio < 0.5 && totalArrived >= 10) {
    flags.push({ code: "H7", severity: "critical",
      message: `Only ${Math.round(servedRatio * 100)}% of arrivals completed — the system cannot keep up with demand.`,
      suggestion: "Reduce arrival rate or add capacity — the system is severely overwhelmed." });
  }

  // H4 — Peak queue > 50 when unbounded, or entities blocked/overflowed at capacity (F11.1/F11.3)
  const maxLengths = results?.runtimeMetrics?.max_queue_length_by_queue || {};
  for (const queue of model?.queues || []) {
    const capacity = Number(queue.capacity);
    if (Number.isFinite(capacity) && capacity > 0) {
      const blockingCount = Number(results?.perQueue?.[queue.name]?.blockingCount) || 0;
      if (blockingCount <= 0) continue;
      // blockedPct is a ratio of two batch-wide totals, so it's already
      // scale-invariant — only the displayed absolute count needs to come
      // back down to a per-run average.
      const blockedPct = totalArrived > 0 ? blockingCount / totalArrived : 0;
      const blockingCountAvg = perRun(blockingCount);
      if (blockedPct >= 0.1) {
        flags.push({ code: "H4", severity: "critical", resource: queue.name,
          message: `${queue.name} rejected ${blockingCountAvg} arrival(s) at capacity${perRunSuffix} (${Math.round(blockedPct * 100)}% of all arrivals) — the queue is full and entities are being blocked or overflowed.`,
          suggestion: `Increase ${queue.name} capacity or add an overflow route to handle peak demand.` });
      } else {
        flags.push({ code: "H4", severity: "warning", resource: queue.name,
          message: `${queue.name} rejected ${blockingCountAvg} arrival(s) at capacity${perRunSuffix} — the queue reached its limit of ${capacity}.`,
          suggestion: `Consider increasing ${queue.name} capacity or adding an overflow route.` });
      }
    } else {
      const peak = Number(maxLengths[queue.name]);
      if (!Number.isFinite(peak) || peak < 1 || peak <= 50) continue;
      flags.push({ code: "H4", severity: "warning", resource: queue.name,
        message: `${queue.name} peaked at ${peak} waiting.`,
        suggestion: `Consider adding a capacity limit or overflow route to ${queue.name}.` });
    }
  }

  // H6 — Balking (entities declined to join a queue rather than wait, F11.2)
  for (const queue of model?.queues || []) {
    const balkCount = Number(results?.perQueue?.[queue.name]?.balkCount) || 0;
    if (balkCount <= 0) continue;
    // balkPct is a ratio of two batch-wide totals, so it's already
    // scale-invariant — only the displayed absolute count needs to come
    // back down to a per-run average.
    const balkPct = totalArrived > 0 ? balkCount / totalArrived : 0;
    const balkCountAvg = perRun(balkCount);
    if (balkPct >= 0.1) {
      flags.push({ code: "H6", severity: "critical", resource: queue.name,
        message: `${balkCountAvg} entities balked at ${queue.name}${perRunSuffix} (${Math.round(balkPct * 100)}% of all arrivals) — they left rather than join this queue.`,
        suggestion: `Review ${queue.name}'s balk probability/condition — a large share of demand is being turned away before it even joins the queue.` });
    } else {
      flags.push({ code: "H6", severity: "warning", resource: queue.name,
        message: `${balkCountAvg} entit${balkCountAvg === 1 ? "y" : "ies"} balked at ${queue.name}${perRunSuffix} — declined to join rather than wait.`,
        suggestion: `Review ${queue.name}'s balk probability/condition if this is unintended.` });
    }
  }

  // H17 — Chart/time-series data was not collected for this run (auto-disabled,
  // large run). Was also coded H12, colliding with the availability check.
  if (results?._requested_collect_time_series === true && results?._effective_collect_time_series === false) {
    flags.push({ code: "H17", severity: "warning",
      message: "Chart/time-series data was not collected for this run — collection was skipped because the run was estimated to be large. Numeric summaries (waits, utilisation, cost) are unaffected; only the time-series charts are unavailable." });
  }

  // H13 — Cycle limit reached (run halted before its intended duration/condition)
  if (results?.cycleLimitReached === true) {
    flags.push({ code: "H13", severity: "critical",
      message: "This run hit the simulation's internal cycle limit and stopped before reaching its intended duration or termination condition — results reflect a partial run, not the full simulated period.",
      suggestion: "Re-run — the engine now sizes its cycle limit to the model automatically, so this should be rare. If it recurs, the model may have a runaway condition (e.g. a C-event chain that never stabilises)." });
  }

  // H16 — C-event scan limit reached (per-replication runtime cap, 2× the tier limit)
  if (results?.scanLimitReached === true || summary.scanLimitReached === true) {
    const count = results?.scanLimitReplicationCount ?? summary.scanLimitReplicationCount;
    const reps = summary.numReplications;
    const scope = Number.isFinite(count) && Number.isFinite(reps) && reps > 1
      ? `${count} of ${reps} replications`
      : "This run";
    flags.push({ code: "H16", severity: "critical",
      message: `${scope} hit the C-event scan limit (2× the plan's per-replication limit) and stopped before reaching the intended duration or termination condition — results reflect a partial run, not the full simulated period.`,
      suggestion: "Shorten the run, reduce the arrival rate, or merge C-events that wait on the same queue (e.g. one queue per station with ASSIGN … SCAN) so each event needs fewer condition checks." });
  }

  // H8 — Little's Law discrepancy (run may be too short)
  const d = summary.waitDiscrepancy;
  if (Number.isFinite(d) && d > 5) {
    flags.push({ code: "H8", severity: "warning",
      message: `Little's Law check: measured time in system differs by ${d}% from average number in system ÷ throughput — the run may be too short to reach steady state.`,
      suggestion: "Increase run duration and check again — reliable results require the system to stabilise." });
  }

  // Critical first, then by code
  flags.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
    return a.code.localeCompare(b.code) || (a.resource || "").localeCompare(b.resource || "");
  });

  return flags;
}

// Live health evaluation — called per-step during execution.
// Uses the engine summary and current snap, both available after every step.
// Returns a sorted array of { code, severity, resource?, message } objects.
export function evaluateLiveHealth(snap = {}, summary = {}, model = {}) {
  const flags = [];

  // L1 — Resource utilisation ≥ 85% / ≥ 90% / ≥ 95%
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const util = Number(stats?.calendarUtilisation ?? stats?.utilisation);
    if (!Number.isFinite(util)) continue;
    if (util >= 0.95) {
      flags.push({ code: "L1", severity: "critical", resource: typeName,
        message: `${typeName} at ${Math.round(util * 100)}% utilisation — unstable.` });
    } else if (util >= 0.9) {
      flags.push({ code: "L1", severity: "critical", resource: typeName,
        message: `${typeName} at ${Math.round(util * 100)}% utilisation — saturated.` });
    } else if (util >= 0.85) {
      flags.push({ code: "L1", severity: "warning", resource: typeName,
        message: `${typeName} at ${Math.round(util * 100)}% utilisation — approaching saturation.` });
    }
  }

  // L2 — Resource starvation (idle with work queued)
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const starvPct = Number(stats?.starvationPct);
    if (!Number.isFinite(starvPct) || starvPct <= 0.2) continue;
    flags.push({ code: "L2", severity: "warning", resource: typeName,
      message: `${typeName} idle with work waiting ${Math.round(starvPct * 100)}% of its server time.` });
  }

  // L4 — Continuous starvation exceeding 2× mean service time
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const maxStarv = Number(stats?.maxStarvationDuration);
    if (!Number.isFinite(maxStarv) || maxStarv <= 0) continue;
    const avgSvc = Number(summary?.avgSvc);
    if (!Number.isFinite(avgSvc) || avgSvc <= 0) continue;
    if (maxStarv > avgSvc * 2) {
      flags.push({ code: "L4", severity: "warning", resource: typeName,
        message: `${typeName} idle with work waiting for ${maxStarv.toFixed(0)} units in a row — over 2× avg service time.` });
    }
  }

  // L5 — Sustained high utilisation (same threshold as H10)
  const liveAvgSvc = Number(summary.avgSvc);
  const liveSustainedFloor = Math.max(15, Number.isFinite(liveAvgSvc) && liveAvgSvc > 0 ? 10 * liveAvgSvc : 0);
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const highDur = Number(stats?.maxSustainedHighUtil);
    if (!Number.isFinite(highDur) || highDur < liveSustainedFloor) continue;
    flags.push({ code: "L5", severity: "warning", resource: typeName,
      message: `${typeName} ≥90% utilised for ${highDur.toFixed(0)} consecutive time units.` });
  }

  // L6 — Zombie asset (zero utilisation while arrivals are active)
  for (const [typeName, stats] of Object.entries(summary.perResource || {})) {
    const zeroDur = Number(stats?.maxSustainedZeroUtil);
    if (!Number.isFinite(zeroDur) || zeroDur <= 0) continue;
    const util = Number(stats?.utilisation);
    if (Number.isFinite(util) && util === 0) {
      flags.push({ code: "L6", severity: "warning", resource: typeName,
        message: `${typeName} at 0% utilisation — work may be blocked from reaching this resource.` });
    }
  }

  // L3 — Entities blocked/overflowed at capacity (F11.1/F11.3)
  for (const queue of model?.queues || []) {
    const qName = queue.name;
    if (!qName) continue;
    const blockingCount = Number(summary?.perQueue?.[qName]?.blockingCount) || 0;
    if (blockingCount <= 0) continue;
    flags.push({ code: "L3", severity: "warning", resource: qName,
      message: `${qName} has rejected ${blockingCount} arrival(s) at capacity so far.` });
  }

  // L7 — Balking (entities declined to join a queue rather than wait, F11.2)
  for (const queue of model?.queues || []) {
    const qName = queue.name;
    if (!qName) continue;
    const balkCount = Number(summary?.perQueue?.[qName]?.balkCount) || 0;
    if (balkCount <= 0) continue;
    flags.push({ code: "L7", severity: "warning", resource: qName,
      message: `${balkCount} entit${balkCount === 1 ? "y" : "ies"} balked at ${qName} so far.` });
  }

  // Critical first, then by code
  flags.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
    return a.code.localeCompare(b.code) || (a.resource || "").localeCompare(b.resource || "");
  });

  return flags;
}
