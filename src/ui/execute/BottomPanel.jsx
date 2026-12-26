// ui/execute/BottomPanel.jsx — collapsible tabbed detail area below the Execute canvas
// Tabs: Step Log | Entity Details | Charts | Live Metrics
// F9C.8 + F9C.9 + F9C.11 node-filtered log
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
;
import { Tag, PhaseTag } from "../shared/components.jsx";
import { QueueDepthTimePlot, QueueWaitTimePlot, QueueHistogram, ContainerLevelTimePlot } from "./SweepViews.jsx";
import { formatSimWallTime } from "../../engine/clockUtils.js";
import { useTheme } from "../shared/ThemeContext.jsx";
import { ActivityDetail } from "./NodeDetailSidebar.jsx";
import { CollapsibleSection } from "../shared/CollapsibleSection.jsx";

// Preemption trace: rank values as typed, Infinity (attribute missing) as "none".
const fmtRank = (/** @type {number} */ v) => (Number.isFinite(v) ? String(+Number(v).toFixed(3)) : "none");

// Live Metrics section collapse/expand state, persisted the same way Results'
// own sections are (see ResultsWorkspace.jsx's SECTION_DEFAULTS/sectionsOpen) —
// a localStorage-backed { id: boolean } map, all expanded by default so existing
// users see no behavior change until they collapse something.
const STAGE_KPI_SECTION_DEFAULTS = { bevents: true, cevents: true, queues: true, servers: true, outcomes: true, paths: true, sections: true };
const STAGE_KPI_SECTIONS_KEY = "des.stagekpis.sections";

const fmt = (v, d = 0) => Number.isFinite(v) ? v.toFixed(d) : "—";

function formatStatus(status) {

  if (status === "serving") return "In Service";
  return status;
}

const TABS = [
  { id: "log",       label: "Step Log" },
  { id: "entities",  label: "Entity Details" },
  { id: "resources", label: "Resources" },
  { id: "charts",    label: "Charts" },
  { id: "stagekpis", label: "Live Metrics" },
  { id: "statevars", label: "State Variables" },
  { id: "fel",       label: "Future Events" },
];

const BOTTOM_PANEL_BODY_HEIGHT = 320;
const STAGE_KPI_BODY_MIN_HEIGHT = 220;
const PANEL_MIN_HEIGHT = 220;
const PANEL_MAX_HEIGHT = 640;
const PANEL_MAXIMIZED_HEIGHT = "65vh";

