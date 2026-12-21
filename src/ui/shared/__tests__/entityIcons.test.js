import { describe, it, expect } from "vitest";
import { ENTITY_ICON_KEYS, ENTITY_ICON_LABELS, resolveEntityIconKey, iconKeyForType } from "../entityIcons.jsx";

describe("entityIcons", () => {
  it("resolves known keys and rejects unknown ones (fallback to dots)", () => {
    for (const k of ENTITY_ICON_KEYS) expect(resolveEntityIconKey(k)).toBe(k);
    expect(resolveEntityIconKey("rocket")).toBeNull();
    expect(resolveEntityIconKey(undefined)).toBeNull();
    expect(resolveEntityIconKey("__proto__")).toBeNull();
  });
  it("includes a Painter icon for workshop and artisan resources", () => {
    expect(ENTITY_ICON_KEYS).toContain("painter");
    expect(ENTITY_ICON_LABELS.painter).toBe("Painter");
    expect(resolveEntityIconKey("painter")).toBe("painter");
  });
  it("looks up a type's icon case-insensitively", () => {
    const types = [{ name: "Patient", icon: "bed" }, { name: "Nurse", role: "server" }];
    expect(iconKeyForType(types, " patient ")).toBe("bed");
    expect(iconKeyForType(types, "Nurse")).toBeNull();
    expect(iconKeyForType(types, "Nobody")).toBeNull();
  });
});
