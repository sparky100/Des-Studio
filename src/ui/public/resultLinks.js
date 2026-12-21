// ui/public/resultLinks.js — encode/decode a published model's settings link.
//
// ADR-027: a result link carries SETTINGS ONLY — exposed parameter values
// keyed by parameter path, an experiment id when the sender was looking at
// one, and the build fingerprint the link was made on. It never carries
// results, a sweep grid, the seed (the release fixes run settings) or UI
// state. Opening a link shows the settings and baseline and re-runs only on
// an explicit click.
import { clampExposedValue } from "../../engine/exposed-params.js";

export const BUILD_FINGERPRINT = import.meta.env?.VITE_APP_VERSION
  ? String(import.meta.env.VITE_APP_VERSION)
  : "dev";

/**
 * Build the hash route for a result link. Values are keyed by parameter path.
 * @param {{ modelId?: string, values?: Record<string, string|number>, experimentId?: string|null, fingerprint?: string }} [options]
 */
export function encodeResultLink({ modelId = "", values = {}, experimentId = null, fingerprint = BUILD_FINGERPRINT } = {}) {
  const entries = [];
  for (const path of Object.keys(values || {}).sort()) {
    const value = Number(values[path]);
    if (!Number.isFinite(value)) continue;
    entries.push([path, value]);
  }
  const params = new URLSearchParams();
  if (entries.length) params.set("p", JSON.stringify(entries));
  if (experimentId) params.set("e", String(experimentId));
  if (fingerprint) params.set("v", String(fingerprint));
  const query = params.toString();
  return `#/published/${encodeURIComponent(String(modelId || ""))}${query ? `?${query}` : ""}`;
}

/**
 * Parse a location hash into a published-model route plus its shared
 * settings. Returns null when the hash is not a published model route.
 * Malformed settings are ignored — the page still opens normally.
 * @param {string} hash
 */
export function parseResultLink(hash) {
  const text = String(hash || "").replace(/^#/, "");
  const queryIndex = text.indexOf("?");
  const pathPart = queryIndex >= 0 ? text.slice(0, queryIndex) : text;
  const query = queryIndex >= 0 ? text.slice(queryIndex + 1) : "";
  const route = pathPart.match(/^\/published\/([^/]+)\/?$/);
  if (!route) return null;

  let modelId = route[1];
  try { modelId = decodeURIComponent(route[1]); } catch { /* keep raw */ }

  const params = new URLSearchParams(query);
  /** @type {Record<string, number>} */
  const values = {};
  const raw = params.get("p");
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      const pairs = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === "object" ? Object.entries(parsed) : []);
      for (const pair of pairs) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const [path, value] = pair;
        if (typeof path !== "string" || !path) continue;
        const numeric = Number(value);
        if (Number.isFinite(numeric)) values[path] = numeric;
      }
    } catch {
      // A malformed settings payload is ignored, not an error page.
    }
  }
  return {
    modelId,
    values,
    experimentId: params.get("e") || null,
    fingerprint: params.get("v") || null,
  };
}

/**
 * Reconcile shared parameter values against the release's resolved exposed
 * parameters. Unknown paths are dropped and reported; known values are
 * clamped to the release's min/max and returned as input-string values.
 * @param {any[]} resolvedParams
 * @param {Record<string, number|string>} rawValues
 */
export function resolveSharedValues(resolvedParams = [], rawValues = {}) {
  const byPath = new Map(resolvedParams.map(param => [param.path, param]));
  /** @type {Record<string, string>} */
  const values = {};
  const applied = [];
  const unknown = [];
  for (const [path, raw] of Object.entries(rawValues || {})) {
    const param = byPath.get(path);
    if (!param) { unknown.push(path); continue; }
    const clamped = clampExposedValue(param, Number(raw));
    if (!Number.isFinite(clamped)) { unknown.push(path); continue; }
    values[path] = String(clamped);
    applied.push({
      path,
      label: param.displayLabel || param.businessLabel || param.label || path,
      value: clamped,
      base: param.currentValue,
    });
  }
  applied.sort((a, b) => a.label.localeCompare(b.label));
  return { values, applied, unknown };
}

/**
 * True when a link was made on a different build than the one opening it.
 * @param {string|null|undefined} linkFingerprint
 * @param {string} [currentFingerprint]
 */
export function isLinkBuildMismatch(linkFingerprint, currentFingerprint = BUILD_FINGERPRINT) {
  return Boolean(linkFingerprint) && Boolean(currentFingerprint) && linkFingerprint !== currentFingerprint;
}
