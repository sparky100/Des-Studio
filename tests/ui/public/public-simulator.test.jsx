import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TEMPLATES } from "../../../src/engine/templates.js";

const runner = vi.hoisted(() => ({ options: null, cancel: vi.fn() }));
vi.mock("../../../src/engine/replication-runner.js", () => ({
  runReplications: options => {
    runner.options = options;
    return { cancel: runner.cancel };
  },
}));
vi.mock("../../../src/ui/results/ResultsWorkspace.jsx", () => ({
  ResultsWorkspace: ({ model, results }) => <div>
    <span>Results with {model.entityTypes.find(entity => entity.id === "et_srv").count} servers</span>
    <span>Average served: {results.aggregateStats?.["summary.served"]?.mean}</span>
  </div>,
}));
import { PublicSimulator } from "../../../src/ui/public/PublicSimulator.jsx";

const makePayload = () => ({
  title: "Published queue",
  model: { ...structuredClone(TEMPLATES.find(template => template.name === "M/M/1 Queue")), experimentDefaults: { maxSimTime: 20, warmupPeriod: 0, replications: 1 } },
  schedules: [],
  exposed_params: [{ path: "entityTypes.et_srv.count", businessLabel: "Servers", min: 1, max: 5 }],
});

beforeEach(() => {
  runner.options = null;
  vi.clearAllMocks();
});

