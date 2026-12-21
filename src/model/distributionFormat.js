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

function paramText(value) {
  if (value == null) return "";
  return typeof value === "string" ? value.trim() : String(value);
}

function hasParam(value) {
  return paramText(value) !== "";
}

function resolveDistribution(schedules) {
  const rows = Array.isArray(schedules) ? schedules : [];
  for (const row of rows) {
    if (!row) continue;
    const type = paramText(row.dist || row.distType || row.distribution?.type);
    if (!type) continue;
    const params = row.distParams || row.params
      || (row.distribution && typeof row.distribution === "object" ? row.distribution : null)
      || {};
    return { type, params };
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
      const count = Array.isArray(p.rows) ? p.rows.length : Array.isArray(p.times) ? p.times.length : 0;
      return count ? `Schedule(${count} time${count === 1 ? "" : "s"})` : "Schedule";
    }
    default: {
      const lower = type.toLowerCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    }
  }
}

// Plain-English meaning of the same distribution, for hover/focus tooltips
// and screen readers — the notation above stays the compact primary form.
export function formatDistributionDescription(schedules) {
  const found = resolveDistribution(schedules);
  if (!found) return null;
  const { type, params } = found;
  const p = params || {};
  switch (type.toLowerCase()) {
    case "exponential":
      if (hasParam(p.mean)) return `Exponential — averages ${paramText(p.mean)} between events`;
      if (hasParam(p.rate)) return `Exponential — ${paramText(p.rate)} per unit of time`;
      return "Exponential";
    case "uniform":
      return hasParam(p.min) && hasParam(p.max)
        ? `Uniform — equally likely anywhere from ${paramText(p.min)} to ${paramText(p.max)}`
        : "Uniform";
    case "normal": {
      const spread = hasParam(p.stddev) ? p.stddev : p.stdDev;
      if (hasParam(p.mean) && hasParam(spread)) {
        return `Normal — average ${paramText(p.mean)}, spread ${paramText(spread)}`;
      }
      return hasParam(p.mean) ? `Normal — average ${paramText(p.mean)}` : "Normal";
    }
    case "fixed":
      return hasParam(p.value) ? `Always ${paramText(p.value)}` : "Fixed";
    case "triangular":
      return hasParam(p.min) && hasParam(p.mode) && hasParam(p.max)
        ? `Triangular — fastest ${paramText(p.min)}, most likely ${paramText(p.mode)}, slowest ${paramText(p.max)}`
        : "Triangular";
    case "erlang": {
      const parts = [];
      if (hasParam(p.k)) parts.push(`${paramText(p.k)} phases`);
      if (hasParam(p.mean)) parts.push(`average ${paramText(p.mean)}`);
      return parts.length ? `Erlang — ${parts.join(", ")}` : "Erlang";
    }
    case "lognormal":
    case "log-normal":
    case "log_normal": {
      const parts = [];
      if (hasParam(p.logMean)) parts.push(`log-average ${paramText(p.logMean)}`);
      if (hasParam(p.logStdDev)) parts.push(`log-spread ${paramText(p.logStdDev)}`);
      return parts.length
        ? `Lognormal — ${parts.join(", ")}`
        : "Lognormal — right-skewed positive values";
    }
    case "empirical":
      return Array.isArray(p.values)
        ? `Empirical — picked from ${p.values.length} recorded values`
        : "Empirical";
    case "piecewise": {
      const periods = Array.isArray(p.periods) ? p.periods.length : 0;
      return periods
        ? `Time-varying — changes across ${periods} period${periods === 1 ? "" : "s"}`
        : "Time-varying";
    }
    case "schedulepattern":
      return "Weekly pattern — arrival rate varies by day and hour";
    case "serverattr":
      return hasParam(p.attr)
        ? `Read from the server's "${paramText(p.attr)}" attribute`
        : "Read from a server attribute";
    case "entityattr":
      return hasParam(p.attr)
        ? `Read from the entity's "${paramText(p.attr)}" attribute`
        : "Read from an entity attribute";
    case "distance":
      return "Travel time — distance between queues divided by a speed attribute";
    case "categorical":
      return Array.isArray(p.options)
        ? `Weighted choice between ${p.options.length} options`
        : "Weighted choice";
    case "schedule": {
      const count = Array.isArray(p.rows) ? p.rows.length : Array.isArray(p.times) ? p.times.length : 0;
      return count
        ? `Planned times — ${count} scheduled arrival${count === 1 ? "" : "s"}`
        : "Planned times";
    }
    default:
      return formatDistributionLabel(schedules);
  }
}
