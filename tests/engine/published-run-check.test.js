// A published model runs in the visitor's browser, so it is admitted with NO
// plan/tier limits on replications or run length (ADR-027). Only model errors
// and an impossible run length block a public run; heavy models are described
// with a time estimate, and there is no tier-derived scan ceiling.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { checkPublicRun, publishedRunSettings } from "../../src/engine/published-run-check.js";

const electricity = JSON.parse(fs.readFileSync(
  new URL("../fixtures/uk_electricity_supplier_des_phase1.json", import.meta.url), "utf8"));

describe("publishedRunSettings", () => {
  it("uses the model's experiment defaults, with the page's own fallbacks", () => {
    expect(publishedRunSettings({ experimentDefaults: { replications: 4, maxSimTime: 90, warmupPeriod: 10, seed: 7 } }))
      .toMatchObject({ replications: 4, maxSimTime: 90, warmupPeriod: 10, seed: 7, terminationMode: "time" });
    expect(publishedRunSettings({})).toMatchObject({ replications: 10, maxSimTime: 500, warmupPeriod: 0, seed: 0 });
  });

  it("has no run length for a stop-on-condition model", () => {
    const s = publishedRunSettings({ experimentDefaults: { terminationMode: "condition", terminationCondition: "x > 1" } });
    expect(s).toMatchObject({ terminationMode: "condition", maxSimTime: null, terminationCondition: "x > 1" });
  });
});

describe("checkPublicRun — no plan/tier budgets on the public path", () => {
  it("admits a heavy model at its default settings with no budget warnings", () => {
    const { complexityEstimate, admission } = checkPublicRun(electricity);
    expect(admission.tier).toBe("public");
    expect(admission.hardErrors).toEqual([]);
    expect(admission.effectiveSettings.allowRun).toBe(true);
    // No RA2/RA3/RA4/RA5/RA7/RA8 budget decisions on the public path.
    expect(admission.warnings.map(w => w.code)).not.toEqual(expect.arrayContaining(["RA2", "RA3", "RA4", "RA5", "RA7", "RA8"]));
    expect(complexityEstimate.estimatedCEventScans).toBeGreaterThan(0);
  });

  it("does not block on a plan budget even with many replications or a long run", () => {
    const heavy = {
      ...electricity,
      experimentDefaults: { ...electricity.experimentDefaults, replications: 10000, maxSimTime: 500000 },
    };
    const { admission } = checkPublicRun(heavy);
    expect(admission.hardErrors).toEqual([]);
    expect(admission.warnings.map(w => w.code)).not.toEqual(expect.arrayContaining(["RA2", "RA3", "RA4", "RA5", "RA7", "RA8"]));
  });

  it("still blocks a run the engine cannot honour (zero run length)", () => {
    const broken = { ...electricity, experimentDefaults: { ...electricity.experimentDefaults, maxSimTime: 0 } };
    const { admission } = checkPublicRun(broken);
    expect(admission.hardErrors.map(e => e.code)).toContain("RA1");
    expect(admission.effectiveSettings.allowRun).toBe(false);
  });

  it("has no tier-derived runtime scan ceiling", () => {
    const { admission } = checkPublicRun(electricity);
    expect(admission.effectiveSettings.maxCEventScans).toBeNull();
    expect(admission.tierPolicy.maxReplications).toBe(Infinity);
    expect(admission.tierPolicy.maxSimTime).toBe(Infinity);
  });
});
