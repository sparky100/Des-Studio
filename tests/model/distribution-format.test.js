import { describe, expect, it } from "vitest";
import { formatDistributionDescription, formatDistributionLabel } from "../../src/model/distributionFormat.js";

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
      .toBe("Exponential \u2014 averages 2 between events");
    expect(formatDistributionDescription([{ dist: "Triangular", distParams: { min: "1.5", mode: "2", max: "2.5" } }]))
      .toBe("Triangular \u2014 fastest 1.5, most likely 2, slowest 2.5");
    expect(formatDistributionDescription([{ dist: "Fixed", distParams: { value: "5" } }]))
      .toBe("Always 5");
    expect(formatDistributionDescription([{ dist: "Normal", distParams: { mean: 5, stddev: 1 } }]))
      .toBe("Normal \u2014 average 5, spread 1");
    expect(formatDistributionDescription([{ dist: "Erlang", distParams: { k: 2, mean: 3 } }]))
      .toBe("Erlang \u2014 2 phases, average 3");
    expect(formatDistributionDescription([{ dist: "ServerAttr", distParams: { attr: "speed" } }]))
      .toBe('Read from the server\'s "speed" attribute');
    expect(formatDistributionDescription([{ dist: "Piecewise", distParams: { periods: [{}, {}] } }]))
      .toBe("Time-varying \u2014 changes across 2 periods");
  });

  it("falls back to the compact label for an unrecognized type", () => {
    expect(formatDistributionDescription([{ dist: "weibull" }])).toBe("Weibull");
  });
});
