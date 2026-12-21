// A published model runs in the visitor's browser and writes nothing to the
// database (ADR-027), so plan/tier budgets do NOT gate the public path. Only
// model errors and an impossible run length block a public run; heavy models
// are described with a time estimate, and a fixed runtime scan ceiling stays
// as a safety stop.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { checkPublicRun, publishedRunSettings } from "../../src/engine/published-run-check.js";
import { RUN_ADMISSION_TIERS } from "../../src/engine/run-admission.js";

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
  it("admits a heavy model at its default settings and flags it as heavy", () => {
    const { complexityEstimate, admission } = checkPublicRun(electricity);
    expect(admission.tier).toBe("public");
    expect(admission.hardErrors).toEqual([]);
    expect(admission.effectiveSettings.allowRun).toBe(true);
    // It is heavy, and says so, rather than being blocked.
    expect(admission.warnings.map(w => w.code)).toContain("RA8");
    expect(complexityEstimate.estimatedCEventScans).toBeGreaterThan(0);
  });

  it("does not block on a plan budget even with many replications", () => {
    const heavy = { ...electricity, experimentDefaults: { ...electricity.experimentDefaults, replications: 501 } };
    const { admission } = checkPublicRun(heavy);
    expect(admission.hardErrors.map(e => e.code)).not.toContain("RA3");
    expect(admission.hardErrors).toEqual([]);
  });

  it("does not block on a plan scan or duration budget", () => {
    const long = { ...electricity, experimentDefaults: { ...electricity.experimentDefaults, maxSimTime: 500000 } };
    const { admission } = checkPublicRun(long);
    expect(admission.hardErrors.map(e => e.code)).not.toContain("RA2");
    expect(admission.hardErrors.map(e => e.code)).not.toContain("RA7");
  });

  it("still blocks a run the engine cannot honour (zero run length)", () => {
    const broken = { ...electricity, experimentDefaults: { ...electricity.experimentDefaults, maxSimTime: 0 } };
    const { admission } = checkPublicRun(broken);
    expect(admission.hardErrors.map(e => e.code)).toContain("RA1");
    expect(admission.effectiveSettings.allowRun).toBe(false);
  });

  it("keeps a finite runtime scan ceiling as a safety stop", () => {
    const { admission } = checkPublicRun(electricity);
    expect(admission.effectiveSettings.maxCEventScans).toBe(RUN_ADMISSION_TIERS.pro.maxScans * 2);
    expect(admission.effectiveSettings.maxCEventScans).toBeGreaterThan(0);
  });
});
