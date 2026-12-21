import { describe, expect, it } from "vitest";
import { RUN_ADMISSION_TIERS, getRunAdmission } from "../../src/engine/run-admission.js";

const baseModel = {
  entityTypes: [],
  stateVariables: [],
  bEvents: [],
  cEvents: [],
  queues: [],
};

function cleanComplexity(overrides = {}) {
  return {
    plannedArrivals: 0,
    plannedScheduleRows: 0,
    expectedEntities: 10,
    bEventCount: 1,
    cEventCount: 1,
    estimatedStageTransitions: 10,
    estimatedCEventScans: 100,
    replications: 1,
    totalEstimatedEntities: 10,
    totalEstimatedScans: 100,
    riskLevel: "small",
    bottlenecks: [],
    confidence: "high",
    assumptions: [],
    unknowns: [],
    ...overrides,
  };
}

function getAdmission(overrides = {}) {
  return getRunAdmission(baseModel, {
    plan: "pro",
    warmupPeriod: 0,
    maxSimTime: 100,
    terminationMode: "time",
    terminationCondition: null,
    replications: 1,
    collectTimeSeries: true,
    validation: { errors: [], warnings: [] },
    modelCheckIssues: [],
    complexityEstimate: cleanComplexity(),
    ...overrides,
  });
}

describe("getRunAdmission", () => {
  it("allows up to 500 replications on every tier", () => {
    for (const tier of Object.values(RUN_ADMISSION_TIERS)) {
      expect(tier.maxReplications).toBe(500);
    }
  });

  it("blocks replication counts above the tier limit", () => {
    const result = getAdmission({ replications: 501 });

    expect(result.hardErrors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA3" }),
    ]));
    expect(result.effectiveSettings.allowRun).toBe(false);
  });

  it("classifies planned schedule rows near the tier limit as warning plus confirmation", () => {
    const result = getAdmission({
      complexityEstimate: cleanComplexity({ plannedScheduleRows: 8500 }),
    });

    expect(result.hardErrors).toEqual([]);
    expect(result.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA5" }),
    ]));
    expect(result.confirmations).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA6" }),
    ]));
  });

  it("blocks planned schedule rows above the tier limit", () => {
    const result = getAdmission({
      complexityEstimate: cleanComplexity({ plannedScheduleRows: 10001 }),
    });

    expect(result.hardErrors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA4" }),
    ]));
  });

  it("uses real planned-row counting from the model when applying admission policy", () => {
    const model = {
      ...baseModel,
      bEvents: [
        {
          id: "b1",
          name: "Scheduled arrival",
          effect: "ARRIVE(Customer)",
          schedules: [
            {
              eventId: "b1",
              dist: "Schedule",
              distParams: {
                rows: Array.from({ length: 2001 }, (_, index) => ({ time: index })),
              },
            },
          ],
        },
      ],
    };

    const result = getRunAdmission(model, {
      plan: "free",
      warmupPeriod: 0,
      maxSimTime: 100,
      terminationMode: "time",
      terminationCondition: null,
      replications: 1,
      collectTimeSeries: true,
      validation: { errors: [], warnings: [] },
      modelCheckIssues: [],
    });

    expect(result.complexityEstimate.plannedScheduleRows).toBe(2001);
    expect(result.hardErrors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "RA4",
        message: expect.stringMatching(/planned schedule rows exceed the free tier limit of 2,000/i),
      }),
    ]));
  });

  it("classifies scan volume near the tier limit as warning plus confirmation", () => {
    const result = getAdmission({
      complexityEstimate: cleanComplexity({ estimatedCEventScans: 210000 }),
    });

    expect(result.hardErrors).toEqual([]);
    expect(result.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA8" }),
    ]));
    expect(result.confirmations).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA9" }),
    ]));
  });

  it("auto-disables chart data for large allowed runs", () => {
    // Contract change: chart data is no longer gated on riskLevel; it is
    // gated on the actual per-run snapshot cost — expectedEntities x
    // estimated B-event firings (estimatedCEventScans / cEventCount) — with
    // a ~100M-iteration threshold (see the RA13 gate in run-admission.js).
    // 2,000 entities x 100,000 firings = 200M > 100M, while scans stay below
    // the standard-tier RA7/RA8 thresholds so the run is still allowed.
    const result = getAdmission({
      replications: 2,
      complexityEstimate: cleanComplexity({
        expectedEntities: 2000,
        cEventCount: 1,
        estimatedCEventScans: 100000,
        totalEstimatedEntities: 4000,
        totalEstimatedScans: 200000,
        riskLevel: "large",
      }),
    });

    expect(result.hardErrors).toEqual([]);
    expect(result.effectiveSettings.collectTimeSeries).toBe(false);
    expect(result.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA13" }),
    ]));
  });

  it("keeps chart data on for a high-risk model whose snapshot cost is low", () => {
    // Encodes the other half of the new contract: riskLevel alone (dominated
    // by C-event scan count) no longer disables chart data when the in-flight
    // entity population keeps snapshots cheap.
    const result = getAdmission({
      complexityEstimate: cleanComplexity({
        expectedEntities: 12000,
        riskLevel: "large",
      }),
    });

    expect(result.effectiveSettings.collectTimeSeries).toBe(true);
    expect(result.warnings).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA13" }),
    ]));
  });

  it("leaves the user's chart-data choice unchanged for small runs", () => {
    const enabled = getAdmission({
      collectTimeSeries: true,
      complexityEstimate: cleanComplexity({ riskLevel: "small" }),
    });
    const disabled = getAdmission({
      collectTimeSeries: false,
      complexityEstimate: cleanComplexity({ riskLevel: "small" }),
    });

    expect(enabled.effectiveSettings.collectTimeSeries).toBe(true);
    expect(disabled.effectiveSettings.collectTimeSeries).toBe(false);
  });

  it("keeps the event trace on for small/medium runs", () => {
    const result = getAdmission({
      complexityEstimate: cleanComplexity({ estimatedCEventScans: 1000 }),
    });

    expect(result.effectiveSettings.collectTrace).toBe(true);
    expect(result.warnings).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA15" }),
    ]));
  });

  it("auto-disables the event trace for runs with a large estimated scan count", () => {
    const result = getAdmission({
      complexityEstimate: cleanComplexity({ estimatedCEventScans: 200000 }),
    });

    expect(result.hardErrors).toEqual([]);
    expect(result.effectiveSettings.collectTrace).toBe(false);
    expect(result.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA15" }),
    ]));
    expect(result.confirmations).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA16" }),
    ]));
  });

  it("respects an explicit request to skip the event trace regardless of size", () => {
    const result = getAdmission({
      collectTrace: false,
      complexityEstimate: cleanComplexity({ estimatedCEventScans: 1000 }),
    });

    expect(result.effectiveSettings.collectTrace).toBe(false);
    expect(result.warnings).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "RA15" }),
    ]));
  });
});
