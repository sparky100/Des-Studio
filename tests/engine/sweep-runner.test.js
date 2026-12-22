import { describe, test, expect, vi, beforeEach } from "vitest";

// Mock runReplications
const mockRunReplications = vi.fn();
vi.mock("../../src/engine/replication-runner.js", () => ({
  runReplications: (...args) => mockRunReplications(...args),
  createReplicationPool: () => ({ destroyed: false, get: vi.fn(), destroy: vi.fn() }),
}));

import { runSweep, run2DSweep, runSampledStudy, runSweepOffthread, runStudyOffthread } from "../../src/engine/sweep-runner.js";

function makeMockReplications(count, overrides = {}) {
  return Array.from({ length: count }, (_, i) => ({
    replicationIndex: i,
    seed: (overrides.baseSeed ?? 0) + i,
    result: {
      summary: {
        served: 100 + i,
        reneged: 5 + i,
        total: 105 + i,
        avgWait: 2.5 + i * 0.1,
        avgSvc: 1.0,
        avgSojourn: 3.5 + i * 0.1,
      },
    },
  }));
}

function wrapReplications(options) {
  const { replications, baseSeed, onReplicationComplete, onComplete, onCancelled } = options;
  const results = makeMockReplications(replications, { baseSeed });
  let timerId = setTimeout(() => {
    results.forEach((r, i) => {
      onReplicationComplete?.(r, { completed: i + 1, total: replications });
    });
    onComplete?.(results);
  }, 0);
  return {
    cancel() {
      clearTimeout(timerId);
      onCancelled?.();
    },
  };
}

beforeEach(() => {
  mockRunReplications.mockImplementation(wrapReplications);
});

const model = {
  entityTypes: [{ id: "et_srv", name: "Server", count: "1" }],
  queues: [],
  bEvents: [],
  cEvents: [],
  stateVariables: [],
};

const paramConfig = {
  type: "entityTypeCount",
  targetId: "et_srv",
  label: "Server.count",
};

describe("runSweep", () => {
  test("runs across all sweep values and returns results", async () => {
    const results = await new Promise((resolve, reject) => {
      runSweep({
        model, paramConfig, min: 1, max: 3, step: 1, replications: 2,
        onError: reject, onComplete: resolve,
      });
    });

    expect(results.length).toBe(3);
    expect(results[0].value).toBe(1);
    expect(results[1].value).toBe(2);
    expect(results[2].value).toBe(3);
  });

  test("enforceStudyBudget:false runs past the shared Study budget and passes cycle/scan settings through", async () => {
    const results = await new Promise((resolve, reject) => {
      runSweep({
        model, paramConfig, min: 1, max: 2, step: 1, replications: 1001,
        maxCycles: 123456, maxCEventScans: null, enforceStudyBudget: false,
        onError: reject, onComplete: resolve,
      });
    });
    expect(results).toHaveLength(2);
    expect(mockRunReplications).toHaveBeenCalledWith(expect.objectContaining({
      maxCycles: 123456,
      maxCEventScans: null,
    }));
  });

  test("each sweep point has aggregateStats", async () => {
    const results = await new Promise((resolve, reject) => {
      runSweep({
        model, paramConfig, min: 1, max: 2, step: 1, replications: 2,
        onError: reject, onComplete: resolve,
      });
    });

    expect(results.length).toBe(2);
    for (const pt of results) {
      expect(pt.aggregateStats).toBeDefined();
      expect(pt.aggregateStats["summary.served"]).toBeDefined();
      expect(pt.aggregateStats["summary.served"].mean).toBeDefined();
    }
  });

  test("calls onProgress during sweep", async () => {
    const progressSpy = vi.fn();

    await new Promise((resolve, reject) => {
      runSweep({
        model, paramConfig, min: 1, max: 2, step: 1, replications: 1,
        onProgress: progressSpy, onError: reject, onComplete: resolve,
      });
    });

    expect(progressSpy).toHaveBeenCalled();
    const progressCalls = progressSpy.mock.calls;
    expect(progressCalls.some(c => c[0].currentPoint === 0)).toBe(true);
    expect(progressCalls.some(c => c[0].currentPoint === 1)).toBe(true);
  });

  test("calls onPointComplete for each point", async () => {
    const pointSpy = vi.fn();

    await new Promise((resolve, reject) => {
      runSweep({
        model, paramConfig, min: 1, max: 3, step: 1, replications: 1,
        onPointComplete: pointSpy, onError: reject, onComplete: resolve,
      });
    });

    expect(pointSpy).toHaveBeenCalledTimes(3);
  });

  test("cancellation stops after current point", async () => {
    let completed = 0;

    const result = await new Promise((resolve, reject) => {
      const onPointComplete = () => {
        completed++;
        if (completed === 2) runner.cancel();
      };

      const runner = runSweep({
        model, paramConfig, min: 1, max: 5, step: 1, replications: 1,
        onPointComplete, onError: reject,
        onCancelled: resolve,
        onComplete: (all) => resolve(all),
      });
    });

    // onCancelled resolves with { completedPoints, results, totalPoints }
    expect(result.completedPoints).toBeGreaterThanOrEqual(1);
    expect(result.completedPoints).toBeLessThanOrEqual(3);
  });

  test("handles single value sweep (min === max)", async () => {
    const results = await new Promise((resolve, reject) => {
      runSweep({
        model, paramConfig, min: 2, max: 2, step: 1, replications: 2,
        onError: reject, onComplete: resolve,
      });
    });

    expect(results.length).toBe(1);
    expect(results[0].value).toBe(2);
  });

  test("reuses the same seed block for every sweep point (common random numbers)", async () => {
    const results = await new Promise((resolve, reject) => {
      runSweep({
        model, paramConfig, min: 1, max: 3, step: 1, replications: 2, baseSeed: 42,
        onError: reject, onComplete: resolve,
      });
    });

    expect(results.map((r) => r.seed)).toEqual([42, 42, 42]);
    for (const pt of results) {
      expect(pt.replications.map((r) => r.seed)).toEqual([42, 43]);
    }
  });

  test("pointResult does not include pointModel", async () => {
    const results = await new Promise((resolve, reject) => {
      runSweep({
        model, paramConfig, min: 1, max: 2, step: 1, replications: 1,
        onError: reject, onComplete: resolve,
      });
    });

    for (const pt of results) {
      expect(pt).not.toHaveProperty("pointModel");
    }
  });
});

