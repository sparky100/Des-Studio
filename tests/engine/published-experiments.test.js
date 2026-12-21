// ADR-027 Phase 2 — the fixed experiment menu's planning helpers, plus a real
// engine parity check: a public "Test a range" sweep point must match running
// the same model at that value with the same seeds directly.
import { describe, expect, it } from "vitest";
import {
  MAX_SENSITIVITY_PARAMS, PUBLIC_OUTCOME_METRICS,
  buildRangeCsv, buildSensitivityRows, countSweepPoints, eligibleSensitivityParams,
  experimentBounds, experimentRange, experimentRunCounts, formatExperimentId,
  formatOutcomeDelta, formatOutcomeValue, parseExperimentId,
} from "../../src/engine/published-experiments.js";
import { applySweepValues, enumerateSweepableParams } from "../../src/engine/sweep-params.js";
import { runSweep } from "../../src/engine/sweep-runner.js";
import { runReplications } from "../../src/engine/replication-runner.js";
import { summarizeReplicationResults, SUMMARY_METRICS } from "../../src/engine/statistics.js";
import { TEMPLATES } from "../../src/engine/templates.js";

describe("experimentBounds / experimentRange", () => {
  it("uses the author's min/max when present and rounds integer settings", () => {
    const param = { path: "servers", type: "entityTypeCount", min: 1, max: 10, currentValue: 2 };
    expect(experimentBounds(param)).toEqual({ low: 1, high: 10, integer: true });
    const range = experimentRange(param, 5);
    expect(range).toEqual({ min: 1, max: 9, step: 2, integer: true });
    expect(countSweepPoints(range)).toBe(5);
    // every planned value stays inside the author's bounds
    expect(range.max).toBeLessThanOrEqual(10);
  });

  it("derives a range around the current value when bounds are missing", () => {
    const param = { path: "rate", type: "bEventDistParam", currentValue: 2 };
    expect(experimentBounds(param)).toEqual({ low: 1.6, high: 2.4, integer: false });
    const range = experimentRange(param, 3);
    expect(range.step).toBeCloseTo(0.4, 6);
    expect(range.max).toBeCloseTo(2.4, 6);
  });

  it("applies the implicit floor of 1 for capacity settings and refuses unbounded ones", () => {
    const queue = { path: "queueCapacity", type: "queueCapacity", currentValue: Infinity };
    expect(experimentBounds(queue)).toBeNull();
    const boundedQueue = { path: "queueCapacity", type: "queueCapacity", max: 8, currentValue: 3 };
    expect(experimentBounds(boundedQueue)).toEqual({ low: 2, high: 8, integer: true });
  });

  it("returns a sensible two-point range for sensitivity and filters eligible settings", () => {
    const resolved = [
      { path: "a", type: "entityTypeCount", min: 1, max: 5, currentValue: 2 },
      { path: "b", type: "queueCapacity", currentValue: Infinity },
      { path: "c", type: "bEventDistParam", currentValue: 4 },
    ];
    const eligible = eligibleSensitivityParams(resolved);
    expect(eligible.map(param => param.path)).toEqual(["a", "c"]);
    expect(eligible.length).toBeLessThanOrEqual(MAX_SENSITIVITY_PARAMS);
  });
});

describe("outcome formatting and sensitivity rows", () => {
  it("formats outcome values and deltas in plain English units", () => {
    expect(formatOutcomeValue("summary.servedRatio", 0.873)).toBe("87%");
    expect(formatOutcomeValue("summary.served", 1234.4)).toBe("1,234");
    expect(formatOutcomeValue("summary.avgWait", 2.25)).toBe("2.3");
    expect(formatOutcomeDelta("summary.servedRatio", -0.03)).toBe("-3.0 pp");
    expect(formatOutcomeDelta("summary.served", 12.6)).toBe("+13");
    expect(PUBLIC_OUTCOME_METRICS.map(metric => metric.key)).toContain("summary.avgWait");
  });

  it("builds sensitivity rows sorted by largest change", () => {
    const rows = buildSensitivityRows([
      {
        path: "a", label: "Servers", low: 1, high: 3,
        lowPoint: { aggregateStats: { "summary.avgWait": { mean: 5 } } },
        highPoint: { aggregateStats: { "summary.avgWait": { mean: 2 } } },
      },
      {
        path: "b", label: "Arrival rate", low: 1, high: 2,
        lowPoint: { aggregateStats: { "summary.avgWait": { mean: 1 } } },
        highPoint: { aggregateStats: { "summary.avgWait": { mean: 9 } } },
      },
    ], "summary.avgWait");
    expect(rows.map(row => row.label)).toEqual(["Arrival rate", "Servers"]);
    expect(rows[0].deltaDisplay).toBe("+8.0");
    expect(rows[1].deltaDisplay).toBe("-3.0");
  });
});

