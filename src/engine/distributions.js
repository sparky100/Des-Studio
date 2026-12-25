// @ts-check
// engine/distributions.js — Random variate samplers
//
// EXTENDING: To add a new distribution:
//   1. Add an entry to DISTRIBUTIONS below with params, label, hint, sample
//   2. It automatically appears in every distribution picker in the UI
//   3. No other changes needed anywhere in the codebase

/**
 * Mulberry32 — fast, seedable 32-bit PRNG.
 * Returns a function that produces values in [0, 1) from a fixed seed.
 * Every call to mulberry32(seed) starts an independent identical sequence.
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/**
 * Derive a deterministic sub-seed from a master seed and a named stream.
 * Uses a simple djb2-style hash to spread stream names across the integer space.
 * Same (masterSeed, streamName) always produces the same sub-seed.
 * @param {number} masterSeed
 * @param {string} streamName
 * @returns {number}
 */
export function deriveSubSeed(masterSeed, streamName) {
  let hash = 5381;
  const str = String(streamName || "");
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
  }
  // Mix the master seed with the hash to produce the sub-seed.
  // Uses splitmix32 mixing step to avoid linear correlations between
  // consecutive stream names (e.g. "service:c1", "service:c2", ...).
  let sub = (masterSeed | 0) ^ hash;
  sub = ((sub ^ (sub >>> 16)) * 0x85ebca6b) | 0;
  sub = ((sub ^ (sub >>> 13)) * 0xc2b2ae35) | 0;
  return (sub ^ (sub >>> 16)) | 0;
}

/**
 * StreamRegistry: disabled — all sampling uses the main PRNG stream.
 * Sprint 84's per-stream isolation caused M/M/c benchmark to fail with 20% error
 * due to seed-dependent sub-seed correlation. Reverted to single-stream PRNG.
 * Kept as a no-op stub so existing call sites don't break.
 * @param {number} [_masterSeed]
 */
export function createStreamRegistry(_masterSeed) {
  return {
    /** @param {string} [_streamName] */
    getRng(_streamName) {
      return null;
    },
  };
}

/**
 * Parse a numeric parameter, using `fallback` only when it is missing or not a
 * number. A literal 0 is kept: `parseFloat(v) || fallback` silently turned an
 * explicit 0 (Triangular mode 0, Normal stddev 0, Uniform max 0) into the
 * fallback.
 * @param {any} v
 * @param {number} fallback
 */
function numOr(v, fallback) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

/** @type {Record<string, string>} */
const DIST_ALIASES = {
  fixed: "Fixed",
  uniform: "Uniform",
  exponential: "Exponential",
  normal: "Normal",
  triangular: "Triangular",
  erlang: "Erlang",
  empirical: "Empirical",
  lognormal: "Lognormal",
  "log-normal": "Lognormal",
  log_normal: "Lognormal",
  serverattr: "ServerAttr",
  "server-attr": "ServerAttr",
  server_attr: "ServerAttr",
  entityattr: "EntityAttr",
  "entity-attr": "EntityAttr",
  entity_attr: "EntityAttr",
  piecewise: "Piecewise",
  schedulepattern: "SchedulePattern",
  schedule: "Schedule",
  plan: "Schedule",
  categorical: "Categorical",
  weighted: "Categorical",
};

/** @param {any} dist */
export function normalizeDistributionName(dist) {
  if (!dist) return "Fixed";
  if (DISTRIBUTIONS[dist]) return dist;
  return DIST_ALIASES[String(dist).trim().toLowerCase()] || dist;
}

/** @param {Record<string, any>} [params] */
export function getPiecewisePeriods(params = {}) {
  return Array.isArray(params.periods) ? params.periods : [];
}

/**
 * @param {Record<string, any>} [params]
 * @param {number} [clock]
 */
export function getActivePiecewisePeriod(params = {}, clock = 0) {
  const periods = getPiecewisePeriods(params);
  if (!periods.length) return null;
  let t = Number.isFinite(Number(clock)) ? Number(clock) : 0;
  // Optional cycleLength lets a hand-authored period list (e.g. one week)
  // repeat indefinitely instead of holding the last period's rate forever
  // past the defined horizon — without it, behavior is unchanged (raw clock).
  const cycleLength = Number(params.cycleLength);
  if (Number.isFinite(cycleLength) && cycleLength > 0) {
    t = ((t % cycleLength) + cycleLength) % cycleLength; // guard against negative clock
  }
  let active = periods[0];
  for (const period of periods) {
    const startTime = parseFloat(period.startTime ?? period.time ?? 0);
    if (!Number.isFinite(startTime)) continue;
    if (startTime <= t) active = period;
    else break;
  }
  return active;
}

