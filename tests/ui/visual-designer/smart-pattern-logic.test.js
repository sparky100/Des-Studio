// Smart pattern: the parts that decide whether a proposed change is shown, and whether it is
// offered for Apply. No AI here: the AI's answer is supplied by the test.
import { describe, expect, test } from "vitest";
import { addVisualPattern } from "../../../src/ui/visual-designer/graph-operations.js";
import { describeChanges, changeLines } from "../../../src/ui/visual-designer/smartPattern/smartPatternChanges.js";
import { mergeSmartProposal } from "../../../src/ui/visual-designer/smartPattern/smartPatternMerge.js";
import { checkProposal, onShiftAt, servicesOutsideShifts, trialHorizon } from "../../../src/ui/visual-designer/smartPattern/smartPatternTrial.js";
import { draftSmartChange, anchorNote, SMART_RULES } from "../../../src/ui/visual-designer/smartPattern/smartPatternDraft.js";

const empty = () => ({ entityTypes: [], stateVariables: [], queues: [], bEvents: [], cEvents: [] });
const base = () => structuredClone(addVisualPattern(empty(), "single-queue").model);
const weekdays = (start, end, capacity) => ({
  type: "weekly", mode: "absolute", defaultCapacity: 0,
  periods: [1, 2, 3, 4, 5].map(dayOfWeek => ({ dayOfWeek, start, end, capacity })),
});

// A nurse and a doctor needed together, each with their own shifts and breakdowns.
function nurseAndDoctor({ wrongRelease = false } = {}) {
  const m = base();
  m.epoch = "2026-05-18T00:00:00"; // a Monday
  m.timeUnit = "minutes";
  const nurse = m.entityTypes.find(e => e.role === "server");
  Object.assign(nurse, {
    name: "Nurse", count: 2, schedulePattern: weekdays("08:00", "16:00", 2),
    mtbfDist: "Exponential", mtbfDistParams: { mean: "600" }, mttrDist: "Exponential", mttrDistParams: { mean: "30" }, failureScope: "unit",
  });
  m.entityTypes.push({
    id: "et_doctor", name: "Doctor", role: "server", count: 1, attrDefs: [], schedulePattern: weekdays("09:00", "15:00", 1),
    mtbfDist: "Exponential", mtbfDistParams: { mean: "900" }, mttrDist: "Exponential", mttrDistParams: { mean: "45" }, failureScope: "unit",
  });
  const rule = m.cEvents[0];
  rule.condition = "queue(Service Queue).length > 0 AND idle(Nurse).count > 0 AND idle(Doctor).count > 0";
  rule.effect = ["COSEIZE(Service Queue, Nurse, Doctor)"];
  m.bEvents.find(b => /complete/i.test(b.name)).effect = wrongRelease ? ["RELEASE_COSEIZED([Nurse, Doctor])", "COMPLETE()"] : ["COMPLETE()"];
  m.bEvents.find(b => /arriv/i.test(b.name)).schedules[0].distParams = { mean: "40" };
  return m;
}

describe("what changes, in plain words", () => {
  test("added, changed and removed, and what stays", () => {
    const before = base();
    const after = nurseAndDoctor();
    const c = describeChanges(before, after);
    expect(c.added.map(a => a.name)).toEqual(["Doctor"]);
    const nurse = c.changed.find(x => x.name === "Nurse");
    expect(nurse.what).toEqual(expect.arrayContaining(["shifts", "breakdowns", "how many"]));
    expect(c.changed.find(x => x.section === "cEvents").what).toEqual(expect.arrayContaining(["what it does", "when it starts"]));
    expect(c.model).toContain("a model start date");
    expect(c.removed).toEqual([]);
    expect(c.untouchedCount).toBeGreaterThan(0);
    expect(changeLines(c).map(l => l.sign)).toEqual(expect.arrayContaining(["+", "~"]));
  });

  test("a removal is reported as a removal", () => {
    const before = nurseAndDoctor();
    const after = structuredClone(before);
    after.entityTypes = after.entityTypes.filter(e => e.name !== "Doctor");
    const c = describeChanges(before, after);
    expect(c.removed.map(r => r.name)).toEqual(["Doctor"]);
    expect(changeLines(c).some(l => l.tone === "remove")).toBe(true);
  });

  test("an unchanged model has no changes", () => {
    const m = base();
    const c = describeChanges(m, structuredClone(m));
    expect(changeLines(c)).toEqual([]);
  });
});

