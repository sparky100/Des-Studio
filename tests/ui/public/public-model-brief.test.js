// ADR-027 follow-up — the published model brief: derived explanation data
// (flow, key inputs, run basis in time units, trust) and inline provenance
// from the published registers/backing links. No schema change.
import { describe, expect, it } from "vitest";
import {
  buildKeyInputs, buildModelBrief, provenanceForParam, provenanceLabel,
} from "../../../src/ui/public/PublicModelBrief.jsx";

const payload = {
  model_id: "m1",
  title: "Santa's Grotto",
  summary: "A grotto visit model.",
  description: "A grotto visit model.\n\nChildren arrive, visit an elf, then have a photo.",
  published_at: "2026-12-01T00:00:00.000Z",
  released_version: 2,
  exposed_params: [{ path: "entityTypes.et_elf.count", businessLabel: "Elves", min: 1, max: 5 }],
  schedules: [],
  registers: {
    evidence: [{ id: "ev1", type: "data", description: "2025 rota counts" }],
    assumptions: [{ id: "a1", text: "Photo queue capacity stayed at 10", contested: true }],
    backingLinks: [
      { id: "l1", recordType: "evidence", recordId: "ev1", targetType: "entity_type", targetId: "et_elf" },
      { id: "l2", recordType: "assumption", recordId: "a1", targetType: "queue", targetId: "q_photo", targetPath: "capacity" },
    ],
  },
  model: {
    schemaVersion: 1,
    timeUnit: "minutes",
    entityTypes: [
      { id: "et_child", name: "Child", role: "customer", count: 0, attrDefs: [] },
      { id: "et_elf", name: "Elf", role: "server", count: 2, attrDefs: [] },
      { id: "et_photo", name: "Photographer", role: "server", count: 1, attrDefs: [] },
    ],
    queues: [
      { id: "q_grotto", name: "Grotto Queue", customerType: "Child", discipline: "FIFO", capacity: "" },
      { id: "q_photo", name: "Photo Queue", customerType: "Child", discipline: "PRIORITY", capacity: 10 },
    ],
    bEvents: [
      { id: "b_arrive", name: "Child Arrives", scheduledTime: "0", effect: ["ARRIVE(Child, Grotto Queue)"], schedules: [{ eventId: "b_arrive", dist: "Exponential", distParams: { mean: "2" } }] },
      { id: "b_done", name: "Photo Done", scheduledTime: "9999", effect: ["COMPLETE()"], schedules: [] },
    ],
    cEvents: [
      { id: "c_elf", name: "Visit Elf", priority: 1, condition: "queue(Grotto Queue).length > 0", effect: ["ASSIGN(Grotto Queue, Elf)"], cSchedules: [{ eventId: "b_done", dist: "Exponential", distParams: { mean: "4" }, useEntityCtx: true }] },
      { id: "c_photo", name: "Take Photo", priority: 2, condition: "queue(Photo Queue).length > 0", effect: ["ASSIGN(Photo Queue, Photographer)"], cSchedules: [{ eventId: "b_done", dist: "Exponential", distParams: { mean: "3" }, useEntityCtx: true }] },
    ],
    stateVariables: [], containerTypes: [], distances: [], skills: [], goals: [], dataSources: [], sections: [], graph: null,
    experimentDefaults: { maxSimTime: 480, warmupPeriod: 60, replications: 30, seed: 42, terminationMode: "time" },
  },
};

describe("buildModelBrief", () => {
  it("states flow, run basis in time units and trust without duplicating the summary", () => {
    const brief = buildModelBrief(payload, { percentEvidenced: 50, evidenced: 1, assumed: 1, unbacked: 1, total: 3 });
    // First description paragraph duplicates the header summary — omit it.
    expect(brief.purpose).toBeNull();
    expect(brief.flow).toContain("Child");
    expect(brief.flow).toContain("Elf");
    expect(brief.runBasis).toBe("run length 480 minutes; first 60 minutes ignored as warm-up");
    expect(brief.runSettingsLine).toBe("30 runs");
    expect(brief.runSettingsLine).not.toMatch(/seed/i);
    expect(brief.trust).toEqual({ percentEvidenced: 50, evidenced: 1, assumed: 1, unbacked: 1, contestedCount: 1 });
  });

  it("uses a distinct description paragraph as purpose", () => {
    const brief = buildModelBrief({ ...payload, description: "Purpose-built for staffing decisions.\n\nDetails follow." });
    expect(brief.purpose).toBe("Purpose-built for staffing decisions.");
  });
});

describe("buildKeyInputs", () => {
  it("lists exposed settings, arrivals, services, servers and capacities with provenance", () => {
    const rows = buildKeyInputs(payload);
    const byLabel = Object.fromEntries(rows.map(row => [row.label, row]));

    expect(byLabel.Elves.detail).toBe("Baseline 2 · allowed 1–5");
    expect(byLabel.Elves.provenance).toMatchObject({ status: "evidenced", contested: false });
    expect(provenanceLabel(byLabel.Elves.provenance)).toBe("Evidenced");

    expect(byLabel["Child Arrives"].detail).toContain("Child arrives into Grotto Queue");
    expect(byLabel["Child Arrives"].detail).toContain("Exponential");
    expect(byLabel["Visit Elf"].detail).toContain("Served by Elf");
    expect(byLabel["Visit Elf"].detail).toContain("Exponential");

    // Elf is already covered by the exposed setting; Photographer is not.
    expect(byLabel.Elf).toBeUndefined();
    expect(byLabel.Photographer.detail).toBe("1 server");

    expect(byLabel["Photo Queue"].detail).toBe("Capacity 10 · PRIORITY");
    expect(byLabel["Photo Queue"].provenance).toMatchObject({ status: "assumed", contested: true });
    expect(provenanceLabel(byLabel["Photo Queue"].provenance)).toBe("Contested assumption");
  });

  it("returns no provenance when the owner published no register", () => {
    const rows = buildKeyInputs({ ...payload, registers: null });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(row => row.provenance === null)).toBe(true);
    expect(provenanceForParam({ type: "entityTypeCount", targetId: "et_elf" }, null, payload.model)).toBeNull();
  });
});
