// tests/db/profile-cards-migration.test.js — the security properties of the
// two profile migrations, asserted against their source (as
// publishing-hardening-migration.test.js does). The behaviour — which emails
// each user gets back, what the table returns after the policy change, anon
// refused — was exercised against a real Postgres 16 when they were written.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = name => readFileSync(
  new URL(`../../supabase/migrations/${name}`, import.meta.url),
  "utf8",
).replace(/--.*$/gm, "");

const CARDS = read("20261217090000_profile_cards.sql");
const POLICY = read("20261217090100_profiles_own_row.sql");

describe("profile cards (additive)", () => {
  it("creates no policy and drops nothing", () => {
    expect(CARDS).not.toMatch(/create policy|drop policy|drop table|alter table/i);
  });

  it("returns name, initials, colour and a gated email, never role or plan", () => {
    const returns = CARDS.match(/RETURNS TABLE \(([\s\S]*?)\)/i)[1];
    expect(returns).toMatch(/display_name/);
    expect(returns).toMatch(/email/);
    expect(returns).not.toMatch(/\b(role|plan|suspended|last_active_at|signup_at)\b/);
    expect(CARDS).toMatch(/CASE\s+WHEN p\.id = me\.uid OR me\.admin OR p\.id IN \(SELECT other FROM shared\)\s+THEN p\.email/i);
  });

  it("refuses anonymous callers", () => {
    expect(CARDS).toMatch(/REVOKE ALL ON FUNCTION public\.get_profile_cards\(uuid\[\]\) FROM PUBLIC, anon/i);
    expect(CARDS).toMatch(/REVOKE ALL ON FUNCTION public\.find_profile_id_by_email\(text\) FROM PUBLIC, anon/i);
    expect(CARDS).toMatch(/me\.uid IS NOT NULL/);
    expect(CARDS).toMatch(/auth\.uid\(\) IS NOT NULL/);
  });

  it("matches invite emails exactly, not as a pattern", () => {
    const fn = CARDS.slice(CARDS.indexOf("find_profile_id_by_email(p_email text)"));
    expect(fn).not.toMatch(/\blike\b|ilike|~/i);
    expect(fn).toMatch(/lower\(p\.email\) = lower\(btrim\(p_email\)\)/);
  });

  it("pins the search path of both SECURITY DEFINER functions", () => {
    expect(CARDS.match(/SECURITY DEFINER\s+SET search_path = public, pg_temp/g)).toHaveLength(2);
  });
});

describe("profiles closed to own row", () => {
  it("drops the read-all policy", () => {
    expect(POLICY).toMatch(/DROP POLICY IF EXISTS "profiles: authenticated users can read all" ON public\.profiles/);
  });

  it("allows only your own row or a platform admin", () => {
    const policy = POLICY.match(/CREATE POLICY[\s\S]*?;/i)[0];
    expect(policy).toMatch(/FOR SELECT/i);
    expect(policy).toMatch(/TO authenticated/i);
    expect(policy).toMatch(/\(SELECT auth\.uid\(\)\) = id/);
    expect(policy).toMatch(/public\.is_admin\(\(SELECT auth\.uid\(\)\)\)/);
    expect(policy).not.toMatch(/IS NOT NULL/i);
  });
});
