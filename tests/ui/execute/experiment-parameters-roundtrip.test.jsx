// Saved Experiment round-trip: loading an experiment must apply the
// experiment's own run settings + parameter overrides (with no stale ad-hoc
// Run-tab adjustments masking them), editing an experiment must show its saved
// values and Save must preserve them, and "+ New Experiment" must carry the
// current Run-tab overrides into the saved config.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExecutePanel } from "../../../src/ui/execute/index.jsx";

const mockRunReplications = vi.hoisted(() => vi.fn());
const mockSaveSimulationRun = vi.hoisted(() => vi.fn().mockResolvedValue("saved-run-id"));
const mockFetchRunHistory = vi.hoisted(() => vi.fn(() => new Promise(() => {})));
const mockFetchUserSettings = vi.hoisted(() => vi.fn(() => new Promise(() => {})));
const mockFetchExperiments = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockSaveExperiment = vi.hoisted(() => vi.fn());
const mockUpdateExperiment = vi.hoisted(() => vi.fn());

vi.mock("../../../src/engine/replication-runner.js", () => ({
  runReplications: mockRunReplications,
  createReplicationPool: () => ({ destroyed: false, get: vi.fn(), destroy: vi.fn() }),
}));

vi.mock("../../../src/db/models.js", () => ({
  fetchRunHistory: mockFetchRunHistory,
  saveSimulationRun: mockSaveSimulationRun,
  fetchUserSettings: mockFetchUserSettings,
  saveUserSettings: vi.fn().mockResolvedValue({ schemaVersion: 1, settings: {} }),
  fetchExperiments: mockFetchExperiments,
  saveExperiment: mockSaveExperiment,
  updateExperiment: mockUpdateExperiment,
  cloneExperiment: vi.fn().mockResolvedValue({}),
  deleteExperiment: vi.fn().mockResolvedValue({ ok: true }),
  fetchModelSchedules: vi.fn().mockResolvedValue([]),
  buildSchedulesMap: vi.fn().mockReturnValue({}),
  listStudies: vi.fn().mockResolvedValue([]),
  saveStudy: vi.fn().mockResolvedValue({}),
  getStudy: vi.fn().mockResolvedValue({ legacy: true }),
}));

const validModel = {
  entityTypes: [
    { id: "et_customer", name: "Customer", role: "customer", count: 0, attrDefs: [] },
    { id: "et_server", name: "Server", role: "server", count: 1, attrDefs: [] },
  ],
  stateVariables: [],
  bEvents: [
    { id: "b_arrive", name: "Arrival", scheduledTime: "0", effect: "ARRIVE(Customer)", schedules: [] },
    { id: "b_complete", name: "Complete", scheduledTime: "9999", effect: "COMPLETE()", schedules: [] },
  ],
  cEvents: [],
  queues: [],
  experimentDefaults: { replications: 1, seed: 123, warmupPeriod: 0, maxSimTime: 500, terminationMode: "time" },
};

function openAdjustPanel() {
  fireEvent.click(screen.getByRole("button", { name: /adjust parameters/i }));
}

function openExperiments() {
  fireEvent.click(screen.getByRole("button", { name: /^experiments$/i }));
}

