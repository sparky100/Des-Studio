// model/sectionComponent.js — save a section as a reusable component, and add one to a model.
//
// A component is a copy of a section's queues, entity types, B-events and C-events, plus
// what it relies on outside itself. Adding one to a model only ever adds: nothing existing
// is changed or removed, and nothing stays linked to where it came from (reusable components
// proposal: sections as the unit, copies not links).
//
// Elements point at each other by name inside text (macros, conditions, routing) and by id
// (event links), so adding a component renames on a clash and rewrites both kinds of
// reference inside the component's own elements. Pure functions, no I/O, no randomness:
// the same inputs always give the same ids and names.

import { validateModel } from "../engine/validation.js";

export const COMPONENT_FORMAT = "flow-section-component";
export const COMPONENT_VERSION = 1;

const MEMBER_KINDS = [["queues", "queue"], ["entityTypes", "entity type"], ["bEvents", "B-event"], ["cEvents", "C-event"]];
// What a component can use from outside itself, and the model field that holds it.
const LINK_FIELDS = { queue: "queues", entityType: "entityTypes", stateVariable: "stateVariables", containerType: "containerTypes" };
const SKIP_KEYS = new Set(["id", "name", "description", "color"]);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const clone = (x) => JSON.parse(JSON.stringify(x));
const arr = (x) => (Array.isArray(x) ? x : []);

/** One regex that finds any of `names`, longest first, so "Patient Arrival" wins over "Patient". */
function namesRegex(names) {
  const sorted = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!sorted.length) return null;
  return new RegExp(`(?<![A-Za-z0-9_])(?:${sorted.map(esc).join("|")})(?![A-Za-z0-9_])`, "g");
}

/** Visit every string value of `value` that is not an id, name, description or colour. */
function eachText(value, fn, key = "") {
  if (typeof value === "string") { if (!SKIP_KEYS.has(key)) fn(value); return; }
  if (Array.isArray(value)) { value.forEach(v => eachText(v, fn, key)); return; }
  if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) eachText(v, fn, k);
}

function mapTexts(value, fn, key = "") {
  if (typeof value === "string") return SKIP_KEYS.has(key) ? value : fn(value);
  if (Array.isArray(value)) return value.map(v => mapTexts(v, fn, key));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapTexts(v, fn, k);
    return out;
  }
  return value;
}

const slug = (s) => String(s || "section").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "section";

// ── Save ─────────────────────────────────────────────────────────────────────

/**
 * Build a component from one section of a model.
 * @param {Record<string, any>} model
 * @param {string} sectionId
 */
export function extractSectionComponent(model, sectionId) {
  const section = arr(model.sections).find(s => s.id === sectionId);
  if (!section) throw new Error("That section no longer exists.");
  const ids = new Set(section.memberIds || []);
  const elements = {};
  for (const [field] of MEMBER_KINDS) elements[field] = clone(arr(model[field]).filter(e => ids.has(e.id)));
  const memberNames = new Set(MEMBER_KINDS.flatMap(([f]) => elements[f].map(e => e.name)));

  // Everything outside the section that the section's own text mentions.
  const outside = [];
  for (const [kind, field] of Object.entries(LINK_FIELDS)) {
    for (const e of arr(model[field])) if (!memberNames.has(e.name) && !ids.has(e.id)) outside.push({ kind, e });
  }
  const outsideEvents = [...arr(model.bEvents), ...arr(model.cEvents)].filter(e => !ids.has(e.id));
  const allNames = [...memberNames, ...outside.map(o => o.e.name)];
  const nameRe = namesRegex(allNames);
  const outsideIds = new Set(outsideEvents.map(e => e.id));
  const usedNames = new Set();
  const usedEventIds = new Set();
  const note = (text) => {
    if (nameRe) for (const m of text.matchAll(nameRe)) usedNames.add(m[0]);
    if (outsideIds.has(text)) usedEventIds.add(text);
  };
  MEMBER_KINDS.forEach(([f]) => elements[f].forEach(e => eachText(e, note)));

  // Attribute names the section's text mentions (e.g. PRIORITY(severity)), per outside entity type.
  const texts = [];
  MEMBER_KINDS.forEach(([f]) => elements[f].forEach(e => eachText(e, t => texts.push(t))));
  const mentions = (word) => texts.some(t => new RegExp(`(?<![A-Za-z0-9_])${esc(word)}(?![A-Za-z0-9_])`).test(t));
  const links = [];
  for (const { kind, e } of outside) {
    if (!usedNames.has(e.name)) continue;
    const link = { kind, name: e.name, definition: clone(e) };
    if (kind === "entityType") link.attrsUsed = arr(e.attrDefs).map(a => a.name).filter(n => n && mentions(n));
    links.push(link);
  }
  for (const e of outsideEvents) if (usedEventIds.has(e.id)) links.push({ kind: "event", name: e.name, id: e.id });

  // Who outside feeds this section: member queues mentioned by elements outside it.
  const memberQueues = elements.queues.map(q => q.name);
  const feeds = [];
  const qRe = namesRegex([...memberQueues, ...outside.map(o => o.e.name), ...[...memberNames]]);
  const outsiders = [...outsideEvents, ...arr(model.entityTypes).filter(e => !ids.has(e.id))];
  for (const q of memberQueues) {
    const from = outsiders.filter(o => { let hit = false; eachText(o, t => { if (qRe) for (const m of t.matchAll(qRe)) if (m[0] === q) hit = true; }); return hit; }).map(o => o.name);
    if (from.length) feeds.push({ queue: q, from });
  }

  const skillsUsed = arr(model.skills).filter(sk => JSON.stringify(elements).includes(JSON.stringify(sk)));

  return {
    format: COMPONENT_FORMAT,
    version: COMPONENT_VERSION,
    name: section.name || "Section",
    description: section.description || "",
    color: section.color || "",
    sourceModel: model.name || "",
    elements,
    links,
    feeds,
    skills: skillsUsed,
  };
}

