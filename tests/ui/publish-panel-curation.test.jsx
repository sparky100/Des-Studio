// ADR-027 Phase 3 — the Publish panel's visitor curation (Business-view style
// exposed settings, scenarios, featured experiments, headline cards/goals)
// and the baseline computation sent with publish.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const publish = vi.hoisted(() => ({
  getPublishedSettings: vi.fn(),
  savePublishedSettings: vi.fn(),
  publishModel: vi.fn(),
  withdrawPublishedModel: vi.fn(),
  unpublishPublishedModel: vi.fn(),
  deletePublishedModel: vi.fn(),
  listPublishedModelsForOwner: vi.fn(),
}));
const versions = vi.hoisted(() => ({
  listVersions: vi.fn(),
  getNextVersion: vi.fn(),
  createVersion: vi.fn(),
  fetchModelSchedules: vi.fn(),
}));
const baseline = vi.hoisted(() => ({ computePublishBaseline: vi.fn() }));

vi.mock("../../src/db/published.js", async () => {
  const actual = await vi.importActual("../../src/db/published.js");
  return { ...actual, ...publish };
});
vi.mock("../../src/db/models.js", async () => {
  const actual = await vi.importActual("../../src/db/models.js");
  return { ...actual, ...versions };
});
vi.mock("../../src/ui/public/publishBaseline.js", () => baseline);

import { PublishPanel } from "../../src/ui/PublishPanel.jsx";

const model = {
  name: "Clinic",
  entityTypes: [
    { id: "et_srv", name: "Consultant", role: "server", count: 3, attrDefs: [] },
    { id: "et_cust", name: "Patient", role: "customer", count: 0, attrDefs: [] },
  ],
  stateVariables: [],
  queues: [{ id: "q1", name: "Waiting Room", customerType: "Patient", discipline: "FIFO" }],
  bEvents: [
    { id: "b1", name: "Patient Arrives", scheduledTime: "0", effect: ["ARRIVE(Patient, Waiting Room)"], schedules: [] },
    { id: "b2", name: "Consultation ends", scheduledTime: "9999", effect: ["COMPLETE()"], schedules: [] },
  ],
  cEvents: [{
    id: "c1", name: "Start consultation", priority: 1,
    condition: "queue(Waiting Room).length > 0 AND idle(Consultant).count > 0",
    effect: ["ASSIGN(Waiting Room, Consultant)"],
    cSchedules: [{ eventId: "b2", dist: "Exponential", distParams: { mean: "5" }, useEntityCtx: true }],
  }],
  containerTypes: [], distances: [], skills: [], goals: [], dataSources: [], sections: [], graph: null,
  experimentDefaults: { maxSimTime: 100, warmupPeriod: 0, replications: 3 },
  timeUnit: "minutes", epoch: null,
  exposedParams: [{ path: "entityTypes.et_srv.count", businessLabel: "Consultants", min: 1, max: 10 }],
};

const draft = (over = {}) => ({
  id: "pm1", modelId: "m1", ownerId: "u1", status: "draft", title: "Clinic",
  summary: "A clinic queue", description: "", category: null, licence: "all-rights-reserved",
  coverImageUrl: null, releasedVersionId: null, releaseNotes: "",
  showEvidenceRegister: true, showGoals: true,
  exposedParams: [{ path: "entityTypes.et_srv.count", businessLabel: "Consultants", min: 1, max: 10 }],
  publishedScenarios: [], publishedExperiments: [], headlineMetrics: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  publish.getPublishedSettings.mockResolvedValue(draft());
  publish.listPublishedModelsForOwner.mockResolvedValue([]);
  publish.savePublishedSettings.mockImplementation(async (id, uid, s) => ({ ...draft(), ...s }));
  publish.publishModel.mockResolvedValue({ id: "pm1", modelId: "m1", status: "published" });
  versions.listVersions.mockResolvedValue([]);
  versions.getNextVersion.mockResolvedValue(1);
  versions.fetchModelSchedules.mockResolvedValue([]);
  versions.createVersion.mockResolvedValue({ id: "v1", version: 1, name: "Published release v1" });
  baseline.computePublishBaseline.mockImplementation(opts => {
    opts.onProgress?.({ completed: 1, total: 3 });
    opts.onComplete?.({ summary: { total: 10, served: 9 }, engine_version: "test-build", aggregateStats: {} });
    return { cancel: vi.fn() };
  });
});

const renderPanel = (props = {}) =>
  render(<PublishPanel model={model} modelId="m1" userId="u1" validation={{ errors: [], warnings: [] }} {...props} />);

async function savedSettings() {
  fireEvent.click(screen.getByRole("button", { name: /save settings/i }));
  await waitFor(() => expect(publish.savePublishedSettings).toHaveBeenCalled());
  return publish.savePublishedSettings.mock.calls.at(-1)[2];
}

