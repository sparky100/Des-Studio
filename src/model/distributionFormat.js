// model/distributionFormat.js — short human-readable labels for a distribution
// declared on an EventSchedule row (b-event inter-arrival, c-event service
// time) or a queue's reneging patience. Shared by the Execute canvas, the
// Visual Designer (Draw-canvas node detail lines) and the balk/renege
// formatter — same EventSchedule shape either way, so one formatter serves
// all of them.
//
// Parameter names MUST match the engine's DISTRIBUTIONS registry
// (src/engine/distributions.js): Exponential takes `mean`, Normal takes
// `mean` + `stddev` (lowercase). Legacy keys (`rate`, camelCase `stdDev`)
// are still read so older saved models keep a useful label instead of a
// bare type name.

const TIME_UNIT_LABELS = Object.freeze({
  seconds: "s",
  second: "s",
  minutes: "min",
  minute: "min",
  hours: "h",
  hour: "h",
  days: "days",
  day: "days",
  weeks: "weeks",
  week: "weeks",
  workingdays: "working days",
});

function paramText(value) {
  if (value == null) return "";
  return typeof value === "string" ? value.trim() : String(value);
}

function hasParam(value) {
  return paramText(value) !== "";
}

function unitLabel(timeUnit = "minutes") {
  const raw = paramText(timeUnit) || "minutes";
  return TIME_UNIT_LABELS[raw] || TIME_UNIT_LABELS[raw.toLowerCase()] || raw;
}

function withUnit(value, unit) {
  return value === "" ? "" : `${value} ${unit}`;
}

function numberText(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return paramText(value);
  return String(Math.round(n * 100) / 100);
}

function numericMean(values) {
  if (!Array.isArray(values) || !values.length) return null;
  const numbers = values.map(/** @param {any} v */ (v) => parseFloat(v)).filter(Number.isFinite);
  if (!numbers.length) return null;
  return numbers.reduce((sum, n) => sum + n, 0) / numbers.length;
}

function periodCount(p = {}) {
  if (Array.isArray(p.periods)) return p.periods.length;
  if (Array.isArray(p._compiled?.periods)) return p._compiled.periods.length;
  return 0;
}

function scheduleCount(p = {}) {
  if (Array.isArray(p.rows)) return p.rows.length;
  if (Array.isArray(p.times)) return p.times.length;
  return 0;
}

function hasTimetable(row, p = {}) {
  return !!(row?.scheduleRef || p.scheduleRef);
}

function scheduleJitterText(p = {}) {
  if (!p.jitterDist) return "";
  const dist = paramText(p.jitterDist);
  const jp = p.jitterParams || {};
  if (/^normal$/i.test(dist)) {
    const spread = hasParam(jp.stddev) ? jp.stddev : jp.stdDev;
    if (hasParam(spread)) {
      const mean = hasParam(jp.mean) ? paramText(jp.mean) : "0";
      return `, with Normal(${mean}, ${paramText(spread)}) jitter`;
    }
    return ", with random jitter";
  }
  if (/^uniform$/i.test(dist) && hasParam(jp.min) && hasParam(jp.max)) {
    return `, with Uniform(${paramText(jp.min)}, ${paramText(jp.max)}) jitter`;
  }
  return `, with ${dist} jitter`;
}

function resolveDistribution(schedules) {
  const rows = Array.isArray(schedules)
    ? schedules
    : schedules && typeof schedules === "object" ? [schedules] : [];
  for (const row of rows) {
    if (!row) continue;
    const type = paramText(row.dist || row.distType || row.distribution?.type);
    if (!type) continue;
    const params = row.distParams || row.params
      || (row.distribution && typeof row.distribution === "object" ? row.distribution : null)
      || {};
    return { type, params, row };
  }
  return null;
}

