// SectionCardNode — one section card on the Run canvas's Sections view.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { SectionCardNode } from "../../../src/ui/execute/SectionCardNode.jsx";

vi.mock("../../../src/ui/shared/xyflow.js", async () => {
  const actual = await vi.importActual("../../../src/ui/shared/xyflow.js");
  return { ...actual, Handle: () => null };
});

const base = { label: "Triage", sublabel: "2 queues · 1 activity", timeUnit: "min" };

describe("SectionCardNode", () => {
  test("before a run starts it says so and shows no numbers", () => {
    render(<SectionCardNode data={base} />);
    expect(screen.getByText("Starts when the run does")).toBeInTheDocument();
    expect(screen.queryByText(/in section/)).not.toBeInTheDocument();
  });

  test("shows live numbers, rounding the average and the busiest utilisation", () => {
    render(<SectionCardNode data={{ ...base, liveData: { inNow: 4, entered: 10, left: 6, avgTime: 3.456, busiest: { name: "Nurse", utilisation: 82.4 } } }} />);
    expect(screen.getByText(/in section/)).toBeInTheDocument();
    expect(screen.getByText("10 entered · 6 left")).toBeInTheDocument();
    expect(screen.getByText("avg 3.5 min")).toBeInTheDocument();
    expect(screen.getByText("Nurse 82%")).toBeInTheDocument();
  });

  test("says no completed stays yet when nobody has left", () => {
    render(<SectionCardNode data={{ ...base, liveData: { inNow: 1, entered: 1, left: 0, avgTime: null, busiest: null } }} />);
    expect(screen.getByText("no completed stays yet")).toBeInTheDocument();
  });

  test("the arrow button and a double-click both open the section in detail", () => {
    const onShowDetail = vi.fn();
    render(<SectionCardNode data={{ ...base, onShowDetail }} />);
    fireEvent.click(screen.getByRole("button", { name: "Show Triage in detail" }));
    fireEvent.doubleClick(screen.getByText("Triage"));
    expect(onShowDetail).toHaveBeenCalledTimes(2);
  });

  test("works without a detail handler", () => {
    render(<SectionCardNode data={base} />);
    expect(() => fireEvent.click(screen.getByRole("button", { name: /in detail/ }))).not.toThrow();
  });
});
