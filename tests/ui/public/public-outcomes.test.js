// Outcome-first results for the public simulator (ADR-027): plain-English
// cards, baseline-vs-attempt comparison, and goal chips.
import { describe, expect, it } from "vitest";
import { buildComparisonRows, buildGoalChips, buildHeadlineCards, buildScenarioComparison, orderHeadlineCards } from "../../../src/ui/public/publicOutcomes.js";
import { estimatePublicRun, formatRunBasis, formatRunEstimate } from "../../../src/ui/public/publicRunEstimate.js";

const batch = (summary, aggregateStats = {}) => ({
  summary: { numReplications: summary.numReplications ?? 1, ...summary },
  aggregateStats,
});

describe("buildHeadlineCards", () => {
  it("leads with plain-English outcomes and uses aggregate means for counts across replications", () => {
    const cards = buildHeadlineCards(batch(
      { numReplications: 4, served: 200, total: 220, avgWait: 4.25, avgTimeInSystem: 12.5, servedRatio: 0.91, reneged: 20 },
      { "summary.served": { n: 4, mean: 50, halfWidth: 2.5 } }
    ), 4);
    const byKey = Object.fromEntries(cards.map(card => [card.key, card]));
    expect(byKey.served.display).toBe("50");
    expect(byKey.served.ci).toBe(2.5);
    expect(byKey.avgWait.display).toBe("4.3");
    expect(byKey.avgTimeInSystem.display).toBe("12.5");
    expect(byKey.completionRate.display).toBe("91%");
    // Left-without-service only appears when someone actually left.
    expect(byKey.left.display).toBe("5");
  });

  it("omits optional cards when there is nothing to show", () => {
    const cards = buildHeadlineCards(batch({ served: 10, total: 10, avgWait: 1, servedRatio: 1 }), 1);
    expect(cards.some(card => card.key === "left")).toBe(false);
    expect(cards.some(card => card.key === "totalCost")).toBe(false);
  });
});

describe("buildComparisonRows", () => {
  it("shows baseline, active and signed change for each outcome", () => {
    const rows = buildComparisonRows(
      batch({ served: 10, total: 10, avgWait: 4, servedRatio: 1 }),
      batch({ served: 7, total: 10, avgWait: 6, servedRatio: 0.7 }),
      1, 1
    );
    const byKey = Object.fromEntries(rows.map(row => [row.key, row]));
    expect(byKey.served.baselineText).toBe("10");
    expect(byKey.served.activeText).toBe("7");
    expect(byKey.served.deltaText).toBe("-3");
    expect(byKey.avgWait.deltaText).toBe("+2.0");
    expect(byKey.completionRate.deltaText).toBe("-30.0 pp");
  });

  it("skips optional rows absent from both attempts", () => {
    const rows = buildComparisonRows(
      batch({ served: 10, total: 10, avgWait: 4, servedRatio: 1 }),
      batch({ served: 12, total: 12, avgWait: 3, servedRatio: 1 })
    );
    expect(rows.some(row => row.key === "left")).toBe(false);
    expect(rows.some(row => row.key === "totalCost")).toBe(false);
  });
});

describe("orderHeadlineCards", () => {
  it("puts the author's chosen outcome cards first and leaves the rest in order", () => {
    const cards = buildHeadlineCards(batch({ served: 10, total: 10, avgWait: 4, avgTimeInSystem: 9, servedRatio: 1 }), 1);
    const ordered = orderHeadlineCards(cards, ["summary.avgWait", "summary.served"]);
    expect(ordered.map(card => card.metric)).toEqual([
      "summary.avgWait", "summary.served", "summary.avgTimeInSystem", "summary.servedRatio",
    ]);
    expect(orderHeadlineCards(cards, [])).toBe(cards);
  });
});

describe("buildScenarioComparison", () => {
  it("compares several scenarios against the baseline in columns", () => {
    const baseline = batch({ served: 10, total: 10, avgWait: 4, servedRatio: 1 });
    const more = batch({ served: 12, total: 12, avgWait: 3, servedRatio: 1 });
    const fewer = batch({ served: 8, total: 10, avgWait: 6, servedRatio: 0.8 });
    const rows = buildScenarioComparison(baseline, [
      { name: "More servers", batch: more, reps: 1 },
      { name: "Fewer servers", batch: fewer, reps: 1 },
    ]);
    const served = rows.find(row => row.key === "served");
    expect(served.baselineText).toBe("10");
    expect(served.columns.map(column => column.valueText)).toEqual(["12", "8"]);
    expect(served.columns.map(column => column.deltaText)).toEqual(["+2", "-2"]);
    const wait = rows.find(row => row.key === "avgWait");
    expect(wait.columns.map(column => column.deltaText)).toEqual(["-1.0", "+2.0"]);
  });
});

describe("buildGoalChips", () => {
  it("turns goal outcomes into plain pass/fail/no-data chips", () => {
    const chips = buildGoalChips({
      goalOutcomes: [
        { metric: "summary.avgWait", label: "Wait under 5", operator: "<", target: 5, current: 3, met: true, status: "met" },
        { metric: "summary.served", label: "Serve 100", operator: ">", target: 100, current: 80, met: false, status: "not-met" },
        { metric: "summary.avgWait", label: "Unknown", current: null },
      ],
    });
    expect(chips.map(chip => [chip.label, chip.statusText])).toEqual([
      ["Wait under 5", "Met"],
      ["Serve 100", "Not met"],
      ["Unknown", "No data"],
    ]);
    expect(chips[0].detail).toBe("3.0 vs target < 5");
  });

  it("returns an empty list when the attempt has no goal outcomes", () => {
    expect(buildGoalChips({})).toEqual([]);
  });
});

describe("public run time estimate", () => {
  it("states run length and warm-up in the model's time unit", () => {
    expect(formatRunBasis({ terminationMode: "time", maxSimTime: 1440, warmupPeriod: 120 }, "minutes"))
      .toBe("run length 1,440 minutes; first 120 minutes ignored as warm-up");
    expect(formatRunBasis({ terminationMode: "time", maxSimTime: 500, warmupPeriod: 0 }, "minutes"))
      .toBe("run length 500 minutes");
    expect(formatRunBasis({ terminationMode: "condition", warmupPeriod: 30 }, "hours"))
      .toBe("runs until its stopping condition is met; first 30 hours ignored as warm-up");
    expect(formatRunBasis({}, null)).toBe("runs until its stopping condition is met");
  });

  it("estimates from total scans and includes the run count", () => {
    const estimate = estimatePublicRun({ totalEstimatedScans: 450000, estimatedCEventScans: 150000 }, 3);
    expect(estimate.runs).toBe(3);
    expect(estimate.seconds).toBeCloseTo(3, 1);
    expect(formatRunEstimate(estimate)).toMatch(/3 runs · about 3 seconds/);
    expect(estimate.long).toBe(false);
  });

  it("flags long runs and formats sub-second and minute estimates", () => {
    expect(formatRunEstimate(estimatePublicRun({ totalEstimatedScans: 30000 }, 1))).toBe("1 run · under 1 second");
    const long = estimatePublicRun({ totalEstimatedScans: 30000000 }, 5);
    expect(long.long).toBe(true);
    expect(formatRunEstimate(long)).toBe("5 runs · about 3 minutes");
  });
});