export function componentFileName(component) { return `${slug(component.name)}.section.json`; }

// ── Read ─────────────────────────────────────────────────────────────────────

/** Check a parsed file is a section component. Returns { component } or { error } in plain words. */
export function readSectionComponent(parsed) {
  if (!parsed || typeof parsed !== "object" || parsed.format !== COMPONENT_FORMAT) return { error: "This file is not a saved section." };
  if (parsed.version !== COMPONENT_VERSION) return { error: "This saved section was made by a different version of Flow and cannot be added." };
  const els = parsed.elements;
  if (!els || typeof els !== "object") return { error: "This saved section has no elements." };
  let count = 0;
  for (const [f] of MEMBER_KINDS) {
    if (els[f] !== undefined && !Array.isArray(els[f])) return { error: "This saved section is damaged." };
    for (const e of arr(els[f])) {
      if (!e || typeof e.id !== "string" || typeof e.name !== "string" || !e.name.trim()) return { error: "This saved section is damaged: an element has no name." };
      count++;
    }
  }
  if (!count) return { error: "This saved section is empty." };
  for (const l of arr(parsed.links)) {
    if (!l || typeof l.name !== "string" || !(l.kind in LINK_FIELDS || l.kind === "event")) return { error: "This saved section is damaged: a connection is unreadable." };
  }
  return { component: parsed };
}

// ── Add ──────────────────────────────────────────────────────────────────────

const linkKey = (l) => `${l.kind}:${l.name}`;

/** The element in `model` that a link means by default: same kind and name. */
function sameNameIn(model, l) {
  if (l.kind === "event") {
    const e = [...arr(model.bEvents), ...arr(model.cEvents)].find(x => x.name === l.name);
    return e ? { id: e.id, name: e.name } : null;
  }
  const e = arr(model[LINK_FIELDS[l.kind]]).find(x => x.name === l.name);
  return e ? { id: e.id, name: e.name } : null;
}

// Members that can be shared rather than duplicated: a queue or entity type the model already has
// under the same name (typically because a neighbouring section brought a copy of it as a handoff).
const SHAREABLE = ["queues", "entityTypes"];
const memberKey = (field, name) => `member:${field}:${name}`;
const sameBody = (a, b) => JSON.stringify({ ...a, id: 0 }) === JSON.stringify({ ...b, id: 0 });

/** Section members the model already has by name: [{ field, name, identical, owned }]. `owned` means an existing section holds it. */
export function memberClashes(model, component) {
  const out = [];
  const owned = new Set(arr(model.sections).flatMap(s => s.memberIds || []));
  for (const field of SHAREABLE) {
    for (const e of arr(component.elements?.[field])) {
      const have = arr(model[field]).find(x => x.name === e.name);
      if (have) out.push({ field, name: e.name, identical: sameBody(have, e), owned: owned.has(have.id) });
    }
  }
  return out;
}
export { memberKey };

