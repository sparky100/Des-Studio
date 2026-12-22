// ADR-027 Phase 3 — the author baseline computed in the browser at publish.
import { beforeEach, describe, expect, it, vi } from "vitest";

const runner = vi.hoisted(() => ({ options: null, cancel: vi.fn() }));
vi.mock("../../../src/engine/replication-runner.js", () => ({
  runReplications: options => {
    runner.options = options;
    return { cancel: runner.cancel };
  },
}));

import {
  BASELINE_SIZE_CAP, baselineByteLength, computePublishBaseline, trimBaselineBatch,
} from "../../../src/ui/public/publishBaseline.js";

const model = {
  schemaVersion: 1,
  entityTypes: [
    { id: "et_srv", name: "Consultant", role: "server", count: 3, attrDefs: [] },
    { id: "et_cust", name: "Patient", role: "customer", count: 0, attrDefs: [] },
  ],
  stateVariables: [],
  queues: [{ id: "q1", name: "Waiting Room", customerType: "Patient", discipline: "FIFO" }],
  bEvents: [
    { id: "b1", name: "Patient Arrives", scheduledTime: "0", effect: ["ARRIVE(Patient, Waiting Room)"], schedules: [{ eventId: "b1", dist: "Exponential", distParams: { mean: "5" } }] },
    { id: "b2", name: "Consultation ends", scheduledTime: "9999", effect: ["COMPLETE()"], schedules: [] },
  ],
  cEvents: [{
    id: "c1", name: "Start consultation", priority: 1,
    condition: "queue(Waiting Room).length > 0 AND idle(Consultant).count > 0",
    effect: ["ASSIGN(Waiting Room, Consultant)"],
    cSchedules: [{ eventId: "b2", dist: "Exponential", distParams: { mean: "5" }, useEntityCtx: true }],
  }],
  containerTypes: [], distances: [], skills: [], goals: [], dataSources: [], sections: [], graph: null,
  experimentDefaults: { maxSimTime: 100, warmupPeriod: 0, replications: 3, seed: 7, terminationMode: "time" },
  timeUnit: "minutes", epoch: null,
};

beforeEach(() => {
  runner.options = null;
  vi.clearAllMocks();
});

