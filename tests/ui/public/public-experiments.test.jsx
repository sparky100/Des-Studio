// The public experiments menu (ADR-027 Phase 2): Test a range, Which setting
// matters most, Compare scenarios and Two-setting map. The engine runners are
// mocked here (real parity is covered in the engine test); these tests drive
// progress, cancel-with-partial-results, readouts and links.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sweep = vi.hoisted(() => ({ runSweep: vi.fn(), run2DSweep: vi.fn() }));
vi.mock("../../../src/engine/sweep-runner.js", () => ({
  runSweep: (...args) => sweep.runSweep(...args),
  run2DSweep: (...args) => sweep.run2DSweep(...args),
}));

import { PublicExperiments } from "../../../src/ui/public/PublicExperiments.jsx";

const resolved = [
  { path: "entityTypes.et_srv.count", displayLabel: "Servers", type: "entityTypeCount", min: 1, max: 5, currentValue: 2 },
  { path: "queues.q1.capacity", displayLabel: "Queue space", type: "queueCapacity", min: 2, max: 10, currentValue: 4 },
];

const stat = (mean, halfWidth = 0.5) => ({ mean, lower: mean - halfWidth, upper: mean + halfWidth, halfWidth });

function baseProps(overrides = {}) {
  return {
    model: { entityTypes: [], queues: [] },
    resolved,
    runSettings: {
      replications: 2, seed: 7, warmupPeriod: 0, maxSimTime: 100, terminationCondition: null,
      complexityEstimate: { estimatedCEventScans: 150000 },
      maxCycles: 123456, maxCEventScans: null,
    },
    schedulesMap: {},
    attempts: [],
    baselineAttempt: null,
    activeAttempt: null,
    scenarios: [],
    onSaveScenario: vi.fn(),
    onRenameScenario: vi.fn(),
    onRemoveScenario: vi.fn(),
    onCopyExperimentLink: vi.fn(),
    initialExperimentId: null,
    mainRunning: false,
    onBusyChange: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PublicExperiments — tabs and range experiment", () => {
  it("shows the fixed experiment menu with Test a range selected and a run estimate", () => {
    render(<PublicExperiments {...baseProps()} />);
    const tablist = screen.getByRole("tablist", { name: "Experiments" });
    expect(within(tablist).getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "Test a range", "Which setting matters most", "Compare scenarios", "Two-setting map",
    ]);
    expect(screen.getByRole("tab", { name: "Test a range" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Setting to vary")).toHaveValue("entityTypes.et_srv.count");
    expect(screen.getByLabelText("Number of values")).toHaveValue("5");
    expect(screen.getByText(/Values tested:/)).toHaveTextContent("1, 2, 3, 4, 5");
    // 5 values x 2 replications = 10 runs
    expect(screen.getByText(/10 runs/)).toBeInTheDocument();
  });

  it("updates the listed values when the setting or number of values changes", () => {
    render(<PublicExperiments {...baseProps()} />);
    fireEvent.change(screen.getByLabelText("Setting to vary"), { target: { value: "queues.q1.capacity" } });
    expect(screen.getByText(/Values tested:/)).toHaveTextContent("2, 4, 6, 8, 10");
    fireEvent.change(screen.getByLabelText("Number of values"), { target: { value: "3" } });
    expect(screen.getByText(/Values tested:/)).toHaveTextContent("2, 6, 10");
    fireEvent.change(screen.getByLabelText("Setting to vary"), { target: { value: "entityTypes.et_srv.count" } });
    expect(screen.getByText(/Values tested:/)).toHaveTextContent("1, 3, 5");
  });

  it("runs a range sweep with release settings, shows partial results, then the chart and table", () => {
    let options;
    sweep.runSweep.mockImplementation(opts => { options = opts; return { cancel: vi.fn() }; });
    const onCopyExperimentLink = vi.fn();
    render(<PublicExperiments {...baseProps({ onCopyExperimentLink })} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy link to this experiment" }));
    expect(onCopyExperimentLink).toHaveBeenCalledWith("range:entityTypes.et_srv.count");

    fireEvent.click(screen.getByRole("button", { name: "Run this experiment" }));
    expect(sweep.runSweep).toHaveBeenCalledTimes(1);
    expect(options).toMatchObject({
      paramConfig: expect.objectContaining({ path: "entityTypes.et_srv.count" }),
      min: 1, max: 5, step: 1, replications: 2, baseSeed: 7, maxSimTime: 100, warmupPeriod: 0,
      maxCycles: 123456, maxCEventScans: null, enforceStudyBudget: false,
    });
    expect(screen.getByRole("button", { name: "Cancel experiment" })).toBeInTheDocument();

    act(() => options.onPointComplete(
      { value: 1, aggregateStats: { "summary.avgWait": stat(3.4) } },
      { completedPoints: 1, totalPoints: 5 }
    ));
    expect(screen.getByRole("img", { name: /Chart of Average wait against Servers/i })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Range experiment results" })).toHaveTextContent("3.4");
    expect(screen.getByText(/Finished 1 of 5/)).toBeInTheDocument();

    const all = [1, 2, 3, 4, 5].map(value => ({
      value, aggregateStats: { "summary.avgWait": stat(6 - value) },
    }));
    act(() => options.onComplete(all));
    expect(screen.queryByRole("button", { name: "Cancel experiment" })).not.toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Range experiment results" });
    expect(table).toHaveTextContent("5.0");
    expect(table).toHaveTextContent("1.0");
  });

  it("keeps completed values when a range experiment is cancelled", () => {
    const cancel = vi.fn();
    let options;
    sweep.runSweep.mockImplementation(opts => { options = opts; return { cancel }; });
    render(<PublicExperiments {...baseProps()} />);
    fireEvent.click(screen.getByRole("button", { name: "Run this experiment" }));
    const point = { value: 1, aggregateStats: { "summary.avgWait": stat(4) } };
    act(() => options.onPointComplete(point, { completedPoints: 1, totalPoints: 5 }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel experiment" }));
    expect(cancel).toHaveBeenCalled();
    act(() => options.onCancelled({ results: [point], completedPoints: 1, totalPoints: 5 }));
    expect(screen.getByRole("note")).toHaveTextContent(/Cancelled/);
    expect(screen.getByRole("table", { name: "Range experiment results" })).toHaveTextContent("4.0");
    expect(screen.queryByRole("button", { name: "Cancel experiment" })).not.toBeInTheDocument();
  });
});

describe("PublicExperiments — sensitivity, map, scenarios and links", () => {
  it("runs Which setting matters most one setting at a time and ranks the results", () => {
    const calls = [];
    sweep.runSweep.mockImplementation(opts => { calls.push(opts); return { cancel: vi.fn() }; });
    render(<PublicExperiments {...baseProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Which setting matters most" }));
    expect(screen.getByRole("checkbox", { name: "Servers" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Queue space" })).toBeChecked();
    // 2 settings x 2 values x 2 replications = 8 runs
    expect(screen.getByText(/8 runs/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Run this experiment" }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ min: 1, max: 5, step: 4, replications: 2, baseSeed: 7 });

    act(() => calls[0].onComplete([
      { value: 1, aggregateStats: { "summary.avgWait": stat(6) } },
      { value: 5, aggregateStats: { "summary.avgWait": stat(2) } },
    ]));
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ min: 2, max: 10, step: 8 });

    act(() => calls[1].onComplete([
      { value: 2, aggregateStats: { "summary.avgWait": stat(4) } },
      { value: 10, aggregateStats: { "summary.avgWait": stat(1) } },
    ]));
    const table = screen.getByRole("table", { name: "Sensitivity results" });
    const rows = within(table).getAllByRole("row");
    // header + 2 settings, ranked by largest change (Servers -4.0 first)
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent("Servers");
    expect(rows[1]).toHaveTextContent("-4.0");
    expect(rows[2]).toHaveTextContent("Queue space");
    expect(screen.getByRole("img", { name: /Sensitivity chart of Average wait across settings/i })).toBeInTheDocument();
  });

  it("runs a two-setting map, colours cells and shows the clicked cell's numbers", () => {
    let options;
    sweep.run2DSweep.mockImplementation(opts => { options = opts; return { cancel: vi.fn() }; });
    render(<PublicExperiments {...baseProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Two-setting map" }));
    expect(screen.getByLabelText("First setting")).toHaveValue("entityTypes.et_srv.count");
    expect(screen.getByLabelText("Second setting")).toHaveValue("queues.q1.capacity");
    // 3 x 3 grid x 2 replications = 18 runs
    expect(screen.getByText(/18 runs/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Run this experiment" }));
    expect(sweep.run2DSweep).toHaveBeenCalledTimes(1);
    expect(options.paramConfigs.map(param => param.path)).toEqual(["entityTypes.et_srv.count", "queues.q1.capacity"]);
    expect(options.ranges).toEqual([
      { min: 1, max: 5, step: 2 },
      { min: 2, max: 10, step: 4 },
    ]);

    const points = [
      { valueA: 1, valueB: 2, aggregateStats: { "summary.avgWait": stat(6) } },
      { valueA: 1, valueB: 6, aggregateStats: { "summary.avgWait": stat(4) } },
      { valueA: 3, valueB: 2, aggregateStats: { "summary.avgWait": stat(3) } },
      { valueA: 3, valueB: 6, aggregateStats: { "summary.avgWait": stat(1) } },
    ];
    act(() => options.onComplete(points));
    const grid = screen.getByRole("table", { name: "Two-setting map" });
    expect(grid).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Servers 3, Queue space 6: 1\.0/ }));
    expect(screen.getByRole("region", { name: "Selected cell details" })).toHaveTextContent("Servers = 3, Queue space = 6");
  });

  it("saves, renames and removes visitor scenarios and compares them with the baseline", () => {
    const baseline = { summary: { numReplications: 1, served: 10, total: 10, avgWait: 4, servedRatio: 1 }, aggregateStats: {} };
    const scenarioBatch = { summary: { numReplications: 1, served: 8, total: 10, avgWait: 6, servedRatio: 0.8 }, aggregateStats: {} };
    const attempts = [
      { id: "a1", label: "Baseline", batch: baseline, reps: [{}], values: {} },
      { id: "a2", label: "Run 1", batch: scenarioBatch, reps: [{}], values: {} },
    ];
    const onRenameScenario = vi.fn();
    const onRemoveScenario = vi.fn();
    render(<PublicExperiments {...baseProps({
      attempts,
      baselineAttempt: attempts[0],
      activeAttempt: attempts[1],
      scenarios: [{ id: "s1", name: "Scenario 1", attemptId: "a2" }],
      onRenameScenario,
      onRemoveScenario,
    })} />);
    fireEvent.click(screen.getByRole("tab", { name: "Compare scenarios" }));
    const nameInput = screen.getByLabelText("Name for Scenario 1");
    expect(nameInput).toHaveValue("Scenario 1");
    fireEvent.change(nameInput, { target: { value: "More servers" } });
    expect(onRenameScenario).toHaveBeenCalledWith("s1", "More servers");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onRemoveScenario).toHaveBeenCalledWith("s1");

    const table = screen.getByRole("table", { name: "Scenario comparison" });
    expect(table).toHaveTextContent("Baseline");
    expect(table).toHaveTextContent("Scenario 1");
    expect(table).toHaveTextContent("10");
    expect(table).toHaveTextContent(/\(-2\)/);
    expect(table).toHaveTextContent(/\(\+2\.0\)/);
  });

  it("opens on the experiment named in a shared link without running anything", () => {
    const runSweep = sweep.runSweep;
    const { unmount } = render(<PublicExperiments {...baseProps({ initialExperimentId: "range:queues.q1.capacity" })} />);
    expect(screen.getByRole("tab", { name: "Test a range" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Setting to vary")).toHaveValue("queues.q1.capacity");
    expect(runSweep).not.toHaveBeenCalled();
    unmount();

    render(<PublicExperiments {...baseProps({ initialExperimentId: "map:entityTypes.et_srv.count|queues.q1.capacity" })} />);
    expect(screen.getByRole("tab", { name: "Two-setting map" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("First setting")).toHaveValue("entityTypes.et_srv.count");
    expect(screen.getByLabelText("Second setting")).toHaveValue("queues.q1.capacity");
    expect(runSweep).not.toHaveBeenCalled();
  });
});

describe("PublicExperiments — author curation (Phase 3)", () => {
  it("renders the author's featured experiments in order with guidance and chosen settings", () => {
    render(<PublicExperiments {...baseProps({
      initialExperimentId: "range:queues.q1.capacity",
      publishedExperiments: [
        { id: "e1", kind: "range", title: "Staffing sweep", guidance: "Try 2 to 8", metric: "summary.served", path: "queues.q1.capacity" },
        { id: "e2", kind: "scenarios", title: "Compare plans" },
      ],
    })} />);
    const tablist = screen.getByRole("tablist", { name: "Experiments" });
    expect(within(tablist).getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Staffing sweep", "Compare plans"]);
    expect(screen.getByRole("tab", { name: "Staffing sweep" })).toHaveAttribute("aria-selected", "true");
    // The shared link matched the first featured experiment, not the second.
    expect(screen.getByLabelText("Setting to vary")).toHaveValue("queues.q1.capacity");
    expect(screen.getByLabelText("Outcome to chart")).toHaveValue("summary.served");
    expect(screen.getByText(/What to try first: Try 2 to 8/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Compare plans" }));
    expect(screen.getByRole("tab", { name: "Compare plans" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Compare scenarios" })).toBeInTheDocument();
  });

  it("shows author scenario presets in Compare scenarios and applies them on request", () => {
    const onApplyPreset = vi.fn();
    render(<PublicExperiments {...baseProps({
      publishedScenarios: [{ id: "p1", name: "More space", values: { "queues.q1.capacity": 8 } }],
      onApplyPreset,
    })} />);
    fireEvent.click(screen.getByRole("tab", { name: "Compare scenarios" }));
    expect(screen.getByText("More space")).toBeInTheDocument();
    expect(screen.getByText(/Queue space = 8/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use these settings" }));
    expect(onApplyPreset).toHaveBeenCalledWith({ "queues.q1.capacity": 8 });
  });
});
