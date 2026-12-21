import { describe, expect, it } from "vitest";
import { formatDistributionDescription, formatDistributionLabel, formatDistributionSummary } from "../../src/model/distributionFormat.js";

describe("formatDistributionLabel", () => {
  it("returns null for an empty or missing schedules array", () => {
    expect(formatDistributionLabel([])).toBeNull();
    expect(formatDistributionLabel(undefined)).toBeNull();
  });

  it("returns null when no row declares a distribution", () => {
    expect(formatDistributionLabel([{ eventId: "x" }, { eventId: "y" }])).toBeNull();
  });

  it("skips rows without a distribution and uses the first one that has it", () => {
    expect(formatDistributionLabel([
      { eventId: "x" },
      { dist: "Fixed", distParams: { value: 5 } },
    ])).toBe("Fixed(5)");
  });

  it("formats each known distribution type", () => {
    expect(formatDistributionLabel([{ dist: "Exponential", distParams: { rate: 0.5 } }])).toBe("Exp(λ=0.5)");
    expect(formatDistributionLabel([{ dist: "Uniform", distParams: { min: 1, max: 3 } }])).toBe("U(1, 3)");
    expect(formatDistributionLabel([{ dist: "Normal", distParams: { mean: 5, stdDev: 1 } }])).toBe("N(μ=5, σ=1)");
    expect(formatDistributionLabel([{ dist: "Fixed", distParams: { value: 5 } }])).toBe("Fixed(5)");
    expect(formatDistributionLabel([{ dist: "Triangular", distParams: { min: 1, mode: 2, max: 3 } }])).toBe("Tri(1, 2, 3)");
    expect(formatDistributionLabel([{ dist: "LogNormal", distParams: { logMean: 2 } }])).toBe("LogN(μ=2)");
    expect(formatDistributionLabel([{ dist: "Empirical", distParams: { values: [1, 2, 3] } }])).toBe("Empirical(n=3)");
  });

  it("is case-insensitive on the distribution type", () => {
    expect(formatDistributionLabel([{ dist: "exponential", distParams: { rate: 2 } }])).toBe("Exp(λ=2)");
  });

  it("falls back to a capitalized bare name for an unrecognized distribution type", () => {
    expect(formatDistributionLabel([{ dist: "weibull" }])).toBe("Weibull");
  });

  it("falls back to a short generic label when a known type has no params", () => {
    expect(formatDistributionLabel([{ dist: "Exponential" }])).toBe("Exp");
    expect(formatDistributionLabel([{ dist: "Uniform" }])).toBe("Uniform");
  });

  it("reads params from distType/params/distribution key variants", () => {
    expect(formatDistributionLabel([{ distType: "Fixed", params: { value: 7 } }])).toBe("Fixed(7)");
    expect(formatDistributionLabel([{ distribution: { type: "Fixed", value: 7 } }])).toBe("Fixed(7)");
  });

  it("uses the engine's parameter names: Exponential takes mean, Normal takes stddev", () => {
    expect(formatDistributionLabel([{ dist: "Exponential", distParams: { mean: "2" } }])).toBe("Exp(mean=2)");
    expect(formatDistributionLabel([{ dist: "Normal", distParams: { mean: 5, stddev: 1 } }])).toBe("N(μ=5, σ=1)");
    // Legacy camelCase stdDev still works
    expect(formatDistributionLabel([{ dist: "Normal", distParams: { mean: 5, stdDev: 1 } }])).toBe("N(μ=5, σ=1)");
  });

  it("never renders 'undefined' for a partially specified distribution", () => {
    expect(formatDistributionLabel([{ dist: "Normal", distParams: { mean: 5 } }])).toBe("N(μ=5)");
    expect(formatDistributionLabel([{ dist: "Triangular", distParams: { min: 1 } }])).toBe("Triangular");
    expect(formatDistributionLabel([{ dist: "Uniform", distParams: { min: 1 } }])).toBe("Uniform");
  });

  it("formats the remaining engine distributions with their parameters", () => {
    expect(formatDistributionLabel([{ dist: "Erlang", distParams: { k: 2, mean: 3 } }])).toBe("Erlang(k=2, mean=3)");
    expect(formatDistributionLabel([{ dist: "Lognormal", distParams: { logMean: 2, logStdDev: 1 } }])).toBe("LogN(μ=2, σ=1)");
    expect(formatDistributionLabel([{ dist: "Piecewise", distParams: { periods: [{}, {}, {}] } }])).toBe("Piecewise(3 periods)");
    expect(formatDistributionLabel([{ dist: "Schedule", distParams: { times: [1, 2, 3] } }])).toBe("Schedule(3 times)");
    expect(formatDistributionLabel([{ dist: "Schedule", distParams: { rows: [{ time: 1 }] } }])).toBe("Schedule(1 time)");
    expect(formatDistributionLabel([{ dist: "ServerAttr", distParams: { attr: "serviceTime" } }])).toBe("ServerAttr(serviceTime)");
    expect(formatDistributionLabel([{ dist: "EntityAttr", distParams: { attr: "priority" } }])).toBe("EntityAttr(priority)");
    expect(formatDistributionLabel([{ dist: "Categorical", distParams: { options: [{}, {}] } }])).toBe("Categorical(2)");
    expect(formatDistributionLabel([{ dist: "SchedulePattern", distParams: {} }])).toBe("Weekly pattern");
    expect(formatDistributionLabel([{ dist: "Distance", distParams: {} }])).toBe("Distance");
  });

  it("is case-insensitive for Lognormal aliases", () => {
    expect(formatDistributionLabel([{ dist: "log_normal", distParams: { logMean: 1 } }])).toBe("LogN(μ=1)");
  });
});