/** @param {Record<string, any>} [period] */
function periodDistribution(period = {}) {
  const raw = period.distribution || period;
  const dist = normalizeDistributionName(raw.dist || raw.type || "Fixed");
  /** @type {Record<string, any>} */
  const params = { ...(raw.distParams || raw.params || {}) };
  if (dist === "Exponential" && params.mean == null && raw.rate != null) {
    const rate = parseFloat(raw.rate);
    if (Number.isFinite(rate) && rate > 0) params.mean = String(1 / rate);
  }
  for (const key of ["value", "mean", "min", "max", "mode", "stddev", "k", "attr"]) {
    if (params[key] == null && raw[key] != null) params[key] = raw[key];
  }
  return { dist, params };
}

/**
 * Next inter-arrival gap for a time-varying arrival process.
 *
 * Drawing the whole gap from the period in force *now* loses demand: a gap
 * drawn at a quiet night rate can jump hours into the morning peak. The rate
 * changes at each period boundary, so the part of the gap beyond a boundary is
 * rescaled to the next period's mean (the standard inversion method for a
 * non-homogeneous Poisson process). It takes one random draw, and a gap that
 * ends inside its own period is exactly what it always was.
 *
 * Applies to Exponential periods. A period with any other distribution is
 * sampled as authored, from the boundary when the gap crosses into it. A
 * `_closed` period (weekly pattern, rate 0) passes with no arrivals.
 * @param {Record<string, any>} params  { periods, cycleLength }
 * @param {() => number} rng
 * @param {Record<string, any>|null|undefined} serverAttrs
 * @param {Record<string, any>} context
 * @returns {number}
 */
function sampleTimeVaryingArrival(params, rng, serverAttrs, context) {
  const periods = getPiecewisePeriods(params);
  const clock = Number(context.clock) || 0;
  const active = getActivePiecewisePeriod(params, clock);
  if (!active) return 0;
  const cycle = Number(params.cycleLength);
  const cyclic = Number.isFinite(cycle) && cycle > 0;
  const startOf = (/** @type {any} */ p) => parseFloat(p.startTime ?? p.time ?? 0) || 0;

  let idx = periods.indexOf(active);
  let t = cyclic ? ((clock % cycle) + cycle) % cycle : clock;
  let elapsed = 0;
  /** @type {number|null} */
  let unitsLeft = null; // the gap still to serve, in multiples of the period mean
  let closedInARow = 0;

  // Period changes crossed by one gap; far beyond any realistic model.
  for (let hops = 0; hops < 100000; hops++) {
    const isLast = idx === periods.length - 1;
    const end = isLast ? (cyclic ? cycle : Infinity) : startOf(periods[idx + 1]);
    const length = Math.max(0, end - t);
    if (periods[idx]._closed) {
      if (length === Infinity || ++closedInARow > periods.length) return 1e9; // never opens again
    } else {
      closedInARow = 0;
      const { dist, params: distParams } = periodDistribution(periods[idx]);
      if (dist === "Piecewise") return elapsed;
      if (dist !== "Exponential") return elapsed + sample(dist, distParams, rng, serverAttrs, context);
      const mean = parseFloat(distParams.mean) || 1;
      /** @type {number} */
      const gap = unitsLeft == null ? sample(dist, distParams, rng, serverAttrs, context) : unitsLeft * mean;
      if (gap <= length) return elapsed + gap;
      unitsLeft = (gap - length) / mean;
    }
    elapsed += length;
    idx = isLast ? 0 : idx + 1;
    t = isLast ? 0 : end;
  }
  return 1e9;
}

/**
 * @typedef {{
 *   params: string[],
 *   label: string,
 *   hint: string,
 *   sample: (p: Record<string, any>, rng: () => number, serverAttrs?: Record<string, any>|null, context?: Record<string, any>) => any,
 * }} DistributionDef
 */