describe("experiment ids, run counts and CSV", () => {
  it("names and parses experiment links without carrying the grid", () => {
    const rangeId = formatExperimentId("range", { path: "entityTypes.et_srv.count" });
    expect(rangeId).toBe("range:entityTypes.et_srv.count");
    expect(parseExperimentId(rangeId)).toEqual({ kind: "range", path: "entityTypes.et_srv.count" });
    const mapId = formatExperimentId("map", { pathA: "p:a", pathB: "p:b" });
    expect(parseExperimentId(mapId)).toEqual({ kind: "map", pathA: "p:a", pathB: "p:b" });
    expect(parseExperimentId("sensitivity")).toEqual({ kind: "sensitivity" });
    expect(parseExperimentId("map:onlyone")).toBeNull();
    expect(parseExperimentId("range:")).toBeNull();
  });

  it("counts runs for each experiment kind", () => {
    expect(experimentRunCounts({ kind: "range", points: 5, replications: 10 })).toBe(50);
    expect(experimentRunCounts({ kind: "sensitivity", paramsCount: 3, replications: 4 })).toBe(24);
    expect(experimentRunCounts({ kind: "map", gridPoints: 9, replications: 2 })).toBe(18);
    expect(experimentRunCounts({ kind: "scenarios", replications: 10 })).toBe(0);
  });

  it("writes a CSV of range points with confidence bounds", () => {
    const csv = buildRangeCsv([
      { value: 2, aggregateStats: { "summary.avgWait": { mean: 1.5, lower: 1, upper: 2 } } },
      { value: 1, aggregateStats: { "summary.avgWait": { mean: 3, lower: 2.5, upper: 3.5 } } },
    ], "Servers", "summary.avgWait");
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe("value,Average wait,ci_low,ci_high");
    expect(lines[1]).toBe("1,3,2.5,3.5");
    expect(lines[2]).toBe("2,1.5,1,2");
  });
});

describe("public sweep parity with the in-app engine", () => {
  it("matches a direct runReplications of the same model, settings and seeds", async () => {
    const model = structuredClone(TEMPLATES.find(template => template.name === "M/M/1 Queue"));
    model.experimentDefaults = { maxSimTime: 30, warmupPeriod: 0, replications: 2, seed: 42, terminationMode: "time" };
    const param = enumerateSweepableParams(model).find(entry => entry.type === "entityTypeCount");
    const plan = experimentRange({ ...param, min: 1, max: 2 }, 2);
    expect(plan).toEqual({ min: 1, max: 2, step: 1, integer: true });

    const results = await new Promise((resolve, reject) => {
      runSweep({
        model,
        paramConfig: param,
        min: plan.min,
        max: plan.max,
        step: plan.step,
        replications: 2,
        baseSeed: 42,
        warmupPeriod: 0,
        maxSimTime: 30,
        terminationCondition: null,
        collectTimeSeries: false,
        onError: reject,
        onComplete: resolve,
      });
    });
    expect(results.map(result => result.value)).toEqual([1, 2]);

    const patched = applySweepValues(model, [{ paramConfig: param, value: 2 }]);
    const directReps = await new Promise((resolve, reject) => {
      runReplications({
        model: patched,
        replications: 2,
        baseSeed: 42,
        warmupPeriod: 0,
        maxSimTime: 30,
        terminationCondition: null,
        collectTimeSeries: false,
        onError: reject,
        onComplete: resolve,
      });
    });
    const directStats = summarizeReplicationResults(directReps, SUMMARY_METRICS);
    const swept = results.find(result => result.value === 2).aggregateStats;
    expect(swept["summary.served"].mean).toBeCloseTo(directStats["summary.served"].mean, 10);
    expect(swept["summary.avgWait"].mean).toBeCloseTo(directStats["summary.avgWait"].mean, 10);
  }, 20000);
});
