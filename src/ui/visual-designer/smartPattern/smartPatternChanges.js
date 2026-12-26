// Smart pattern: a plain-words list of what a proposed model changes.
//
// Compares the model as it is with the model the AI proposed, element by element (matched by id,
// then name), and says what is added, changed and removed. Fields are named the way a modeller
// would say them ("weekly shifts", "breakdowns"), not by their stored names.

const SECTIONS = [
  { key: "entityTypes", label: (item) => (item?.role === "server" ? "staff" : "customer type") },
  { key: "queues", label: () => "waiting area" },
  { key: "bEvents", label: (item) => (/\bARRIVE\(/i.test(JSON.stringify(item?.effect || [])) ? "arrivals" : "timed event") },
  { key: "cEvents", label: () => "rule" },
  { key: "stateVariables", label: () => "model data" },
];

// Stored field -> the words used for it. Fields with the same words are reported once.
const FIELD_WORDS = [
  [/^(schedulePattern|shiftSchedule|shiftBehavior)$/, "shifts"],
  [/^(mtbf|mttr|failure)/i, "breakdowns"],
  [/^(renege)/i, "giving up"],
  [/^(balk)/i, "turning people away"],
  [/^(probabilisticRouting|routing|defaultQueueName)$/, "routes"],
  [/^(count)$/, "how many"],
  [/^(skills|skillProfiles)$/, "skills"],
  [/^(effect)$/, "what it does"],
  [/^(condition)$/, "when it starts"],
  [/^(schedules|cSchedules|scheduledTime)$/, "timing"],
  [/^(capacity|maxLength|discipline)$/, "queue limits"],
  [/^(turnaround)/i, "turnaround"],
];

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const keyOf = (item = {}) => item.id || item.name || stable(item);
const nameOf = (item = {}) => item.name || item.id || "(unnamed)";

function wordsFor(field) {
  for (const [pattern, words] of FIELD_WORDS) if (pattern.test(field)) return words;
  return field;
}

function changedWords(before = {}, after = {}) {
  const fields = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const words = [];
  for (const field of fields) {
    if (field === "id") continue;
    if (stable(before?.[field]) === stable(after?.[field])) continue;
    const w = wordsFor(field);
    if (!words.includes(w)) words.push(w);
  }
  return words;
}

/**
 * @param {Record<string, any>} before the model as it is
 * @param {Record<string, any>} after the proposed model
 * @returns {{ added: object[], changed: object[], removed: object[], model: string[], untouchedCount: number }}
 */
export function describeChanges(before = {}, after = {}) {
  const added = [];
  const changed = [];
  const removed = [];
  let untouchedCount = 0;

  for (const { key, label } of SECTIONS) {
    const was = new Map((before[key] || []).map(item => [keyOf(item), item]));
    const now = new Map((after[key] || []).map(item => [keyOf(item), item]));
    for (const [k, item] of now) {
      if (!was.has(k)) {
        added.push({ section: key, kind: label(item), name: nameOf(item), id: item.id, item });
      } else if (stable(was.get(k)) !== stable(item)) {
        changed.push({ section: key, kind: label(item), name: nameOf(item), id: item.id, what: changedWords(was.get(k), item) });
      } else {
        untouchedCount += 1;
      }
    }
    for (const [k, item] of was) {
      if (!now.has(k)) removed.push({ section: key, kind: label(item), name: nameOf(item), id: item.id, item });
    }
  }

  // Top-level settings the AI may touch (the start date shifts need, the time unit).
  const model = [];
  if ((before.epoch || "") !== (after.epoch || "")) model.push(before.epoch ? "the model start date" : "a model start date");
  if ((before.timeUnit || "") !== (after.timeUnit || "")) model.push("the time unit");

  return { added, changed, removed, model, untouchedCount };
}

/** One line per change, for the preview. */
export function changeLines(changes) {
  const lines = [];
  for (const a of changes.added) lines.push({ sign: "+", tone: "add", text: `${a.name} (${a.kind})` });
  for (const c of changes.changed) {
    lines.push({ sign: "~", tone: "change", text: `${c.name} (${c.kind}): ${c.what.length ? c.what.join(", ") : "changed"}` });
  }
  for (const r of changes.removed) lines.push({ sign: "−", tone: "remove", text: `${r.name} (${r.kind}) will be removed` });
  for (const m of changes.model) lines.push({ sign: "~", tone: "change", text: `Sets ${m}` });
  return lines;
}