export const DISTRIBUTIONS = /** @type {Record<string, DistributionDef>} */ ({
  Fixed: {
    params: ["value"],
    label:  "Fixed",
    hint:   "Always exactly this value",
    sample: (p) => Math.max(0, parseFloat(p.value) || 0),
  },
  Uniform: {
    params: ["min", "max"],
    label:  "Uniform(min, max)",
    hint:   "Equal chance across [min, max]",
    sample: (p, rng) => {
      const lo = numOr(p.min, 0), hi = numOr(p.max, 1);
      return lo + rng() * (hi - lo);
    },
  },
  Exponential: {
    params: ["mean"],
    label:  "Exponential(mean)",
    hint:   "Memoryless — classic inter-arrival time",
    sample: (p, rng) => {
      const m = parseFloat(p.mean) || 1;
      return -m * Math.log(Math.max(1e-15, 1 - rng()));
    },
  },
  Normal: {
    params: ["mean", "stddev"],
    label:  "Normal(μ, σ)",
    hint:   "Bell curve, clipped at 0",
    sample: (p, rng) => {
      const m = parseFloat(p.mean) || 1, s = Math.max(0, numOr(p.stddev, 0.2));
      // u1 = 0 (probability 2^-32 per draw) would give log(0) = -Infinity.
      const u1 = Math.max(1e-15, rng()), u2 = rng();
      return Math.max(0, m + s * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2));
    },
  },
  Triangular: {
    params: ["min", "mode", "max"],
    label:  "Triangular(min, mode, max)",
    hint:   "Best / likely / worst case estimate",
    sample: (p, rng) => {
      const a = numOr(p.min, 0), b = numOr(p.max, 1);
      // Mode 0 is legitimate (right-skewed from the minimum); only a missing
      // mode takes the 0.5 default. Clamp into [min, max] so the inverse CDF
      // never takes the square root of a negative number.
      const c = Math.min(b, Math.max(a, numOr(p.mode, 0.5)));
      const u = rng();
      if (!(b > a)) return a; // degenerate range: avoids 0/0 = NaN
      const fc = (c - a) / (b - a);
      return u < fc
        ? a + Math.sqrt(u * (b - a) * (c - a))
        : b - Math.sqrt((1 - u) * (b - a) * (b - c));
    },
  },
  Erlang: {
    params: ["k", "mean"],
    label:  "Erlang(k, mean)",
    hint:   "k-phase service process",
    sample: (p, rng) => {
      const k = Math.max(1, Math.round(parseFloat(p.k) || 1)), m = parseFloat(p.mean) || 1;
      let prod = 1;
      for (let i = 0; i < k; i++) prod *= rng();
      return -Math.log(Math.max(1e-15, prod)) / (k / m);
    },
  },
  Lognormal: {
    params: ["logMean", "logStdDev"],
    label:  "Lognormal(logMean, logStdDev)",
    hint:   "Right-skewed, naturally positive — exp() of a Normal. Good for service/repair times.",
    sample: (p, rng) => {
      const logMean = parseFloat(p.logMean) || 0, logStdDev = Math.max(0, numOr(p.logStdDev, 0.2));
      const u1 = rng(), u2 = rng();
      const z = Math.sqrt(-2 * Math.log(Math.max(1e-15, u1))) * Math.cos(2 * Math.PI * u2);
      return Math.exp(logMean + logStdDev * z);
    },
  },
  Empirical: {
    params: [],
    label: "Empirical (CSV)",
    hint: "Samples uniformly from an imported values list",
    sample: (p, rng) => {
      const vals = Array.isArray(p.values) ? p.values : [];
      if (!vals.length) return 0;
      return vals[Math.floor(rng() * vals.length)];
    },
  },
  Piecewise: {
    params: [],
    label: "Time-varying (piecewise)",
    hint: "Uses the period active at the current simulation clock. Optionally set cycleLength to repeat the pattern (e.g. one week) instead of holding the last period forever.",
    sample: (p, rng, serverAttrs, context = {}) => {
      if (context.arrivalProcess) return sampleTimeVaryingArrival(p, rng, serverAttrs, context);
      const active = getActivePiecewisePeriod(p, context.clock ?? 0);
      if (!active) return 0;
      const { dist, params } = periodDistribution(active);
      if (dist === "Piecewise") return 0;
      return sample(dist, params, rng, serverAttrs, context);
    },
  },
  // A weekly schedulePattern (the same 24×7 grid used for server capacity)
  // compiled into a cyclic Piecewise-equivalent arrival rate. Compilation
  // happens once per buildEngine() call (see index.js's
  // compileSchedulePatternDistributions) and is stashed on distParams._compiled
  // — this sampler is a pure lookup against that pre-compiled representation,
  // never re-running the week-expansion loop per sample. See
  // schedule-pattern.js's compileArrivalRatePeriods for the closed-period
  // ("_closed") collapse rationale.
  SchedulePattern: {
    params: [],
    label: "Weekly schedule pattern (rate)",
    hint: "Time-varying Poisson arrival rate compiled from a weekly arrivals/hr grid — see the weekly pattern editor below.",
    sample: (p, rng, serverAttrs, context = {}) => {
      const compiled = p._compiled;
      if (!compiled || !compiled.periods?.length) return 1e9; // unconfigured/empty pattern — effectively never arrives
      const clock = context.clock ?? 0;
      if (context.arrivalProcess) return sampleTimeVaryingArrival(compiled, rng, serverAttrs, context);
      const active = getActivePiecewisePeriod({ periods: compiled.periods, cycleLength: compiled.cycleLength }, clock);
      if (!active) return 1e9;
      if (active._closed) {
        const cl = compiled.cycleLength;
        const t = ((clock % cl) + cl) % cl;
        const idx = compiled.periods.indexOf(active);
        const next = compiled.periods[(idx + 1) % compiled.periods.length];
        const nextStart = (idx + 1 < compiled.periods.length) ? Number(next.startTime) : cl;
        return Math.max(1e-6, nextStart - t);
      }
      const { dist, params } = periodDistribution(active);
      return sample(dist, params, rng, serverAttrs, context);
    },
  },
  ServerAttr: {
    params: ["attr"],
    label:  "Server attribute",
    hint:   "Read named attribute from matched server entity",
    sample: (p, _rng, serverAttrs) => {
      const v = serverAttrs?.[p.attr || "serviceTime"];
      return Math.max(0, parseFloat(v) || 1);
    },
  },
  EntityAttr: {
    params: ["attr"],
    label:  "Entity attribute",
    hint:   "Read named attribute from the arriving customer entity",
    sample: () => 0, // resolved in phases.js via effectCtx._lastCustId
  },
  Distance: {
    params: [],
    label:  "Distance / travel time",
    hint:   "Duration = declared distance between two queues ÷ a speed attribute",
    sample: () => 0, // resolved in phases.js via runtimeModel.distances + effectCtx._lastCustId/_lastSrvId
  },
  Categorical: {
    params: [],
    label:  "Categorical (weighted options)",
    hint:   "Weighted random selection from a list of values. Returns null when no option matches.",
    sample: (p, rng) => {
      const options = Array.isArray(p.options) ? p.options : [];
      if (!options.length) return null;
      const totalWeight = options.reduce((/** @type {number} */ sum, /** @type {any} */ o) => sum + Math.max(0, Number(o.weight) || 0), 0);
      if (totalWeight <= 0) return null;
      let r = rng() * totalWeight;
      for (const opt of options) {
        r -= Math.max(0, Number(opt.weight) || 0);
        if (r <= 0) return opt.hasOwnProperty("value") ? opt.value : null;
      }
      return options[options.length - 1].hasOwnProperty("value") ? options[options.length - 1].value : null;
    },
  },
  Schedule: {
    params: [],
    label:  "Schedule (planned times)",
    hint:   "Arrivals at planned absolute times; optional jitter. Use rows[] for per-arrival attributes.",
    sample: (p, rng, _serverAttrs, context = {}) => {
      // rows[] (S40.2) takes priority; fall back to flat times[]
      const rows  = Array.isArray(p.rows) ? p.rows : null;
      const times = rows
        ? rows.map(r => Number(r.time))
        : (Array.isArray(p.times) ? p.times.map(Number) : []);
      if (!times.length) return 1e9;

      const { state, schedKey = "default", clock = 0 } = context;
      const stateKey = `__schedIdx_${schedKey}`;
      const idx = (state && state[stateKey] != null) ? state[stateKey] : 0;

      if (idx >= times.length) return 1e9;  // plan exhausted — no more arrivals

      const plannedTime = times[idx];
      if (!Number.isFinite(plannedTime)) return 1e9;
      if (state) {
        state[stateKey] = idx + 1;
        // Store per-arrival attrs so ARRIVE can merge them (S40.2)
        const rowAttrs = rows?.[idx]?.attrs ?? null;
        state[`__schedRowAttrs_${schedKey}`] = rowAttrs;
      }

      // Signed jitter (unclipped so arrivals can be early or late)
      let jitter = 0;
      if (p.jitterDist && rng) {
        const jp = p.jitterParams || {};
        const jd = normalizeDistributionName(p.jitterDist);
        if (jd === "Normal") {
          const m = parseFloat(jp.mean ?? 0) || 0;
          const s = Math.max(0, numOr(jp.stddev, 1));
          const u1 = Math.max(1e-15, rng()), u2 = rng();
          jitter = m + s * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        } else if (jd === "Uniform") {
          const lo = numOr(jp.min, 0), hi = numOr(jp.max, 1);
          jitter = lo + rng() * (hi - lo);
        }
      }

      return Math.max(0, plannedTime - clock + jitter);
    },
  },
});