describe("laying a proposal over the user's model", () => {
  test("takes what the AI builds, keeps what belongs to the person", () => {
    const current = { ...base(), name: "Mine", description: "keep", sections: [{ id: "s1" }], evidence: [{ id: "e1" }], exposedParams: [{ id: "p" }], goals: [{ id: "g" }] };
    const proposal = { ...nurseAndDoctor(), name: "Renamed by the AI", sections: [], evidence: [], goals: [] };
    const merged = mergeSmartProposal(current, proposal);
    expect(merged.name).toBe("Mine");
    expect(merged.sections).toEqual([{ id: "s1" }]);
    expect(merged.evidence).toEqual([{ id: "e1" }]);
    expect(merged.goals).toEqual([{ id: "g" }]);
    expect(merged.entityTypes.map(e => e.name)).toContain("Doctor");
    expect(merged.epoch).toBe("2026-05-18T00:00:00");
  });
});

describe("shift hours", () => {
  test("on shift, off shift, and a shift that runs past midnight", () => {
    const day = weekdays("09:00", "15:00", 1);
    expect(onShiftAt(day, new Date("2026-05-18T09:00:00"))).toBe(true);   // Monday 09:00
    expect(onShiftAt(day, new Date("2026-05-18T15:00:00"))).toBe(false);  // ends at 15:00
    expect(onShiftAt(day, new Date("2026-05-23T10:00:00"))).toBe(false);  // Saturday
    const night = { type: "weekly", defaultCapacity: 0, periods: [{ dayOfWeek: 1, start: "22:00", end: "06:00", capacity: 1 }] };
    expect(onShiftAt(night, new Date("2026-05-18T23:00:00"))).toBe(true);  // Monday night
    expect(onShiftAt(night, new Date("2026-05-19T05:00:00"))).toBe(true);  // into Tuesday morning
    expect(onShiftAt(night, new Date("2026-05-19T07:00:00"))).toBe(false);
  });

  test("counts services that start outside the shift, including the second staff type seized together", () => {
    const m = nurseAndDoctor();
    // A service is recorded against the first staff type of the rule (Nurse); the Doctor started with it.
    const entities = [
      { stages: [{ serverType: "Nurse", serviceStartedAt: 540 }] },   // Monday 09:00: both on shift
      { stages: [{ serverType: "Nurse", serviceStartedAt: 490 }] },   // Monday 08:10: nurse yes, doctor not yet
      { stages: [{ serverType: "Nurse", serviceStartedAt: 30 }] },    // Monday 00:30: neither
    ];
    const rows = servicesOutsideShifts(m, entities);
    expect(rows.find(r => r.type === "Nurse")).toEqual({ type: "Nurse", started: 3, outside: 1 });
    expect(rows.find(r => r.type === "Doctor")).toEqual({ type: "Doctor", started: 3, outside: 2 });
  });

  test("the trial is one week when anything is on a weekly pattern", () => {
    expect(trialHorizon(nurseAndDoctor())).toBe(10080);
    expect(trialHorizon({ ...nurseAndDoctor(), timeUnit: "hours" })).toBe(168);
    expect(trialHorizon(base())).toBe(1000);
  });
});

describe("the trial run", () => {
  test("a nurse and a doctor together, each with shifts and breakdowns, passes", () => {
    const before = base();
    const result = checkProposal(before, nurseAndDoctor());
    expect(result.blocking).toBe(false);
    expect(result.stats.served).toBeGreaterThan(0);
    expect(result.findings.find(f => f.title === "Shift hours" && /Doctor/.test(f.text))).toBeTruthy();
    expect(result.findings.some(f => f.level === "error")).toBe(false);
  });

  test("releasing both staff the wrong way serves nobody, and is blocked", () => {
    const result = checkProposal(base(), nurseAndDoctor({ wrongRelease: true }));
    expect(result.blocking).toBe(true);
    expect(result.findings.find(f => f.level === "error").title).toBe("Nobody was served");
  });

  test("a model with rule errors is blocked without being run", () => {
    const broken = base();
    broken.queues.push({ id: "q2", name: "Orphan", customerType: "Nobody", discipline: "FIFO" });
    broken.cEvents[0].effect = ["ASSIGN(Missing Queue, Server)"];
    let ran = false;
    const result = checkProposal(base(), broken, { run: () => { ran = true; return {}; } });
    expect(result.blocking).toBe(true);
    expect(ran).toBe(false);
  });

  test("services that start with nobody on shift are blocked", () => {
    const after = nurseAndDoctor();
    const fake = () => ({
      summary: { total: 10, served: 10, perResource: { Nurse: { utilisation: 0.2 }, Doctor: { utilisation: 0.2 } } },
      entities: [{ stages: [{ serverType: "Doctor", serviceStartedAt: 30 }] }],
    });
    const result = checkProposal(base(), after, { run: fake });
    expect(result.blocking).toBe(true);
    expect(result.findings.find(f => f.title === "Services outside shift hours")).toBeTruthy();
  });

  test("new staff that never work are flagged, not blocked", () => {
    const after = nurseAndDoctor();
    const fake = () => ({ summary: { total: 10, served: 10, perResource: { Nurse: { utilisation: 0.3 }, Doctor: { utilisation: 0 } } }, entities: [] });
    const result = checkProposal(base(), after, { run: fake });
    expect(result.blocking).toBe(false);
    expect(result.findings.find(f => f.title === "Doctor did no work").level).toBe("warn");
  });

  test("a rule that spins is blocked", () => {
    const fake = () => ({ phaseCTruncated: true, summary: { total: 10, served: 4, perResource: {} }, entities: [] });
    expect(checkProposal(base(), nurseAndDoctor(), { run: fake }).blocking).toBe(true);
  });

  test("a run that throws is blocked with a plain message", () => {
    const result = checkProposal(base(), nurseAndDoctor(), { run: () => { throw new Error("boom"); } });
    expect(result.blocking).toBe(true);
    expect(result.findings.at(-1).text).toMatch(/boom/);
  });
});

