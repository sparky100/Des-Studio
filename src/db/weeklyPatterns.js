// @ts-check
// db/weeklyPatterns.js — a person's own saved weekly patterns (arrivals or staffing).
// Private to the owner (RLS). Applying one copies its periods into a model.
// All functions are async and throw on error, matching db/models.js.

import { supabase } from "./supabase.js";

const COLUMNS = "id, kind, name, description, source, assumptions, default_capacity, periods, created_at, updated_at";

/**
 * Row to the shape the pattern picker uses (same as a shipped library entry).
 * @param {Record<string, any>} row
 */
export function normWeeklyPattern(row) {
  return {
    id: row.id,
    own: true,
    kind: row.kind,
    name: row.name,
    description: row.description || "",
    source: row.source || "",
    assumptions: row.assumptions || "",
    defaultCapacity: Number(row.default_capacity) || 0,
    periods: Array.isArray(row.periods) ? row.periods : [],
  };
}

/** @param {'arrivals'|'staff'} [kind] */
export async function listWeeklyPatterns(kind) {
  let q = supabase.from("weekly_patterns").select(COLUMNS).order("name", { ascending: true });
  if (kind) q = q.eq("kind", kind);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []).map(normWeeklyPattern);
}

/**
 * The owner is set by the database (the signed-in user), never by the caller.
 * @param {{ kind: 'arrivals'|'staff', name: string, description?: string, source?: string, assumptions?: string, defaultCapacity?: number, periods: Array<Record<string, any>> }} p
 */
export async function saveWeeklyPattern(p) {
  const { data, error } = await supabase
    .from("weekly_patterns")
    .insert({
      kind: p.kind,
      name: p.name.trim(),
      description: p.description?.trim() || "",
      source: p.source?.trim() || "",
      assumptions: p.assumptions?.trim() || "",
      default_capacity: Number(p.defaultCapacity) || 0,
      periods: p.periods,
    })
    .select(COLUMNS)
    .single();
  if (error) throw error;
  return normWeeklyPattern(data);
}

/** @param {string} id */
export async function deleteWeeklyPattern(id) {
  const { error } = await supabase.from("weekly_patterns").delete().eq("id", id);
  if (error) throw error;
}