/**
 * Sample a delay value from a named distribution.
 * @param {string} dist - Distribution name (key of DISTRIBUTIONS)
 * @param {Record<string, any>} [params] - Distribution parameters (string values from UI)
 * @param {any} [rng] - Seeded PRNG — must be provided (use buildEngine's rng)
 * @param {Record<string, any>|null} [serverAttrs] - Server entity attributes (for ServerAttr)
 * @param {Record<string, any>} [context] - Optional runtime context such as { clock }.
 *   arrivalProcess: true means the value is the gap to the event's own next
 *   occurrence, so time-varying rates apply across period boundaries.
 */
export function sample(dist, params = {}, rng = null, serverAttrs = null, context = {}) {
  if (typeof rng !== 'function') {
    throw new Error('sample() requires a seeded PRNG function (rng) — pass buildEngine(model, seed).rng or mulberry32(seed)');
  }
  const name = normalizeDistributionName(dist);
  const def = DISTRIBUTIONS[name];
  if (!def) return parseFloat(params.value) || 0;
  // When a streamRegistry + streamName are available, use the isolated sub-rng
  const streamRng = context.streamRegistry?.getRng?.(context.streamName) ?? null;
  const effectiveRng = streamRng || rng;
  return def.sample(params, effectiveRng, serverAttrs, context);
}