describe("asking the AI", () => {
  const client = (replies) => {
    const calls = [];
    const next = () => replies.shift();
    return {
      calls,
      system: () => "SYSTEM",
      stream: async (system, messages) => { calls.push({ how: "stream", messages }); return next(); },
      call: async (system, messages) => { calls.push({ how: "call", messages }); return next(); },
    };
  };

  test("the selected card and the smallest-change rules go to the AI, with the current model", async () => {
    const model = base();
    const c = client([{ intent: "clarify", questions: ["How many doctors?"] }]);
    const out = await draftSmartChange({ model, text: "add a doctor", anchor: { type: "activity", label: "Service" }, client: c });
    expect(out).toEqual({ type: "clarify", question: "How many doctors?" });
    const sent = c.calls[0].messages.at(-1).content;
    expect(sent).toContain("add a doctor");
    expect(sent).toContain('selected the activity "Service"');
    expect(sent).toContain(SMART_RULES);
    expect(sent).toContain("Current model");
    expect(anchorNote(null)).toBe("");
  });

  test("a model comes back as a proposal, with its explanation", async () => {
    const c = client([{ intent: "refine", explanation: "Added a doctor.", proposedModel: nurseAndDoctor() }]);
    const out = await draftSmartChange({ model: base(), text: "x", client: c });
    expect(out.type).toBe("proposal");
    expect(out.explanation).toBe("Added a doctor.");
    expect(out.proposal.entityTypes.map(e => e.name)).toContain("Doctor");
  });

  test("a request to confirm is answered for the user; a missing model is asked for once", async () => {
    const c = client([
      { intent: "confirm", summary: "Shall I?" },
      { intent: "refine", explanation: "ok" },                               // still no model
      { intent: "refine", explanation: "done", proposedModel: nurseAndDoctor() },
    ]);
    const out = await draftSmartChange({ model: base(), text: "x", client: c });
    expect(out.type).toBe("proposal");
    expect(c.calls.map(x => x.how)).toEqual(["stream", "call", "call"]);
  });

  test("model errors are sent back once or twice, then the proposal is returned as it stands", async () => {
    const broken = base();
    broken.bEvents.find(b => /arriv/i.test(b.name)).effect = ["ARRIVE(Customer, Nowhere)"];
    const c = client([
      { intent: "refine", proposedModel: broken },
      { intent: "refine", proposedModel: broken },
      { intent: "refine", proposedModel: nurseAndDoctor() },
    ]);
    const out = await draftSmartChange({ model: base(), text: "x", client: c });
    expect(out.type).toBe("proposal");
    expect(out.validation.errors).toEqual([]);
    expect(c.calls.length).toBe(3);
  });

  test("no model and a failed call are errors the user can read", async () => {
    const none = await draftSmartChange({ model: base(), text: "x", client: client([{ intent: "refine" }, { intent: "refine" }]) });
    expect(none.type).toBe("error");
    const failed = await draftSmartChange({ model: base(), text: "x", client: { system: () => "", stream: async () => { throw new Error("offline"); }, call: async () => null } });
    expect(failed).toEqual({ type: "error", message: "offline" });
  });
});
