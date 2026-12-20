// Saved Study round-trip: a completed study auto-saves via saveStudy() with
// the full sweep setup (numeric range/step, requested points, replications,
// seed, run settings, and for sequential plans the outer range + spread +
// seed origin). Loading a saved study (handleLoadStudy) restores all of it
// into the Studies form so clicking Run Sweep re-runs the same study.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExecutePanel } from "../../../src/ui/execute/index.jsx";

const mockRunSweep = vi.hoisted(() => vi.fn());
const mockRun2DSweep = vi.hoisted(() => vi.fn());
const mockRunSweepOffthread = vi.hoisted(() => vi.fn());

const mockSaveStudy = vi.hoisted(() => vi.fn().mockResolvedValue({ id: "study-saved" }));
const mockListStudies = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockGetStudy = vi.hoisted(() => vi.fn().mockResolvedValue({ legacy: true }));
const mockFetchExperiments = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockSaveExperiment = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const mockUpdateExperiment = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock("../../../src/engine/sweep-runner.js", () => ({
  runSweep: mockRunSweep,
  run2DSweep: mockRun2DSweep,
  runSweepOffthread: mockRunSweepOffthread,
}));

vi.mock("../../../src/db/models.js", () => ({
  fetchRunHistory: vi.fn().mockResolvedValue([]),
  saveSimulationRun: vi.fn().mockResolvedValue(undefined),
  getRun: vi.fn().mockResolvedValue(null),
  fetchUserSettings: vi.fn().mockResolvedValue({ schemaVersion: 1, settings: {} }),
  saveUserSettings: vi.fn().mockResolvedValue({ schemaVersion: 1, settings: {} }),
  fetchExperiments: mockFetchExperiments,
  saveExperiment: mockSaveExperiment,
  updateExperiment: mockUpdateExperiment,
  cloneExperiment: vi.fn().mockResolvedValue({}),
  deleteExperiment: vi.fn().mockResolvedValue({ ok: true }),
  fetchModelSchedules: vi.fn().mockResolvedValue([]),
  buildSchedulesMap: vi.fn().mockReturnValue({}),
  listStudies: mockListStudies,
  saveStudy: mockSaveStudy,
  getStudy: mockGetStudy,
}));

const baseModel = {
  entityTypes: [
    { id: "et_customer", name: "Customer", role: "customer", count: 0, attrDefs: [] },
    { id: "et_server", name: "Server", role: "server", count: 2, attrDefs: [] },
  ],
  stateVariables: [],
  bEvents: [
    {
      id: "b_arrive",
      name: "Arrival",
      scheduledTime: "0",
      effect: "ARRIVE(Customer)",
      schedules: [{ eventId: "b_arrive", dist: "Exponential", distParams: { mean: "1.11" } }],
    },
    {
      id: "b_complete",
      name: "Complete",
      scheduledTime: "9999",
      effect: "COMPLETE()",
      schedules: [],
    },
  ],
  cEvents: [],
  queues: [
    { id: "q_wait", name: "Waiting", customerType: "Customer", capacity: "", discipline: "FIFO", description: "" },
  ],
};

const RUN_DEFAULTS = {
  replications: 3,
  seed: 123,
  warmupPeriod: 15,
  maxSimTime: 200,
  terminationMode: "time",
};

function openStudies() {
  fireEvent.click(screen.getByRole("button", { name: /^studies$/i }));
}

function pickServerCountParam() {
  fireEvent.click(screen.getByRole("button", { name: /choose parameter/i }));
  fireEvent.click(screen.getByRole("button", { name: /number of server/i }));
}

const serverDescriptor = {
  type: "entityTypeCount",
  targetId: "et_server",
  path: "entityTypes.et_server.count",
  label: "Number of Server",
  description: "How many Server servers are available",
  currentValue: 2,
};