describe("ExecutePanel - saved Experiment round-trip", () => {
  beforeEach(() => {
    mockRunReplications.mockReset();
    mockSaveSimulationRun.mockReset().mockResolvedValue("saved-run-id");
    mockFetchRunHistory.mockReset().mockImplementation(() => new Promise(() => {}));
    mockFetchUserSettings.mockReset().mockImplementation(() => new Promise(() => {}));
    mockFetchExperiments.mockReset().mockResolvedValue([]);
    mockSaveExperiment.mockReset().mockImplementation(async (args) => ({
      id: "exp-new",
      name: args.name,
      description: args.description,
      config: args.config,
    }));
    mockUpdateExperiment.mockReset().mockImplementation(async (id, args) => ({
      id,
      name: args.name,
      description: args.description,
      config: args.config,
    }));
    mockRunReplications.mockImplementation(() => ({ cancel: vi.fn() }));
  });

  it("loading an experiment restores its parameters and drops stale ad-hoc Run-tab overrides", async () => {
    const exp = {
      id: "exp-1",
      name: "Two servers, slow warm-up",
      description: null,
      config: {
        replications: 2,
        seed: 7,
        warmupPeriod: 3,
        maxSimTime: 250,
        terminationMode: "time",
        terminationCondition: null,
        overrides: [{ path: "entityTypes.et_server.count", value: 2 }],
      },
    };
    mockFetchExperiments.mockResolvedValue([exp]);

    render(<ExecutePanel model={validModel} modelId="model-1" userId="user-1" plan="pro" />);

    // Make an ad-hoc adjustment on the Run tab first.
    openAdjustPanel();
    fireEvent.click(screen.getByRole("button", { name: "+ Add" }));
    fireEvent.click(screen.getByRole("button", { name: /^number of server/i }));
    fireEvent.change(screen.getByLabelText(/override value 1/i), { target: { value: "5" } });
    expect(screen.getByRole("button", { name: /1 param/i })).toBeInTheDocument();

    // Load the saved experiment.
    openExperiments();
    await screen.findByText("Two servers, slow warm-up");
    fireEvent.click(screen.getByRole("button", { name: /^load$/i }));

    // Back on the Run tab, only the experiment's override is in effect.
    await waitFor(() => expect(screen.getByRole("button", { name: /batch run/i })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /1 param/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /batch run/i }));
    await waitFor(() => expect(mockRunReplications).toHaveBeenCalledTimes(1));
    const runArgs = mockRunReplications.mock.calls[0][0];
    // The experiment's own override (2), not the stale ad-hoc one (5).
    expect(runArgs.model.entityTypes.find(et => et.id === "et_server").count).toBe(2);
    // The experiment's own run settings, not the model/global defaults.
    expect(runArgs.replications).toBe(2);
    expect(runArgs.baseSeed).toBe(7);
    expect(runArgs.warmupPeriod).toBe(3);
    expect(runArgs.maxSimTime).toBe(250);
  });

  it("editing a saved experiment shows its saved run settings and overrides, and Save preserves them", async () => {
    const exp = {
      id: "exp-1",
      name: "Capacity test",
      description: "Three servers",
      config: {
        replications: 2,
        seed: 42,
        warmupPeriod: 11,
        maxSimTime: 321,
        terminationMode: "time",
        terminationCondition: null,
        overrides: [{ path: "entityTypes.et_server.count", value: 3 }],
      },
    };
    mockFetchExperiments.mockResolvedValue([exp]);

    render(<ExecutePanel model={validModel} modelId="model-1" userId="user-1" plan="pro" />);
    openExperiments();
    await screen.findByText("Capacity test");
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    fireEvent.click(screen.getByRole("button", { name: /^edit$/i }));

    // The edit form reflects the experiment's own saved values, not the
    // global Run Setup's defaults (1 / 123 / 0 / 500).
    expect(screen.getByLabelText(/warm-up period/i)).toHaveValue(11);
    expect(screen.getByLabelText(/replication count/i)).toHaveValue(2);
    expect(screen.getByLabelText(/simulation seed/i)).toHaveValue(42);
    expect(screen.getByLabelText(/run duration/i)).toHaveValue(321);
    expect(screen.getByLabelText(/override value 1/i)).toHaveValue(3);

    // Saving without touching anything must preserve all of them.
    fireEvent.click(screen.getByRole("button", { name: /save experiment/i }));
    await waitFor(() => expect(mockUpdateExperiment).toHaveBeenCalledTimes(1));
    const [expId, patch] = mockUpdateExperiment.mock.calls[0];
    expect(expId).toBe("exp-1");
    expect(patch.name).toBe("Capacity test");
    expect(patch.description).toBe("Three servers");
    expect(patch.config).toEqual({
      replications: 2,
      seed: 42,
      warmupPeriod: 11,
      maxSimTime: 321,
      terminationMode: "time",
      terminationCondition: null,
      overrides: [{ path: "entityTypes.et_server.count", value: 3 }],
    });
  });

  it("'+ New Experiment' pre-fills the current Run-tab overrides and saves them", async () => {
    render(<ExecutePanel model={validModel} modelId="model-1" userId="user-1" plan="pro" />);

    openAdjustPanel();
    fireEvent.click(screen.getByRole("button", { name: "+ Add" }));
    fireEvent.click(screen.getByRole("button", { name: /^number of server/i }));
    fireEvent.change(screen.getByLabelText(/override value 1/i), { target: { value: "4" } });

    openExperiments();
    fireEvent.click(screen.getByRole("button", { name: /\+ new experiment/i }));

    expect(await screen.findByLabelText(/experiment name/i)).toHaveValue("");
    expect(screen.getByLabelText(/override value 1/i)).toHaveValue(4);

    fireEvent.change(screen.getByLabelText(/experiment name/i), { target: { value: "Four servers" } });
    fireEvent.click(screen.getByRole("button", { name: /save experiment/i }));

    await waitFor(() => expect(mockSaveExperiment).toHaveBeenCalledTimes(1));
    const args = mockSaveExperiment.mock.calls[0][0];
    expect(args.modelId).toBe("model-1");
    expect(args.userId).toBe("user-1");
    expect(args.name).toBe("Four servers");
    expect(args.config.overrides).toEqual([{ path: "entityTypes.et_server.count", value: 4 }]);
    expect(args.config.replications).toBe(1);
    expect(args.config.seed).toBe(123);
  });
});