describe("trimBaselineBatch", () => {
  it("keeps only the public baseline fields and stamps the build version", () => {
    const trimmed = trimBaselineBatch({
      summary: { served: 13, total: 15 },
      aggregateStats: { "summary.served": { mean: 4.3 } },
      goalOutcomes: [{ label: "Wait", status: "met" }],
      timeSeries: [{ t: 0, wip: 0 }],
      waitDist: { "Waiting Room": { n: 2, mean: 1.5, p50: 1, p90: 2, values: [1, 2] } },
      sojournDist: { n: 2, mean: 1.5, values: [1, 2] },
      waitByArrival: [{ t: 0, wait: 1 }, { t: 1, wait: 2 }],
      _model_snapshot: { huge: true },
      replications: [{ raw: "must not travel" }],
      aggregate: "drop",
    }, "7.1.0");
    expect(trimmed.engine_version).toBe("7.1.0");
    expect(trimmed.summary).toEqual({ served: 13, total: 15 });
    expect(trimmed.timeSeries).toBeDefined();
    expect(trimmed).not.toHaveProperty("_model_snapshot");
    expect(trimmed).not.toHaveProperty("replications");
    expect(trimmed).not.toHaveProperty("aggregate");
    // Per-observation detail never travels: no per-arrival points, no raw value arrays.
    expect(trimmed).not.toHaveProperty("waitByArrival");
    expect(trimmed.waitDist["Waiting Room"]).toMatchObject({ n: 2, mean: 1.5, p50: 1, p90: 2 });
    expect(trimmed.waitDist["Waiting Room"].histogram.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(2);
    expect(trimmed.sojournDist).toMatchObject({ n: 2, mean: 1.5 });
  });

  it("retains histogram bins so the recorded baseline can show the actual distribution", () => {
    const waitDist = {
      "Waiting Room": {
        n: 4, mean: 2.5, p50: 2, p90: 4, p95: 4.5, p99: 5,
        values: [0.5, 1.5, 2.5, 5],
      },
    };
    const trimmed = trimBaselineBatch({
      summary: { served: 4, total: 4 },
      aggregateStats: {},
      waitDist,
      timeSeries: [{ t: 0, wip: 0 }],
    }, "dev");
    const entry = trimmed.waitDist["Waiting Room"];
    expect(entry).not.toHaveProperty("values");
    expect(entry.histogram.bins.length).toBeGreaterThan(1);
    expect(entry.histogram.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(4);
    expect(baselineByteLength(trimmed)).toBeLessThanOrEqual(BASELINE_SIZE_CAP);
  });

  it("is not pushed over the cap by per-arrival observations from a normal template-sized run", () => {
    const waitByArrival = Array.from({ length: 12000 }, (_, i) => ({ t: i, totalWait: i, queue: "Waiting Room" }));
    const trimmed = trimBaselineBatch({
      summary: { served: 1000, total: 1000, avgWait: 2 },
      aggregateStats: { "summary.avgWait": { mean: 2, halfWidth: 0.1 } },
      runtimeMetrics: { replications: 10 },
      waitByArrival,
      waitDist: { "Waiting Room": { n: 1000, mean: 2, p50: 2, values: Array.from({ length: 1000 }, () => 2) } },
      timeSeries: [{ t: 0, wip: 0 }],
      _experiment_config: { seed: 1, replications: 10 },
    }, "dev");
    expect(baselineByteLength(trimmed)).toBeLessThanOrEqual(BASELINE_SIZE_CAP);
    expect(trimmed).not.toHaveProperty("waitByArrival");
    expect(trimmed.timeSeries).toBeDefined();
  });

  it("drops chart series first when the snapshot would exceed the 256 KB cap", () => {
    const bigSeries = Array.from({ length: 5000 }, (_, i) => ({ t: i, wip: i, byQueue: { Waiting: { waiting: i } } }));
    const batch = {
      summary: { served: 1, total: 1 },
      aggregateStats: {},
      timeSeries: bigSeries,
    };
    expect(baselineByteLength({ ...batch, engine_version: "dev" })).toBeGreaterThan(BASELINE_SIZE_CAP);
    const trimmed = trimBaselineBatch(batch, "dev");
    expect(trimmed).not.toHaveProperty("timeSeries");
    expect(trimmed.summary).toEqual({ served: 1, total: 1 });
    expect(baselineByteLength(trimmed)).toBeLessThanOrEqual(BASELINE_SIZE_CAP);
  });
});

describe("computePublishBaseline", () => {
  it("runs the release defaults in the browser and returns a trimmed baseline", () => {
    let result = null;
    const { cancel } = computePublishBaseline({
      model,
      schedulesMap: {},
      engineVersion: "build-1",
      onComplete: baseline => { result = baseline; },
      onError: err => { throw new Error(err.message); },
    });
    expect(runner.options).toMatchObject({
      replications: 3, baseSeed: 7, warmupPeriod: 0, maxSimTime: 100, collectTimeSeries: true,
    });
    runner.options.onComplete([
      { result: { summary: { served: 5, total: 5, avgWait: 1, servedRatio: 1 }, finalTime: 100 } },
      { result: { summary: { served: 6, total: 6, avgWait: 2, servedRatio: 1 }, finalTime: 100 } },
      { result: { summary: { served: 7, total: 7, avgWait: 3, servedRatio: 1 }, finalTime: 100 } },
    ]);
    expect(result).toBeTruthy();
    expect(result.engine_version).toBe("build-1");
    expect(result.summary.served).toBe(18);
    expect(result.aggregateStats["summary.served"].mean).toBe(6);
    expect(result._experiment_config).toMatchObject({ replications: 3, seed: 7, maxSimTime: 100 });
    expect(result).not.toHaveProperty("_model_snapshot");
    cancel();
  });

  it("cancels the underlying worker run", () => {
    const handle = computePublishBaseline({ model, schedulesMap: {} });
    handle.cancel();
    expect(runner.cancel).toHaveBeenCalled();
  });

  it("reports an error instead of running when the model cannot run", () => {
    const errors = [];
    computePublishBaseline({
      model: { ...model, cEvents: [], bEvents: [model.bEvents[0]] },
      schedulesMap: {},
      onError: err => errors.push(err),
    });
    expect(runner.options).toBeNull();
    return Promise.resolve().then(() => expect(errors.length).toBe(1));
  });
});
