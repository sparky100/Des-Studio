// The security properties of 20261226100000_guard_des_models_owner_columns.sql,
// asserted against its source. The behaviour (an editor cannot change owner_id,
// visibility or access; the owner can) is exercised against real RLS in
// tests/integration/db/editor-role.test.js.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  new URL("../../supabase/migrations/20261226100000_guard_des_models_owner_columns.sql", import.meta.url),
  "utf8",
);
const CODE = SQL.replace(/--.*$/gm, "");

describe("des_models owner-column guard", () => {
  it("is a BEFORE UPDATE row trigger on des_models", () => {
    expect(CODE).toMatch(/create trigger trg_des_models_owner_columns\s+before update on public\.des_models\s+for each row/i);
  });

  it("restores owner_id, access and visibility for anyone who is not the owner or an admin", () => {
    expect(CODE).toMatch(/new\.owner_id\s*:=\s*old\.owner_id/i);
    expect(CODE).toMatch(/new\.access\s*:=\s*old\.access/i);
    expect(CODE).toMatch(/new\.visibility\s*:=\s*old\.visibility/i);
  });

  it("is written fail-closed (IS NOT TRUE, never a bare NOT)", () => {
    expect(CODE).toMatch(/\(old\.owner_id = \(select auth\.uid\(\)\)\) is not true/i);
    expect(CODE).toMatch(/public\.is_admin\(\(select auth\.uid\(\)\)\) is not true/i);
    expect(CODE).not.toMatch(/if\s+not\s+public\.is_admin/i);
  });

  it("leaves the service role and SECURITY DEFINER callers alone", () => {
    expect(CODE).toMatch(/current_user not in \('authenticated', 'anon'\)/i);
  });

  it("sets search_path and is not callable through the API", () => {
    expect(CODE).toMatch(/set search_path = public, pg_temp/i);
    expect(CODE).toMatch(/revoke all on function public\.guard_des_models_owner_columns\(\) from public, anon, authenticated/i);
  });
});