export function formatDistributionLabel(schedules) {
  const found = resolveDistribution(schedules);
  if (!found) return null;
  const { type, params } = found;
  const p = params || {};
  switch (type.toLowerCase()) {
    case "exponential":
      if (hasParam(p.mean)) return `Exp(mean=${paramText(p.mean)})`;
      if (hasParam(p.rate)) return `Exp(λ=${paramText(p.rate)})`;
      return "Exp";
    case "uniform":
      return hasParam(p.min) && hasParam(p.max)
        ? `U(${paramText(p.min)}, ${paramText(p.max)})`
        : "Uniform";
    case "normal": {
      if (!hasParam(p.mean)) return "Normal";
      const spread = hasParam(p.stddev) ? p.stddev : p.stdDev;
      return hasParam(spread)
        ? `N(μ=${paramText(p.mean)}, σ=${paramText(spread)})`
        : `N(μ=${paramText(p.mean)})`;
    }
    case "fixed":
      return hasParam(p.value) ? `Fixed(${paramText(p.value)})` : "Fixed";
    case "triangular":
      return hasParam(p.min) && hasParam(p.mode) && hasParam(p.max)
        ? `Tri(${paramText(p.min)}, ${paramText(p.mode)}, ${paramText(p.max)})`
        : "Triangular";
    case "erlang": {
      const parts = [];
      if (hasParam(p.k)) parts.push(`k=${paramText(p.k)}`);
      if (hasParam(p.mean)) parts.push(`mean=${paramText(p.mean)}`);
      return parts.length ? `Erlang(${parts.join(", ")})` : "Erlang";
    }
    case "lognormal":
    case "log-normal":
    case "log_normal": {
      const parts = [];
      if (hasParam(p.logMean)) parts.push(`μ=${paramText(p.logMean)}`);
      if (hasParam(p.logStdDev)) parts.push(`σ=${paramText(p.logStdDev)}`);
      return parts.length ? `LogN(${parts.join(", ")})` : "LogN";
    }
    case "empirical":
      return Array.isArray(p.values) ? `Empirical(n=${p.values.length})` : "Empirical";
    case "piecewise": {
      const periods = Array.isArray(p.periods) ? p.periods.length : 0;
      return periods ? `Piecewise(${periods} period${periods === 1 ? "" : "s"})` : "Piecewise";
    }
    case "schedulepattern":
      return "Weekly pattern";
    case "serverattr":
      return hasParam(p.attr) ? `ServerAttr(${paramText(p.attr)})` : "ServerAttr";
    case "entityattr":
      return hasParam(p.attr) ? `EntityAttr(${paramText(p.attr)})` : "EntityAttr";
    case "distance":
      return "Distance";
    case "categorical":
      return Array.isArray(p.options) ? `Categorical(${p.options.length})` : "Categorical";
    case "schedule": {
      const count = scheduleCount(p);
      return count ? `Schedule(${count} time${count === 1 ? "" : "s"})` : "Schedule";
    }
    default: {
      const lower = type.toLowerCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    }
  }
}

// Plain-English meaning of the same distribution, for hover/focus tooltips
// and screen readers — the notation above stays the compact technical form.
export function formatDistributionDescription(schedules, { timeUnit = "minutes" } = {}) {
  const found = resolveDistribution(schedules);
  if (!found) return null;
  const { type, params, row } = found;
  const p = params || {};
  const unit = unitLabel(timeUnit);
  switch (type.toLowerCase()) {
    case "exponential": {
      if (hasParam(p.mean)) return `Exponential \u2014 averages ${withUnit(paramText(p.mean), unit)}`;
      if (hasParam(p.rate)) {
        const rate = parseFloat(p.rate);
        const average = Number.isFinite(rate) && rate > 0
          ? ` (average ${withUnit(numberText(1 / rate), unit)})`
          : "";
        return `Exponential \u2014 rate ${paramText(p.rate)} per ${unit}${average}`;
      }
      return "Exponential \u2014 random gaps";
    }
    case "uniform":
      return hasParam(p.min) && hasParam(p.max)
        ? `Uniform \u2014 equally likely anywhere from ${paramText(p.min)} to ${withUnit(paramText(p.max), unit)}`
        : "Uniform \u2014 equally likely across its range";
    case "normal": {
      const spread = hasParam(p.stddev) ? p.stddev : p.stdDev;
      if (hasParam(p.mean) && hasParam(spread)) {
        return `Normal \u2014 average ${withUnit(paramText(p.mean), unit)}, spread ${withUnit(paramText(spread), unit)} (clipped at 0)`;
      }
      return hasParam(p.mean)
        ? `Normal \u2014 average ${withUnit(paramText(p.mean), unit)} (clipped at 0)`
        : "Normal \u2014 bell-curved times (clipped at 0)";
    }
    case "fixed":
      return hasParam(p.value) ? `Fixed \u2014 always ${withUnit(paramText(p.value), unit)}` : "Fixed \u2014 always the same value";
    case "triangular":
      return hasParam(p.min) && hasParam(p.mode) && hasParam(p.max)
        ? `Triangular \u2014 fastest ${withUnit(paramText(p.min), unit)}, most likely ${withUnit(paramText(p.mode), unit)}, slowest ${withUnit(paramText(p.max), unit)}`
        : "Triangular \u2014 best, likely and worst case";
    case "erlang": {
      const parts = [];
      if (hasParam(p.k)) parts.push(`${paramText(p.k)} phases`);
      if (hasParam(p.mean)) parts.push(`average ${withUnit(paramText(p.mean), unit)}`);
      return parts.length ? `Erlang \u2014 ${parts.join(", ")}` : "Erlang \u2014 multi-phase process";
    }
    case "lognormal":
    case "log-normal":
    case "log_normal": {
      const parts = [];
      if (hasParam(p.logMean)) parts.push(`log-average ${paramText(p.logMean)}`);
      if (hasParam(p.logStdDev)) parts.push(`log-spread ${paramText(p.logStdDev)}`);
      let text = parts.length
        ? `Lognormal \u2014 ${parts.join(", ")}`
        : "Lognormal \u2014 right-skewed positive values";
      const logMean = parseFloat(p.logMean);
      if (Number.isFinite(logMean)) {
        text += ` (median ${withUnit(numberText(Math.exp(logMean)), unit)})`;
      }
      return text;
    }
    case "empirical": {
      const values = Array.isArray(p.values) ? p.values : [];
      const mean = numericMean(values);
      let text = values.length
        ? `Empirical \u2014 picked from ${values.length} recorded value${values.length === 1 ? "" : "s"}`
        : "Empirical \u2014 picked from recorded values";
      if (mean != null) text += ` (average ${withUnit(numberText(mean), unit)})`;
      return text;
    }
    case "piecewise": {
      const periods = periodCount(p);
      let text = periods
        ? `Time-varying \u2014 changes across ${periods} period${periods === 1 ? "" : "s"}`
        : "Time-varying";
      const cycle = parseFloat(p.cycleLength ?? p._compiled?.cycleLength);
      if (Number.isFinite(cycle) && cycle > 0) {
        text += `; repeats every ${withUnit(numberText(cycle), unit)}`;
      }
      return text;
    }
    case "schedulepattern":
      return "Weekly pattern \u2014 arrival rate varies by day and hour";
    case "serverattr":
      return hasParam(p.attr)
        ? `Read from the server's "${paramText(p.attr)}" attribute`
        : "Read from a server attribute";
    case "entityattr":
      return hasParam(p.attr)
        ? `Read from the entity's "${paramText(p.attr)}" attribute`
        : "Read from an entity attribute";
    case "distance":
      return "Travel time \u2014 distance between queues divided by a speed attribute";
    case "categorical":
      return Array.isArray(p.options)
        ? `Weighted choice between ${p.options.length} option${p.options.length === 1 ? "" : "s"}`
        : "Weighted choice";
    case "schedule": {
      const count = scheduleCount(p);
      let text;
      if (count) text = `Planned times \u2014 ${count} scheduled arrival${count === 1 ? "" : "s"}`;
      else if (hasTimetable(row, p)) text = "Planned timetable \u2014 arrivals at the times in the linked schedule";
      else text = "Planned times";
      return `${text}${scheduleJitterText(p)}`;
    }
    default:
      return formatDistributionLabel(schedules);
  }
}

