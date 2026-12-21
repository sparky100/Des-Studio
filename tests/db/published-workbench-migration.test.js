// ADR-027 Phase 3 — security and contract properties of
// 20261221090000_published_workbench_snapshot.sql. As with the other
// publishing migrations, a unit test cannot run Postgres, so the SQL source is
// asserted for the properties that must not be weakened later.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  new URL("../../supabase/migrations/20261221090000_published_workbench_snapshot.sql", import.meta.url),
  "utf8"
);
const CODE = SQL.replace(/--.*$/gm, "");
const FN = CODE.match(/create or replace function public\.publish_model[\s\S]*?\$\$;/i)?.[0] || "";
const PAYLOAD = FN.match(/v_payload := jsonb_build_object\([\s\S]*?\n\s*\);/i)?.[0] || "";

describe("published workbench snapshot migration — schema", () => {
  it("adds the curation columns with safe defaults", () => {
    for (const column of ["published_scenarios", "published_experiments", "headline_metrics"]) {
      expect(CODE).toMatch(new RegExp(`${column}\\s+jsonb\\s+not null\\s+default '\\[\\]'::jsonb`, "i"));
    }
    expect(CODE).toMatch(/show_goals\s+boolean\s+not null\s+default true/i);
  });

  it("replaces the one-argument publish_model with (uuid, jsonb default null)", () => {
    expect(CODE).toMatch(/drop function if exists public\.publish_model\(uuid\)/i);
    expect(CODE).toMatch(/create or replace function public\.publish_model\(\s*p_model_id uuid,\s*p_baseline jsonb default null\s*\)/i);
  });

  it("stays owner-only, SECURITY DEFINER, with a pinned search_path and no anon grant", () => {
    expect(FN).toMatch(/security definer/i);
    expect(FN).toMatch(/set search_path = public/i);
    expect(FN).toMatch(/auth\.uid\(\) is null/i);
    expect(FN).toMatch(/m\.owner_id = auth\.uid\(\)/i);
    expect(FN).toMatch(/v\.id = pub\.released_version_id and v\.model_id = p_model_id/i);
    expect(CODE).toMatch(/revoke all on function public\.publish_model\(uuid, jsonb\) from public, anon/i);
    expect(CODE).toMatch(/grant execute on function public\.publish_model\(uuid, jsonb\) to authenticated/i);
  });
});

describe("published workbench snapshot migration — payload contract", () => {
  it("snapshots the new curated fields into the explicit payload list", () => {
    for (const field of [
      "published_scenarios", "published_experiments", "headline_metrics",
      "show_goals", "baseline_result", "engine_version",
    ]) {
      expect(PAYLOAD).toMatch(new RegExp(`'${field}'`, "i"));
    }
  });

  it("keeps the explicit model whitelist — no private metadata fields", () => {
    const whitelist = CODE.match(/WHERE key = ANY\(ARRAY\[([\s\S]*?)\]\)/)?.[1] || "";
    for (const field of ["owner_id", "access", "notes", "dataSources"]) {
      expect(whitelist).not.toContain(`'${field}'`);
    }
    expect(CODE).toContain("jsonb_build_object('dataSources', '[]'::jsonb)");
  });

  it("does not leak the raw baseline's engine_version field inside baseline_result", () => {
    expect(FN).toMatch(/v_baseline := p_baseline - 'engine_version'/i);
    expect(FN).toMatch(/v_engine_version := nullif\(btrim\(coalesce\(p_baseline->>'engine_version'/i);
  });

  it("still pins schedules with the release", () => {
    expect(FN).toMatch(/'schedules', v_schedules/i);
    expect(FN).toMatch(/released_schedules = v_schedules/i);
    expect(FN).toMatch(/for update/i);
  });
});

describe("published workbench snapshot migration — validation and caps", () => {
  it("caps the baseline at 256 KB and the whole payload at 1 MB", () => {
    expect(FN).toMatch(/c_baseline_cap\s+integer := 262144/i);
    expect(FN).toMatch(/c_payload_cap\s+integer := 1048576/i);
    expect(FN).toMatch(/octet_length\(v_baseline::text\) > c_baseline_cap/i);
    expect(FN).toMatch(/octet_length\(v_payload::text\) > c_payload_cap/i);
    expect(FN).toMatch(/if jsonb_typeof\(p_baseline\) <> 'object' or jsonb_typeof\(p_baseline->'summary'\) <> 'object'/i);
  });

  it("allowlists experiment kinds and outcome metrics", () => {
    expect(FN).toMatch(/v_allowed_kinds text\[\] := array\['range', 'sensitivity', 'scenarios', 'map'\]/i);
    expect(FN).toMatch(/v_allowed_metrics text\[\] := array\[[\s\S]*?'summary\.avgWait'[\s\S]*?'summary\.served'[\s\S]*?'summary\.totalCost'[\s\S]*?\]/i);
    expect(FN).toMatch(/not \(coalesce\(v_item->>'kind', ''\) = any\(v_allowed_kinds\)\)/i);
    expect(FN).toMatch(/not \(v_item->>'metric' = any\(v_allowed_metrics\)\)/i);
  });

  it("requires experiment paths and scenario settings to reference exposed parameters only", () => {
    expect(FN).toMatch(/select coalesce\(array_agg\(e->>'path'\), array\[\]::text\[\]\) into v_exposed_paths/i);
    expect(FN).toMatch(/if not \(v_path = any\(v_exposed_paths\)\) then\s+raise exception 'a published scenario references a setting that is not exposed/i);
    expect(FN).toMatch(/if coalesce\(v_item->>'path', ''\) = '' or not \(v_item->>'path' = any\(v_exposed_paths\)\)/i);
    expect(FN).toMatch(/a map experiment must reference two different exposed settings/i);
    expect(FN).toMatch(/jsonb_array_length\(v_item->'params'\) > 8/i);
  });

  it("checks scenario values against the exposed minimum and maximum", () => {
    expect(FN).toMatch(/v_number < v_min/i);
    expect(FN).toMatch(/v_number > v_max/i);
    expect(FN).toMatch(/'a published scenario value is not a number/i);
  });

  it("caps counts of curated items", () => {
    expect(FN).toMatch(/jsonb_array_length\(coalesce\(pub\.published_scenarios, '\[\]'::jsonb\)\) > 12/i);
    expect(FN).toMatch(/jsonb_array_length\(coalesce\(pub\.published_experiments, '\[\]'::jsonb\)\) > 10/i);
    expect(FN).toMatch(/jsonb_array_length\(coalesce\(pub\.headline_metrics, '\[\]'::jsonb\)\) > 4/i);
    expect(FN).toMatch(/char_length\(coalesce\(v_item->>'title', ''\)\) > 120/i);
    expect(FN).toMatch(/char_length\(coalesce\(v_item->>'guidance', ''\)\) > 300/i);
  });
});
