import { useEffect, useState } from "react";
import { Btn, CommitInput, SH, InfoBox, Empty } from "../shared/components.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";
import { SECTION_COLORS } from "../shared/tokens.js";
import { downloadJsonFile } from "../shared/utils.js";
import { SectionComponentPanel } from "./SectionComponentPanel.jsx";
import { componentFileName, extractSectionComponent, readSectionComponent } from "../../model/sectionComponent.js";

const SANS = "Inter,'Segoe UI',Arial,sans-serif";

const PRESET_COLORS = SECTION_COLORS;

function ColorSwatch({ color, selected, onClick }) {
  const { C } = useTheme();
  return (
    <button
      type="button"
      onClick={onClick}
      title={color}
      style={{
        width: 20, height: 20, borderRadius: "50%",
        background: color, border: `2px solid ${selected ? C.text : "transparent"}`,
        cursor: "pointer", flexShrink: 0, padding: 0,
        boxShadow: selected ? `0 0 0 1px ${C.bg}` : "none",
      }}
    />
  );
}

function MemberRow({ label, id, inSection, onToggleMember }) {
  const { C, FONT } = useTheme();
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0" }}>
      <input
        type="checkbox"
        id={`member-${id}`}
        checked={inSection}
        onChange={() => onToggleMember(id)}
        style={{ cursor: "pointer", flexShrink: 0 }}
      />
      <label htmlFor={`member-${id}`} style={{ flex: 1, fontSize: 11, color: C.text, fontFamily: FONT, cursor: "pointer" }}>
        {label}
      </label>
    </div>
  );
}

const DESCRIPTION_MAX = 500;