/**
 * Sample all attrDefs for a new entity instance.
 * attrDefs: array of { name, dist, distParams } OR legacy string "k=v,k2=v2"
 * @param {any} attrDefs
 * @param {any} rng
 */
export function sampleAttrs(attrDefs, rng) {
  if (!attrDefs) return {};
  // Legacy string format
  if (typeof attrDefs === "string") {
    /** @type {Record<string, any>} */
    const o = {};
    attrDefs.split(",").forEach((/** @type {string} */ p) => {
      const [k, v] = (p || "").split("=").map(x => x.trim());
      if (!k) return;
      const n = parseFloat(v);
      o[k] = isNaN(n) ? v : n;
    });
    return o;
  }
  // New array format.
  // Each entry is either { name, dist, distParams } (engine format) or
  // { name, valueType, defaultValue } (editor format). When dist is absent
  // but defaultValue is present, use it directly rather than sampling Fixed(0).
  if (Array.isArray(attrDefs)) {
    /** @type {Record<string, any>} */
    const o = {};
    attrDefs.forEach((/** @type {any} */ a) => {
      if (!a.name) return;
      if (a.dist) {
        o[a.name] = sample(a.dist, a.distParams || { value: "0" }, rng);
      } else if (a.defaultValue !== undefined) {
        // Editor-facing format — use defaultValue, coercing to number when declared numeric
        const v = a.defaultValue;
        o[a.name] = (a.valueType === "number" || (typeof v !== "string" && typeof v !== "boolean"))
          ? +v
          : v;
      } else {
        o[a.name] = 0;
      }
    });
    return o;
  }
  return {};
}