// Short visible card line: verb-first plain English, e.g. "arrives every ~2 min
// on average", "takes 1.5–2.5 min, usually 2", "gives up after 8–25 min,
// usually 15". Covers every DISTRIBUTIONS entry and arrival pattern; the
// fuller parameter breakdown lives in formatDistributionDescription.
export function formatDistributionSummary(schedules, { mode = "duration", timeUnit = "minutes" } = {}) {
  const found = resolveDistribution(schedules);
  if (!found) return null;
  const { type, params, row } = found;
  const p = params || {};
  const unit = unitLabel(timeUnit);
  const pick = (arrival, duration, patience) => (
    mode === "arrival" ? arrival : mode === "patience" ? patience : duration
  );
  const range = (min, max) => `${paramText(min)}\u2013${paramText(max)} ${unit}`;
  const avg = (value) => `~${withUnit(value, unit)} on average`;

  switch (type.toLowerCase()) {
    case "fixed": {
      if (!hasParam(p.value)) {
        return pick("arrives at a fixed interval", "takes a fixed time", "gives up after a fixed time");
      }
      const value = withUnit(paramText(p.value), unit);
      return pick(`arrives every ${value}`, `takes ${value}`, `gives up after ${value}`);
    }
    case "exponential": {
      let mean = hasParam(p.mean) ? paramText(p.mean) : null;
      if (!mean && hasParam(p.rate)) {
        const rate = parseFloat(p.rate);
        if (Number.isFinite(rate) && rate > 0) mean = numberText(1 / rate);
      }
      if (!mean) {
        return pick("arrives at random intervals", "takes a random exponential time", "gives up after a random exponential time");
      }
      const average = avg(mean);
      return pick(`arrives every ${average}`, `takes ${average}`, `gives up after ${average}`);
    }
    case "uniform": {
      if (!hasParam(p.min) || !hasParam(p.max)) {
        return pick("arrives after a uniform random gap", "takes a uniform random time", "gives up after a uniform random time");
      }
      const value = range(p.min, p.max);
      return pick(`arrives every ${value}`, `takes ${value}`, `gives up after ${value}`);
    }
    case "normal": {
      if (!hasParam(p.mean)) {
        return pick("arrives after a normally distributed gap", "takes a normally distributed time", "gives up after a normally distributed time");
      }
      const spread = hasParam(p.stddev) ? p.stddev : p.stdDev;
      const average = avg(paramText(p.mean));
      const spreadText = hasParam(spread) ? ` (spread ${withUnit(paramText(spread), unit)})` : "";
      return pick(
        `arrives every ${average}${spreadText}`,
        `takes ${average}${spreadText}`,
        `gives up after ${average}${spreadText}`
      );
    }
    case "triangular": {
      if (!hasParam(p.min) || !hasParam(p.mode) || !hasParam(p.max)) {
        return pick("arrives after a triangular random gap", "takes a triangular random time", "gives up after a triangular random time");
      }
      const value = range(p.min, p.max);
      const usual = `, usually ${paramText(p.mode)}`;
      return pick(`arrives every ${value}${usual}`, `takes ${value}${usual}`, `gives up after ${value}${usual}`);
    }
    case "erlang": {
      if (!hasParam(p.mean)) {
        return pick("arrives after an Erlang-distributed gap", "takes an Erlang-distributed time", "gives up after an Erlang-distributed time");
      }
      const average = avg(paramText(p.mean));
      return pick(`arrives every ${average}`, `takes ${average}`, `gives up after ${average}`);
    }
    case "lognormal":
    case "log-normal":
    case "log_normal": {
      const logMean = parseFloat(p.logMean);
      if (!Number.isFinite(logMean)) {
        return pick("arrives after a right-skewed gap", "takes a right-skewed time", "gives up after a right-skewed time");
      }
      const typical = `~${withUnit(numberText(Math.exp(logMean)), unit)} typically`;
      return pick(`arrives every ${typical}`, `takes ${typical}`, `gives up after ${typical}`);
    }
    case "empirical": {
      const values = Array.isArray(p.values) ? p.values : [];
      const mean = numericMean(values);
      if (mean != null) {
        const average = avg(numberText(mean));
        return pick(`arrives every ${average}`, `takes ${average}`, `gives up after ${average}`);
      }
      const count = values.length;
      return pick(
        count ? `arrives after one of ${count} recorded gaps` : "arrives after a recorded gap",
        count ? `takes one of ${count} recorded times` : "takes a recorded time",
        count ? `gives up after one of ${count} recorded times` : "gives up after a recorded time"
      );
    }
    case "piecewise": {
      const periods = periodCount(p);
      return pick(
        periods ? `arrival gap varies over ${periods} period${periods === 1 ? "" : "s"}` : "arrives on a time-varying pattern",
        periods ? `duration varies over ${periods} period${periods === 1 ? "" : "s"}` : "duration varies over time",
        periods ? `gives up after a time that varies over ${periods} period${periods === 1 ? "" : "s"}` : "gives up after a time that varies over time"
      );
    }
    case "schedulepattern":
      return pick(
        "arrives on a weekly pattern",
        "duration follows a weekly pattern",
        "gives up after a weekly-pattern time"
      );
    case "serverattr": {
      const attr = hasParam(p.attr) ? paramText(p.attr) : "server attribute";
      return pick(
        `arrives after the server's "${attr}"`,
        `takes the server's "${attr}"`,
        `gives up after the server's "${attr}"`
      );
    }
    case "entityattr": {
      const attr = hasParam(p.attr) ? paramText(p.attr) : "entity attribute";
      return pick(
        `arrives after the entity's "${attr}"`,
        `takes the entity's "${attr}"`,
        `gives up after the entity's "${attr}"`
      );
    }
    case "distance":
      return pick(
        "arrives after the travel time",
        "takes the travel time",
        "gives up after the travel time"
      );
    case "categorical": {
      const count = Array.isArray(p.options) ? p.options.length : 0;
      return pick(
        count ? `arrives after one of ${count} weighted gaps` : "arrives after a weighted gap",
        count ? `takes one of ${count} weighted times` : "takes a weighted time",
        count ? `gives up after one of ${count} weighted times` : "gives up after a weighted time"
      );
    }
    case "schedule": {
      const count = scheduleCount(p);
      const timetable = hasTimetable(row, p);
      return pick(
        count ? `arrives at ${count} planned time${count === 1 ? "" : "s"}`
          : timetable ? "arrives on a timetable" : "arrives at planned times",
        count ? `takes time from a ${count}-entry schedule`
          : timetable ? "takes time from a timetable" : "takes time from a schedule",
        count ? `gives up at one of ${count} scheduled times`
          : timetable ? "gives up on a timetable" : "gives up at a scheduled time"
      );
    }
    default:
      return formatDistributionLabel(schedules);
  }
}
