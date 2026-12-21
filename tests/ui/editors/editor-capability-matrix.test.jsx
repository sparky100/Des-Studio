// Tier-2 seam test (ADR-026): author attributes through the real AttrEditor,
// validate the authored model with validateModel(), then run it through the
// real engine. Covers valueType (number / string / boolean) across the
// parametric, weighted-Categorical and static authoring paths — the matrix
// that missed numeric weighted Categorical in #627.
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AttrEditor } from "../../../src/ui/editors/index.jsx";
import { validateModel } from "../../../src/engine/validation.js";
import { buildEngine } from "../../../src/engine/index.js";

function Harness({ initialAttrs, onAttrs }) {
  const [attrs, setAttrs] = useState(initialAttrs);
  return (
    <AttrEditor
      attrs={attrs}
      onChange={next => {
        setAttrs(next);
        onAttrs?.(next);
      }}
    />
  );
}

function renderEditor(initialAttrs) {
  let latest = initialAttrs;
  const view = render(<Harness initialAttrs={initialAttrs} onAttrs={next => { latest = next; }} />);
  return { ...view, attrs: () => latest };
}

function buildModel(attrDefs) {
  return {
    name: "Editor capability matrix",
    entityTypes: [
      { id: "et_customer", name: "Customer", role: "customer", count: 0, attrDefs },
      { id: "et_server", name: "Server", role: "server", count: 1, attrDefs: [] },
    ],
    queues: [{ id: "q_main", name: "Queue", customerType: "Customer", discipline: "FIFO" }],
    stateVariables: [],
    bEvents: [
      {
        id: "b_arrive", name: "Arrive", scheduledTime: "0", effect: "ARRIVE(Customer, Queue)",
        schedules: [{ eventId: "b_arrive", dist: "Exponential", distParams: { mean: "1" } }],
      },
      { id: "b_done", name: "Done", scheduledTime: "9999", effect: "COMPLETE()", schedules: [] },
    ],
    cEvents: [
      {
        id: "c_serve", name: "Serve", priority: 1,
        condition: "queue(Queue).length > 0 AND idle(Server).count > 0",
        effect: "ASSIGN(Queue, Server)",
        cSchedules: [{ eventId: "b_done", dist: "Fixed", distParams: { value: "0.25" }, useEntityCtx: true }],
      },
    ],
  };
}

function runAuthoredModel(attrDefs) {
  const model = buildModel(attrDefs);
  const validation = validateModel(model);
  expect(validation.errors).toEqual([]);
  const result = buildEngine(model, 42, 0, 25, null, 20000, 1000, false, undefined, {
    collectTrace: false,
    entityDetail: true,
  }).runAll();
  expect(result.cycleLimitReached).toBeFalsy();
  expect(result.summary.served).toBeGreaterThan(0);
  const customers = result.entitySummary.filter(entity => entity.type === "Customer");
  expect(customers.length).toBeGreaterThan(1);
  return customers;
}

describe("editor → engine capability matrix", () => {
  it("number · parametric distribution: authored Fixed value reaches every arriving entity", () => {
    const { attrs } = renderEditor([{
      id: "a_service", name: "serviceTime", valueType: "number",
      defaultValue: "2", dist: "Fixed", distParams: { value: "2" },
    }]);

    expect(screen.getByRole("radio", { name: /^distribution$/i })).toBeChecked();
    expect(screen.getByText(/sampled from/i)).toBeInTheDocument();

    const customers = runAuthoredModel(attrs());
    expect(customers.every(entity => entity.attrs.serviceTime === 2)).toBe(true);
  });

  it("number · weighted Categorical: switching modes, adding options, and running samples option values", () => {
    const { attrs } = renderEditor([{
      id: "a_priority", name: "priority", valueType: "number",
      defaultValue: "2", dist: "Fixed", distParams: { value: "2" },
    }]);

    fireEvent.click(screen.getByRole("radio", { name: /^weighted$/i }));
    fireEvent.click(screen.getByRole("button", { name: /\+ add option/i }));
    fireEvent.click(screen.getByRole("button", { name: /\+ add option/i }));

    let authored = attrs()[0];
    expect(authored.dist).toBe("Categorical");
    expect(authored.distParams.options).toEqual([
      { value: 1, weight: 50 },
      { value: 2, weight: 50 },
    ]);
    expect(authored.distParams.options.every(option => typeof option.value === "number")).toBe(true);

    fireEvent.change(screen.getByLabelText("Option 1 weight"), { target: { value: "35" } });
    fireEvent.change(screen.getByLabelText("Option 2 weight"), { target: { value: "65" } });
    authored = attrs()[0];
    expect(authored.distParams.options).toEqual([
      { value: 1, weight: 35 },
      { value: 2, weight: 65 },
    ]);
    expect(screen.queryByRole("button", { name: /parametric/i })).not.toBeInTheDocument();

    const customers = runAuthoredModel(attrs());
    const sampled = new Set(customers.map(entity => entity.attrs.priority));
    expect([...sampled].every(value => value === 1 || value === 2)).toBe(true);
  });

  it("string · static value: edited default reaches every arriving entity", () => {
    const { attrs } = renderEditor([{
      id: "a_type", name: "customerType", valueType: "string", defaultValue: "Gold",
    }]);

    expect(screen.getByRole("radio", { name: /^static$/i })).toBeChecked();
    const input = screen.getByPlaceholderText("e.g. Gold");
    fireEvent.change(input, { target: { value: "Silver" } });
    fireEvent.blur(input);

    expect(attrs()[0].defaultValue).toBe("Silver");
    const customers = runAuthoredModel(attrs());
    expect(customers.every(entity => entity.attrs.customerType === "Silver")).toBe(true);
  });

  it("string · weighted Categorical: authored options are sampled by the real engine", () => {
    const { attrs } = renderEditor([{
      id: "a_tier", name: "tier", valueType: "string",
      defaultValue: "General", dist: "Categorical",
      distParams: {
        options: [
          { value: "General", weight: 70 },
          { value: "Specialist", weight: 30 },
        ],
      },
    }]);

    expect(screen.getByRole("radio", { name: /^weighted$/i })).toBeChecked();
    expect(screen.getByText(/set from weighted options on each arrival/)).toBeInTheDocument();
    expect(screen.getByText(/General 70%/)).toBeInTheDocument();
    expect(screen.getByText(/Specialist 30%/)).toBeInTheDocument();

    const customers = runAuthoredModel(attrs());
    const sampled = new Set(customers.map(entity => entity.attrs.tier));
    expect([...sampled].every(value => value === "General" || value === "Specialist")).toBe(true);
  });

  it("boolean · true/false select: the selected value reaches every arriving entity", () => {
    const { attrs } = renderEditor([{
      id: "a_urgent", name: "urgent", valueType: "boolean", defaultValue: "false",
    }]);

    const select = screen.getByDisplayValue("false");
    fireEvent.change(select, { target: { value: "true" } });

    expect(attrs()[0].defaultValue).toBe("true");
    const customers = runAuthoredModel(attrs());
    expect(customers.every(entity => entity.attrs.urgent === "true")).toBe(true);
  });
});