describe("formatDistributionDescription", () => {
  it("returns null when there is no distribution", () => {
    expect(formatDistributionDescription([])).toBeNull();
    expect(formatDistributionDescription(undefined)).toBeNull();
  });

  it("spells out the distribution in plain English from the same engine params", () => {
    expect(formatDistributionDescription([{ dist: "Exponential", distParams: { mean: "2" } }]))
      .toBe("Exponential \u2014 averages 2 min");
    expect(formatDistributionDescription([{ dist: "Triangular", distParams: { min: "1.5", mode: "2", max: "2.5" } }]))
      .toBe("Triangular \u2014 fastest 1.5 min, most likely 2 min, slowest 2.5 min");
    expect(formatDistributionDescription([{ dist: "Fixed", distParams: { value: "5" } }]))
      .toBe("Fixed \u2014 always 5 min");
    expect(formatDistributionDescription([{ dist: "Normal", distParams: { mean: 5, stddev: 1 } }]))
      .toBe("Normal \u2014 average 5 min, spread 1 min (clipped at 0)");
    expect(formatDistributionDescription([{ dist: "Erlang", distParams: { k: 2, mean: 3 } }]))
      .toBe("Erlang \u2014 2 phases, average 3 min");
    expect(formatDistributionDescription([{ dist: "ServerAttr", distParams: { attr: "speed" } }]))
      .toBe('Read from the server\'s "speed" attribute');
    expect(formatDistributionDescription([{ dist: "Piecewise", distParams: { periods: [{}, {}] } }]))
      .toBe("Time-varying \u2014 changes across 2 periods");
  });

  it("uses the model's time unit", () => {
    expect(formatDistributionDescription(
      [{ dist: "Exponential", distParams: { mean: "30" } }],
      { timeUnit: "seconds" }
    )).toBe("Exponential \u2014 averages 30 s");
  });

  it("explains lognormal, empirical and planned-time distributions", () => {
    expect(formatDistributionDescription([{ dist: "Lognormal", distParams: { logMean: "2", logStdDev: "1" } }]))
      .toBe("Lognormal \u2014 log-average 2, log-spread 1 (median 7.39 min)");
    expect(formatDistributionDescription([{ dist: "Empirical", distParams: { values: [1, 2, 3] } }]))
      .toBe("Empirical \u2014 picked from 3 recorded values (average 2 min)");
    expect(formatDistributionDescription([{ dist: "Schedule", distParams: { rows: [{ time: 1 }, { time: 2 }], jitterDist: "Uniform", jitterParams: { min: "1", max: "2" } } }]))
      .toBe("Planned times \u2014 2 scheduled arrivals, with Uniform(1, 2) jitter");
  });

  it("falls back to the compact label for an unrecognized type", () => {
    expect(formatDistributionDescription([{ dist: "weibull" }])).toBe("Weibull");
  });
});