describe("run2DSweep", () => {
  const paramConfigB = {
    type: "entityTypeCount",
    targetId: "et_srv",
    label: "Server.count",
  };

  test("runs all grid points and calls onComplete", async () => {
    const results = await new Promise((resolve, reject) => {
      run2DSweep({
        model,
        paramConfigs: [paramConfig, paramConfigB],
        ranges: [
          { min: 1, max: 2, step: 1 },
          { min: 10, max: 20, step: 10 },
        ],
        replications: 1,
        onError: reject,
        onComplete: resolve,
      });
    });

    // 2 values × 2 values = 4 grid points
    expect(results.length).toBe(4);
    for (const pt of results) {
      expect(pt.aggregateStats).toBeDefined();
      expect(pt.valueA).toBeDefined();
      expect(pt.valueB).toBeDefined();
    }
  });

  test("reuses the same seed block for every grid point (common random numbers)", async () => {
    const points = [];
    await new Promise((resolve, reject) => {
      run2DSweep({
        model,
        paramConfigs: [paramConfig, paramConfigB],
        ranges: [
          { min: 1, max: 2, step: 1 },
          { min: 10, max: 20, step: 10 },
        ],
        replications: 2,
        baseSeed: 7,
        onPointComplete: (pt) => points.push(pt),
        onError: reject,
        onComplete: resolve,
      });
    });

    expect(points.map((p) => p.seed)).toEqual([7, 7, 7, 7]);
    for (const pt of points) {
      expect(pt.replications.map((r) => r.seed)).toEqual([7, 8]);
    }
  });

  test("calls onPointComplete for each grid point", async () => {
    const completedPoints = [];

    await new Promise((resolve, reject) => {
      run2DSweep({
        model,
        paramConfigs: [paramConfig, paramConfigB],
        ranges: [
          { min: 1, max: 3, step: 1 },
          { min: 1, max: 2, step: 1 },
        ],
        replications: 1,
        onPointComplete: (pt, meta) => completedPoints.push(meta),
        onError: reject,
        onComplete: resolve,
      });
    });

    expect(completedPoints.length).toBe(6); // 3 × 2
    expect(completedPoints[completedPoints.length - 1].totalPoints).toBe(6);
  });

  test("cancellation stops sweep and calls onCancelled with partial results", async () => {
    let completed = 0;

    const result = await new Promise((resolve, reject) => {
      const onPointComplete = () => {
        completed++;
        if (completed === 2) runner.cancel();
      };

      const runner = run2DSweep({
        model,
        paramConfigs: [paramConfig, paramConfigB],
        ranges: [
          { min: 1, max: 5, step: 1 },
          { min: 1, max: 2, step: 1 },
        ],
        replications: 1,
        onPointComplete,
        onError: reject,
        onCancelled: resolve,
        onComplete: (all) => resolve(all),
      });
    });

    expect(result.completedPoints).toBeGreaterThanOrEqual(1);
    expect(result.completedPoints).toBeLessThanOrEqual(3);
    expect(result.totalPoints).toBe(10);
  });

  test("pointResult does not include pointModel", async () => {
    const results = await new Promise((resolve, reject) => {
      run2DSweep({
        model,
        paramConfigs: [paramConfig, paramConfigB],
        ranges: [{ min: 1, max: 2, step: 1 }, { min: 1, max: 2, step: 1 }],
        replications: 1,
        onError: reject,
        onComplete: resolve,
      });
    });

    for (const pt of results) {
      expect(pt).not.toHaveProperty("pointModel");
    }
  });

  test("throws when paramConfigs or ranges are not length 2", () => {
    expect(() => run2DSweep({ model, paramConfigs: [paramConfig], ranges: [{ min: 1, max: 2, step: 1 }] }))
      .toThrow("run2DSweep requires exactly 2 paramConfigs and 2 ranges");
  });
});

