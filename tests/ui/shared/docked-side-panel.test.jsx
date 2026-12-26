// DockedSidePanel — shared shell for the Draw and Run inspectors.
import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { DockedSidePanel } from "../../../src/ui/shared/DockedSidePanel.jsx";

const size = { width: 320, setWidth: () => {}, reset: () => {}, min: 240, max: 560 };

describe("DockedSidePanel", () => {
  test("docked and open: takes its width from the row and offers a resize handle", () => {
    const { container } = render(<DockedSidePanel open size={size} resizeLabel="Resize inspector"><p>Body</p></DockedSidePanel>);
    expect(screen.getByText("Body")).toBeInTheDocument();
    expect(container.firstChild).toHaveStyle({ width: "320px" });
    expect(screen.getByRole("separator", { name: /resize inspector/i })).toBeInTheDocument();
  });

  test("docked and closed: width collapses to 0 and the handle is gone", () => {
    const { container } = render(<DockedSidePanel open={false} size={size} resizeLabel="Resize inspector"><p>Body</p></DockedSidePanel>);
    expect(container.firstChild).toHaveStyle({ width: "0px" });
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  test("overlay and open: sits over the canvas, over the row", () => {
    const { container } = render(<DockedSidePanel open overlay size={size} resizeLabel="Resize inspector"><p>Body</p></DockedSidePanel>);
    expect(screen.getByText("Body")).toBeInTheDocument();
    expect(container.firstChild).toHaveStyle({ position: "absolute" });
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  test("overlay and closed: renders nothing", () => {
    const { container } = render(<DockedSidePanel open={false} overlay size={size} resizeLabel="x"><p>Body</p></DockedSidePanel>);
    expect(container).toBeEmptyDOMElement();
  });

  test("full screen and open: covers the whole screen as a dialog, with no resize handle", () => {
    render(<DockedSidePanel open fullScreen size={size} resizeLabel="Smart pattern"><p>Body</p></DockedSidePanel>);
    const dialog = screen.getByRole("dialog", { name: "Smart pattern" });
    expect(dialog).toHaveStyle({ position: "fixed", top: "0px", left: "0px", right: "0px", bottom: "0px" });
    expect(screen.getByText("Body")).toBeInTheDocument();
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  test("full screen and closed: renders nothing", () => {
    const { container } = render(<DockedSidePanel open={false} fullScreen size={size} resizeLabel="x"><p>Body</p></DockedSidePanel>);
    expect(container).toBeEmptyDOMElement();
  });
});
