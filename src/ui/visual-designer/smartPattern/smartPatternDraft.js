// Smart pattern: turn what the user said into a proposed model, using the same AI path as Describe.
//
// It reuses Describe's instructions (the full schema guide), its message builder, its tidy-up of
// the AI's reply and the model-rule retry loop. What is different: it asks for the smallest
// change, may be told which card the user selected, and never asks the user to confirm in
// words (the preview is the confirmation).

import { callModelBuilder, streamModelBuilder } from "../../../llm/apiClient.js";
import { buildModelBuilderSystemPrompt, buildModelBuilderUserMessage } from "../../../llm/model-builder-prompts.js";
import { unwrapProposedModel, sanitiseRawModel } from "../../editors/AiGeneratedModelPanel.jsx";
import { validateModel } from "../../../engine/validation.js";

export const SMART_PATTERN_ID = "smart-pattern";
const MAX_MODEL_RETRIES = 2;
const MAX_MISSING_RETRIES = 1;

export const SMART_RULES = [
  "Make the smallest change that does what I ask.",
  "Keep every other element, name, id and number exactly as it is. Do not rename, reorder or remove anything I did not mention.",
  "If staff need weekly shifts and the model has no epoch, set one that starts on a Monday at 00:00.",
  "If you need a number I haven't given (how many people, how often, how long), ask one short question and set intent to \"clarify\". Otherwise do not ask me to confirm: respond with intent \"refine\" and the complete proposedModel.",
].join(" ");

const TYPE_WORDS = { source: "arrivals", queue: "waiting area", activity: "activity", sink: "exit", container: "container" };

/** A sentence telling the AI which card the user has selected, or "" when nothing is. */
export function anchorNote(anchor) {
  if (!anchor?.label) return "";
  const kind = TYPE_WORDS[anchor.type] || "card";
  return `The user has selected the ${kind} "${anchor.label}" on the diagram. Their request is about it unless they say otherwise.`;
}

const defaultClient = {
  system: () => buildModelBuilderSystemPrompt(),
  stream: (system, messages) => streamModelBuilder(system, messages, { onToken: () => {}, onError: () => {} }),
  call: (system, messages) => callModelBuilder(system, messages, () => {}, () => {}),
};

const wire = (turns = []) =>
  turns.filter(t => t && (t.role === "user" || t.role === "assistant")).slice(-20)
    .map(t => ({ role: t.role, content: t.wireContent ?? t.content }));

const asText = (v) => (Array.isArray(v) ? v.filter(Boolean).join("\n") : (typeof v === "string" ? v : ""));

/**
 * @param {{ model: object, turns?: object[], text: string, anchor?: {type?: string, label?: string}|null, client?: typeof defaultClient }} args
 * @returns {Promise<
 *   | { type: "clarify", question: string }
 *   | { type: "proposal", proposal: object, explanation: string, validation: object }
 *   | { type: "error", message: string }>}
 */
export async function draftSmartChange({ model, turns = [], text, anchor = null, client = defaultClient }) {
  const system = client.system();
  const note = anchorNote(anchor);
  const userText = [text, note, SMART_RULES].filter(Boolean).join("\n\n");
  let messages = [...wire(turns), { role: "user", content: buildModelBuilderUserMessage(userText, model) }];

  let response;
  try {
    response = await client.stream(system, messages);
  } catch (err) {
    return { type: "error", message: err?.message || "The AI request failed." };
  }
  if (!response) return { type: "error", message: "The AI didn't answer. Try again." };

  if (response.intent === "clarify") {
    const question = asText(response.questions) || asText(response.explanation);
    if (question) return { type: "clarify", question };
  }

  // "confirm" asks the user to say yes in words. The preview does that job, so say yes for them.
  if (response.intent === "confirm" && !response.proposedModel) {
    messages = [...messages,
      { role: "assistant", content: JSON.stringify({ intent: "confirm", summary: response.summary || response.explanation || "", proposedModel: null }) },
      { role: "user", content: buildModelBuilderUserMessage("yes, go ahead", model) }];
    try { response = (await client.call(system, messages)) || response; } catch { /* handled below */ }
  }

  for (let i = 0; i < MAX_MISSING_RETRIES && !response.proposedModel; i++) {
    messages = [...messages,
      { role: "assistant", content: JSON.stringify({ intent: response.intent, explanation: response.explanation || null }) },
      { role: "user", content: "Your last reply had no proposedModel. Respond again with the full JSON envelope, intent \"refine\", and the complete proposedModel. Do not ask a question." }];
    try { response = (await client.call(system, messages)) || response; } catch { break; }
  }
  if (!response.proposedModel) return { type: "error", message: "The AI didn't come back with a change. Try saying it another way." };

  let proposal = unwrapProposedModel(sanitiseRawModel(response.proposedModel));
  let validation = validateModel(proposal);
  for (let i = 0; i < MAX_MODEL_RETRIES && validation.errors?.length; i++) {
    const detail = validation.errors.map(e => `[${e.code}] ${e.message}`).join("\n");
    messages = [...messages, { role: "user", content: `Fix these model errors and return the complete corrected model:\n\n${detail}` }];
    let next;
    try { next = await client.call(system, messages); } catch { break; }
    if (!next?.proposedModel) break;
    response = next;
    proposal = unwrapProposedModel(sanitiseRawModel(next.proposedModel));
    validation = validateModel(proposal);
    messages = [...messages, { role: "assistant", content: JSON.stringify({ intent: next.intent, proposedModel: next.proposedModel }) }];
  }
  return { type: "proposal", proposal, explanation: response.explanation || "", validation };
}