describe("PublishPanel — visitor curation", () => {
  it("curates an exposed setting like the Business view", async () => {
    renderPanel();
    const nameInput = await screen.findByLabelText(/visitor-friendly name for/i, {}, { timeout: 5000 });
    expect(nameInput).toHaveValue("Consultants");
    fireEvent.change(nameInput, { target: { value: "Nurses" } });
    fireEvent.change(screen.getByLabelText(/^Minimum for/i), { target: { value: "2" } });
    const saved = await savedSettings();
    expect(saved.exposedParams).toEqual([{ path: "entityTypes.et_srv.count", businessLabel: "Nurses", min: 2, max: 10 }]);
  });

  it("adds an exposed setting through the shared parameter picker and flags orphans", async () => {
    publish.getPublishedSettings.mockResolvedValue(draft({
      exposedParams: [{ path: "gone.path", businessLabel: "Old knob" }],
    }));
    renderPanel();
    // orphan row is shown with a remove button
    expect(await screen.findByText(/old knob — this setting no longer exists/i, {}, { timeout: 5000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /remove missing setting old knob/i }));

    fireEvent.click(screen.getByRole("button", { name: /add an adjustable setting/i }));
    fireEvent.click(screen.getByRole("button", { name: /number of consultant/i }));
    const saved = await savedSettings();
    expect(saved.exposedParams.map(entry => entry.path)).toEqual(["entityTypes.et_srv.count"]);
  });

  it("curates named scenarios with values for exposed settings", async () => {
    renderPanel();
    await screen.findByLabelText(/visitor-friendly name for/i, {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole("button", { name: /add scenario/i }));
    fireEvent.change(screen.getByLabelText("Name of scenario 1"), { target: { value: "Two nurses" } });
    const valueInput = screen.getByLabelText(/for scenario 1$/i);
    fireEvent.change(valueInput, { target: { value: "2" } });
    const saved = await savedSettings();
    expect(saved.publishedScenarios).toEqual([
      { id: expect.any(String), name: "Two nurses", values: { "entityTypes.et_srv.count": 2 } },
    ]);
  });

  it("curates featured experiments, headline cards and goal visibility", async () => {
    renderPanel();
    await screen.findByLabelText(/visitor-friendly name for/i, {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole("button", { name: /add experiment/i }));
    fireEvent.change(screen.getByLabelText("Title of experiment 1"), { target: { value: "Vary consultants" } });
    fireEvent.change(screen.getByLabelText("What to try first for experiment 1"), { target: { value: "Try two more" } });
    fireEvent.click(screen.getByRole("button", { name: /add experiment/i }));
    fireEvent.change(screen.getByLabelText("Kind of experiment 2"), { target: { value: "scenarios" } });
    fireEvent.change(screen.getByLabelText("Title of experiment 2"), { target: { value: "Compare plans" } });
    fireEvent.click(screen.getByLabelText(/lead with average wait/i));
    fireEvent.click(screen.getByLabelText(/show goal outcomes to visitors/i));

    const saved = await savedSettings();
    expect(saved.publishedExperiments).toHaveLength(2);
    expect(saved.publishedExperiments[0]).toMatchObject({
      kind: "range", title: "Vary consultants", guidance: "Try two more",
      metric: "summary.avgWait", path: "entityTypes.et_srv.count",
    });
    expect(saved.publishedExperiments[1]).toMatchObject({ kind: "scenarios", title: "Compare plans" });
    expect(saved.headlineMetrics).toEqual(["summary.avgWait"]);
    expect(saved.showGoals).toBe(false);
  });
});

describe("PublishPanel — baseline at publish", () => {
  it("computes the baseline in the browser and sends it to publish_model", async () => {
    renderPanel();
    await screen.findByLabelText(/visitor-friendly name for/i, {}, { timeout: 5000 });
    fireEvent.click(screen.getByLabelText(/i understand this model becomes publicly readable/i));
    fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));
    await waitFor(() => expect(publish.publishModel).toHaveBeenCalled());
    expect(baseline.computePublishBaseline).toHaveBeenCalledWith(expect.objectContaining({
      model,
      schedulesMap: expect.any(Object),
    }));
    expect(publish.publishModel).toHaveBeenCalledWith("m1", "u1", {
      baseline: { summary: { total: 10, served: 9 }, engine_version: "test-build", aggregateStats: {} },
    });
  });

  it("does not publish when the baseline cannot be recorded", async () => {
    baseline.computePublishBaseline.mockImplementation(opts => {
      opts.onError?.({ message: "The baseline result exceeds the 256 KB cap" });
      return { cancel: vi.fn() };
    });
    renderPanel();
    await screen.findByLabelText(/visitor-friendly name for/i, {}, { timeout: 5000 });
    fireEvent.click(screen.getByLabelText(/i understand this model becomes publicly readable/i));
    fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));
    await waitFor(() => expect(baseline.computePublishBaseline).toHaveBeenCalled());
    expect(publish.publishModel).not.toHaveBeenCalled();
  });
});
