// Result links encode SETTINGS ONLY (ADR-027): parameter values keyed by
// path, an experiment id and a build fingerprint — never results, a grid, a
// seed or UI state.
import { describe, expect, it } from "vitest";
import {
  encodeResultLink, parseResultLink, resolveSharedValues, isLinkBuildMismatch,
} from "../../../src/ui/public/resultLinks.js";

describe("result links", () => {
  it("round-trips parameter values keyed by path, experiment id and fingerprint", () => {
    const hash = encodeResultLink({
      modelId: "m1",
      values: { "b.path": 7, "a.path": "3" },
      experimentId: "range-servers",
      fingerprint: "7.0.0",
    });
    expect(hash).toMatch(/^#\/published\/m1\?/);
    const parsed = parseResultLink(hash);
    expect(parsed).toEqual({
      modelId: "m1",
      values: { "a.path": 3, "b.path": 7 },
      experimentId: "range-servers",
      fingerprint: "7.0.0",
    });
  });

  it("ignores non-finite values, never encodes the seed or grid", () => {
    const hash = encodeResultLink({ modelId: "m1", values: { x: "NaN", y: 2 }, fingerprint: "v" });
    expect(decodeURIComponent(hash)).toContain('["y",2]');
    expect(decodeURIComponent(hash)).not.toContain('"x"');
    expect(hash).not.toMatch(/seed|grid/i);
    expect(parseResultLink(hash).values).toEqual({ y: 2 });
  });

  it("returns null for routes that are not a published model", () => {
    expect(parseResultLink("#/published")).toBeNull();
    expect(parseResultLink("#model/m1")).toBeNull();
    expect(parseResultLink("")).toBeNull();
  });

  it("treats a malformed settings payload as no values rather than an error", () => {
    const parsed = parseResultLink("#/published/m1?p=not-json&v=1");
    expect(parsed).toEqual({ modelId: "m1", values: {}, experimentId: null, fingerprint: "1" });
  });

  it("reconciles shared values: clamps to release bounds, drops and reports unknown paths", () => {
    const resolved = [
      { path: "servers", displayLabel: "Servers", min: 1, max: 5, currentValue: 3 },
      { path: "queueCapacity", displayLabel: "Queue space", currentValue: Infinity, type: "queueCapacity" },
    ];
    const out = resolveSharedValues(resolved, { servers: 99, queueCapacity: 0, removed: 4 });
    expect(out.values).toEqual({ servers: "5", queueCapacity: "1" });
    expect(out.unknown).toEqual(["removed"]);
    expect(out.applied.map(entry => entry.label)).toEqual(["Queue space", "Servers"]);
  });

  it("flags links made on a different build than the one opening them", () => {
    expect(isLinkBuildMismatch("6.9.0", "7.0.0")).toBe(true);
    expect(isLinkBuildMismatch("7.0.0", "7.0.0")).toBe(false);
    expect(isLinkBuildMismatch(null, "7.0.0")).toBe(false);
    expect(isLinkBuildMismatch("", "7.0.0")).toBe(false);
  });
});