function EventCountGroup({ id, title, color, events, counts, isOpen, onToggle }) {
  const { C, FONT } = useTheme();
  if (events.length === 0) return null;
  const controlsId = `stagekpis-section-${id}`;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <CollapsibleSection id={id} label={title} isOpen={isOpen} onToggle={onToggle} controlsId={controlsId} />
      <div id={controlsId} style={{ display: isOpen ? "grid" : "none", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
        {events.map((event) => {
          const count = counts[event.id] || 0;
          return (
            <div
              key={event.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                background: C.bg,
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                padding: "8px 10px",
              }}
            >
              <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                <span style={{ color, fontFamily: FONT, fontSize: 11, fontWeight: 700, lineHeight: 1.3 }}>
                  {event.name || event.id}
                </span>
              </div>
              <div style={{
                minWidth: 34,
                textAlign: "center",
                color: count ? C.text : C.muted,
                fontFamily: FONT,
                fontSize: 15,
                fontWeight: 700,
              }}>
                {count}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Stage KPIs ────────────────────────────────────────────────────────────────

function EventCountsTable({ snap, model, sectionsOpen, onToggleSection }) {
  const { C } = useTheme();
  const counts = snap?.eventCounts ?? {};
  const bEvents = (model.bEvents || []).filter(b => parseFloat(b.scheduledTime) < 900 || Object.prototype.hasOwnProperty.call(counts, b.id));
  const cEvents = model.cEvents || [];
  if (bEvents.length === 0 && cEvents.length === 0) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <EventCountGroup
        id="bevents"
        title="B-EVENTS (BOUND) — TIMES FIRED"
        color={C.bEvent}
        events={bEvents}
        counts={counts}
        isOpen={sectionsOpen.bevents}
        onToggle={onToggleSection}
      />
      <EventCountGroup
        id="cevents"
        title="C-EVENTS (CONDITIONAL) — ENTITIES STARTED"
        color={C.cEvent}
        events={cEvents}
        counts={counts}
        isOpen={sectionsOpen.cevents}
        onToggle={onToggleSection}
      />
    </div>
  );
}

function StageKpisTable({ snap, model, sectionsOpen, onToggleSection }) {
  const { C, FONT } = useTheme();
  if (!snap) {
    return (
      <div style={{ color: C.muted, fontFamily: FONT, fontSize: 12, padding: 8 }}>
        Run the simulation to see live metrics.
      </div>
    );
  }

  const entities    = snap.entities || [];
  const queues      = model.queues || [];
  const serverTypes = (model.entityTypes || []).filter(et => et.role === "server");

  // Build outcomes — mirror ensureOutcome() from getSummary() so generic "done" entities
  // are not silently dropped (previously only entities with explicit outcome.routeId appeared)
  const outcomes = {};
  for (const entity of entities) {
    if (entity.role === "server") continue;
    if (entity.status !== "done" && entity.status !== "reneged" && entity.status !== "balked") continue;
    const raw = entity.outcome;
    const outcome = raw?.routeId ? raw : {
      routeId:    entity.status === "reneged" ? "status:reneged" : entity.status === "balked" ? "status:balked" : "status:done",
      routeLabel: entity.status === "reneged" ? "Reneged" : entity.status === "balked" ? "Balked" : "Completed",
      status:     entity.status === "reneged" ? "reneged" : entity.status === "balked" ? "balked" : "completed",
      endedBy:    "status",
    };
    if (!outcomes[outcome.routeId]) {
      outcomes[outcome.routeId] = {
        routeId:    outcome.routeId,
        routeLabel: outcome.routeLabel || outcome.routeId,
        status:     outcome.status || (entity.status === "reneged" ? "reneged" : entity.status === "balked" ? "balked" : "completed"),
        endedBy:    outcome.endedBy || "unknown",
        count: 0,
        _waitSum: 0, _waitN: 0,
        _sojournSum: 0, _sojournN: 0,
      };
    }
    outcomes[outcome.routeId].count++;
    const wait = entity.serviceStart != null && entity.arrivalTime != null
      ? entity.serviceStart - entity.arrivalTime : null;
    if (Number.isFinite(wait) && wait >= 0) {
      outcomes[outcome.routeId]._waitSum += wait;
      outcomes[outcome.routeId]._waitN++;
    }
    const endT = entity.completionTime ?? entity.renegeTime ?? entity.balkTime ?? null;
    const sojourn = endT != null && entity.arrivalTime != null ? endT - entity.arrivalTime : null;
    if (Number.isFinite(sojourn) && sojourn >= 0) {
      outcomes[outcome.routeId]._sojournSum += sojourn;
      outcomes[outcome.routeId]._sojournN++;
    }
  }
  for (const o of Object.values(outcomes)) {
    o.avgWait    = o._waitN    > 0 ? o._waitSum    / o._waitN    : null;
    o.avgSojourn = o._sojournN > 0 ? o._sojournSum / o._sojournN : null;
  }
  const outcomeRows = Object.values(outcomes)
    .sort((a, b) => b.count - a.count || a.routeLabel.localeCompare(b.routeLabel));

  // Queue journey paths — top-10 paths by frequency.
  // Named outcomes and reneged get a labelled sink; in-flight show "active…";
  // generic completions (no named outcome) have no sink — path ends at last queue.
  const queueNames = new Set((model.queues || []).map(q => q.name));
  const queueJourneys = {};
  for (const entity of entities) {
    if (entity.role === "server" || !entity.stages?.length) continue;
    const parts = entity.stages.map(s => s.queueName).filter(Boolean);
    if (!parts.length) continue;
    const isDone = entity.status === "done" || entity.status === "reneged" || entity.status === "balked";
    let sink;
    if (!isDone)                          sink = "active…";
    else if (entity.outcome?.routeLabel)  sink = entity.outcome.routeLabel;
    else if (entity.status === "reneged") sink = "Reneged";
    else if (entity.status === "balked")  sink = "Balked";
    else                                  sink = null;
    const path = sink != null ? [...parts, sink].join("→") : parts.join("→");
    queueJourneys[path] = (queueJourneys[path] || 0) + 1;
  }
  const totalJourneys = Object.values(queueJourneys).reduce((a, b) => a + b, 0);
  const topPaths = Object.entries(queueJourneys)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  // Section metrics — computed from entity.stages[] + model.sections definitions
  const modelSections = model.sections || [];
  const sectionStats = {};
  if (modelSections.length > 0) {
    const queueIdByName = {};
    for (const q of model.queues || []) {
      if (q.id && q.name) queueIdByName[q.name.trim().toLowerCase()] = q.id;
    }
    const sectionMemberSet = {};
    for (const sec of modelSections) {
      sectionMemberSet[sec.id] = new Set(sec.memberIds || []);
      sectionStats[sec.id]     = { count: 0, _sojournSum: 0 };
    }
    for (const entity of entities) {
      if (entity.role === "server" || !entity.stages?.length) continue;
      if (entity.status !== "done" && entity.status !== "reneged" && entity.status !== "balked") continue;
      for (const sec of modelSections) {
        let sojourn = 0, didVisit = false;
        for (const stage of entity.stages) {
          const qid = queueIdByName[stage.queueName?.trim().toLowerCase()];
          if (!qid || !sectionMemberSet[sec.id].has(qid)) continue;
          didVisit = true;
          if (Number.isFinite(stage.stageWait))    sojourn += stage.stageWait;
          if (Number.isFinite(stage.stageService))  sojourn += stage.stageService;
        }
        if (didVisit) {
          sectionStats[sec.id].count++;
          sectionStats[sec.id]._sojournSum += sojourn;
        }
      }
    }
    for (const sec of modelSections) {
      const s = sectionStats[sec.id];
      s.avgSojourn = s.count > 0 ? +(s._sojournSum / s.count).toFixed(2) : null;
    }
  }
  const hasSections = modelSections.length > 0 && Object.values(sectionStats).some(s => s.count > 0);

  const panelStyle = {
    background: C.bg,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    padding: 10,
    display: "flex",
    flexDirection: "column",
    gap: 8,
  };

  const metricGridStyle = {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
    gap: 8,
  };

  const metricCard = (label, value, color = C.text, title = undefined) => (
    <div title={title} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 10px", minWidth: 0 }}>
      <div style={{ fontSize: 9, color: C.muted, fontFamily: FONT, letterSpacing: 1, fontWeight: 700, marginBottom: 4 }}>
        {label.toUpperCase()}
      </div>
      <div style={{ fontSize: 14, color, fontFamily: FONT, fontWeight: 700, lineHeight: 1.2 }}>
        {value}
      </div>
    </div>
  );

  return (
    // Vertical stack, matching ResultsWorkspace's SummaryCardGrid outer <section> —
    // sections were previously a CSS grid (auto-fit/1fr), so at wide viewport
    // widths QUEUES/SERVERS/etc. could sit side-by-side as grid columns, making
    // the collapsible header on each one behave oddly (collapsing a mid-row
    // section left a gap instead of the rows below sliding up). The per-item
    // tile grids *inside* each section (metricGridStyle etc.) are unaffected —
    // only this outer container changed.
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Queue rows */}
      {queues.length > 0 && (
        <div style={panelStyle}>
          <CollapsibleSection id="queues" label="Queues" isOpen={sectionsOpen.queues} onToggle={onToggleSection} controlsId="stagekpis-section-queues" />
          <div id="stagekpis-section-queues" style={{ display: sectionsOpen.queues ? "flex" : "none", flexDirection: "column", gap: 8 }}>
            {queues.map(q => {
              const inQueue  = entities.filter(e => e.role !== "server" && (e.queue === q.name || e.lastQueue === q.name));
              const waiting  = entities.filter(e => e.role !== "server" && e.queue === q.name && e.status === "waiting");
              const now = snap.clock || 0;
              const currentWaits = waiting.map(e => now - (e.waitingSince ?? e.lastStageStart ?? (e.arrivalTime || 0))).filter(Number.isFinite);
              const meanWait = currentWaits.length ? currentWaits.reduce((a, b) => a + b, 0) / currentWaits.length : null;
              const maxWait  = currentWaits.length ? Math.max(...currentWaits) : null;
              return (
                <div key={q.name} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ color: C.cEvent, fontFamily: FONT, fontSize: 12, fontWeight: 700 }}>
                    {q.name}
                  </div>
                  <div style={metricGridStyle}>
                    {metricCard("Waiting", waiting.length, waiting.length > 0 ? C.amber : C.text)}
                    {metricCard("Mean wait (now)", fmt(meanWait, 1), C.text, "Live snapshot of entities currently waiting in this queue right now — not a running average across the whole run.")}
                    {metricCard("Max wait (now)", fmt(maxWait, 1), C.text, "Live snapshot of entities currently waiting in this queue right now — not a running average across the whole run.")}
                    {metricCard("Arrivals", inQueue.length)}
                    {metricCard("Reneged", snap.byQueue?.[q.name]?.reneged || 0, C.reneged)}
                    {metricCard("Balked", snap.byQueue?.[q.name]?.balked || 0, C.balked)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Server rows */}
      {serverTypes.length > 0 && (
        <div style={panelStyle}>
          <CollapsibleSection id="servers" label="Servers" isOpen={sectionsOpen.servers} onToggle={onToggleSection} controlsId="stagekpis-section-servers" />
          <div id="stagekpis-section-servers" style={{ display: sectionsOpen.servers ? "flex" : "none", flexDirection: "column", gap: 8 }}>
            {serverTypes.map(et => {
              const declaredCapacity = parseInt(et.count || "1", 10) || 1;
              const servers  = entities.filter(e => e.role === "server" && e.type === et.name);
              const actualCapacity = servers.length;
              const busy     = servers.filter(e => e.status === "busy").length;
              const util     = ((busy / actualCapacity) * 100).toFixed(0);
              const done     = entities.filter(e => e.role !== "server" &&
                e.completionTime != null && e.serviceStart != null);
              const svcTimes = done.map(e => e.completionTime - e.serviceStart).filter(Number.isFinite);
              const meanSvc  = svcTimes.length
                ? svcTimes.reduce((a, b) => a + b, 0) / svcTimes.length : null;
              return (
                <div key={et.name} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ color: C.purple, fontFamily: FONT, fontSize: 12, fontWeight: 700 }}>
                    {et.name}
                  </div>
                  <div style={metricGridStyle}>
                    {metricCard("Capacity", actualCapacity)}
                    {metricCard("Busy", busy, busy > 0 ? C.amber : C.text)}
                    {metricCard("Use", `${util}%`)}
                    {metricCard("Mean svc", fmt(meanSvc, 1))}
                    {metricCard("Completions", snap.served || 0, C.served)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {outcomeRows.length > 0 && (
        <div style={panelStyle}>
          <CollapsibleSection id="outcomes" label="Journey outcomes" isOpen={sectionsOpen.outcomes} onToggle={onToggleSection} controlsId="stagekpis-section-outcomes" />
          <div id="stagekpis-section-outcomes" style={{ display: sectionsOpen.outcomes ? "flex" : "none", flexDirection: "column", gap: 8 }}>
            {outcomeRows.map(outcome => {
              const outcomeColor = outcome.status === "reneged" ? C.reneged : outcome.status === "balked" ? C.balked : C.served;
              const hasWait    = Number.isFinite(outcome.avgWait)    && outcome.avgWait    > 0;
              const hasSojourn = Number.isFinite(outcome.avgSojourn) && outcome.avgSojourn > 0;
              return (
                <div key={outcome.routeId} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ color: outcomeColor, fontFamily: FONT, fontSize: 12, fontWeight: 700 }}>
                    {outcome.routeLabel}
                  </div>
                  <div style={metricGridStyle}>
                    {metricCard("Count", outcome.count, outcomeColor)}
                    {hasWait    && metricCard("Avg wait",    fmt(outcome.avgWait,    1))}
                    {hasSojourn && metricCard("Avg time",    fmt(outcome.avgSojourn, 1))}
                    {metricCard("Source", outcome.endedBy || "—")}
                  </div>
                  <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, lineHeight: 1.5 }}>
                    {outcome.status === "reneged" ? "Left before completion." : outcome.status === "balked" ? "Left without being served." : outcome.status === "merged" ? "Carried on as part of another entity, so not counted as served here." : "Completed on this route."}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Journey path traces — top-10 paths from entity.stages[] */}
      {topPaths.length > 0 && (
        <div style={panelStyle}>
          <CollapsibleSection id="paths" label="Journey paths" isOpen={sectionsOpen.paths} onToggle={onToggleSection} controlsId="stagekpis-section-paths" />
          <div id="stagekpis-section-paths" style={{ display: sectionsOpen.paths ? "flex" : "none", flexDirection: "column", gap: 6 }}>
            {topPaths.map(([path, count]) => {
              const pct = totalJourneys > 0 ? ((count / totalJourneys) * 100).toFixed(0) : 0;
              const segs = path.split("→");
              const lastSeg = segs[segs.length - 1];
              const hasSink = !queueNames.has(lastSeg);
              const nodes = hasSink ? segs.slice(0, -1) : segs;
              const sinkColor = lastSeg === "active…" ? C.amber : C.accent;
              return (
                <div key={path} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 10px" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, marginBottom: 6 }}>
                    {nodes.map((node, i) => (
                      <span key={i} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <span style={{ fontSize: 10, fontFamily: FONT, color: C.cEvent, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 4, padding: "2px 6px" }}>
                          {node}
                        </span>
                        <span style={{ color: C.muted, fontSize: 10 }}>→</span>
                      </span>
                    ))}
                    {hasSink && (
                      <span style={{
                        fontSize: 10, fontFamily: FONT, borderRadius: 4, padding: "2px 6px",
                        color: sinkColor, background: C.bg, border: `1px dashed ${sinkColor}`,
                      }}>
                        {lastSeg}
                      </span>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div style={{ flex: 1, height: 4, background: C.border, borderRadius: 2, overflow: "hidden" }}>
                      <div style={{ width: `${pct}%`, height: "100%", background: C.cEvent, borderRadius: 2 }} />
                    </div>
                    <span style={{ fontSize: 10, color: C.text, fontFamily: FONT, fontWeight: 700, minWidth: 24 }}>{count}</span>
                    <span style={{ fontSize: 10, color: C.muted, fontFamily: FONT }}>{pct}%</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Section metrics — only shown when model.sections is defined */}
      {hasSections && (
        <div style={panelStyle}>
          <CollapsibleSection id="sections" label="Sections" isOpen={sectionsOpen.sections} onToggle={onToggleSection} controlsId="stagekpis-section-sections" />
          <div id="stagekpis-section-sections" style={{ display: sectionsOpen.sections ? "flex" : "none", flexDirection: "column", gap: 8 }}>
            {modelSections.map(sec => {
              const s = sectionStats[sec.id];
              if (!s || s.count === 0) return null;
              return (
                <div key={sec.id} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {sec.color && (
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: sec.color, flexShrink: 0 }} />
                    )}
                    <span style={{ color: C.purple, fontFamily: FONT, fontSize: 12, fontWeight: 700 }}>{sec.name || sec.id}</span>
                  </div>
                  <div style={metricGridStyle}>
                    {metricCard("Entities", s.count)}
                    {s.avgSojourn != null && metricCard("Avg time", fmt(s.avgSojourn, 1))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Log tab ───────────────────────────────────────────────────────────────────

function LogTab({ log, selectedNodeLabel, onClearFilter, onEntitySelect, onNodeSelect, model }) {
  const { C, FONT } = useTheme();
  const [expandedSeq, setExpandedSeq] = useState(null);
  const [phaseFilter, setPhaseFilter] = useState("all");
  const wallTimeFor = (simTime) => (
    model?.epoch && simTime != null
      ? formatSimWallTime(simTime, model.epoch, model.timeUnit || "minutes")
      : null
  );
  const filtered = useMemo(() => {
    let result = selectedNodeLabel
      ? log.filter(e => e.message?.includes(selectedNodeLabel))
      : log;
    if (phaseFilter !== "all") result = result.filter(e => e.phase === phaseFilter);
    return result;
  }, [log, selectedNodeLabel, phaseFilter]);

  const nodeNames = useMemo(() => {
    const names = new Set();
    (model.queues || []).forEach(q => names.add(q.name));
    (model.entityTypes || []).filter(et => et.role === "server").forEach(et => names.add(et.name));
    (model.bEvents || []).forEach(b => names.add(b.name));
    (model.cEvents || []).forEach(c => names.add(c.name));
    return [...names].sort((a, b) => b.length - a.length);
  }, [model]);

  function renderLogMessageWithNodeLinks(message) {
    if (!message || !onNodeSelect) return message;
    const parts = [];
    let remaining = message;
    let keyIdx = 0;

    for (const nodeName of nodeNames) {
      if (!remaining.includes(nodeName)) continue;
      const newParts = [];
      const segments = remaining.split(nodeName);
      segments.forEach((seg, i) => {
        if (i > 0) {
          newParts.push(
            <span
              key={`node-${keyIdx++}`}
              onClick={(e) => { e.stopPropagation(); onNodeSelect(nodeName); }}
              style={{ color: C.accent, cursor: "pointer", textDecoration: "underline", fontWeight: 700 }}
              title={`Filter log for: ${nodeName}`}
            >
              {nodeName}
            </span>
          );
        }
        if (seg) newParts.push(<span key={`text-${keyIdx++}`}>{seg}</span>);
      });
      remaining = null;
      parts.push(...newParts);
      break;
    }

    return parts.length > 0 ? parts : message;
  }

  return (
    <div>
      <div style={{ display: "flex", gap: 6, marginBottom: 8, alignItems: "center" }}>
        <select
          value={phaseFilter}
          onChange={ev => setPhaseFilter(ev.target.value)}
          style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 4,
            color: C.text, fontFamily: FONT, fontSize: 11, padding: "5px 6px" }}
        >
          <option value="all">All phases</option>
          <option value="B">B-Events</option>
          <option value="C">C-Events</option>
          <option value="A">A-phase</option>
          <option value="WARMUP">Warmup</option>
          <option value="ERROR">Errors</option>
        </select>
      </div>
      {selectedNodeLabel && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <span style={{ fontSize: 10, color: C.accent, fontFamily: FONT }}>
            Filter: {selectedNodeLabel}
          </span>
          <button
            onClick={onClearFilter}
            style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 4,
              color: C.muted, cursor: "pointer", fontFamily: FONT, fontSize: 10, padding: "2px 8px" }}
          >
            Show all
          </button>
        </div>
      )}
      {filtered.length === 0
        ? <div style={{ color: C.muted, fontFamily: FONT, fontSize: 12 }}>
            {selectedNodeLabel ? "No events match this node." : "Log empty. Run simulation to see events."}
          </div>
        : [...filtered].reverse().map((r, i) => {
          const hasDetail = r.cEval || r.event || r.arbitration;
          return (
            <div key={i}>
              {r.phase === "WARMUP" && (
                <div style={{ padding: "8px 0", borderBottom: `1px solid ${C.border}`,
                  textAlign: "center", color: C.amber, fontSize: 11, fontWeight: 700,
                  letterSpacing: 1.5, background: `${C.warmup}22` }}>
                  ──── WARM-UP ENDED AT T={r.time?.toFixed(0)} ────
                </div>
              )}
              <div style={{ fontSize: 11, fontFamily: "monospace", color: C.kpiSvc,
                borderBottom: `1px solid ${C.bg}`, padding: "3px 0" }}>
                <span style={{ color: C.muted }}>[t={r.time?.toFixed(0)}]</span>{" "}
                {wallTimeFor(r.time) && (
                  <span style={{ color: C.accent, fontFamily: FONT, fontSize: 10, marginRight: 6 }}>
                    {wallTimeFor(r.time)}
                  </span>
                )}
                <PhaseTag phase={r.phase} /> {renderLogMessageWithNodeLinks(r.message)}
                {hasDetail && (
                  <button
                    onClick={() => setExpandedSeq(prev => prev === r.seq ? null : r.seq)}
                    style={{ background: "none", border: "none", color: C.muted, cursor: "pointer", fontFamily: FONT, fontSize: 9, padding: "0 4px", marginLeft: 4 }}
                    title="Toggle debug detail"
                  >
                    {expandedSeq === r.seq ? "▲" : "▶"}
                  </button>
                )}
              </div>
              {expandedSeq === r.seq && hasDetail && (
                <div style={{ background: C.bg, borderBottom: `1px solid ${C.border}`, padding: "6px 12px", fontSize: 10, fontFamily: FONT, display: "flex", flexDirection: "column", gap: 4 }}>
                  {r.cEval && (
                    <div>
                      <span style={{ color: C.muted }}>C-Eval  </span>
                      <span style={{ color: C.cEvent }}>"{r.cEval.eventName}"</span>
                      <span style={{ color: r.cEval.conditionTrue ? C.green : C.red, marginLeft: 8 }}>
                        {r.cEval.conditionTrue ? "FIRED" : "false"}
                      </span>
                      {r.cEval.failureReason && (
                        <span style={{ color: C.muted, marginLeft: 8 }}>({r.cEval.failureReason})</span>
                      )}
                      {r.cEval.skippedBecause && (
                        <span style={{ color: C.purple, marginLeft: 8 }}>skipped: {r.cEval.skippedBecause}</span>
                      )}
                      {!r.cEval.conditionTrue && (
                        <span style={{ color: C.muted, marginLeft: 8 }}>pass {r.cEval.pass} · priority {r.cEval.priority}</span>
                      )}
                      {r.cEval.conditionTrue && (
                        <span style={{ color: C.muted, marginLeft: 8 }}>pass {r.cEval.pass} · priority {r.cEval.priority}</span>
                      )}
                    </div>
                  )}
                  {r.event && (
                    <div>
                      <span style={{ color: C.muted }}>Event  </span>
                      <span style={{ color: C.text }}>
                        {r.event.fired ? `fired` : `skipped`}
                        {r.event.entityIds?.length > 0 && (
                          <span style={{ marginLeft: 6 }}>
                            → entities
                            {r.event.entityIds.map(id => (
                              <span
                                key={id}
                                onClick={() => onEntitySelect?.(id)}
                                style={{ color: C.kpiArr, cursor: "pointer", marginLeft: 4, textDecoration: "underline" }}
                              >
                                #{id}
                              </span>
                            ))}
                          </span>
                        )}
                        {r.event.newEvents?.length > 0 && (
                          <span style={{ color: C.muted, marginLeft: 8 }}>
                            scheduled: {r.event.newEvents.map(ne => `${ne.name}@${ne.at?.toFixed(1)}t`).join(", ")}
                          </span>
                        )}
                      </span>
                    </div>
                  )}
                  {r.arbitration && (
                    <div>
                      <span style={{ color: C.muted }}>Arb  </span>
                      <span style={{ color: C.label }}>
                        {r.arbitration.type}
                        {r.arbitration.serverType && ` (${r.arbitration.serverType})`}
                        {r.arbitration.queueName && ` queue=${r.arbitration.queueName}`}
                        {r.arbitration.discipline && ` [${r.arbitration.discipline}]`}
                      </span>
                      {r.arbitration.type === "preemption" ? (
                        // PREEMPT / ASSIGN … PREEMPT (Sprint 99): who was interrupted, why, and what it gets.
                        <span style={{ color: C.amber, marginLeft: 8 }} data-testid="trace-preemption">
                          interrupted #{r.arbitration.preemptedEntity}
                          {r.arbitration.rankedBy && r.arbitration.preemptedRank != null && ` (${r.arbitration.rankedBy}=${fmtRank(r.arbitration.preemptedRank)})`}
                          {` on server #${r.arbitration.serverId}`}
                          {r.arbitration.assignedEntity != null && ` → #${r.arbitration.assignedEntity}${r.arbitration.rankedBy && r.arbitration.assignedRank != null ? ` (${r.arbitration.rankedBy}=${fmtRank(r.arbitration.assignedRank)})` : ""}`}
                          {r.arbitration.carried
                            ? " · lost a server held from an earlier stage"
                            : r.arbitration.policy === "DROP" ? ` · sent to ${r.arbitration.dropQueue}`
                              : r.arbitration.policy === "RESTART" ? " · restarts in full"
                                : r.arbitration.policy === "RESAMPLE" ? " · new duration on resume"
                                  : ` · ${Number(r.arbitration.remainingService ?? 0).toFixed(2)}t remaining`}
                          {r.arbitration.reason && <span style={{ color: C.muted }}>{` · ${r.arbitration.reason}`}</span>}
                        </span>
                      ) : r.arbitration.noMatch ? (
                        <span style={{ color: C.amber, marginLeft: 8 }}>
                          no match — {r.arbitration.candidateCount ?? 0} waiting, {r.arbitration.idleServerCount ?? 0} idle servers
                        </span>
                      ) : (
                        <>
                          <span style={{ color: C.green, marginLeft: 8 }}>
                            winner: #{r.arbitration.winner?.entityId} → server #{r.arbitration.winner?.serverId}
                          </span>
                          {r.arbitration.losers?.length > 0 && (
                            <span style={{ color: C.muted, marginLeft: 8 }}>
                              skipped: {r.arbitration.losers.map(l => `#${l.entityId}`).join(", ")}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })
      }
    </div>
  );
}

// ── Entity Inspector ─────────────────────────────────────────────────────────

function EntityInspector({ entity, snap, onClose }) {
  const { C, FONT } = useTheme();
  if (!entity) return null;
  const clock = snap?.clock ?? 0;
  const waitingAge = entity.waitingSince != null ? clock - entity.waitingSince : null;
  const stages = entity.stages || [];
  // A COSEIZE activity holds multiple servers for one entity simultaneously —
  // entity.serverId only ever points at the primary claim, so look up every
  // server currently claiming this entity (same reverse lookup ResourcesTab
  // already uses via currentCustId) instead of relying on that single field.
  const heldServers = (snap?.entities || []).filter(e => e.role === "server" && e.currentCustId === entity.id);
  // Fall back to entity.serverId for snapshots that only carry the customer-side
  // pointer without the matching server-side currentCustId back-reference.
  if (entity.serverId != null && !heldServers.some(s => s.id === entity.serverId)) {
    const primary = (snap?.entities || []).find(e => e.role === "server" && e.id === entity.serverId);
    if (primary) heldServers.unshift(primary);
  }
  const formatAttrValue = (value) => {
    if (typeof value === "number" && Number.isFinite(value)) {
      return value.toFixed(1).replace(/\.0$/, "");
    }
    return String(value);
  };

  const rowStyle = {
    display: "flex",
    gap: 12,
    alignItems: "flex-start",
    borderBottom: `1px solid ${C.bg}`,
    padding: "5px 0",
    fontSize: 11,
    fontFamily: FONT,
  };
  const labelStyle = {
    color: C.muted,
    minWidth: 100,
    fontSize: 10,
    paddingTop: 2,
  };
  const valueStyle = {
    color: C.text,
    flex: 1,
  };

  return (
    <div style={{
      display: "flex",
      flexDirection: "column",
      gap: 8,
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: 8, borderBottom: `1px solid ${C.border}` }}>
        <span style={{ fontSize: 10, color: C.label, fontFamily: FONT, letterSpacing: 1.2, fontWeight: 700 }}>ENTITY TRACKING</span>
        {onClose && (
          <button
            onClick={onClose}
            style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 4, color: C.muted, cursor: "pointer", fontFamily: FONT, fontSize: 10, padding: "2px 8px" }}
          >
            Clear
          </button>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", paddingBottom: 8, borderBottom: `1px solid ${C.border}` }}>
        <span style={{ color: C.kpiArr, fontFamily: FONT, fontSize: 13, fontWeight: 700 }}>
          #{entity.id}
        </span>
        {entity.attrs?.entityId != null && (
          <span style={{ color: C.muted, fontFamily: FONT, fontSize: 11 }}>
            ({entity.attrs.entityId})
          </span>
        )}
        <span style={{ color: C.text, fontFamily: FONT, fontSize: 12 }}>{entity.type}</span>
        <Tag label={formatStatus(entity.status)} color={entity.status === "waiting" ? C.amber : entity.status === "serving" ? C.accent : entity.status === "batch" ? C.purple : C.green} />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 16px" }}>
        <div style={rowStyle}>
          <span style={labelStyle}>Arrival</span>
          <span style={valueStyle}>{entity.arrivalTime != null ? `t=${entity.arrivalTime.toFixed(1)}` : "—"}</span>
        </div>
        {heldServers.length > 0 && (
          <div style={rowStyle}>
            <span style={labelStyle}>{heldServers.length > 1 ? "Servers" : "Server"}</span>
            <span style={valueStyle}>
              {heldServers.length > 1
                ? heldServers.map(s => `#${s.id} (${s.type})`).join(", ")
                : `#${heldServers[0].id}`}
            </span>
          </div>
        )}
        {entity.queue != null && (
          <div style={rowStyle}>
            <span style={labelStyle}>Queue</span>
            <span style={{ ...valueStyle, color: C.cEvent }}>{entity.queue}</span>
          </div>
        )}
        {waitingAge != null && (
          <div style={rowStyle}>
            <span style={labelStyle}>Waiting</span>
            <span style={{ ...valueStyle, color: C.amber }}>{waitingAge.toFixed(1)}t</span>
          </div>
        )}
        {entity.waitingFor?.queueName && (
          <div style={rowStyle}>
            <span style={labelStyle}>Waiting for</span>
            <span style={{ ...valueStyle, color: C.amber }}>{entity.waitingFor.queueName}</span>
          </div>
        )}
        {entity.loopCount > 0 && (
          <div style={rowStyle}>
            <span style={labelStyle}>Loops</span>
            <span style={{ ...valueStyle, color: C.purple }}>{entity.loopCount}x</span>
          </div>
        )}
        {entity.completionTime != null && (
          <div style={rowStyle}>
            <span style={labelStyle}>Completed</span>
            <span style={{ ...valueStyle, color: C.green }}>t={entity.completionTime.toFixed(1)}</span>
          </div>
        )}
        {entity.renegeTime != null && (
          <div style={rowStyle}>
            <span style={labelStyle}>Reneged</span>
            <span style={{ ...valueStyle, color: C.red }}>t={entity.renegeTime.toFixed(1)}</span>
          </div>
        )}
        {entity.sojournTime != null && (
          <div style={rowStyle}>
            <span style={labelStyle}>Sojourn</span>
            <span style={{ ...valueStyle, color: C.kpiSvc }}>{entity.sojournTime.toFixed(1)}t</span>
          </div>
        )}
      </div>

      {entity.attrs && Object.keys(entity.attrs).filter(k => k !== "entityId").length > 0 && (
        <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 8 }}>
          <div style={{ fontSize: 9, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, marginBottom: 4, textTransform: "uppercase" }}>Attributes</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 16px" }}>
            {Object.entries(entity.attrs).filter(([k]) => k !== "entityId").map(([k, v]) => (
              <div key={k} style={rowStyle}>
                <span style={labelStyle}>{k}</span>
                <span style={valueStyle}>{formatAttrValue(v)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {stages.length > 0 && (
        <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 8 }}>
          <div style={{ fontSize: 9, color: C.muted, fontFamily: FONT, letterSpacing: 1.2, marginBottom: 6, textTransform: "uppercase" }}>
            Service Stages ({stages.length})
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {stages.map((s, i) => (
              <div key={i} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 10px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                  <span style={{ color: C.cEvent, fontFamily: FONT, fontSize: 10, fontWeight: 700 }}>
                    Stage {i + 1}: {s.queueName || "—"}
                  </span>
                  <span style={{ color: C.muted, fontFamily: FONT, fontSize: 9 }}>
                    {s.serverTypes ? s.serverTypes.join(", ") : s.serverType}
                  </span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "2px 12px" }}>
                  <div style={{ fontSize: 10, color: C.muted }}>Waited</div>
                  <div style={{ fontSize: 10, color: C.amber, fontWeight: 700 }}>{s.stageWait != null ? `${Number(s.stageWait).toFixed(1)}t` : "—"}</div>
                  <div style={{ fontSize: 10, color: C.muted }}>Service</div>
                  <div style={{ fontSize: 10, color: C.accent, fontWeight: 700 }}>{s.stageService != null ? `${Number(s.stageService).toFixed(1)}t` : "—"}</div>
                  {s.interruptions > 0 && (
                    <>
                      <div style={{ fontSize: 10, color: C.muted }}>Interrupted</div>
                      <div style={{ fontSize: 10, color: C.amber, fontWeight: 700 }}
                        title={(s.serviceSegments || []).map(seg => `served ${Number(seg.serviceStartedAt).toFixed(1)}–${Number(seg.serviceEndedAt).toFixed(1)}t`).join(", ")}>
                        {s.interruptions}×
                      </div>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Entities tab (split view) ───────────────────────────────────────────────

function EntitiesTab({ snap, selectedEntityId, onEntitySelect }) {
  const { C, FONT } = useTheme();
  const [filterText,   setFilterText]   = useState("");
  const [filterStatus, setFilterStatus] = useState("all");

  if (!snap) {
    return <div style={{ color: C.muted, fontFamily: FONT, fontSize: 12 }}>No snapshot yet.</div>;
  }
  const entities = (snap.entities || [])
    .filter(e => e.role !== "server" && e.status !== "done" && e.status !== "reneged" && e.status !== "balked");

  const displayed = entities.filter(e => {
    if (filterStatus !== "all" && e.status !== filterStatus) return false;
    if (filterText.trim()) {
      const q = filterText.toLowerCase();
      const loc = e.status === "waiting"
        ? (e.queue || "")
        : (e.ceventName || e.lastQueue || e.queue || "");
      return String(e.id).includes(q) ||
        (e.type || "").toLowerCase().includes(q) ||
        loc.toLowerCase().includes(q) ||
        String(e.attrs?.entityId ?? "").toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div style={{ display: "flex", gap: 16, height: "100%", flexWrap: "wrap", alignContent: "flex-start" }}>
      {/* Left: Entity List */}
      <div style={{ flex: "1 1 200px", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input
            placeholder="Filter by ID, type or location…"
            value={filterText}
            onChange={ev => setFilterText(ev.target.value)}
            style={{ flex: 1, background: "transparent", border: `1px solid ${C.border}`, borderRadius: 4,
              color: C.text, fontFamily: FONT, fontSize: 11, padding: "5px 8px" }}
          />
          <select
            value={filterStatus}
            onChange={ev => setFilterStatus(ev.target.value)}
            style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 4,
              color: C.text, fontFamily: FONT, fontSize: 11, padding: "5px 6px" }}
          >
            <option value="all">All</option>
            <option value="waiting">Waiting</option>
            <option value="serving">Serving</option>
          </select>
        </div>
        <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT }}>
          {displayed.length}{displayed.length !== entities.length ? ` of ${entities.length}` : ""} active {entities.length === 1 ? "entity" : "entities"}
        </div>
        {displayed.length === 0 ? (
          <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontStyle: "italic" }}>
            {entities.length === 0 ? "No active customer entities." : "No entities match the filter."}
          </div>
        ) : (
          <div style={{ overflowY: "auto", flex: 1 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", color: C.text, fontSize: 11 }}>
              <thead>
                <tr style={{ color: C.muted, borderBottom: `2px solid ${C.border}` }}>
                  <th scope="col" style={{ padding: "4px 8px", textAlign: "left" }}>ID</th>
                  <th scope="col" style={{ padding: "4px 8px", textAlign: "left" }}>Type</th>
                  <th scope="col" style={{ padding: "4px 8px", textAlign: "left" }}>Status</th>
                  <th scope="col" style={{ padding: "4px 8px", textAlign: "left" }}>Location</th>
                  <th scope="col" style={{ padding: "4px 8px", textAlign: "right" }}>Age</th>
                </tr>
              </thead>
              <tbody>
                {displayed.map(e => {
                  const journey = snap.clock != null ? snap.clock - (e.arrivalTime || 0) : null;
                  const location = e.status === "waiting"
                    ? (e.queue || "—")
                    : e.status === "serving"
                      ? (e.ceventName || e.lastQueue || "—")
                      : (e.queue || e.lastQueue || "—");
                  const isSelected = selectedEntityId === e.id;
                  return (
                    <tr
                      key={e.id}
                      onClick={() => onEntitySelect?.(isSelected ? null : e.id)}
                      style={{
                        borderBottom: `1px solid ${C.bg}`,
                        cursor: "pointer",
                        background: isSelected ? `${C.accent}18` : "transparent",
                      }}
                    >
                      <td style={{ padding: "4px 8px", color: C.kpiArr, fontFamily: FONT, fontWeight: 700 }}>
                        #{e.id}
                        {e.attrs?.entityId != null && (
                          <span style={{ color: C.muted, fontWeight: 400 }}> ({e.attrs.entityId})</span>
                        )}
                      </td>
                      <td style={{ padding: "4px 8px", fontFamily: FONT }}>{e.type}</td>
                      <td style={{ padding: "4px 8px" }}>
                        <Tag label={formatStatus(e.status)} color={e.status === "waiting" ? C.amber : e.status === "serving" ? C.accent : C.green} />
                      </td>
                      <td style={{ padding: "4px 8px", color: C.cEvent, fontFamily: FONT }}>{location}</td>
                      <td style={{ padding: "4px 8px", textAlign: "right", color: C.amber, fontFamily: FONT, fontWeight: 700 }}>
                        {journey != null ? `${journey.toFixed(1)}t` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Right: Inspector */}
      <div style={{ flex: "2 1 200px", minWidth: 0, overflowY: "auto" }}>
        <EntityInspector
          entity={selectedEntityId != null ? entities.find(e => e.id === selectedEntityId) : null}
          snap={snap}
          onClose={onEntitySelect ? () => onEntitySelect(null) : undefined}
        />
      </div>
    </div>
  );
}

// ── Resources tab ────────────────────────────────────────────────────────────

function extractServerTypeName(cEvent) {
  const effect = Array.isArray(cEvent.effect) ? cEvent.effect.join(' ') : (cEvent.effect || '');
  const m = effect.match(/ASSIGN\s*\([^,]+,\s*([^)]+)\)/i);
  return m ? m[1].trim() : (cEvent.serverType || cEvent.resourceType || null);
}

function ResourcesTab({ snap, model }) {
  const { C, FONT } = useTheme();
  const [filterText,   setFilterText]   = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [collapsed, setCollapsed] = useState(new Set());

  const serverTypes = (model?.entityTypes || []).filter(et => et.role === "server");

  const toggleCollapse = (id) =>
    setCollapsed(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });

  // Map each server type name -> C-events that use it
  const activitiesByServerType = useMemo(() => {
    const map = {};
    for (const ce of (model?.cEvents || [])) {
      const stn = extractServerTypeName(ce);
      if (!stn) continue;
      if (!map[stn]) map[stn] = [];
      map[stn].push(ce.name || ce.id);
    }
    return map;
  }, [model?.cEvents]);

  const computed = useMemo(() => serverTypes.map(et => {
    const allEntities = snap?.entities || [];
    const servers = allEntities.filter(s => s.role === "server" &&
      s.type?.trim().toLowerCase() === et.name?.trim().toLowerCase());
    const busyCount = servers.filter(s => s.status === "busy" && !s._suspended).length;
    const idleCount = servers.filter(s => s.status === "idle" && !s._suspended).length;
    const failedCount = servers.filter(s => s.status === "failed").length;
    const suspendedCount = servers.filter(s => s._suspended).length;
    const utilisation = servers.length > 0 ? (busyCount / servers.length) * 100 : 0;
    const liveData = {
      serverTypeName: et.name,
      capacity: servers.length || (et.count ?? 1),
      busyCount, idleCount, failedCount, suspendedCount, utilisation,
      clock: snap?.clock,
      servers: servers.map(srv => {
        const cust = allEntities.find(e => e.id === srv.currentCustId);
        return {
          id: srv.id,
          status: srv.status,
          suspended: srv._suspended,
          customerId: cust?.id,
          customerType: cust?.type,
          ceventName: cust?.ceventName ?? null,
          serviceStart: srv.serviceStart,
          scheduledDuration: srv.scheduledDuration,
          starvationTime: srv._starvationTime || 0,
          downtime: srv._downtime || 0,
          busyTime: srv._busyTime || 0,
        };
      }),
    };
    return { et, liveData };
  }), [serverTypes, snap]);

  const visible = useMemo(() => computed.filter(({ et, liveData }) => {
    if (filterText.trim() && !et.name.toLowerCase().includes(filterText.toLowerCase())) return false;
    if (filterStatus === "busy")      return liveData.busyCount > 0;
    if (filterStatus === "failed")    return liveData.failedCount > 0;
    if (filterStatus === "suspended") return liveData.suspendedCount > 0;
    if (filterStatus === "idle")      return liveData.busyCount === 0 && liveData.failedCount === 0;
    return true;
  }), [computed, filterText, filterStatus]);

  if (!snap) {
    return <div style={{ color: C.muted, fontFamily: FONT, fontSize: 12 }}>No snapshot yet.</div>;
  }
  if (serverTypes.length === 0) {
    return <div style={{ color: C.muted, fontFamily: FONT, fontSize: 12, fontStyle: "italic" }}>No server resource types defined.</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
      {/* Filter bar */}
      <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
        <input
          placeholder="Filter resource types…"
          value={filterText}
          onChange={ev => setFilterText(ev.target.value)}
          style={{ flex: 1, background: "transparent", border: `1px solid ${C.border}`,
            borderRadius: 4, color: C.text, fontFamily: FONT, fontSize: 11,
            padding: "5px 8px" }}
        />
        <select
          value={filterStatus}
          onChange={ev => setFilterStatus(ev.target.value)}
          style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 4,
            color: C.text, fontFamily: FONT, fontSize: 11, padding: "5px 6px" }}
        >
          <option value="all">All</option>
          <option value="busy">Has Busy</option>
          <option value="failed">Has Failed</option>
          <option value="suspended">Has Suspended</option>
          <option value="idle">All Idle</option>
        </select>
      </div>
      <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, marginBottom: 8 }}>
        {visible.length}{visible.length !== serverTypes.length ? ` of ${serverTypes.length}` : ""} resource {serverTypes.length === 1 ? "type" : "types"}
      </div>

      {/* Collapsible sections */}
      {visible.length === 0 ? (
        <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontStyle: "italic" }}>
          No resource types match the filter.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {visible.map(({ et, liveData }) => {
            const isCollapsed = collapsed.has(et.id);
            const utilColor = liveData.utilisation > 90 ? C.red : liveData.utilisation > 70 ? C.amber : C.green;
            const activities = activitiesByServerType[et.name] || [];
            return (
              <div key={et.id} style={{ border: `1px solid ${C.border}`, borderRadius: 6, overflow: "hidden" }}>
                <div
                  onClick={() => toggleCollapse(et.id)}
                  style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px",
                    background: C.panel, cursor: "pointer", userSelect: "none" }}
                >
                  <span style={{ color: C.muted, fontSize: 10 }}>{isCollapsed ? "▶" : "▼"}</span>
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
                    <span style={{ fontFamily: FONT, fontSize: 12, fontWeight: 600, color: C.text }}>
                      {et.name}
                    </span>
                    {activities.length > 0 && (
                      <span style={{ fontSize: 10, color: C.cEvent, fontFamily: FONT }}>
                        {activities.join(' · ')}
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 10, color: C.muted, fontFamily: FONT }}>{liveData.capacity} cap</span>
                  <Tag label={`${liveData.busyCount} busy`}   color={C.busy} />
                  <Tag label={`${liveData.idleCount} idle`}   color={C.idle} />
                  {liveData.failedCount > 0 &&
                    <Tag label={`${liveData.failedCount} of ${liveData.capacity} failed`} color={C.red} />}
                  {liveData.suspendedCount > 0 &&
                    <Tag label={`${liveData.suspendedCount} susp`} color={C.muted} />}
                  <span style={{ fontSize: 10, fontFamily: FONT, color: utilColor, fontWeight: 700 }}>
                    {liveData.utilisation.toFixed(0)}%
                  </span>
                </div>
                {!isCollapsed && (
                  <div style={{ padding: "10px 10px" }}>
                    <ActivityDetail label={et.name} liveData={liveData} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── FEL tab ──────────────────────────────────────────────────────────────────

function FelTab({ snap, model }) {
  const { C, FONT } = useTheme();
  const fel = snap?.felPreview;
  if (!snap) {
    return <div style={{ color: C.muted, fontFamily: FONT, fontSize: 12 }}>Run the simulation to see the Future Events List.</div>;
  }
  if (!fel || fel.length === 0) {
    return <div style={{ color: C.muted, fontFamily: FONT, fontSize: 12 }}>FEL is empty — simulation complete.</div>;
  }
  const clock = snap.clock || 0;
  const currentWallTime = model?.epoch ? formatSimWallTime(clock, model.epoch, model.timeUnit || "minutes") : null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT }}>
        {fel.length} event{fel.length !== 1 ? "s" : ""} scheduled · clock t={fmt(clock, 1)}
        {currentWallTime && <span style={{ color: C.accent, marginLeft: 8 }}>{currentWallTime}</span>}
        {fel.length === 100 && <span style={{ color: C.amber }}> (showing first 100)</span>}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, fontFamily: FONT }}>
          <thead>
            <tr style={{ borderBottom: `2px solid ${C.border}` }}>
              <th style={{ padding: "4px 10px", textAlign: "left", color: C.muted, fontSize: 10 }}>Scheduled t</th>
              <th style={{ padding: "4px 10px", textAlign: "left", color: C.muted, fontSize: 10 }}>Δ from now</th>
              <th style={{ padding: "4px 10px", textAlign: "left", color: C.muted, fontSize: 10 }}>Event</th>
              <th style={{ padding: "4px 10px", textAlign: "left", color: C.muted, fontSize: 10 }}>Entity</th>
              <th style={{ padding: "4px 10px", textAlign: "left", color: C.muted, fontSize: 10 }}>Type</th>
            </tr>
          </thead>
          <tbody>
            {fel.map((e, i) => {
              const delta = e.scheduledTime - clock;
              return (
                <tr key={i} style={{ borderBottom: `1px solid ${C.bg}`, background: i % 2 === 0 ? "transparent" : `${C.bg}55` }}>
                  <td style={{ padding: "4px 10px", color: C.bEvent, fontFamily: "monospace", fontWeight: 700 }}>
                    {fmt(e.scheduledTime, 2)}
                  </td>
                  <td style={{ padding: "4px 10px", color: delta < 0.01 ? C.amber : C.muted, fontFamily: "monospace" }}>
                    +{fmt(delta, 2)}
                  </td>
                  <td style={{ padding: "4px 10px", color: C.text }}>{e.name}</td>
                  <td style={{ padding: "4px 10px", color: e.contextEntityId != null ? C.kpiArr : C.muted }}>
                    {e.contextEntityId != null ? `#${e.contextEntityId}` : "—"}
                  </td>
                  <td style={{ padding: "4px 10px" }}>
                    {e.isRenege
                      ? <span style={{ color: C.reneged, fontSize: 10, fontWeight: 700 }}>RENEGE</span>
                      : <span style={{ color: C.bEvent, fontSize: 10 }}>B-event</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── State Variables ───────────────────────────────────────────────────────────

// Live state-variable values plus a change history attributing each write to the
// firing B/C event. Values flash briefly when they change during a run.
function StateVariablesTab({ snap, model, stateChanges = [] }) {
  const { C, FONT } = useTheme();
  const vars = (model?.stateVariables || []).filter(sv => sv.name);
  const scalars = snap?.scalars || {};
  const prevScalarsRef = useRef(null);
  const [flash, setFlash] = useState({});
  const flashTimersRef = useRef({});

  useEffect(() => {
    const prev = prevScalarsRef.current;
    prevScalarsRef.current = scalars;
    if (!prev) return;
    const changed = {};
    for (const name of Object.keys(scalars)) {
      if (prev[name] !== scalars[name]) changed[name] = true;
    }
    if (Object.keys(changed).length === 0) return;
    setFlash(prevFlash => ({ ...prevFlash, ...changed }));
    for (const name of Object.keys(changed)) {
      clearTimeout(flashTimersRef.current[name]);
      flashTimersRef.current[name] = setTimeout(() => {
        setFlash(f => { const n = { ...f }; delete n[name]; return n; });
      }, 600);
    }
  }, [scalars]);

  useEffect(() => () => { Object.values(flashTimersRef.current).forEach(clearTimeout); }, []);

  if (vars.length === 0) {
    return (
      <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontStyle: "italic" }}>
        No state variables defined. Add one in the Model Data tab to track a counter, gate, or value that changes during a run.
      </div>
    );
  }

  const history = [...stateChanges].reverse();

  const cardGridStyle = {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
    gap: 8,
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontWeight: 700, letterSpacing: 1.2 }}>
          CURRENT VALUES
        </div>
        <div style={cardGridStyle}>
          {vars.map(sv => {
            const value = scalars[sv.name];
            const isFlashing = !!flash[sv.name];
            return (
              <div
                key={sv.name}
                title={sv.description || undefined}
                style={{
                  background: isFlashing ? C.amber + "22" : C.panel,
                  border: `1px solid ${isFlashing ? C.amber : C.border}`,
                  borderRadius: 6,
                  padding: "8px 10px",
                  minWidth: 0,
                  transition: "background 0.2s, border-color 0.2s",
                }}
              >
                <div style={{ fontSize: 9, color: C.muted, fontFamily: FONT, letterSpacing: 1, fontWeight: 700, marginBottom: 4 }}>
                  {sv.name.toUpperCase()}
                </div>
                <div style={{ fontSize: 14, color: isFlashing ? C.amber : C.text, fontFamily: FONT, fontWeight: 700, lineHeight: 1.2 }}>
                  {Number.isFinite(value) ? value : "—"}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontWeight: 700, letterSpacing: 1.2 }}>
          CHANGE HISTORY
        </div>
        {history.length === 0 ? (
          <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontStyle: "italic" }}>
            No state variable changes yet — step the simulation to see each write attributed to the event that caused it.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {history.slice(0, 100).map((c, i) => (
              <div
                key={`${c.time}-${c.variable}-${i}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  background: C.bg,
                  border: `1px solid ${C.border}`,
                  borderRadius: 5,
                  padding: "5px 10px",
                  fontFamily: FONT,
                  fontSize: 11,
                }}
              >
                <span style={{ color: C.muted, minWidth: 56 }}>t={Number.isFinite(c.time) ? c.time : "—"}</span>
                <span style={{ color: C.purple, fontWeight: 700, minWidth: 90 }}>{c.variable}</span>
                <span style={{ color: C.muted }}>{c.from} → <strong style={{ color: C.text }}>{c.to}</strong></span>
                <div style={{ flex: 1 }} />
                <span style={{ color: c.phase === "C" ? C.cEvent : C.bEvent, fontWeight: 600 }}>
                  {c.sourceEventName || c.sourceEventId || "—"}
                </span>
                <span style={{ color: C.muted, fontSize: 10 }}>{c.phase === "C" ? "C-event" : "B-event"}</span>
              </div>
            ))}
            {history.length > 100 && (
              <div style={{ fontSize: 10, color: C.muted, fontFamily: FONT, fontStyle: "italic" }}>
                Showing the most recent 100 of {history.length} changes.
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── BottomPanel ───────────────────────────────────────────────────────────────

export function BottomPanel({ log, snap, model, hasResults = false, selectedNodeLabel, onClearFilter, selectedEntityId, onEntitySelect, entityFocusRequest = 0, onNodeSelect, timeSeries, waitDist, stateChanges = [] }) {
  const { C, FONT } = useTheme();
  const [activeTab, setActiveTab] = useState(() => {
    try { const t = localStorage.getItem("des.bottomPanel.tab"); return TABS.some(tab => tab.id === t) ? t : "log"; } catch { return "log"; }
  });
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem("des.bottomPanel.collapsed") !== "0"; } catch { return true; }
  });
  const [bodyHeight, setBodyHeight] = useState(() => {
    try { const s = parseInt(localStorage.getItem("des.bottomPanel.height"), 10); return Number.isFinite(s) ? Math.max(PANEL_MIN_HEIGHT, Math.min(PANEL_MAX_HEIGHT, s)) : BOTTOM_PANEL_BODY_HEIGHT; } catch { return BOTTOM_PANEL_BODY_HEIGHT; }
  });
  const [maximized, setMaximized] = useState(false);
  const [stageKpiSectionsOpen, setStageKpiSectionsOpen] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(STAGE_KPI_SECTIONS_KEY) || "null");
      return stored ? { ...STAGE_KPI_SECTION_DEFAULTS, ...stored } : { ...STAGE_KPI_SECTION_DEFAULTS };
    } catch { return { ...STAGE_KPI_SECTION_DEFAULTS }; }
  });
  const toggleStageKpiSection = (id) => {
    setStageKpiSectionsOpen(prev => {
      const next = { ...prev, [id]: !prev[id] };
      try { localStorage.setItem(STAGE_KPI_SECTIONS_KEY, JSON.stringify(next)); } catch { /* storage unavailable (private mode) — non-critical */ }
      return next;
    });
  };
  const dragStateRef = useRef(null);
  const bodyHeightRef = useRef(bodyHeight);
  useEffect(() => { bodyHeightRef.current = bodyHeight; }, [bodyHeight]);

  useEffect(() => {
    const handlePointerMove = (event) => {
      if (!dragStateRef.current) return;
      event.preventDefault();
      const clientY = event.touches ? event.touches[0].clientY : event.clientY;
      // The handle sits on the panel's bottom edge, so the body grows as the
      // pointer moves down and shrinks as it moves up.
      const delta = clientY - dragStateRef.current.startY;
      const newH = Math.min(PANEL_MAX_HEIGHT, Math.max(PANEL_MIN_HEIGHT, dragStateRef.current.startHeight + delta));
      setBodyHeight(newH);
      try { localStorage.setItem("des.bottomPanel.height", String(newH)); } catch { /* storage unavailable (private mode) — non-critical */ }
    };
    const handlePointerUp = () => {
      dragStateRef.current = null;
    };
    window.addEventListener("mousemove", handlePointerMove);
    window.addEventListener("mouseup", handlePointerUp);
    window.addEventListener("touchmove", handlePointerMove, { passive: false });
    window.addEventListener("touchend", handlePointerUp);
    return () => {
      window.removeEventListener("mousemove", handlePointerMove);
      window.removeEventListener("mouseup", handlePointerUp);
      window.removeEventListener("touchmove", handlePointerMove);
      window.removeEventListener("touchend", handlePointerUp);
    };
  }, []);

  // An entity picked outside the Entities tab (the Run inspector, the step
  // log) only sets the selection, which is invisible unless the Entity Details tab
  // is open. Open it, expanded, and bring the panel into view.
  const panelRef = useRef(null);
  const showEntitiesTab = useCallback(() => {
    setActiveTab("entities");
    setCollapsed(false);
    try { localStorage.setItem("des.bottomPanel.tab", "entities"); localStorage.setItem("des.bottomPanel.collapsed", "0"); } catch { /* storage unavailable (private mode) — non-critical */ }
    requestAnimationFrame(() => panelRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }));
  }, []);
  useEffect(() => {
    if (entityFocusRequest > 0) showEntitiesTab();
  }, [entityFocusRequest, showEntitiesTab]);
  const inspectEntityFromLog = (id) => {
    onEntitySelect?.(id);
    if (id != null) showEntitiesTab();
  };

  const startResize = (event) => {
    event.preventDefault();
    setMaximized(false);
    const clientY = event.touches ? event.touches[0].clientY : event.clientY;
    dragStateRef.current = { startY: clientY, startHeight: bodyHeight };
  };

  const tabBtnStyle = (id) => ({
    background: activeTab === id ? C.border : "transparent",
    border: "none",
    borderRadius: 4,
    color: activeTab === id ? C.text : C.muted,
    cursor: "pointer",
    fontFamily: FONT,
    fontSize: 11,
    padding: "5px 10px",
  });

  const chevronStyle = {
    background: "none",
    border: `1px solid ${C.border}`,
    borderRadius: 4,
    color: C.muted,
    cursor: "pointer",
    fontFamily: FONT,
    fontSize: 11,
    padding: "3px 8px",
  };

  const resolvedBodyHeight = maximized
    ? PANEL_MAXIMIZED_HEIGHT
    : `${Math.max(bodyHeight, activeTab === "stagekpis" ? STAGE_KPI_BODY_MIN_HEIGHT : bodyHeight)}px`;

  const resolvedMinHeight = maximized
    ? PANEL_MAXIMIZED_HEIGHT
    : `${Math.max(bodyHeight, activeTab === "stagekpis" ? STAGE_KPI_BODY_MIN_HEIGHT : bodyHeight)}px`;

  return (
    <div ref={panelRef} style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8 }}>
      {/* Header: tabs + collapse toggle */}
      <div style={{
        display: "flex",
        alignItems: "center",
        gap: 2,
        padding: "6px 10px",
        borderBottom: collapsed ? "none" : `1px solid ${C.border}`,
        flexWrap: "wrap",
        rowGap: 4,
      }}>
        <div role="tablist" aria-label="Bottom panel tabs"
          style={{ display: "flex", background: C.bg, borderRadius: 5, padding: 2, gap: 1, flexWrap: "wrap" }}>
          {TABS.map(tab => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={activeTab === tab.id}
              aria-disabled={tab.disabled}
              disabled={tab.disabled}
              onClick={() => { if (!tab.disabled) { setActiveTab(tab.id); setCollapsed(false); try { localStorage.setItem("des.bottomPanel.tab", tab.id); localStorage.setItem("des.bottomPanel.collapsed", "0"); } catch { /* storage unavailable (private mode) — non-critical */ } } }}
              style={{ ...tabBtnStyle(tab.id), opacity: tab.disabled ? 0.4 : 1, cursor: tab.disabled ? "not-allowed" : "pointer" }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        <button
          aria-label={collapsed ? "Expand details panel" : "Collapse details panel"}
          onClick={() => setCollapsed(c => { const next = !c; try { localStorage.setItem("des.bottomPanel.collapsed", next ? "1" : "0"); } catch { /* storage unavailable (private mode) — non-critical */ } return next; })}
          style={chevronStyle}
        >
          {collapsed ? "▼" : "▲"}
        </button>
      </div>

      {/* Body */}
      {!collapsed && (
        <div
          aria-label="Bottom panel content"
          style={{
            padding: 14,
            height: resolvedBodyHeight,
            minHeight: resolvedMinHeight,
            maxHeight: maximized ? PANEL_MAXIMIZED_HEIGHT : `${PANEL_MAX_HEIGHT}px`,
            overflowY: "auto",
            overflowX: "hidden",
          }}
        >
          {activeTab === "log"       && <LogTab log={log.slice(-50)} selectedNodeLabel={selectedNodeLabel} onClearFilter={onClearFilter} onEntitySelect={inspectEntityFromLog} onNodeSelect={onNodeSelect} model={model} />}
          {activeTab === "entities"  && <EntitiesTab snap={snap} selectedEntityId={selectedEntityId} onEntitySelect={onEntitySelect} />}
          {activeTab === "resources" && <ResourcesTab snap={snap} model={model} />}
          {activeTab === "fel"       && <FelTab snap={snap} model={model} />}
          {activeTab === "charts"    && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {waitDist && Object.keys(waitDist).length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {!hasResults && (
                    <div style={{ fontSize: 10, color: C.green, fontFamily: FONT, fontWeight: 700, letterSpacing: 1.2 }}>
                      ● LIVE — wait time distributions updating as simulation runs
                    </div>
                  )}
                  <QueueHistogram waitDist={waitDist} />
                </div>
              ) : (
                <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontStyle: "italic" }}>
                  Wait time histograms will appear here once entities complete service.
                </div>
              )}
              {timeSeries ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {!hasResults && (
                    <div style={{ fontSize: 10, color: C.green, fontFamily: FONT, fontWeight: 700, letterSpacing: 1.2 }}>
                      ● LIVE — queue depth updating as simulation runs
                    </div>
                  )}
                  <QueueDepthTimePlot timeSeries={timeSeries} queues={model.queues} timeUnit={model.timeUnit} />
                  <QueueWaitTimePlot timeSeries={timeSeries} queues={model.queues} timeUnit={model.timeUnit} />
                  <ContainerLevelTimePlot timeSeries={timeSeries} containerTypes={model.containerTypes} timeUnit={model.timeUnit} />
                </div>
              ) : (
                <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontStyle: "italic" }}>
                  Queue depth over time: run with "Collect time-series" enabled.
                </div>
              )}
            </div>
          )}
          {activeTab === "stagekpis" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              <EventCountsTable snap={snap} model={model} sectionsOpen={stageKpiSectionsOpen} onToggleSection={toggleStageKpiSection} />
              <StageKpisTable snap={snap} model={model} sectionsOpen={stageKpiSectionsOpen} onToggleSection={toggleStageKpiSection} />
            </div>
          )}
          {activeTab === "statevars" && <StateVariablesTab snap={snap} model={model} stateChanges={stateChanges} />}
        </div>
      )}
      {!collapsed && !maximized && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize bottom panel"
          onMouseDown={startResize}
          onTouchStart={startResize}
          style={{
            height: 16,
            cursor: "ns-resize",
            touchAction: "none",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderTop: `1px solid ${C.border}`,
          }}
        >
          <div style={{ width: 44, height: 3, borderRadius: 999, background: C.border }} />
        </div>
      )}
    </div>
  );
}