describe("public simulation", () => {
  it("passes per-run statistics to the results and identifies incomplete runs", () => {
    const payload = makePayload();
    payload.model.experimentDefaults.replications = 2;
    render(<PublicSimulator payload={payload} />);
    fireEvent.click(screen.getByRole("button", { name: "Run the simulation" }));
    act(() => runner.options.onComplete([
      { result: { summary: { served: 10, total: 10 }, cycleLimitReached: true } },
      { result: { summary: { served: 20, total: 20 } } },
    ]));
    expect(screen.getByText("Average served: 15")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Treat these results as incomplete");
  });
  it("asks for chart data and hands the full results view what the Run page does", () => {
    render(<PublicSimulator payload={makePayload()} />);
    fireEvent.click(screen.getByRole("button", { name: "Run the simulation" }));
    expect(runner.options.collectTimeSeries).toBe(true);
    expect(typeof runner.options.onTimeSeriesSample).toBe("function");
    act(() => runner.options.onComplete([{ result: { summary: { served: 10, total: 10 } } }]));
    expect(screen.getByText("Average served: 10")).toBeInTheDocument();
  });
  it("clamps curated inputs and keeps results tied to the settings used for the run", () => {
    render(<PublicSimulator payload={makePayload()} />);
    fireEvent.change(screen.getByLabelText("Servers"), { target: { value: "9" } });
    fireEvent.blur(screen.getByLabelText("Servers"));
    expect(screen.getByLabelText("Servers")).toHaveValue(5);
    fireEvent.click(screen.getByRole("button", { name: "Run with these settings" }));
    expect(screen.getByLabelText("Servers")).toBeDisabled();
    act(() => runner.options.onComplete([{ result: { summary: { served: 10, total: 10 } } }]));
    expect(screen.getByText("Results with 5 servers")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Servers"), { target: { value: "2" } });
    expect(screen.getByText("Results with 5 servers")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download report" })).toBeEnabled();
  });

  it("revalidates visitor changes before enabling a run", () => {
    const payload = makePayload();
    payload.exposed_params[0] = { path: "entityTypes.et_srv.count", businessLabel: "Servers" };
    render(<PublicSimulator payload={payload} />);
    expect(screen.getByRole("button", { name: "Run the simulation" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Servers"), { target: { value: "0" } });
    expect(screen.getByRole("button", { name: /run with these settings/i })).toBeDisabled();
  });

  it("blocks a partially missing timetable payload", () => {
    const payload = makePayload();
    payload.model.bEvents[0].schedules = [{ dist: "Schedule", scheduleRef: "missing" }];
    payload.schedules = [{ id: "another", scheduleJson: [] }];
    render(<PublicSimulator payload={payload} />);
    expect(screen.getByText(/missing a timetable/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run the simulation" })).toBeDisabled();
  });

  it("cancels an active worker when the visitor closes the simulator", () => {
    const view = render(<PublicSimulator payload={makePayload()} />);
    fireEvent.click(screen.getByRole("button", { name: "Run the simulation" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    view.unmount();
    expect(runner.cancel).toHaveBeenCalledOnce();
  });

  it("keeps the first run as a baseline and compares a later attempt against it", () => {
    render(<PublicSimulator payload={makePayload()} />);
    fireEvent.click(screen.getByRole("button", { name: "Run the simulation" }));
    act(() => runner.options.onComplete([{ result: { summary: { served: 10, total: 10, avgWait: 4, servedRatio: 1 } } }]));
    expect(screen.getByRole("button", { name: /show results: baseline/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Servers"), { target: { value: "2" } });
    fireEvent.blur(screen.getByLabelText("Servers"));
    expect(screen.getByRole("button", { name: "Run with these settings" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Run with these settings" }));
    act(() => runner.options.onComplete([{ result: { summary: { served: 7, total: 7, avgWait: 6, servedRatio: 1 } } }]));

    // Both attempts stay; the active one replaces the display.
    expect(screen.getByRole("button", { name: /show results: baseline/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /show results: your run 2/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /compare with baseline/i }));
    const table = screen.getByRole("table", { name: /comparison with baseline/i });
    expect(table).toHaveTextContent(/People served/);
    expect(table).toHaveTextContent(/-3/);
    expect(table).toHaveTextContent(/\+2\.0/);
    // Short headings only — the full attempt labels (seed/runs/changes) are
    // already shown in the chips above, and must not squeeze the columns.
    const heading = table.querySelector("thead").textContent;
    expect(heading).toMatch(/Baseline/);
    expect(heading).toMatch(/Your run 2/);
    expect(heading).not.toMatch(/standard settings|seed/i);
  });

  it("states the release run length, warm-up and estimate without the no-plan-limit boilerplate", () => {
    const payload = makePayload();
    payload.model.experimentDefaults.warmupPeriod = 5;
    payload.model.experimentDefaults.maxSimTime = 20;
    render(<PublicSimulator payload={payload} />);
    expect(screen.getByText(/run length 20 time units; first 5 time units ignored as warm-up/)).toBeInTheDocument();
    expect(screen.getByText(/1 run · under 1 second/i)).toBeInTheDocument();
    expect(screen.queryByText(/no plan limit on runs or run length/i)).not.toBeInTheDocument();
  });

  it("shows provenance beside a setting when the published register backs it", () => {
    const payload = makePayload();
    payload.registers = {
      evidence: [{ id: "ev1", type: "data", description: "Rota counts" }],
      assumptions: [],
      backingLinks: [{ id: "l1", recordType: "evidence", recordId: "ev1", targetType: "entity_type", targetId: "et_srv" }],
    };
    render(<PublicSimulator payload={payload} />);
    expect(screen.getByText("Evidenced")).toBeInTheDocument();
  });

  it("shows goal outcomes as plain pass/fail chips", () => {
    const payload = makePayload();
    payload.model.goals = [{ metric: "summary.avgWait", operator: "<", target: 5, label: "Wait under 5" }];
    render(<PublicSimulator payload={payload} />);
    fireEvent.click(screen.getByRole("button", { name: "Run the simulation" }));
    act(() => runner.options.onComplete([{ result: { summary: { served: 10, total: 10, avgWait: 2 } } }]));
    expect(screen.getByText(/Met: Wait under 5/)).toBeInTheDocument();
  });

  it("applies shared link values, flags unknown ones and waits for a click to re-run", () => {
    const payload = makePayload();
    payload.model_id = "m1";
    render(<PublicSimulator
      payload={payload}
      sharedLink={{ values: { "entityTypes.et_srv.count": 4, "ghost.path": 2 }, fingerprint: "old-build" }}
    />);
    const shared = screen.getByRole("region", { name: /shared settings/i });
    expect(shared).toHaveTextContent(/Servers:\s*4/);
    expect(shared).toHaveTextContent(/baseline 1/);
    expect(screen.getByText(/no longer exist/i)).toBeInTheDocument();
    expect(screen.getByText(/different version of Flow/i)).toBeInTheDocument();
    // Opening a link never auto-runs.
    expect(runner.options).toBeNull();
    expect(screen.getByLabelText("Servers")).toHaveValue(4);
    fireEvent.click(within(shared).getByRole("button", { name: /run with these settings/i }));
    expect(runner.options).not.toBeNull();
  });

  it("uses one clear baseline run action when a shared link changes no settings", () => {
    const payload = makePayload();
    payload.model_id = "m1";
    payload.baseline_result = {
      summary: { numReplications: 1, served: 20, total: 20, avgWait: 2, servedRatio: 1 },
      aggregateStats: {},
      _experiment_config: { seed: 5, replications: 1, maxSimTime: 20 },
    };
    render(<PublicSimulator payload={payload} sharedLink={{ values: {} }} />);
    const shared = screen.getByRole("region", { name: /shared settings/i });
    expect(shared).toHaveTextContent(/uses the baseline settings — no settings were changed/i);
    expect(within(shared).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Re-run baseline" })).toHaveLength(1);
  });

  it("clamps shared link values to the release's bounds", () => {
    const payload = makePayload();
    payload.model_id = "m1";
    render(<PublicSimulator payload={payload} sharedLink={{ values: { "entityTypes.et_srv.count": 99 } }} />);
    expect(screen.getByLabelText("Servers")).toHaveValue(5);
  });

  it("offers a slider bounded by the release's range and keeps it in step with the number input", () => {
    render(<PublicSimulator payload={makePayload()} />);
    const slider = screen.getByRole("slider", { name: /servers slider/i });
    expect(slider).toHaveAttribute("min", "1");
    expect(slider).toHaveAttribute("max", "5");
    fireEvent.change(slider, { target: { value: "3" } });
    expect(screen.getByLabelText("Servers")).toHaveValue(3);
  });

  it("copies a link to the current settings keyed by parameter path", async () => {
    const writeText = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const payload = makePayload();
    payload.model_id = "m1";
    render(<PublicSimulator payload={payload} />);
    fireEvent.change(screen.getByLabelText("Servers"), { target: { value: "2" } });
    fireEvent.blur(screen.getByLabelText("Servers"));
    fireEvent.click(screen.getByRole("button", { name: /copy link to these settings/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const url = writeText.mock.calls[0][0];
    expect(url).toContain("#/published/m1?");
    expect(decodeURIComponent(url)).toContain("entityTypes.et_srv.count");
    expect(screen.getByRole("button", { name: /link copied/i })).toBeInTheDocument();
  });

  it("opens a shared experiment link on its experiment tab without running it", () => {
    const payload = makePayload();
    payload.model_id = "m1";
    render(<PublicSimulator payload={payload} sharedLink={{ values: {}, experimentId: "range:entityTypes.et_srv.count" }} />);
    expect(screen.getByRole("tab", { name: "Test a range" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Setting to vary")).toHaveValue("entityTypes.et_srv.count");
    expect(runner.options).toBeNull();
  });

  it("shows the author's recorded baseline immediately and re-runs it on one click", () => {
    const payload = makePayload();
    payload.baseline_result = {
      summary: { numReplications: 2, served: 20, total: 20, avgWait: 2, servedRatio: 1 },
      aggregateStats: {},
      _experiment_config: { seed: 5, replications: 2, maxSimTime: 20 },
    };
    render(<PublicSimulator payload={payload} />);
    expect(screen.getAllByText("Baseline").length).toBeGreaterThan(0);
    expect(screen.queryByText(/recorded at publish|seed 5/i)).not.toBeInTheDocument();
    // Nothing auto-runs on load.
    expect(runner.options).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Re-run baseline" }));
    expect(runner.options).not.toBeNull();
    act(() => runner.options.onComplete([{ result: { summary: { served: 12, total: 12 } } }]));
    // The visitor's own attempt is labelled naturally, never "Run 0".
    expect(screen.getByRole("button", { name: /show results: your run/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /run 0/i })).not.toBeInTheDocument();
  });

  it("notes when a published baseline came from a different Flow build", () => {
    const payload = makePayload();
    payload.engine_version = "an-older-build";
    payload.baseline_result = { summary: { numReplications: 1, served: 4, total: 4, avgWait: 1, servedRatio: 1 }, aggregateStats: {} };
    render(<PublicSimulator payload={payload} />);
    expect(screen.getByRole("note")).toHaveTextContent(/different version of Flow/i);
  });

  it("hides goal chips when the author chose not to show goals", () => {
    const payload = makePayload();
    payload.model.goals = [{ metric: "summary.avgWait", operator: "<", target: 5, label: "Wait under 5" }];
    payload.show_goals = false;
    render(<PublicSimulator payload={payload} />);
    fireEvent.click(screen.getByRole("button", { name: "Run the simulation" }));
    act(() => runner.options.onComplete([{ result: { summary: { served: 10, total: 10, avgWait: 2 } } }]));
    expect(screen.queryByText(/Wait under 5/)).not.toBeInTheDocument();
  });

  it("loads an author-created scenario preset into the settings", () => {
    const payload = makePayload();
    payload.published_scenarios = [{ id: "p1", name: "More servers", values: { "entityTypes.et_srv.count": 4 } }];
    render(<PublicSimulator payload={payload} />);
    fireEvent.click(screen.getByRole("tab", { name: "Compare scenarios" }));
    fireEvent.click(screen.getByRole("button", { name: "Use these settings" }));
    expect(screen.getByLabelText("Servers")).toHaveValue(4);
    expect(runner.options).toBeNull();
  });

  it("lets a visitor watch one illustrative run and return to the map", async () => {
    render(<PublicSimulator payload={makePayload()} />);
    fireEvent.click(screen.getByRole("button", { name: /watch it run/i }));
    expect(await screen.findByRole("button", { name: /back to the map/i })).toBeInTheDocument();
    expect(screen.getByText(/Watching one illustrative run/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /back to the map/i }));
    expect(screen.getByRole("button", { name: /watch it run/i })).toBeInTheDocument();
  });
});