function gridStudy({ overrides = {} } = {}) {
  return {
    definition: {
      name: "Staffing sweep",
      planType: "grid1d",
      parameters: [{ ...serverDescriptor, range: { min: 1, max: 4, step: 1 } }],
      goals: [],
      objective: { metricRef: { kind: "summary", field: "avgWait" }, direction: "min" },
      runBudget: { points: 4, replicationsPerPoint: 3 },
      baseSeed: 123,
      origin: { kind: "user" },
      runSettings: { warmupPeriod: 15, maxSimTime: 200, terminationMode: "time", terminationCondition: null },
      ...overrides,
    },
    points: [1, 2, 3, 4].map((v, i) => ({
      id: `pt-${i}`,
      pointIndex: i,
      params: [{ path: "entityTypes.et_server.count", value: v }],
      replications: 3,
      metrics: { "summary.avgWait": { mean: 10 - v, ci95Low: 9 - v, ci95High: 11 - v, min: null, max: null } },
      feasible: true,
      seed: 123 + i,
    })),
  };
}

describe("ExecutePanel - saved Study round-trip", () => {
  beforeEach(() => {
    mockRunSweep.mockReset();
    mockRun2DSweep.mockReset();
    mockRunSweepOffthread.mockReset();
    mockSaveStudy.mockReset().mockResolvedValue({ id: "study-saved" });
    mockListStudies.mockReset().mockResolvedValue([]);
    mockGetStudy.mockReset().mockResolvedValue({ legacy: true });
    mockFetchExperiments.mockReset().mockResolvedValue([]);
  });

  it("saves a 1D study with numeric range/step, requested points, replications, seed and run settings", async () => {
    const model = { ...baseModel, experimentDefaults: RUN_DEFAULTS };
    mockRunSweep.mockImplementation(() => ({ cancel: vi.fn() }));

    render(<ExecutePanel model={model} modelId="model-1" userId="user-1" />);
    openStudies();
    pickServerCountParam();

    fireEvent.change(screen.getByLabelText(/^sweep min$/i), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText(/^sweep max$/i), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText(/^sweep step$/i), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText(/study name/i), { target: { value: "Staffing sweep" } });
    fireEvent.click(screen.getByRole("button", { name: /run sweep/i }));

    await waitFor(() => expect(mockRunSweep).toHaveBeenCalledTimes(1));
    // Simulate a partial/cancelled run (only 2 of the 4 planned points
    // returned) - the saved runBudget must still record the requested 4.
    const onComplete = mockRunSweep.mock.calls[0][0].onComplete;
    act(() => {
      onComplete([1, 2].map((v, i) => ({
        value: v,
        seed: 123 + i,
        replications: [{}, {}, {}],
        aggregateStats: { "summary.avgWait": { mean: 10 - v, lower: 9 - v, upper: 11 - v } },
      })));
    });

    await waitFor(() => expect(mockSaveStudy).toHaveBeenCalledTimes(1));
    const definition = mockSaveStudy.mock.calls[0][2];
    expect(definition.planType).toBe("grid1d");
    expect(definition.parameters[0].path).toBe("entityTypes.et_server.count");
    expect(definition.parameters[0].range).toEqual({ min: 1, max: 4, step: 1 });
    expect(typeof definition.parameters[0].range.step).toBe("number");
    expect(definition.runBudget).toEqual({ points: 4, replicationsPerPoint: 3 });
    expect(definition.baseSeed).toBe(123);
    expect(definition.runSettings).toEqual({
      warmupPeriod: 15,
      maxSimTime: 200,
      terminationMode: "time",
      terminationCondition: null,
    });
  });

  it("loading a saved 1D study restores min/max/step, replications, seed, run settings and re-runs it", async () => {
    const saved = gridStudy();
    mockListStudies.mockResolvedValue([
      { id: "study-1", name: "Staffing sweep", planType: "grid1d", status: "complete", origin: { kind: "user" }, createdAt: "2026-12-20T10:00:00Z" },
    ]);
    mockGetStudy.mockResolvedValue(saved);
    mockRunSweep.mockImplementation(() => ({ cancel: vi.fn() }));

    // The live run setup deliberately differs from the saved study.
    const model = {
      ...baseModel,
      experimentDefaults: { replications: 1, seed: 999, warmupPeriod: 0, maxSimTime: 500, terminationMode: "time" },
    };
    render(<ExecutePanel model={model} modelId="model-1" userId="user-1" />);
    openStudies();

    const loadButton = await screen.findByRole("button", { name: /^load$/i });
    fireEvent.click(loadButton);
    await waitFor(() => expect(mockGetStudy).toHaveBeenCalledWith("study-1"));

    expect(await screen.findByDisplayValue("Staffing sweep")).toBeInTheDocument();
    expect(screen.getByLabelText(/^sweep min$/i)).toHaveValue(1);
    expect(screen.getByLabelText(/^sweep max$/i)).toHaveValue(4);
    expect(screen.getByLabelText(/^sweep step$/i)).toHaveValue(1);

    fireEvent.click(screen.getByRole("button", { name: /run sweep/i }));
    await waitFor(() => expect(mockRunSweep).toHaveBeenCalledTimes(1));
    const call = mockRunSweep.mock.calls[0][0];
    expect(call.paramConfig.path).toBe("entityTypes.et_server.count");
    expect(call.min).toBe(1);
    expect(call.max).toBe(4);
    expect(call.step).toBe(1);
    expect(call.replications).toBe(3);
    expect(call.baseSeed).toBe(123);
    expect(call.warmupPeriod).toBe(15);
    expect(call.maxSimTime).toBe(200);
  });

  it("loading a saved sampled study restores POINTS, parameter ranges and re-runs with the same parameters", async () => {
    const definition = {
      name: "Sampled staffing",
      planType: "sampled",
      parameters: [{ ...serverDescriptor, range: { min: 1, max: 5, step: 0.4 } }],
      goals: [],
      objective: { metricRef: { kind: "summary", field: "avgWait" }, direction: "min" },
      runBudget: { points: 12, replicationsPerPoint: 4 },
      baseSeed: 77,
      origin: { kind: "user" },
      runSettings: { warmupPeriod: 5, maxSimTime: 100, terminationMode: "time", terminationCondition: null },
    };
    mockListStudies.mockResolvedValue([
      { id: "study-sampled", name: "Sampled staffing", planType: "sampled", status: "complete", createdAt: "2026-12-20T10:00:00Z" },
    ]);
    mockGetStudy.mockResolvedValue({
      definition,
      points: [2, 4].map((v, i) => ({
        id: `sp-${i}`,
        pointIndex: i,
        params: [{ path: "entityTypes.et_server.count", value: v }],
        replications: 4,
        metrics: { "summary.avgWait": { mean: 10 - v, ci95Low: 9 - v, ci95High: 11 - v, min: null, max: null } },
        feasible: true,
        seed: 77 + i,
      })),
    });
    mockRunSweepOffthread.mockImplementation(() => ({ cancel: vi.fn() }));

    render(<ExecutePanel model={baseModel} modelId="model-1" userId="user-1" />);
    openStudies();

    fireEvent.click(await screen.findByRole("button", { name: /^load$/i }));
    await waitFor(() => expect(mockGetStudy).toHaveBeenCalledWith("study-sampled"));

    expect(await screen.findByLabelText(/sampled study point count/i)).toHaveValue(12);
    expect(screen.getByLabelText(/number of server minimum/i)).toHaveValue(1);
    expect(screen.getByLabelText(/number of server maximum/i)).toHaveValue(5);

    fireEvent.click(screen.getByRole("button", { name: /run sweep/i }));
    await waitFor(() => expect(mockRunSweepOffthread).toHaveBeenCalledTimes(1));
    const call = mockRunSweepOffthread.mock.calls[0][0];
    expect(call.planType).toBe("sampled");
    expect(call.points).toBe(12);
    expect(call.replications).toBe(4);
    expect(call.baseSeed).toBe(77);
    expect(call.warmupPeriod).toBe(5);
    expect(call.maxSimTime).toBe(100);
    expect(call.parameters[0].range).toEqual({ min: 1, max: 5, step: 0.4 });
  });

  it("loading a saved sequential study restores its outer range, seed source and spread, and re-runs the same narrowed window", async () => {
    const definition = {
      name: "Sequential staffing",
      planType: "sequential",
      parameters: [{
        ...serverDescriptor,
        outerRange: { min: 1, max: 5 },
        range: { min: 2.2, max: 3.8, step: 0.16 },
      }],
      goals: [],
      objective: { metricRef: { kind: "summary", field: "avgWait" }, direction: "min" },
      runBudget: { points: 8, replicationsPerPoint: 2 },
      baseSeed: 55,
      origin: { kind: "experiment", refId: "exp-1" },
      runSettings: { warmupPeriod: 10, maxSimTime: 300, terminationMode: "time", terminationCondition: null },
      planSettings: { sequentialSpread: 0.4 },
    };
    mockFetchExperiments.mockResolvedValue([
      { id: "exp-1", name: "Baseline", description: null, config: { overrides: [{ path: "entityTypes.et_server.count", value: 3 }] } },
    ]);
    mockListStudies.mockResolvedValue([
      { id: "study-seq", name: "Sequential staffing", planType: "sequential", status: "complete", createdAt: "2026-12-20T10:00:00Z" },
    ]);
    mockGetStudy.mockResolvedValue({
      definition,
      points: [2.5, 3.5].map((v, i) => ({
        id: `qp-${i}`,
        pointIndex: i,
        params: [{ path: "entityTypes.et_server.count", value: v }],
        replications: 2,
        metrics: { "summary.avgWait": { mean: 10 - v, ci95Low: 9 - v, ci95High: 11 - v, min: null, max: null } },
        feasible: true,
        seed: 55 + i,
      })),
    });
    mockRunSweepOffthread.mockImplementation(() => ({ cancel: vi.fn() }));

    render(<ExecutePanel model={baseModel} modelId="model-1" userId="user-1" />);
    openStudies();

    fireEvent.click(await screen.findByRole("button", { name: /^load$/i }));
    await waitFor(() => expect(mockGetStudy).toHaveBeenCalledWith("study-seq"));

    // Outer range (not the narrowed window) is shown in the form.
    expect(await screen.findByLabelText(/number of server minimum/i)).toHaveValue(1);
    expect(screen.getByLabelText(/number of server maximum/i)).toHaveValue(5);
    expect(screen.getByLabelText(/narrowed range width/i)).toHaveValue(0.4);
    expect(screen.getByLabelText(/sampled study point count/i)).toHaveValue(8);
    await waitFor(() => expect(screen.getByLabelText(/seed experiment/i)).toHaveValue("exp-1"));

    // Seed resolution is async (experiment list fetch) - wait until Run is enabled.
    const runButton = screen.getByRole("button", { name: /run sweep/i });
    await waitFor(() => expect(runButton).toBeEnabled());
    fireEvent.click(runButton);

    await waitFor(() => expect(mockRunSweepOffthread).toHaveBeenCalledTimes(1));
    const call = mockRunSweepOffthread.mock.calls[0][0];
    expect(call.planType).toBe("sequential");
    expect(call.points).toBe(8);
    expect(call.replications).toBe(2);
    expect(call.baseSeed).toBe(55);
    expect(call.warmupPeriod).toBe(10);
    expect(call.maxSimTime).toBe(300);
    // Outer [1,5] width 4, spread 0.4 -> width 1.6 centred on seed 3 -> [2.2, 3.8].
    expect(call.parameters[0].range.min).toBeCloseTo(2.2, 6);
    expect(call.parameters[0].range.max).toBeCloseTo(3.8, 6);
    expect(call.parameters[0].outerRange).toEqual({ min: 1, max: 5 });
  });

  it("loading a sequential study seeded from a previous study restores the seed study, point index, spread and narrowed window", async () => {
    const definition = {
      name: "Narrow around previous study",
      planType: "sequential",
      parameters: [{
        ...serverDescriptor,
        outerRange: { min: 1, max: 5 },
        range: { min: 3, max: 5, step: 0.2 },
      }],
      goals: [],
      objective: { metricRef: { kind: "summary", field: "avgWait" }, direction: "min" },
      runBudget: { points: 6, replicationsPerPoint: 2 },
      baseSeed: 99,
      origin: { kind: "study", refId: "study-parent", pointIndex: 1 },
      runSettings: { warmupPeriod: 7, maxSimTime: 150, terminationMode: "time", terminationCondition: null },
      planSettings: { sequentialSpread: 0.5 },
    };
    mockListStudies.mockResolvedValue([
      { id: "study-parent", name: "Parent study", planType: "grid1d", status: "complete", createdAt: "2026-12-20T09:00:00Z" },
      { id: "study-child", name: "Narrow around previous study", planType: "sequential", status: "complete", createdAt: "2026-12-20T10:00:00Z" },
    ]);
    mockGetStudy.mockImplementation(async (id) => {
      if (id === "study-parent") {
        return {
          points: [
            { id: "pp-0", pointIndex: 0, params: [{ path: "entityTypes.et_server.count", value: 2 }], feasible: true },
            { id: "pp-1", pointIndex: 1, params: [{ path: "entityTypes.et_server.count", value: 4 }], feasible: true },
          ],
        };
      }
      return {
        definition,
        points: [3, 4].map((v, i) => ({
          id: `cp-${i}`,
          pointIndex: i,
          params: [{ path: "entityTypes.et_server.count", value: v }],
          replications: 2,
          metrics: { "summary.avgWait": { mean: 10 - v, ci95Low: 9 - v, ci95High: 11 - v, min: null, max: null } },
          feasible: true,
          seed: 99 + i,
        })),
      };
    });
    mockRunSweepOffthread.mockImplementation(() => ({ cancel: vi.fn() }));

    render(<ExecutePanel model={baseModel} modelId="model-1" userId="user-1" />);
    openStudies();
    const childRow = (await screen.findByText("Narrow around previous study")).closest("div").parentElement;
    fireEvent.click(within(childRow).getByRole("button", { name: /^load$/i }));
    await waitFor(() => expect(mockGetStudy).toHaveBeenCalledWith("study-child"));

    // Seed study + restored point index (point 1 = 4 servers), outer range + spread.
    await waitFor(() => expect(screen.getByLabelText(/seed study/i)).toHaveValue("study-parent"));
    await waitFor(() => expect(screen.getByLabelText(/seed point/i)).toHaveValue("1"));
    expect(screen.getByLabelText(/number of server minimum/i)).toHaveValue(1);
    expect(screen.getByLabelText(/number of server maximum/i)).toHaveValue(5);
    expect(screen.getByLabelText(/narrowed range width/i)).toHaveValue(0.5);
    expect(screen.getByLabelText(/sampled study point count/i)).toHaveValue(6);

    const runButton = screen.getByRole("button", { name: /run sweep/i });
    await waitFor(() => expect(runButton).toBeEnabled());
    fireEvent.click(runButton);

    await waitFor(() => expect(mockRunSweepOffthread).toHaveBeenCalledTimes(1));
    const call = mockRunSweepOffthread.mock.calls[0][0];
    expect(call.planType).toBe("sequential");
    expect(call.points).toBe(6);
    expect(call.replications).toBe(2);
    expect(call.baseSeed).toBe(99);
    expect(call.warmupPeriod).toBe(7);
    expect(call.maxSimTime).toBe(150);
    // Outer [1,5] width 4, spread 0.5 -> width 2 centred on seed point 4 -> [3, 5].
    expect(call.parameters[0].range.min).toBeCloseTo(3, 6);
    expect(call.parameters[0].range.max).toBeCloseTo(5, 6);
    expect(call.parameters[0].outerRange).toEqual({ min: 1, max: 5 });
  });
});