describe("runSampledStudy", () => {
  const parameters = [
    { path: "entityTypes.et1.count", label: "Server count", type: "entityTypeCount", range: { min: 1, max: 5 } },
    { path: "bEvents.b1.schedules.distParams.mean", label: "Arrival mean", type: "bEventDistParam", range: { min: 1, max: 3 } },
  ];

  test("runs exactly `points` points and returns one result each", async () => {
    const results = await new Promise((resolve, reject) => {
      runSampledStudy({
        model, parameters, points: 5, replications: 2, baseSeed: 1,
        onError: reject, onComplete: resolve,
      });
    });

    expect(results.length).toBe(5);
    for (const pt of results) {
      expect(pt.params).toHaveLength(2);
      expect(pt.aggregateStats).toBeDefined();
      expect(pt.aggregateStats["summary.served"]).toBeDefined();
    }
  });

  test("reuses the same seed block for every sampled point (common random numbers)", async () => {
    const results = await new Promise((resolve, reject) => {
      runSampledStudy({
        model, parameters, points: 3, replications: 2, baseSeed: 5,
        onError: reject, onComplete: resolve,
      });
    });

    expect(results.map((r) => r.seed)).toEqual([5, 5, 5]);
    for (const pt of results) {
      expect(pt.replications.map((r) => r.seed)).toEqual([5, 6]);
    }
  });

  test("calls onPointComplete for each sampled point", async () => {
    const pointSpy = vi.fn();
    await new Promise((resolve, reject) => {
      runSampledStudy({
        model, parameters, points: 4, replications: 1,
        onPointComplete: pointSpy, onError: reject, onComplete: resolve,
      });
    });
    expect(pointSpy).toHaveBeenCalledTimes(4);
  });

  test("is deterministic — the same baseSeed and inputs produce the same point coordinates", async () => {
    const run = () => new Promise((resolve, reject) => {
      runSampledStudy({ model, parameters, points: 6, replications: 1, baseSeed: 77, onError: reject, onComplete: resolve });
    });
    const a = await run();
    const b = await run();
    expect(a.map(r => r.params)).toEqual(b.map(r => r.params));
  });

  test("routes a budget-guard failure through onError instead of throwing synchronously", async () => {
    const error = await new Promise((resolve) => {
      runSampledStudy({
        model, parameters, points: 5000, replications: 1,
        onError: resolve, onComplete: () => resolve(null),
      });
    });
    expect(error).not.toBeNull();
    expect(error.message).toMatch(/replication budget/);
  });

  test("routes a missing-parameters failure through onError instead of throwing synchronously", async () => {
    const error = await new Promise((resolve) => {
      runSampledStudy({
        model, parameters: [], points: 5,
        onError: resolve, onComplete: () => resolve(null),
      });
    });
    expect(error).not.toBeNull();
    expect(error.message).toMatch(/at least one parameter/);
  });
});

describe("runSweepOffthread / runStudyOffthread", () => {
  test("runSweepOffthread is the same function as runStudyOffthread (back-compat alias)", () => {
    expect(runSweepOffthread).toBe(runStudyOffthread);
  });

  test("falls back to run2DSweep when Worker is undefined and no planType is given", async () => {
    // In node, Worker is undefined — runSweepOffthread delegates to run2DSweep
    const results = await new Promise((resolve, reject) => {
      runSweepOffthread({
        model,
        paramConfigs: [paramConfig, paramConfig],
        ranges: [{ min: 1, max: 2, step: 1 }, { min: 1, max: 2, step: 1 }],
        replications: 1,
        onError: reject,
        onComplete: resolve,
      });
    });

    expect(results.length).toBe(4);
  });

  test("falls back to runSampledStudy when Worker is undefined and planType is 'sampled'", async () => {
    const parameters = [
      { path: "entityTypes.et1.count", label: "Server count", type: "entityTypeCount", range: { min: 1, max: 5 } },
    ];
    const results = await new Promise((resolve, reject) => {
      runStudyOffthread({
        model, planType: "sampled", parameters, points: 3, replications: 1,
        onError: reject, onComplete: resolve,
      });
    });

    expect(results.length).toBe(3);
    expect(results[0].params).toHaveLength(1);
  });
});

