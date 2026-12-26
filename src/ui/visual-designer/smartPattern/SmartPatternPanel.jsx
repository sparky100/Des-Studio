// Smart pattern: a chat inside Draw. The user says what they want ("the nurses work Mon to Fri,
// and each consultation needs a nurse and a doctor together"), sees what would change, sees the
// result of a trial run, and applies it as one undoable step. Nothing is applied until they press
// Apply, and nothing is offered for Apply that failed its checks.

import { useEffect, useRef, useState } from "react";
import { Btn } from "../../shared/components.jsx";
import { useTheme } from "../../shared/ThemeContext.jsx";
import { draftSmartChange, anchorNote } from "./smartPatternDraft.js";
import { mergeSmartProposal } from "./smartPatternMerge.js";
import { checkProposal } from "./smartPatternTrial.js";
import { changeLines } from "./smartPatternChanges.js";
import { placeProposedModel } from "../graph-operations.js";

const EXAMPLES = [
  "Staff work Monday to Friday, 8 to 4",
  "More customers arrive in the morning than the afternoon",
  "Each service needs a nurse and a doctor together",
  "Some customers give up waiting after 15 minutes",
  "Send 70% of finished customers one way and 30% another",
  "The machine breaks down about every 10 hours and takes 30 minutes to fix",
];

const pause = () => new Promise(resolve => setTimeout(resolve, 30));

/**
 * @param {{
 *   model: Record<string, any>, canEdit: boolean, anchor?: {type?: string, label?: string}|null,
 *   onApply: (nextModel: Record<string, any>) => void, onClose: () => void,
 *   client?: object, check?: typeof checkProposal,
 * }} props
 */
