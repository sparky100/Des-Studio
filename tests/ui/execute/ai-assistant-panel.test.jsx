import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiAssistantPanel } from "../../../src/ui/execute/AiAssistantPanel.jsx";
import { streamNarrative } from "../../../src/llm/apiClient.js";

const validModel = {
  name: "Clinic model",
  entityTypes: [{ id: "et_nurse", name: "Nurse", role: "server", count: 1, attrDefs: [] }],
  queues: [],
  bEvents: [],
  cEvents: [],
  stateVariables: [],
};

vi.mock("../../../src/llm/apiClient.js", () => ({
  streamNarrative: vi.fn(),
}));

describe("AiAssistantPanel", () => {
  beforeEach(() => {
    vi.mocked(streamNarrative).mockReset();
  });

  it("renders the results Analyse panel without crashing", () => {
    render(
      <AiAssistantPanel
        activeTab="results"
        model={validModel}
        results={{ summary: { served: 12 } }}
        aggregateStats={{ meanWait: 4.2 }}
        comparisonRuns={[]}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByRole("complementary", { name: "Simulation Assistant" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Analyse results" })).toBeTruthy();
  });

  it("keeps raw streamed JSON hidden while an Analyse response is streaming", () => {
    let handlers;
    vi.mocked(streamNarrative).mockImplementation((_prompt, callbacks) => {
      handlers = callbacks;
      return new Promise(() => {});
    });
    render(
      <AiAssistantPanel
        activeTab="results"
        model={validModel}
        results={{ summary: { served: 12 } }}
        aggregateStats={{ meanWait: 4.2 }}
        comparisonRuns={[]}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Analyse results" }));
    act(() => {
      handlers.onToken('{"analysis":"## What Happened\\nRAW_JSON_MARKER","suggestions":[');
    });

    expect(screen.queryByText(/RAW_JSON_MARKER/)).toBeNull();
  });

  it("shows a clear error instead of a blank or raw response when the AI call fails", async () => {
    vi.mocked(streamNarrative).mockImplementation((_prompt, callbacks) => {
      callbacks.onError(new Error("The AI returned an empty response - please try again."));
      return Promise.resolve();
    });
    render(
      <AiAssistantPanel
        activeTab="results"
        model={validModel}
        results={{ summary: { served: 12 } }}
        aggregateStats={{ meanWait: 4.2 }}
        comparisonRuns={[]}
        onClose={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Analyse results" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(/empty response/i);
    });
  });
});
