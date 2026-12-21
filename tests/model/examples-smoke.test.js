// Smoke suite for the models in examples/: import -> validate -> derive graph
// -> short fixed-seed engine run -> results-health sanity. Real model files
// caught the #624/#630-class drift that synthetic fixtures missed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractImportedModelPayload } from "../../src/ui/shared/utils.js";
import { validateModel } from "../../src/engine/validation.js";
import { buildEngine } from "../../src/engine/index.js";
import { deriveGraphFromModel } from "../../src/ui/visual-designer/graph.js";
import { evaluateResultsHealth } from "../../src/ui/results/healthFlags.js";

const EXAMPLES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../examples");

// Non-runnable example files kept for specific purposes. A new example file
// must be either smoke-tested or added here with a reason.
const EXCLUDED = {
  "heat-pump-original.json": "placeholder written later by the heat-pump build script (not JSON)",
  "glasgow-qeuh-ae.json": "known-invalid import sample: 3 V19 errors (server counts stored as strings)",
};

// Short fixed-seed horizons: long enough to produce served entities, short
// enough to keep this file inside the unit tier.
const HORIZON_BY_FILE = {
  "Glasgow-central.json": 600,
};

const SMOKE_FILES = [
  "bike-shop.json",
  "Glasgow-central.json",
  "heat-pump-rase.json",
  "heat-pump-rase-bottleneck-metrics.json",
  "heat-pump-rase-multi-crew.json",
  "santa-grotto.json",
  "santa-workshop.json",
];

const SEED = 42;
const DEFAULT_HORIZON = 60;

function loadModel(file) {
  const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, file), "utf8"));
  return extractImportedModelPayload(raw);
}

function runShort(model, horizon = DEFAULT_HORIZON) {
  return buildEngine(model, SEED, 0, horizon, null, 50000, 1500, false, undefined, {
    collectTrace: false,
    entityDetail: false,
  }).runAll();
}

function nodeByTypeLabel(graph, type, label) {
  return graph.nodes.find(node => node.type === type && node.label === label);
}

describe("examples smoke suite", () => {
  it("covers every example JSON file explicitly", () => {
    const files = fs.readdirSync(EXAMPLES_DIR).filter(file => file.endsWith(".json")).sort();
    expect(files).toEqual([...SMOKE_FILES, ...Object.keys(EXCLUDED)].sort());
    for (const [file, reason] of Object.entries(EXCLUDED)) {
      expect(reason, `${file} needs a reason`).toBeTruthy();
    }
  });

  it("keeps glasgow-qeuh-ae.json as a deterministic validation-error fixture", () => {
    const model = loadModel("glasgow-qeuh-ae.json");
    const codes = validateModel(model).errors.map(error => error.code);
    expect(codes).toEqual(["V19", "V19", "V19"]);
  });

  describe.each(SMOKE_FILES)("%s", file => {
    it("imports, validates with zero errors, derives a graph, and runs a short horizon", () => {
      const model = loadModel(file);
      expect(validateModel(model).errors).toEqual([]);

      const graph = deriveGraphFromModel(model);
      expect(graph.nodes.length).toBeGreaterThan(0);
      expect(graph.edges.length).toBeGreaterThan(0);
      for (const node of graph.nodes) {
        expect(Number.isFinite(node.x), `${node.id} x`).toBe(true);
        expect(Number.isFinite(node.y), `${node.id} y`).toBe(true);
        expect(node.label, `${node.id} label`).toBeTruthy();
      }

      const horizon = HORIZON_BY_FILE[file] || DEFAULT_HORIZON;
      const result = runShort(model, horizon);
      expect(result.cycleLimitReached).toBeFalsy();
      expect(result.phaseCTruncated).toBeFalsy();
      expect(result.summary.total).toBeGreaterThan(0);
      expect(result.summary.served).toBeGreaterThan(0);

      const flags = evaluateResultsHealth(result, model, 1);
      expect(Array.isArray(flags)).toBe(true);
      for (const flag of flags) expect(flag.code).toMatch(/^H\d+$/);
    });
  });

  it("Santa's Grotto: graph cards show accurate, plain-English design info", () => {
    const model = loadModel("santa-grotto.json");
    const graph = deriveGraphFromModel(model);

    expect(nodeByTypeLabel(graph, "queue", "Grotto Queue")).toMatchObject({
      sublabel: "Child waits for Elf",
      badges: ["FIFO"],
    });
    expect(nodeByTypeLabel(graph, "queue", "Photo Queue")).toMatchObject({
      sublabel: "Child waits for Photographer",
      detail: "gives up after 8\u201325 min, usually 15",
      badges: ["PRIORITY", "reneges"],
    });
    expect(nodeByTypeLabel(graph, "source", "Child Arrives")).toMatchObject({
      sublabel: "Adds Child to Grotto Queue",
      detail: "arrives every ~2 min on average",
      badges: [],
    });
    expect(nodeByTypeLabel(graph, "activity", "Visit Elf")).toMatchObject({
      sublabel: "Elf",
      detail: "takes 1.5\u20132.5 min, usually 2",
      badges: [],
    });
    expect(nodeByTypeLabel(graph, "activity", "Take Photo")).toMatchObject({
      sublabel: "Photographer",
      detail: "takes 1.2\u20132.4 min, usually 1.8",
      badges: [],
    });
    expect(nodeByTypeLabel(graph, "sink", "Photo Done").sublabel).toBe("Child exits");
  });

  it("Santa's Grotto: realistic result does not raise the H11 zombie-asset false positive", () => {
    const model = loadModel("santa-grotto.json");
    const result = buildEngine(model, SEED, 60, 480, null, 100000, 2000, false, undefined, {
      collectTrace: false,
      entityDetail: false,
    }).runAll();
    expect(result.summary.total).toBeGreaterThan(50);
    expect(result.summary.served).toBeGreaterThan(0);

    const flags = evaluateResultsHealth(result, model, 1);
    expect(flags.map(flag => flag.code)).not.toContain("H11");
  });

  it("Santa's Workshop: graph cards show accurate, plain-English design info", () => {
    const model = loadModel("santa-workshop.json");
    const graph = deriveGraphFromModel(model);

    expect(nodeByTypeLabel(graph, "queue", "Build Queue").sublabel).toBe("Gift waits for Toy Maker");
    expect(nodeByTypeLabel(graph, "queue", "Paint Queue").sublabel).toBe("Gift waits for Painter");
    expect(nodeByTypeLabel(graph, "source", "Gift Arrives")).toMatchObject({
      sublabel: "Adds Gift to Build Queue",
      detail: "arrives every ~3 min on average",
      badges: [],
    });
    expect(nodeByTypeLabel(graph, "activity", "Build Gift")).toMatchObject({
      sublabel: "Toy Maker",
      detail: "takes 2\u20134 min, usually 3",
      badges: [],
    });
    expect(nodeByTypeLabel(graph, "activity", "Paint Gift")).toMatchObject({
      sublabel: "Painter",
      detail: "takes 1.5\u20132.5 min, usually 2",
      badges: ["2 routes"],
    });
    expect(nodeByTypeLabel(graph, "sink", "Paint Done").sublabel).toBe("Gift exits directly");
  });
});