export function SmartPatternPanel({ model, canEdit, anchor = null, onApply, onClose, client, check = checkProposal }) {
  const { C, FONT } = useTheme();
  const [turns, setTurns] = useState([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(null); // null | "thinking" | "checking"
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState(null);
  const scrollRef = useRef(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, busy, proposal]);

  const send = async (override) => {
    const text = String(override ?? draft).trim();
    if (!text || busy || !canEdit) return;
    const prior = turns;
    setTurns([...prior, { role: "user", content: text }]);
    setDraft("");
    setError("");
    setProposal(null);
    setBusy("thinking");
    const base = model;
    const result = await draftSmartChange({ model: base, turns: prior, text, anchor, client });
    if (result.type === "clarify") {
      setTurns(t => [...t, { role: "assistant", content: result.question, wireContent: JSON.stringify({ intent: "clarify", questions: result.question, proposedModel: null }) }]);
      setBusy(null);
      return;
    }
    if (result.type === "error") {
      setError(result.message);
      setBusy(null);
      return;
    }
    setBusy("checking");
    await pause(); // let "checking" paint before the trial run holds the page for a moment
    const merged = mergeSmartProposal(base, result.proposal);
    const findings = check(base, merged);
    setProposal({ base, merged, explanation: result.explanation, findings, lines: changeLines(findings.changes) });
    setBusy(null);
  };

  const stale = proposal && proposal.base !== model;
  const apply = () => {
    if (!proposal || proposal.findings.blocking || stale) return;
    onApply(placeProposedModel(model, proposal.merged));
    setTurns(t => [...t, { role: "system", content: "Applied. Undo is above the diagram if you change your mind." }]);
    setProposal(null);
  };

  const bubble = (turn, i) => (
    <div key={i} style={{
      alignSelf: turn.role === "user" ? "flex-end" : "stretch",
      background: turn.role === "user" ? C.accent + "22" : C.bg,
      border: `1px solid ${turn.role === "user" ? C.accent + "55" : C.border}`,
      borderRadius: 6, padding: "6px 9px", color: turn.role === "system" ? C.muted : C.text,
      fontFamily: FONT, fontSize: 12, lineHeight: 1.5, whiteSpace: "pre-wrap", maxWidth: "92%",
    }}>{turn.content}</div>
  );

  const tone = { ok: C.green, warn: C.amber, error: C.red };
  const lineColor = { add: C.green, change: C.amber, remove: C.red };
  const about = anchorNote(anchor) ? `About: ${anchor.label}` : "About: the whole model";

  return (
    <section aria-label="Smart pattern" style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, background: C.panel }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", borderBottom: `1px solid ${C.border}` }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: C.text, fontFamily: FONT, fontSize: 12, fontWeight: 700 }}>Smart pattern</div>
          <div style={{ color: C.muted, fontFamily: FONT, fontSize: 10 }}>{about}</div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close Smart pattern" style={{ background: "transparent", border: `1px solid ${C.border}`, borderRadius: 4, color: C.muted, cursor: "pointer", fontFamily: FONT, padding: "2px 7px" }}>✕</button>
      </div>

      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
        {turns.length === 0 && (
          <div style={{ color: C.muted, fontFamily: FONT, fontSize: 11, lineHeight: 1.5 }}>
            Say what you want in your own words. Flow shows what would change, runs a short trial, and only then offers Apply.
            <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
              {EXAMPLES.map(text => (
                <button key={text} type="button" disabled={!canEdit || !!busy} onClick={() => setDraft(text)}
                  style={{ textAlign: "left", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 5, color: C.text, cursor: canEdit ? "pointer" : "not-allowed", fontFamily: FONT, fontSize: 11, padding: "5px 8px" }}>
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map(bubble)}
        {busy && <div role="status" style={{ color: C.muted, fontFamily: FONT, fontSize: 11 }}>{busy === "thinking" ? "Working out the change…" : "Running a short trial of the change…"}</div>}
        {error && <div role="alert" style={{ color: C.red, fontFamily: FONT, fontSize: 11 }}>{error}</div>}

        {proposal && (
          <div aria-label="Proposed change" style={{ border: `1px solid ${C.accent}`, borderRadius: 6, background: C.bg, padding: 9, display: "flex", flexDirection: "column", gap: 8 }}>
            {proposal.explanation && <div style={{ color: C.text, fontFamily: FONT, fontSize: 11, lineHeight: 1.5 }}>{proposal.explanation}</div>}
            <div>
              <div style={{ color: C.muted, fontFamily: FONT, fontSize: 10, letterSpacing: 1.2, fontWeight: 700, marginBottom: 3 }}>WILL CHANGE</div>
              {proposal.lines.length === 0 && <div style={{ color: C.muted, fontFamily: FONT, fontSize: 11 }}>Nothing. The model would stay the same.</div>}
              {proposal.lines.map((line, i) => (
                <div key={i} style={{ color: lineColor[line.tone], fontFamily: FONT, fontSize: 11, lineHeight: 1.5 }}>{line.sign} {line.text}</div>
              ))}
              <div style={{ color: C.muted, fontFamily: FONT, fontSize: 10, marginTop: 3 }}>
                {proposal.findings.changes.untouchedCount} other part{proposal.findings.changes.untouchedCount === 1 ? "" : "s"} stay exactly as they are.
              </div>
            </div>
            <div>
              <div style={{ color: C.muted, fontFamily: FONT, fontSize: 10, letterSpacing: 1.2, fontWeight: 700, marginBottom: 3 }}>TRIAL RUN</div>
              {proposal.findings.findings.map((f, i) => (
                <div key={i} style={{ color: tone[f.level] || C.text, fontFamily: FONT, fontSize: 11, lineHeight: 1.5 }}>
                  {f.level === "ok" ? "✓" : f.level === "warn" ? "!" : "✕"} <b>{f.title}.</b> <span style={{ color: C.text }}>{f.text}</span>
                </div>
              ))}
            </div>
            {stale && <div style={{ color: C.amber, fontFamily: FONT, fontSize: 11 }}>The model changed since this was prepared. Ask again so the change fits what is there now.</div>}
            {proposal.findings.blocking && <div style={{ color: C.red, fontFamily: FONT, fontSize: 11 }}>This can't be applied as it is. Say what to change, or discard it.</div>}
            <div style={{ display: "flex", gap: 6 }}>
              <Btn small variant="primary" disabled={!canEdit || proposal.findings.blocking || stale} onClick={apply}>Apply</Btn>
              <Btn small variant="ghost" onClick={() => setProposal(null)}>Discard</Btn>
            </div>
            <div style={{ color: C.muted, fontFamily: FONT, fontSize: 10 }}>Drafted by the assistant. Check it before you rely on it.</div>
          </div>
        )}
      </div>

      <div style={{ borderTop: `1px solid ${C.border}`, padding: 8, display: "flex", gap: 6, alignItems: "flex-end" }}>
        <textarea
          aria-label="What do you want?"
          value={draft}
          rows={3}
          disabled={!canEdit || !!busy}
          placeholder={canEdit ? "What do you want?" : "You can't edit this model"}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          style={{ flex: 1, minWidth: 0, resize: "none", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 12, padding: 6 }}
        />
        <Btn small variant="primary" disabled={!draft.trim() || !canEdit || !!busy} onClick={() => send()}>Send</Btn>
      </div>
    </section>
  );
}
