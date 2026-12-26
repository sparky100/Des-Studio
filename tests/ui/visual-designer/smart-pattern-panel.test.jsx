// Smart pattern chat panel: what the user sees and can press. The AI's answer is supplied by the test.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SmartPatternPanel } from "../../../src/ui/visual-designer/smartPattern/SmartPatternPanel.jsx";
import { addVisualPattern } from "../../../src/ui/visual-designer/graph-operations.js";

const empty = () => ({ entityTypes: [], stateVariables: [], queues: [], bEvents: [], cEvents: [] });
const base = () => structuredClone(addVisualPattern(empty(), "single-queue").model);

function withDoctor() {
  const m = base();
  m.entityTypes.push({ id: "et_doctor", name: "Doctor", role: "server", count: 1, attrDefs: [] });
  const rule = m.cEvents[0];
  rule.condition = "queue(Service Queue).length > 0 AND idle(Server).count > 0 AND idle(Doctor).count > 0";
  rule.effect = ["COSEIZE(Service Queue, Server, Doctor)"];
  m.bEvents.find(b => /complete/i.test(b.name)).effect = ["COMPLETE()"];
  m.bEvents.find(b => /arriv/i.test(b.name)).schedules[0].distParams = { mean: "6" };
  return m;
}

const fakeClient = (reply) => ({
  system: () => "SYSTEM",
  stream: vi.fn(async () => reply),
  call: vi.fn(async () => reply),
});

async function ask(user, text) {
  await user.type(screen.getByLabelText("What do you want?"), text);
  await user.click(screen.getByRole("button", { name: "Send" }));
}

describe("Smart pattern panel", () => {
  it("shows what would change and the trial run, then applies once", async () => {
    const user = userEvent.setup();
    const model = base();
    const onApply = vi.fn();
    const client = fakeClient({ intent: "refine", explanation: "Each service now needs a doctor too.", proposedModel: withDoctor() });
    render(<SmartPatternPanel model={model} canEdit onApply={onApply} onClose={() => {}} client={client} />);

    await ask(user, "each service needs a doctor as well");
    const card = await screen.findByLabelText("Proposed change", {}, { timeout: 15000 });
    expect(card).toHaveTextContent("Each service now needs a doctor too.");
    expect(card).toHaveTextContent("+ Doctor (staff)");
    expect(card).toHaveTextContent(/stay exactly as they are/);
    expect(card).toHaveTextContent(/customers served/);
    expect(card).toHaveTextContent(/Drafted by the assistant/);
    expect(onApply).not.toHaveBeenCalled(); // nothing is applied until Apply is pressed

    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0][0];
    expect(applied.entityTypes.map(e => e.name)).toContain("Doctor");
    expect(applied.graph).toBeTruthy(); // laid out, with the existing cards where they were
    expect(screen.getByText(/Undo is above the diagram/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Proposed change")).not.toBeInTheDocument();
  });

  it("does not offer Apply for a change that serves nobody", async () => {
    const user = userEvent.setup();
    const wrong = withDoctor();
    wrong.bEvents.find(b => /complete/i.test(b.name)).effect = ["RELEASE_COSEIZED([Server, Doctor])", "COMPLETE()"];
    const onApply = vi.fn();
    render(<SmartPatternPanel model={base()} canEdit onApply={onApply} onClose={() => {}} client={fakeClient({ intent: "refine", proposedModel: wrong })} />);
    await ask(user, "needs a doctor too");
    const card = await screen.findByLabelText("Proposed change", {}, { timeout: 15000 });
    expect(card).toHaveTextContent("Nobody was served");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(card).toHaveTextContent(/can't be applied as it is/);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByLabelText("Proposed change")).not.toBeInTheDocument();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("shows the AI's question and lets the user answer it", async () => {
    const user = userEvent.setup();
    const client = fakeClient({ intent: "clarify", questions: ["How many doctors?"] });
    render(<SmartPatternPanel model={base()} canEdit onApply={() => {}} onClose={() => {}} client={client} />);
    await ask(user, "add doctors");
    expect(await screen.findByText("How many doctors?")).toBeInTheDocument();
    expect(screen.queryByLabelText("Proposed change")).not.toBeInTheDocument();
  });

  it("says plainly when the AI could not help", async () => {
    const user = userEvent.setup();
    const client = { system: () => "", stream: async () => { throw new Error("The AI service is unavailable."); }, call: async () => null };
    render(<SmartPatternPanel model={base()} canEdit onApply={() => {}} onClose={() => {}} client={client} />);
    await ask(user, "add doctors");
    expect(await screen.findByRole("alert")).toHaveTextContent("The AI service is unavailable.");
  });

  it("names the selected card, and is about the whole model when none is selected", () => {
    const { rerender } = render(<SmartPatternPanel model={base()} canEdit onApply={() => {}} onClose={() => {}} anchor={{ type: "activity", label: "Service" }} />);
    expect(screen.getByText("About: Service")).toBeInTheDocument();
    rerender(<SmartPatternPanel model={base()} canEdit onApply={() => {}} onClose={() => {}} anchor={null} />);
    expect(screen.getByText("About: the whole model")).toBeInTheDocument();
  });

  it("is read-only for someone who can't edit, and closes", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<SmartPatternPanel model={base()} canEdit={false} onApply={() => {}} onClose={onClose} />);
    expect(screen.getByLabelText("What do you want?")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Close Smart pattern" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("won't apply a change prepared for a model that has since changed", async () => {
    const user = userEvent.setup();
    const client = fakeClient({ intent: "refine", proposedModel: withDoctor() });
    const model = base();
    const { rerender } = render(<SmartPatternPanel model={model} canEdit onApply={() => {}} onClose={() => {}} client={client} />);
    await ask(user, "needs a doctor too");
    await screen.findByLabelText("Proposed change", {}, { timeout: 15000 });
    rerender(<SmartPatternPanel model={{ ...model, name: "edited meanwhile" }} canEdit onApply={() => {}} onClose={() => {}} client={client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled());
    expect(screen.getByText(/model changed since this was prepared/i)).toBeInTheDocument();
  });
});