describe("formatDistributionSummary", () => {
  it("returns null when there is no distribution", () => {
    expect(formatDistributionSummary([])).toBeNull();
    expect(formatDistributionSummary(undefined)).toBeNull();
  });

  it("writes verb-first plain-English card lines for arrivals, activities and patience", () => {
    expect(formatDistributionSummary([{ dist: "Exponential", distParams: { mean: "2" } }], { mode: "arrival" }))
      .toBe("arrives every ~2 min on average");
    expect(formatDistributionSummary([{ dist: "Triangular", distParams: { min: "1.5", mode: "2", max: "2.5" } }], { mode: "duration" }))
      .toBe("takes 1.5\u20132.5 min, usually 2");
    expect(formatDistributionSummary([{ dist: "Triangular", distParams: { min: "8", mode: "15", max: "25" } }], { mode: "patience" }))
      .toBe("gives up after 8\u201325 min, usually 15");
  });

  it("covers fixed, uniform, normal, Erlang, lognormal and empirical distributions", () => {
    expect(formatDistributionSummary([{ dist: "Fixed", distParams: { value: "5" } }], { mode: "duration" }))
      .toBe("takes 5 min");
    expect(formatDistributionSummary([{ dist: "Uniform", distParams: { min: "1", max: "3" } }], { mode: "duration" }))
      .toBe("takes 1\u20133 min");
    expect(formatDistributionSummary([{ dist: "Normal", distParams: { mean: "5", stddev: "1" } }], { mode: "duration" }))
      .toBe("takes ~5 min on average (spread 1 min)");
    expect(formatDistributionSummary([{ dist: "Erlang", distParams: { k: "2", mean: "3" } }], { mode: "duration" }))
      .toBe("takes ~3 min on average");
    expect(formatDistributionSummary([{ dist: "Lognormal", distParams: { logMean: "2", logStdDev: "1" } }], { mode: "duration" }))
      .toBe("takes ~7.39 min typically");
    expect(formatDistributionSummary([{ dist: "Empirical", distParams: { values: [1, 2, 3] } }], { mode: "duration" }))
      .toBe("takes ~2 min on average");
  });

  it("describes arrival patterns rather than claiming a single interval", () => {
    expect(formatDistributionSummary([{ dist: "Schedule", distParams: { rows: [{ time: 1 }, { time: 2 }, { time: 3 }] } }], { mode: "arrival" }))
      .toBe("arrives at 3 planned times");
    expect(formatDistributionSummary([{ dist: "Schedule", distParams: { rows: [] }, scheduleRef: "sched-1" }], { mode: "arrival" }))
      .toBe("arrives on a timetable");
    expect(formatDistributionSummary([{ dist: "Piecewise", distParams: { periods: [{}, {}, {}] } }], { mode: "arrival" }))
      .toBe("arrival gap varies over 3 periods");
    expect(formatDistributionSummary([{ dist: "SchedulePattern", distParams: {} }], { mode: "arrival" }))
      .toBe("arrives on a weekly pattern");
  });

  it("covers attribute, distance and weighted-choice durations", () => {
    expect(formatDistributionSummary([{ dist: "ServerAttr", distParams: { attr: "serviceTime" } }], { mode: "duration" }))
      .toBe('takes the server\'s "serviceTime"');
    expect(formatDistributionSummary([{ dist: "EntityAttr", distParams: { attr: "processingTime" } }], { mode: "duration" }))
      .toBe('takes the entity\'s "processingTime"');
    expect(formatDistributionSummary([{ dist: "Distance", distParams: {} }], { mode: "duration" }))
      .toBe("takes the travel time");
    expect(formatDistributionSummary([{ dist: "Categorical", distParams: { options: [{}, {}] } }], { mode: "duration" }))
      .toBe("takes one of 2 weighted times");
  });

  it("uses the model's time unit", () => {
    expect(formatDistributionSummary([{ dist: "Fixed", distParams: { value: "30" } }], { mode: "arrival", timeUnit: "seconds" }))
      .toBe("arrives every 30 s");
  });
});
