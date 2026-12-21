// Contract test between the engine's DISTRIBUTIONS registry and the UI/model
// distribution formatter. Expectations come from the registry's declared
// parameter names, never from hand-written labels — this is the drift that
// showed `Exp` (unstamped mean) and `σ=undefined` before #630.
import { describe, expect, it } from "vitest";
import { DISTRIBUTIONS } from "../../src/engine/distributions.js";
import { formatDistributionDescription, formatDistributionLabel, formatDistributionSummary } from "../../src/model/distributionFormat.js";

// A distinct value per registry parameter key. All values are strings, as
// model_json stores distribution parameters.
const SAMPLE_VALUES = {
  attr: "serviceTime",
  k: "3",
  logMean: "4",
  logStdDev: "0.25",
  max: "13",
  mean: "5",
  min: "2",
  mode: "7",
  stddev: "0.5",
  value: "11",
};

// Types whose engine registry entry has params: [] but which still carry
// meaningful parameters in model_json (values/periods/options/times/etc.).
const NO_PARAM_CASES = {
  Empirical: {
    params: { values: [1, 2, 3] },
    label: "Empirical(n=3)",
    description: /3 recorded values/,
  },
  Piecewise: {
    params: { periods: [{}, {}, {}] },
    label: "Piecewise(3 periods)",
    description: /3 periods/,
  },
  SchedulePattern: {
    params: {},
    label: "Weekly pattern",
    description: /Weekly pattern/,
  },
  Distance: {
    params: {},
    label: "Distance",
    description: /Travel time/,
  },
  Categorical: {
    params: { options: [{ value: 1, weight: 35 }, { value: 2, weight: 65 }] },
    label: "Categorical(2)",
    description: /2 options/,
  },
  Schedule: {
    params: { times: [1, 2, 3] },
    label: "Schedule(3 times)",
    description: /3 scheduled arrivals/,
  },
};

const registryTypes = Object.keys(DISTRIBUTIONS);
const parameterisedTypes = registryTypes.filter(type => DISTRIBUTIONS[type].params.length > 0);

describe("distribution registry contract", () => {
  it("has a sample value for every parameter declared by the registry", () => {
    const missing = [];
    for (const type of parameterisedTypes) {
      for (const param of DISTRIBUTIONS[type].params) {
        if (!(param in SAMPLE_VALUES)) missing.push(`${type}.${param}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("gives the formatter a value for every registry parameter in its label and description", () => {
    for (const type of parameterisedTypes) {
      const params = Object.fromEntries(DISTRIBUTIONS[type].params.map(param => [param, SAMPLE_VALUES[param]]));
      const schedules = [{ dist: type, distParams: params }];

      const label = formatDistributionLabel(schedules);
      expect(label, `${type} label`).toBeTruthy();
      expect(label, `${type} label must not show undefined`).not.toContain("undefined");
      for (const param of DISTRIBUTIONS[type].params) {
        expect(label, `${type} label must include ${param}=${SAMPLE_VALUES[param]}`).toContain(SAMPLE_VALUES[param]);
      }

      const description = formatDistributionDescription(schedules);
      expect(description, `${type} description`).toBeTruthy();
      expect(description, `${type} description must not show undefined`).not.toContain("undefined");
      for (const param of DISTRIBUTIONS[type].params) {
        expect(description, `${type} description must include ${param}=${SAMPLE_VALUES[param]}`).toContain(SAMPLE_VALUES[param]);
      }
    }
  });

  it("covers every registry distribution exactly once", () => {
    const covered = [...parameterisedTypes, ...Object.keys(NO_PARAM_CASES)].sort();
    expect(covered).toEqual([...registryTypes].sort());
  });

  it("formats every parameterless registry distribution explicitly", () => {
    for (const [type, { params, label, description }] of Object.entries(NO_PARAM_CASES)) {
      const schedules = [{ dist: type, distParams: params }];
      expect(formatDistributionLabel(schedules), `${type} label`).toBe(label);
      expect(formatDistributionDescription(schedules), `${type} description`).toMatch(description);
    }
  });

  it("gives every registry distribution a plain-English card summary in every mode", () => {
    const schedulesFor = (type) => {
      if (NO_PARAM_CASES[type]) return [{ dist: type, distParams: NO_PARAM_CASES[type].params }];
      const params = Object.fromEntries(DISTRIBUTIONS[type].params.map(param => [param, SAMPLE_VALUES[param]]));
      return [{ dist: type, distParams: params }];
    };
    for (const type of registryTypes) {
      for (const mode of ["arrival", "duration", "patience"]) {
        const summary = formatDistributionSummary(schedulesFor(type), { mode, timeUnit: "minutes" });
        expect(summary, `${type} ${mode} summary`).toBeTruthy();
        expect(summary, `${type} ${mode} summary must not show undefined`).not.toContain("undefined");
      }
    }
  });

  it("never drops a parameter when registry values are passed as numbers", () => {
    for (const type of parameterisedTypes) {
      const params = Object.fromEntries(DISTRIBUTIONS[type].params.map(param => {
        const value = SAMPLE_VALUES[param];
        return [param, value !== SAMPLE_VALUES.attr && Number.isFinite(Number(value)) ? Number(value) : value];
      }));
      const label = formatDistributionLabel([{ dist: type, distParams: params }]);
      for (const param of DISTRIBUTIONS[type].params) {
        expect(label, `${type} numeric ${param}`).toContain(SAMPLE_VALUES[param]);
      }
    }
  });
});
