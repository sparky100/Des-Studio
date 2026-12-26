import { useState } from "react";
import { useTheme } from "./ThemeContext.jsx";
import { FULL_DAYS, WEEKDAYS, WEEKEND, copyDay, parseHourlyTable, applyHourlyColumns } from "../editors/weeklyPatternTools.js";

const DAYS = [1, 2, 3, 4, 5, 6, 7];
const targetDays = (key) => (key === "weekdays" ? WEEKDAYS : key === "weekend" ? WEEKEND : key === "all" ? DAYS : [Number(key)]);

// Quick entry for a weekly grid: copy a day onto others, or paste 24 hourly
// rows from a spreadsheet. Shared by the staffing editor (capacity) and the
// arrivals editor (rate). `onPeriods` receives the new periods array.
// Plain buttons, not Btn: shared/components.jsx imports this file's siblings.
export function WeeklyQuickEntry({ periods, onPeriods, disabled }) {
  const { C, FONT } = useTheme();
  const [copyFrom, setCopyFrom] = useState(1);
  const [copyTo, setCopyTo] = useState("weekdays");
  const [pasteText, setPasteText] = useState("");
  const [pasteTo, setPasteTo] = useState("all");
  const [pasteError, setPasteError] = useState("");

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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: `1px solid ${C.border}`, paddingTop: 8 }}>
      <span style={{ ...label, fontWeight: 600 }}>Quick entry</span>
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
