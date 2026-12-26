import { useMemo, useState } from "react";
import { Btn, InfoBox } from "../shared/components.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";
import { addSectionComponent, defaultLinkChoices, linkKey, memberClashes, memberKey } from "../../model/sectionComponent.js";

const FIELD = { queue: "queues", entityType: "entityTypes", stateVariable: "stateVariables", containerType: "containerTypes" };
const KIND_LABEL = { queue: "Queue", entityType: "Entity type", stateVariable: "State variable", containerType: "Container type", event: "Event" };

// Review step for adding a saved section to the open model: what comes with it, what it
// connects to, what gets renamed, and what still needs connecting. Nothing changes until Add.
export function SectionComponentPanel({ model, component, onAdd, onCancel }) {
  const { C, FONT } = useTheme();
  const [choices, setChoices] = useState(() => defaultLinkChoices(model, component));
  const result = useMemo(() => addSectionComponent(model, component, choices), [model, component, choices]);
  const { report, patch } = result;
  const sel = { background: "transparent", border: `1px solid ${C.border}`, borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 11, padding: "3px 6px" };
  const txt = { fontSize: 11, color: C.muted, fontFamily: FONT, lineHeight: 1.5 };
  const counts = [["queues", "queue"], ["entityTypes", "entity type"], ["bEvents", "B-event"], ["cEvents", "C-event"]]
    .map(([f, w]) => [(component.elements[f] || []).length, w]).filter(([n]) => n)
    .map(([n, w]) => `${n} ${w}${n === 1 ? "" : "s"}`).join(", ");

  const clashes = useMemo(() => memberClashes(model, component), [model, component]);
  const setChoice = (l, value) => setChoices(prev => ({ ...prev, [linkKey(l)]: value }));
  const optionsFor = (l) => (l.kind === "event"
    ? [...(model.bEvents || []), ...(model.cEvents || [])].map(e => ({ value: `existing:${e.id}`, label: `Continue in ${e.name}` }))
    : (model[FIELD[l.kind]] || []).map(e => ({ value: `existing:${e.name}`, label: `Use ${e.name}` })));
  const current = (l) => { const c = choices[linkKey(l)] || {}; return c.use === "existing" ? `existing:${l.kind === "event" ? c.id : c.name}` : c.use || "none"; };
  const onPick = (l, v) => {
    if (v === "copy" || v === "none") return setChoice(l, { use: v });
    const key = v.slice("existing:".length);
    if (l.kind === "event") setChoice(l, { use: "existing", id: key });
    else setChoice(l, { use: "existing", name: key });
  };

  return (
    <div role="dialog" aria-label="Add a saved section" style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: C.text, fontFamily: FONT }}>Add the saved section "{component.name}"</div>
      {component.description && <div style={txt}>{component.description}</div>}
      {(component.source || component.assumptions) && (
        <div style={txt}>
          {component.source && <><strong>Source:</strong> {component.source} </>}
          {component.assumptions && <><strong>Assumed, not validated:</strong> {component.assumptions}</>}
        </div>
      )}
      <div style={txt}>Comes with: {counts}.{component.sourceModel ? ` Saved from "${component.sourceModel}".` : ""} It is copied into this model, so changing it later never changes the model it came from, and nothing in this model is altered by adding it.</div>

      {(component.links || []).length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ ...txt, fontWeight: 700 }}>What it connects to</span>
          {component.links.map(l => (
            <div key={linkKey(l)} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ ...txt, minWidth: 190 }}>{KIND_LABEL[l.kind]}: <strong style={{ color: C.text }}>{l.name}</strong></span>
              <select aria-label={`How to handle ${l.name}`} value={current(l)} onChange={e => onPick(l, e.target.value)} style={sel}>
                {l.kind === "event" ? <option value="none">Choose where it continues…</option> : <option value="copy">Add a copy of {l.name}</option>}
                {optionsFor(l).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          ))}
        </div>
      )}

      {clashes.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ ...txt, fontWeight: 700 }}>Already in this model</span>
          {clashes.map(c => (
            <div key={memberKey(c.field, c.name)} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ ...txt, minWidth: 190 }}><strong style={{ color: C.text }}>{c.name}</strong> {c.identical ? "(same definition)" : "(a different definition)"}{c.owned ? ", in another section" : ""}</span>
              <select aria-label={`How to handle ${c.name} already in the model`} value={(choices[memberKey(c.field, c.name)] || {}).use || "rename"}
                onChange={e => setChoices(prev => ({ ...prev, [memberKey(c.field, c.name)]: { use: e.target.value } }))} style={sel}>
                <option value="existing">Use the one already here</option>
                <option value="rename">Add this one as well, renamed</option>
              </select>
            </div>
          ))}
        </div>
      )}
      {report.renamed.length > 0 && (
        <div style={txt}><strong>Renamed because the names are already used here:</strong> {report.renamed.map(r => `${r.from} → ${r.to}`).join("; ")}. References inside the section follow the new names.</div>
      )}
      {(component.feeds || []).length > 0 && (
        <div style={txt}><strong>Connect it up afterwards.</strong> {component.feeds.map(f => `In the model it came from, ${f.from.join(" and ")} fed ${f.queue}`).join(". ")}. Nothing feeds it here until you do.</div>
      )}
      {report.blockers.length > 0 && <InfoBox color={C.amber}>{report.blockers.join(" ")}</InfoBox>}
      {report.blockers.length === 0 && report.problems.length > 0 && (
        <InfoBox color={C.amber}>After adding, the model checker will flag: {report.problems.join(" ")} You can add it now and fix these next.</InfoBox>
      )}

      <div style={{ display: "flex", gap: 8 }}>
        <Btn variant="primary" disabled={!patch} onClick={() => onAdd(patch, report)}>Add section</Btn>
        <Btn variant="ghost" onClick={onCancel}>Cancel</Btn>
      </div>
    </div>
  );
}
