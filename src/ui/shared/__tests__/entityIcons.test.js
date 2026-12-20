import { describe, it, expect } from "vitest";
import { ENTITY_ICON_KEYS, resolveEntityIconKey, iconKeyForType } from "../entityIcons.jsx";

describe("entityIcons", () => {
  it("resolves known keys and rejects unknown ones (fallback to dots)", () => {
    for (const k of ENTITY_ICON_KEYS) expect(resolveEntityIconKey(k)).toBe(k);
    expect(resolveEntityIconKey("rocket")).toBeNull();
    expect(resolveEntityIconKey(undefined)).toBeNull();
    expect(resolveEntityIconKey("__proto__")).toBeNull();
  });
  it("looks up a type's icon case-insensitively", () => {
    const types = [{ name: "Patient", icon: "bed" }, { name: "Nurse", role: "server" }];
    expect(iconKeyForType(types, " patient ")).toBe("bed");
    expect(iconKeyForType(types, "Nurse")).toBeNull();
    expect(iconKeyForType(types, "Nobody")).toBeNull();
  });
});