// Regression coverage for the "N/N meet all goals" bug: scoped goals (the
// only kind most real models have — see examples/bike-shop.json) previously
// had nothing in aggregateStats for src/llm/prompts.js's
// evaluateSweepPointGoals to read, so they were silently skipped and every
// sweep point read as feasible. addScopedGoalStats (sweep-runner.js) now
// populates a real CI-summarized entry per scoped goal, per point.
describe("scoped goal aggregateStats", () => {
  const modelWithGoals = {
    ...model,
    goals: [
      { label: "Staff util under 90%", scope: { id: "et_staff", name: "Staff", type: "resource" }, metric: "resource.utilisation", target: 0.9, operator: "<" },
      { label: "Repair wait under 30", scope: { id: "q_repair", name: "Repair Queue", type: "queue" }, metric: "summary.avgWait", target: 30, operator: "<" },
      { label: "Bikes never empty", scope: { id: "BikesAvailable", name: "BikesAvailable", type: "container" }, metric: "container.minLevel", target: 0, operator: ">" },
    ],
  };

  function wrapReplicationsWithGoalData(options) {
    const { replications, onReplicationComplete, onComplete } = options;
    const results = Array.from({ length: replications }, (_, i) => ({
      replicationIndex: i,
      result: {
        summary: {
          served: 100, avgWait: 2.5,
          perResource: { Staff: { utilisation: 0.5, calendarUtilisation: 0.5 } },
          containerLevels: { BikesAvailable: { min: 0, max: 5, avg: 3, final: 4 } },
        },
        waitDist: { "Repair Queue": { n: 10, mean: 45 } },
      },
    }));
    const timerId = setTimeout(() => {
      results.forEach((r, i) => onReplicationComplete?.(r, { completed: i + 1, total: replications }));
      onComplete?.(results);
    }, 0);
    return { cancel() { clearTimeout(timerId); } };
  }

  test("runSweep (1D) populates a real aggregateStats entry for each scoped goal", async () => {
    mockRunReplications.mockImplementation(wrapReplicationsWithGoalData);
    const results = await new Promise((resolve, reject) => {
      runSweep({ model: modelWithGoals, paramConfig, min: 1, max: 2, step: 1, replications: 2, onError: reject, onComplete: resolve });
    });

    for (const pt of results) {
      expect(pt.aggregateStats["resource.utilisation.Staff"]?.mean).toBeCloseTo(0.5, 5);
      expect(pt.aggregateStats["queue.avgWait.q_repair"]?.mean).toBe(45);
      // container.minLevel normalizes to the engine's actual `min` field, not a literal "minLevel" field.
      expect(pt.aggregateStats["container.minLevel.BikesAvailable"]?.mean).toBe(0);
    }
  });

  test("run2DSweep also populates scoped-goal aggregateStats per grid point", async () => {
    mockRunReplications.mockImplementation(wrapReplicationsWithGoalData);
    const results = await new Promise((resolve, reject) => {
      run2DSweep({
        model: modelWithGoals,
        paramConfigs: [paramConfig, paramConfig],
        ranges: [{ min: 1, max: 2, step: 1 }, { min: 1, max: 2, step: 1 }],
        replications: 1,
        onError: reject,
        onComplete: resolve,
      });
    });

    expect(results.length).toBe(4);
    for (const pt of results) {
      expect(pt.aggregateStats["resource.utilisation.Staff"]?.mean).toBeCloseTo(0.5, 5);
      expect(pt.aggregateStats["queue.avgWait.q_repair"]?.mean).toBe(45);
    }
  });

  test("a model with no goals produces no scoped-goal aggregateStats keys", async () => {
    mockRunReplications.mockImplementation(wrapReplicationsWithGoalData);
    const results = await new Promise((resolve, reject) => {
      runSweep({ model, paramConfig, min: 1, max: 1, step: 1, replications: 1, onError: reject, onComplete: resolve });
    });

    const keys = Object.keys(results[0].aggregateStats);
    expect(keys.some(k => k.startsWith("resource.") || k.startsWith("queue.") || k.startsWith("container."))).toBe(false);
  });
});