/** Default choice for each outside connection: use what the model already has, else bring a copy. */
export function defaultLinkChoices(model, component) {
  const out = {};
  for (const l of arr(component.links)) {
    const hit = sameNameIn(model, l);
    out[linkKey(l)] = hit ? { use: "existing", name: hit.name, id: hit.id } : (l.kind === "event" ? { use: "none" } : { use: "copy" });
  }
  // Same name and definition as a loose one the model has (a neighbouring section's handoff copy): share it.
  // One that another section owns, or a different definition: keep both, so adding a section twice still works.
  for (const c of memberClashes(model, component)) out[memberKey(c.field, c.name)] = { use: c.identical && !c.owned ? "existing" : "rename" };
  return out;
}

export { linkKey };

/**
 * Add a component to a model. Never changes what is already there.
 * @param {Record<string, any>} model
 * @param {Record<string, any>} component  a checked component (readSectionComponent)
 * @param {Record<string, {use: string, name?: string, id?: string}>} [choices]  per outside connection; see defaultLinkChoices
 * @returns {{ patch: Record<string, any>|null, report: { renamed: Array<{from: string, to: string}>, added: Record<string, number>, rewrites: number, blockers: string[], problems: string[] } }}
 */
export function addSectionComponent(model, component, choices = defaultLinkChoices(model, component)) {
  const blockers = [];
  const kinds = [...MEMBER_KINDS.map(([f]) => f), "stateVariables", "containerTypes"];
  const taken = new Set();       // lowercased names in use anywhere in the model
  const takenIds = new Set();
  for (const f of kinds) for (const e of arr(model[f])) { if (e.name) taken.add(e.name.toLowerCase()); if (e.id) takenIds.add(e.id); }
  const uniqueName = (base) => {
    if (!taken.has(base.toLowerCase())) { taken.add(base.toLowerCase()); return base; }
    for (let n = 2; ; n++) { const c = `${base} ${n}`; if (!taken.has(c.toLowerCase())) { taken.add(c.toLowerCase()); return c; } }
  };
  const uniqueId = (base) => {
    if (!takenIds.has(base)) { takenIds.add(base); return base; }
    for (let n = 2; ; n++) { const c = `${base}_${n}`; if (!takenIds.has(c)) { takenIds.add(c); return c; } }
  };

  /** old name → new name, and old id → new id, for everything the component mentions. */
  const nameMap = new Map();
  const idMap = new Map();
  const renamed = [];
  const attrProblems = [];
  const copies = { stateVariables: [], containerTypes: [], queues: [], entityTypes: [] };   // outside definitions brought along
  const additions = { stateVariables: [], containerTypes: [], queues: [], entityTypes: [], bEvents: [], cEvents: [] };

  // 1. Outside connections: use what the model has, or bring a copy.
  for (const l of arr(component.links)) {
    const c = choices[linkKey(l)] || { use: l.kind === "event" ? "none" : "copy" };
    if (l.kind === "event") {
      const target = c.use === "existing" ? [...arr(model.bEvents), ...arr(model.cEvents)].find(e => e.id === c.id) : null;
      if (!target) { blockers.push(`Choose where this section continues: "${l.name}".`); continue; }
      if (l.id) idMap.set(l.id, target.id);
      nameMap.set(l.name, target.name);
      continue;
    }
    const field = LINK_FIELDS[l.kind];
    if (c.use === "existing") {
      const target = arr(model[field]).find(e => e.name === c.name);
      if (!target) { blockers.push(`"${c.name || l.name}" is not in this model.`); continue; }
      nameMap.set(l.name, target.name);
      const have = new Set(arr(target.attrDefs).map(a => a.name));
      for (const a of arr(l.attrsUsed)) if (!have.has(a)) attrProblems.push(`The section uses "${a}", which ${target.name} does not have. Add it to ${target.name}.`);
    } else {
      if (!l.definition) { blockers.push(`"${l.name}" has no definition to copy.`); continue; }
      const def = clone(l.definition);
      const newName = uniqueName(l.name);
      nameMap.set(l.name, newName);
      if (newName !== l.name) renamed.push({ from: l.name, to: newName });
      if (def.id) { const nid = uniqueId(def.id); idMap.set(def.id, nid); def.id = nid; }
      def.name = newName;
      copies[field].push(def);
    }
  }

  // 2. The section's own elements. A queue or entity type the model already has can be shared instead.
  const members = {};
  let shared = 0;
  const adopted = [];          // loose elements the model already had, which this section now owns
  for (const [f] of MEMBER_KINDS) {
    members[f] = clone(arr(component.elements[f]));
    if (SHAREABLE.includes(f)) {
      members[f] = members[f].filter(e => {
        const have = arr(model[f]).find(x => x.name === e.name);
        if (!have || choices[memberKey(f, e.name)]?.use !== "existing") return true;
        nameMap.set(e.name, have.name); idMap.set(e.id, have.id); adopted.push(have.id); shared++;
        return false;
      });
    }
    for (const e of members[f]) {
      const newName = uniqueName(e.name);
      nameMap.set(e.name, newName);
      if (newName !== e.name) renamed.push({ from: e.name, to: newName });
      const nid = uniqueId(e.id);
      idMap.set(e.id, nid);
    }
  }

  // 3. Rewrite references inside everything being added, in one pass.
  const re = namesRegex([...nameMap.keys()]);
  let rewrites = 0;
  const fix = (text) => {
    if (idMap.has(text)) { rewrites++; return idMap.get(text); }
    if (!re) return text;
    return text.replace(re, (m) => { const to = nameMap.get(m) ?? m; if (to !== m) rewrites++; return to; });
  };
  const finish = (e) => {
    const out = mapTexts(e, fix);
    out.id = idMap.get(e.id) ?? e.id;
    out.name = nameMap.get(e.name) ?? e.name;
    if (e.description !== undefined) out.description = e.description;
    return out;
  };
  const added = {};
  const patch = {};
  for (const f of Object.keys(copies)) additions[f].push(...copies[f].map(finish));
  for (const [f] of MEMBER_KINDS) { added[f] = members[f].length; additions[f].push(...members[f].map(finish)); }
  for (const f of kinds) {
    if (additions[f].length) patch[f] = [...arr(model[f]), ...additions[f]];
  }
  added.copiedConnections = Object.values(copies).reduce((n, c) => n + c.length, 0);

  // 4. The section itself.
  const sections = arr(model.sections);
  const secNames = new Set(sections.map(s => (s.name || "").toLowerCase()));
  let secName = component.name || "Section";
  for (let n = 2; secNames.has(secName.toLowerCase()); n++) secName = `${component.name || "Section"} ${n}`;
  const secIds = new Set(sections.map(s => s.id));
  let secId = `sec_${slug(secName).replace(/-/g, "_")}`;
  for (let n = 2; secIds.has(secId); n++) secId = `sec_${slug(secName).replace(/-/g, "_")}_${n}`;
  const memberIds = [...MEMBER_KINDS.flatMap(([f]) => members[f].map(e => idMap.get(e.id))), ...adopted];
  added.sharedWithModel = shared;
  patch.sections = [...sections, { id: secId, name: secName, color: component.color || "#888888", description: component.description || "", memberIds }];
  if (secName !== component.name) renamed.push({ from: component.name, to: secName });

  const skills = arr(component.skills).filter(s => !arr(model.skills).includes(s));
  if (skills.length) patch.skills = [...arr(model.skills), ...skills];

  // 5. What is wrong with the model after adding that was not wrong before. Shown, never blocking:
  // a section whose feeder lives outside it always starts out unconnected, and the person fixes that next.
  const problems = [...attrProblems];
  if (!blockers.length) {
    try {
      const count = (list) => list.reduce((m, x) => m.set(x.code, [...(m.get(x.code) || []), x.message]), new Map());
      const before = count(validateModel(model).errors);
      for (const [code, msgs] of count(validateModel({ ...model, ...patch }).errors)) {
        const extra = msgs.length - (before.get(code)?.length || 0);
        if (extra > 0) problems.push(...msgs.slice(-extra));
      }
    } catch { /* if validation itself fails that is not this component's doing; the model editor will say */ }
  }

  return { patch: blockers.length ? null : patch, report: { renamed, added, rewrites, blockers, problems } };
}
