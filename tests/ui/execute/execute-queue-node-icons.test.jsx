// Optional entity-type icons on the Run canvas: queue entities draw as the
// type's icon instead of a dot; types without an icon (and unknown keys) keep dots.
import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { ExecuteQueueNode } from "../../../src/ui/execute/ExecuteQueueNode.jsx";
import { ExecuteActivityNode } from "../../../src/ui/execute/ExecuteActivityNode.jsx";

vi.mock("../../../src/ui/shared/xyflow.js", async () => {
  const actual = await vi.importActual("../../../src/ui/shared/xyflow.js");
  return { ...actual, Handle: () => null };
});

const ents = n => Array.from({ length: n }, (_, i) => ({ id: i + 1, type: "Patient" }));
const live = (n, typeIcons) => ({ depth: n, entities: ents(n), discipline: "FIFO", clock: 1, typeIcons });

describe("queue node icons", () => {
  test("draws an icon per waiting entity when the type has one", () => {
    render(<ExecuteQueueNode data={{ label: "Q", liveData: live(3, { Patient: "bed" }) }} />);
    expect(screen.getAllByRole("img")).toHaveLength(3);
  });
  test("caps at 7 icons then +N", () => {
    render(<ExecuteQueueNode data={{ label: "Q", liveData: live(10, { Patient: "bed" }) }} />);
    expect(screen.getAllByRole("img")).toHaveLength(7);
    expect(screen.getByText("+3")).toBeInTheDocument();
  });
  test("falls back to dots (8 then +N) with no icon", () => {
    render(<ExecuteQueueNode data={{ label: "Q", liveData: live(10, {}) }} />);
    expect(screen.queryAllByRole("img")).toHaveLength(0);
    expect(screen.getByText("+2")).toBeInTheDocument();
  });
});

describe("activity node server icons", () => {
  const act = icon => ({ serverTypeName: "Nurse", icon, capacity: 3, busyCount: 1, activityBusyCount: 1, failedCount: 0, idleCount: 2 });
  test("draws one icon per server", () => {
    render(<ExecuteActivityNode data={{ label: "Triage", liveData: act("person") }} />);
    expect(screen.getAllByRole("img")).toHaveLength(3);
  });
  test("keeps squares with no icon", () => {
    render(<ExecuteActivityNode data={{ label: "Triage", liveData: act(null) }} />);
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });
});
