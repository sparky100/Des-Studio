import { useContext, useState } from "react";
import { SavedPatternsContext } from "./SavedPatternsContext.js";
import { useTheme } from "./ThemeContext.jsx";
import { WEEKLY_PATTERN_LIBRARY } from "../../library/weeklyPatterns.js";
import { FULL_DAYS, WEEKDAYS, WEEKEND, copyDay, parseHourlyTable, applyHourlyColumns, scalePattern } from "../editors/weeklyPatternTools.js";

const DAYS = [1, 2, 3, 4, 5, 6, 7];
const targetDays = (key) => (key === "weekdays" ? WEEKDAYS : key === "weekend" ? WEEKEND : key === "all" ? DAYS : [Number(key)]);

// Quick entry for a weekly grid: copy a day onto others, or paste 24 hourly
// rows from a spreadsheet. Shared by the staffing editor (capacity) and the
// arrivals editor (rate). `onPeriods` receives the new periods array.
// Plain buttons, not Btn: shared/components.jsx imports this file's siblings.
export function WeeklyQuickEntry({ periods, onPeriods, disabled, kind, onApplyPattern, defaultCapacity = 0 }) {
  const { C, FONT } = useTheme();
  const [copyFrom, setCopyFrom] = useState(1);
  const [copyTo, setCopyTo] = useState("weekdays");
  const [pasteText, setPasteText] = useState("");
  const [pasteTo, setPasteTo] = useState("all");
  const [pasteError, setPasteError] = useState("");
  const saved = useContext(SavedPatternsContext);
  const readyMade = kind ? WEEKLY_PATTERN_LIBRARY.filter(e => e.kind === kind) : [];
  const mine = kind && saved ? saved.items.filter(e => e.kind === kind) : [];
  const library = [...readyMade, ...mine];
  const [saveName, setSaveName] = useState("");
  const [saveMsg, setSaveMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [libId, setLibId] = useState("");
  const [factor, setFactor] = useState("1");
  const chosen = library.find(e => e.id === libId);

  const sel = { background: "transparent", border: `1px solid ${C.border}`, borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 11, padding: "3px 6px" };
  const label = { fontSize: 10, color: C.muted, fontFamily: FONT };
  const btn = (primary) => ({ background: primary ? `${C.server}33` : "transparent", border: `1px solid ${primary ? C.server : C.border}`, borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 11, padding: "3px 10px", cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.5 : 1 });
  const dayOptions = FULL_DAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>);

  const doPaste = () => {
    const { columns, error } = parseHourlyTable(pasteText);
    if (error) { setPasteError(error); return; }
    setPasteError("");
    onPeriods(applyHourlyColumns(periods || [], columns, targetDays(pasteTo)));
    setPasteText("");
  };

  const doSave = async () => {
    setBusy(true); setSaveMsg("");
    try {
      const row = await saved.save({ kind, name: saveName, defaultCapacity, periods });
      setSaveName(""); setLibId(row.id); setSaveMsg(`Saved "${row.name}".`);
    } catch (e) {
      setSaveMsg(/duplicate|unique/i.test(String(e?.message)) ? "You already have a pattern with that name." : "Could not save the pattern. Nothing was saved.");
    } finally { setBusy(false); }
  };
  const doDelete = async () => {
    setBusy(true); setSaveMsg("");
    try { await saved.remove(chosen.id); setLibId(""); setSaveMsg(`Deleted "${chosen.name}".`); }
    catch { setSaveMsg("Could not delete the pattern."); }
    finally { setBusy(false); }
  };

  const doApply = () => {
    if (!chosen) return;
    onApplyPattern(scalePattern(chosen, factor, kind === "staff"));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: `1px solid ${C.border}`, paddingTop: 8 }}>
      <span style={{ ...label, fontWeight: 600 }}>Quick entry</span>
      {library.length > 0 && onApplyPattern && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span style={label}>Start from</span>
            <select aria-label="Starting pattern" value={libId} onChange={e => setLibId(e.target.value)} style={{ ...sel, maxWidth: "100%" }}>
              <option value="">Choose a ready-made pattern</option>
              <optgroup label="Generic shapes">{readyMade.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</optgroup>
              {mine.length > 0 && <optgroup label="Yours">{mine.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</optgroup>}
            </select>
            <span style={label}>times</span>
            <input aria-label="Scale pattern by" type="number" min="0" step="0.05" value={factor} onChange={e => setFactor(e.target.value)} style={{ ...sel, width: 60 }} />
            <button type="button" style={btn(true)} disabled={disabled || !chosen} onClick={doApply}>Use pattern</button>
            {chosen?.own && <button type="button" style={btn(false)} disabled={disabled || busy} onClick={doDelete}>Delete saved pattern</button>}
          </div>
          {chosen && (
            <div style={{ ...label, fontSize: 9, lineHeight: 1.5 }}>
              {chosen.description} {chosen.source && <><strong>Source:</strong> {chosen.source} </>}{chosen.assumptions && <><strong>Assumed:</strong> {chosen.assumptions} </>}Replaces the whole grid; it is copied into this model, not linked.
            </div>
          )}
        </div>
      )}
      {saved?.error && <span role="status" style={{ ...label, color: C.amber || label.color }}>{saved.error}</span>}
      {kind && saved && onApplyPattern && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <input aria-label="Name for this pattern" value={saveName} onChange={e => { setSaveName(e.target.value); setSaveMsg(""); }} maxLength={200}
            placeholder="Name this grid to reuse it in other models" style={{ ...sel, flex: 1, minWidth: 160 }} />
          <button type="button" style={btn(false)} disabled={disabled || busy || !saveName.trim() || !(periods || []).length} onClick={doSave}>Save this pattern</button>
          {saveMsg && <span role="status" style={label}>{saveMsg}</span>}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={label}>Copy</span>
        <select aria-label="Copy from day" value={copyFrom} onChange={e => setCopyFrom(Number(e.target.value))} style={sel}>{dayOptions}</select>
        <span style={label}>to</span>
        <select aria-label="Copy to days" value={copyTo} onChange={e => setCopyTo(e.target.value)} style={sel}>
          <option value="weekdays">Mon to Fri</option>
          <option value="weekend">Sat and Sun</option>
          <option value="all">Every day</option>
          {dayOptions}
        </select>
        <button type="button" style={btn(false)} disabled={disabled} onClick={() => onPeriods(copyDay(periods || [], copyFrom, targetDays(copyTo)))}>Copy day</button>
        <span style={{ ...label, fontSize: 9 }}>Replaces what those days hold now.</span>
      </div>
      <textarea aria-label="Paste hourly values" value={pasteText} rows={3}
        onChange={e => { setPasteText(e.target.value); setPasteError(""); }}
        placeholder="Paste from a spreadsheet: 24 rows (00:00 to 23:00), one column for one day or up to seven for Mon to Sun. Day names and an hour column are skipped."
        style={{ ...sel, padding: 6, resize: "vertical" }} />
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={label}>One column goes to</span>
        <select aria-label="Paste to days" value={pasteTo} onChange={e => setPasteTo(e.target.value)} style={sel}>
          <option value="all">Every day</option>
          <option value="weekdays">Mon to Fri</option>
          <option value="weekend">Sat and Sun</option>
          {dayOptions}
        </select>
        <button type="button" style={btn(true)} disabled={disabled || !pasteText.trim()} onClick={doPaste}>Fill from pasted values</button>
        {pasteError && <span role="alert" style={{ fontSize: 10, color: C.red || "#c0392b", fontFamily: FONT }}>{pasteError}</span>}
      </div>
    </div>
  );
}