const SectionEditor = ({ sections = [], queues = [], entityTypes = [], bEvents = [], cEvents = [], onChange, model, onInsertComponent }) => {
  const { C, FONT } = useTheme();
  const [expandedIds, setExpandedIds] = useState(new Set());
  const [incoming, setIncoming] = useState(null);   // a saved section waiting to be reviewed
  const [note, setNote] = useState("");
  const [library, setLibrary] = useState([]);       // ready-made sections, loaded when this page can add them
  useEffect(() => {
    if (!onInsertComponent) return undefined;
    let live = true;
    Promise.all([import("../../library/sectionComponents.js"), import("../../library/patternSections.js")])
      .then(([a, b]) => { if (live) setLibrary([...a.SECTION_LIBRARY, ...b.PATTERN_SECTION_LIBRARY]); }).catch(() => {});
    return () => { live = false; };
  }, [onInsertComponent]);

  const saveAsComponent = (sectionId) => {
    try { const c = extractSectionComponent(model, sectionId); downloadJsonFile(c, componentFileName(c)); setNote(`Saved "${c.name}" as a file. Use "Add from a saved section" in any model to bring it in.`); }
    catch (e) { setNote(e.message); }
  };
  const openFile = async (file) => {
    if (!file) return;
    try {
      const { component, error } = readSectionComponent(JSON.parse(await file.text()));
      if (error) { setNote(error); return; }
      setNote(""); setIncoming(component);
    } catch { setNote("That file could not be read as a saved section."); }
  };

  const toggleExpand = (id) => setExpandedIds(prev => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n;
  });

  const add = () => {
    const id = "sec_" + Date.now();
    const usedColors = sections.map(s => s.color);
    const color = PRESET_COLORS.find(c => !usedColors.includes(c)) || PRESET_COLORS[sections.length % PRESET_COLORS.length];
    onChange([...sections, { id, name: "", description: "", color, memberIds: [] }]);
    setExpandedIds(prev => new Set([...prev, id]));
  };

  const upd = (i, patch) => {
    const n = [...sections]; n[i] = { ...n[i], ...patch }; onChange(n);
  };

  const rem = (i) => onChange(sections.filter((_, idx) => idx !== i));

  const toggleMember = (i, elemId) => {
    const s = sections[i];
    const inSection = s.memberIds.includes(elemId);
    // An element belongs to at most one section: ticking it here moves it out of any other.
    onChange(sections.map((sec, idx) => {
      if (idx === i) return { ...sec, memberIds: inSection ? sec.memberIds.filter(x => x !== elemId) : [...sec.memberIds, elemId] };
      return sec.memberIds.includes(elemId) && !inSection ? { ...sec, memberIds: sec.memberIds.filter(x => x !== elemId) } : sec;
    }));
  };

  const allElements = [
    ...queues.map(q => ({ id: q.id, label: q.name || q.id, kind: "queue" })),
    ...entityTypes.map(e => ({ id: e.id, label: e.name || e.id, kind: "entity" })),
    ...bEvents.map(e => ({ id: e.id, label: e.name || e.id, kind: "b-event" })),
    ...cEvents.map(e => ({ id: e.id, label: e.name || e.id, kind: "c-event" })),
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div>
          <div style={{ fontSize: 18, fontWeight: 700, color: C.text, fontFamily: SANS }}>Sections</div>
          <div style={{ fontSize: 12, color: C.muted, fontFamily: SANS, marginTop: 2 }}>
            {sections.length > 0 ? `${sections.length} section${sections.length !== 1 ? "s" : ""}` : "Group queues, events, and entities into named swimlanes"}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {onInsertComponent && model && library.length > 0 && (
            <select aria-label="Ready-made sections" value="" onChange={e => { const hit = library.find(x => x.id === e.target.value); if (hit) { setNote(""); setIncoming(hit.component); } }}
              style={{ background: "transparent", border: `1px solid ${C.border}`, borderRadius: 6, padding: "6px 8px", fontSize: 12, color: C.text, fontFamily: FONT }}>
              <option value="">Ready-made sections…</option>
              {[...new Set(library.map(x => x.group))].map(g => (
                <optgroup key={g} label={g}>{library.filter(x => x.group === g).map(x => <option key={x.id} value={x.id}>{x.component.name}</option>)}</optgroup>
              ))}
            </select>
          )}
          {onInsertComponent && model && (
            <label style={{ display: "inline-flex" }}>
              <input type="file" accept=".json,application/json" aria-label="Add from a saved section" style={{ display: "none" }}
                onChange={e => { openFile(e.target.files?.[0]); e.target.value = ""; }} />
              <span style={{ cursor: "pointer", border: `1px solid ${C.border}`, borderRadius: 6, padding: "6px 12px", fontSize: 12, color: C.text, fontFamily: FONT }}>Add from a saved section</span>
            </label>
          )}
          <Btn variant="primary" onClick={add}>+ Add Section</Btn>
        </div>
      </div>
      {note && <div role="status" style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>{note}</div>}
      {incoming && model && onInsertComponent && (
        <SectionComponentPanel model={model} component={incoming} onCancel={() => setIncoming(null)}
          onAdd={(patch, report) => { onInsertComponent(patch); setIncoming(null); setNote(`Added "${patch.sections[patch.sections.length - 1].name}" (${Object.values(report.added).reduce((a, b) => a + b, 0)} items).`); }} />
      )}
      <InfoBox color={C.accent}>
        Group related queues, events, and entity types into named sections. Sections appear as coloured swimlanes in the visual
        designer and as filter tabs in each editor.
      </InfoBox>
      {sections.length === 0 && (
        <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, padding: "40px 24px", textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
          <div style={{ fontSize: 32, lineHeight: 1 }}>📋</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: C.text, fontFamily: SANS }}>No sections yet</div>
          <div style={{ fontSize: 13, color: C.muted, fontFamily: SANS, lineHeight: 1.6, maxWidth: 380 }}>
            Group queues, events, and entity types into named sections — they appear as swimlanes in the canvas and filter tabs in each editor.
          </div>
          <Btn variant="primary" onClick={add}>Add first section</Btn>
        </div>
      )}
      {sections.map((s, i) => {
        const isExpanded = expandedIds.has(s.id);
        const memberCount = s.memberIds.length;
        const otherSection = (elemId) => sections.find((o, idx) => idx !== i && o.memberIds.includes(elemId));
        return (
          <div key={s.id} style={{
            background: C.bg, border: `1px solid ${s.color}44`,
            borderLeft: `3px solid ${s.color}`, borderRadius: 6, padding: 12,
            display: "flex", flexDirection: "column", gap: isExpanded ? 10 : 0,
          }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button
                onClick={() => toggleExpand(s.id)}
                style={{ background: "none", border: "none", cursor: "pointer", padding: "2px 3px", color: isExpanded ? s.color : C.muted, fontFamily: FONT, fontSize: 11, lineHeight: 1, flexShrink: 0 }}
              >{isExpanded ? "▾" : "▸"}</button>
              <div style={{ width: 14, height: 14, borderRadius: "50%", background: s.color, flexShrink: 0 }} />
              <CommitInput
                value={s.name || ""}
                onCommit={v => { if (v !== (s.name || "")) upd(i, { name: v }); }}
                placeholder="Section name"
                style={{ flex: 1, minWidth: 120, background: "transparent", border: `1px solid ${s.color}55`, borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 12, padding: "5px 8px" }}
              />
              {!isExpanded && (
                <span style={{ fontSize: 10, color: C.muted, fontFamily: FONT, background: `${C.border}30`, borderRadius: 3, padding: "2px 6px" }}>
                  {memberCount} member{memberCount !== 1 ? "s" : ""}
                </span>
              )}
              {model && <Btn small variant="ghost" ariaLabel={`Save section ${s.name || i + 1} as a file`} onClick={() => saveAsComponent(s.id)}>Save as component</Btn>}
              <Btn small variant="danger" ariaLabel={`Remove section ${s.name || i + 1}`} onClick={() => rem(i)}>✕</Btn>
            </div>

            {isExpanded && <>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700 }}>DESCRIPTION</span>
                <CommitInput
                  multiline
                  rows={2}
                  ariaLabel={`Description for section ${s.name || i + 1}`}
                  value={s.description || ""}
                  maxLength={DESCRIPTION_MAX}
                  onCommit={v => { if (v !== (s.description || "")) upd(i, { description: v.slice(0, DESCRIPTION_MAX) }); }}
                  placeholder="What happens in this section, in a sentence or two"
                  style={{ background: "transparent", border: `1px solid ${s.color}55`, borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 12, padding: "5px 8px", minHeight: 52, resize: "vertical" }}
                />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700 }}>COLOUR</span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {PRESET_COLORS.map(c => (
                    <ColorSwatch key={c} color={c} selected={s.color === c} onClick={() => upd(i, { color: c })} />
                  ))}
                  <input
                    type="color"
                    value={s.color || PRESET_COLORS[0]}
                    onChange={e => upd(i, { color: e.target.value })}
                    title="Custom colour"
                    style={{ width: 20, height: 20, borderRadius: "50%", border: "none", padding: 0, cursor: "pointer", background: "none" }}
                  />
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700 }}>
                  MEMBERS — {memberCount} assigned
                </span>
                {allElements.length === 0 && (
                  <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>No queues or entity types defined yet.</div>
                )}
                {["queue", "entity", "b-event", "c-event"].map(kind => {
                  const group = allElements.filter(e => e.kind === kind);
                  if (!group.length) return null;
                  const kindLabel = { queue: "Queues", entity: "Entity Types", "b-event": "B-Events", "c-event": "C-Events" }[kind];
                  return (
                    <div key={kind} style={{ marginBottom: 6 }}>
                      <div style={{ fontSize: 9, color: C.muted, fontFamily: FONT, fontWeight: 700, letterSpacing: 1, marginBottom: 3 }}>
                        {kindLabel.toUpperCase()}
                      </div>
                      {group.map(elem => (
                        <MemberRow
                          key={elem.id}
                          id={elem.id}
                          label={otherSection(elem.id) ? `${elem.label} (currently in ${otherSection(elem.id).name || "another section"})` : elem.label}
                          inSection={s.memberIds.includes(elem.id)}
                          onToggleMember={(id) => toggleMember(i, id)}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
            </>}
          </div>
        );
      })}
    </div>
  );
};

export { SectionEditor };
