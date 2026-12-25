import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdaptiveBatchPanel } from "../../../src/ui/execute/AdaptiveBatchPanel.jsx";
import { runAdaptiveBatch } from "../../../src/engine/adaptive-batch.js";
import { streamNarrative } from "../../../src/llm/apiClient.js";

vi.mock("../../../src/engine/adaptive-batch.js", () => ({
  runAdaptiveBatch: vi.fn(),
}));

vi.mock("../../../src/llm/apiClient.js", () => ({
  streamNarrative: vi.fn(),
  streamModelBuilder: vi.fn(),
  callLLMOnce: vi.fn(),
}));

const invalidModel = {
  name: "",
  entityTypes: [{ name: "" }],
  bEvents: [],
  cEvents: [],
  queues: [],
};

const validModel = {
  name: "Clinic model",
  entityTypes: [
    { id: "et_customer", name: "Customer", role: "customer", count: 0, attrDefs: [] },
    { id: "et_server", name: "Server", role: "server", count: 1, attrDefs: [] },
  ],
  stateVariables: [],
  bEvents: [
    {
      id: "b_arrive", name: "Arrival", scheduledTime: "0", effect: ["ARRIVE(Customer, Queue)"],
      schedules: [{ eventId: "b_arrive", dist: "Exponential", distParams: { mean: "1" } }],
    },
    {
      id: "b_complete", name: "Complete", scheduledTime: "9999", effect: ["COMPLETE()"], schedules: [],
    },
  ],
  cEvents: [],
  queues: [{ id: "q", name: "Queue", customerType: "Customer", capacity: "", discipline: "FIFO" }],
  goals: [{ id: "g_wait", metric: "summary.avgWait", operator: "<", target: 2, label: "Average wait under 2 minutes" }],
  experimentDefaults: { maxSimTime: 100, warmupPeriod: 0, replications: 10 },
};

const syntheticAdaptiveResult = {
  results: [{
    replicationIndex: 0,
    seed: 1,
    result: {
      summary: { total: 10, served: 10, reneged: 0, avgWait: 1.2, avgSvc: 1, avgSojourn: 2.2 },
      finalTime: 100,
      perQueue: {},
      perResource: {},
    },
  }],
  finalReps: 1,
  roundHistory: [{ reps: 1, relativeHalfWidth: 5 }],
  ci: { n: 1, mean: 1.2, halfWidth: 0.06 },
  kpiPath: "summary.avgWait",
  converged: true,
  relativeHalfWidth: 5,
};

function setViewportWidth(width) {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: width,
  });
}

describe("AdaptiveBatchPanel", () => {
  beforeEach(() => {
    setViewportWidth(1400);
    vi.mocked(runAdaptiveBatch).mockReset();
    vi.mocked(streamNarrative).mockReset();
  });

  it("runs with the model's own stop condition and purge setting", async () => {
    vi.mocked(runAdaptiveBatch).mockReturnValue(new Promise(() => {}));
    const terminationCondition = { variable: "served", operator: ">=", value: 5 };
    render(
      <AdaptiveBatchPanel
        model={validModel}
        experimentConfig={{ maxSimTime: 100, warmupPeriod: 0, terminationMode: "condition", terminationCondition, purgePeriod: { enabled: true } }}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText(/until the stop condition is met/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^proceed/i }));
    // A stop condition makes the run length unpredictable, so it asks first.
    fireEvent.click(await screen.findByRole("button", { name: /run with chart data anyway/i }));
    await waitFor(() => expect(runAdaptiveBatch).toHaveBeenCalled());
    expect(vi.mocked(runAdaptiveBatch).mock.calls[0][0]).toMatchObject({
      maxSimTime: null, terminationCondition, purgePeriod: { enabled: true, maxPurgeTime: 200 },
    });
  });

  it("uses plain Explore copy without plan text in the opening description", () => {
    const { container } = render(
      <AdaptiveBatchPanel
        model={invalidModel}
        tier="pro"
        onClose={vi.fn()}
      />
    );

    expect(container.textContent).toContain("Explore will run up to 500 replications of the model");
    expect(container.textContent).toContain("then provide an analysis of the results.");
    expect(container.textContent).not.toContain("(pro plan)");
  });

  it("does not offer a run action when blocking issues are present", () => {
    render(
      <AdaptiveBatchPanel
        model={invalidModel}
        tier="pro"
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText(/Cannot run/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Proceed/i })).toBeNull();
    expect(runAdaptiveBatch).not.toHaveBeenCalled();
  });

  it("shows an explicit error and lets the user retry when the analysis comes back empty", async () => {
    vi.mocked(runAdaptiveBatch).mockResolvedValue(syntheticAdaptiveResult);
    vi.mocked(streamNarrative)
      .mockImplementationOnce((_prompt, callbacks) => {
        callbacks.onComplete();
        return Promise.resolve();
      })
      .mockImplementationOnce((_prompt, callbacks) => {
        callbacks.onToken("### Bottlenecks\n- **Server** is the bottleneck.");
        callbacks.onComplete();
        return Promise.resolve();
      });

    render(
      <AdaptiveBatchPanel
        model={validModel}
        tier="pro"
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Proceed/ }));
    await waitFor(() => expect(streamNarrative).toHaveBeenCalledTimes(1));

    // Wide viewports split into a run-summary pane and an independently
    // scrolling AI-output pane (goal status lives with the summary).
    const summaryPane = screen.getByRole("region", { name: "Run summary" });
    const analysisPane = screen.getByRole("region", { name: "AI analysis" });
    expect(within(summaryPane).getByText("GOAL STATUS")).toBeTruthy();
    expect(within(summaryPane).getByText("Average wait under 2 minutes")).toBeTruthy();

    const retryButton = await within(analysisPane).findByRole("button", { name: /Retry analysis/i });
    expect(within(analysisPane).getByText(/came back empty or incomplete/i)).toBeTruthy();
    expect(within(analysisPane).queryByText("GOAL STATUS")).toBeNull();

    fireEvent.click(retryButton);
    await waitFor(() => expect(streamNarrative).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(analysisPane).getByText("Bottlenecks")).toBeTruthy());
    expect(within(analysisPane).getByText(/is the bottleneck/i)).toBeTruthy();
  });

  it("falls back to a single scrolling column below the wide-screen breakpoint", async () => {
    setViewportWidth(900);
    vi.mocked(runAdaptiveBatch).mockResolvedValue(syntheticAdaptiveResult);
    vi.mocked(streamNarrative).mockImplementationOnce((_prompt, callbacks) => {
      callbacks.onToken("### Bottlenecks\n- **Server** is the bottleneck.");
      callbacks.onComplete();
      return Promise.resolve();
    });

    render(
      <AdaptiveBatchPanel
        model={validModel}
        tier="pro"
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Proceed/ }));
    await waitFor(() => expect(streamNarrative).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("Bottlenecks")).toBeTruthy());
    expect(screen.queryByRole("region", { name: "Run summary" })).toBeNull();
    expect(screen.queryByRole("region", { name: "AI analysis" })).toBeNull();
  });
});
