// ui/execute/ExecuteCanvas.jsx — read-only canvas view for the Execute panel
// Derives graph topology from canonical model_json (same helper as Visual Designer).
// Receives live snap state and overlays queue depths, server busy/idle counts on each node.
// Returns null when the model yields no derivable nodes — caller falls back to VisualView.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
} from "../shared/xyflow.js";
import "@xyflow/react/dist/style.css";
import { FONT, SANS, TOKEN_COLORS } from "../shared/tokens.js";
import { useFitNodeRef } from "../shared/useFitNodeRef.js";
import { deriveGraphFromModel, searchGraphNodes, projectCollapsedSections } from "../visual-designer/graph.js";
import { SectionCardNode } from "./SectionCardNode.jsx";
import { computeSectionLiveStats } from "./sectionLiveStats.js";
import { ExecuteSourceNode }   from "./ExecuteSourceNode.jsx";
import { ExecuteQueueNode }    from "./ExecuteQueueNode.jsx";
import { ExecuteActivityNode } from "./ExecuteActivityNode.jsx";
import { ExecuteSinkNode }     from "./ExecuteSinkNode.jsx";
import { ExecuteContainerNode } from "./ExecuteContainerNode.jsx";
import { AnimatedEdge }        from "./AnimatedEdge.jsx";
import { formatSimWallTime }   from "../../engine/clockUtils.js";
import { isMerged }            from "../../engine/entities.js";
import { formatDistributionLabel } from "../../model/distributionFormat.js";
import { DEFAULT_KPI_SLOTS } from "./execute-constants.js";
import { computeExecuteLayout, EXEC_NODE_WIDTH, EXEC_CARD_HEIGHT, computeCanvasFillHeight } from "./executeLayout.js";
import { SectionPanelNode } from "../visual-designer/SectionPanelNode.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";
import { resolveEntityIconKey } from "../shared/entityIcons.jsx";
import { formatReadout } from "../shared/utils.js";
import { NodeDetailSidebar } from "./NodeDetailSidebar.jsx";
import { DockedSidePanel } from "../shared/DockedSidePanel.jsx";
import { useResizableWidth } from "../shared/ResizeHandle.jsx";
import { useViewport, BP } from "../shared/hooks.js";
import { buildServerTypeIndex, deriveActivityLiveData } from "./activityLiveData.js";
import { effectText } from "../../model/macroParser.js";
import { computeRoutingBranchStates, computeRoutingSwitchDeps } from "../../model/predicateEvaluate.js";
export { DEFAULT_KPI_SLOTS };

// ── Canvas height (maximise-by-default, F9C.9) ───────────────────────────────
const CANVAS_DRAG_MIN = 250;
const CANVAS_DRAG_MAX = 900;
// computeCanvasFillHeight now lives in executeLayout.js (a pure, component-
// free module) so the Draw canvas can reuse it too without crossing the
// Execute/Designer component boundary (ADR-020) — re-exported here so
// existing imports from this file keep working.
export { computeCanvasFillHeight };

// ── Configurable KPI bar (F9C.7) ─────────────────────────────────────────────

function preferMetricValue(primary, fallback) {
  if (fallback == null) return primary ?? null;
  if (primary == null) return fallback;
  if (primary === 0 && fallback !== 0) return fallback;
  return primary;
}

function resolveKpiValue(key, snap, entities, summary, totals) {
  // Entities merged into another one (MATCH, JOIN, UNBATCH) are not counted twice.
  const customers = entities.filter(e => e.role !== "server" && !isMerged(e));
  const doneCount = customers.filter(e => e.status === "done").length;
  const renegedCount = customers.filter(e => e.status === "reneged").length;
  const balkedCount = customers.filter(e => e.status === "balked").length;
  switch (key) {
    case "arrived": return preferMetricValue(summary?.total, totals?.arrived) ?? customers.length;
    case "served":  return preferMetricValue(summary?.served, totals?.served) ?? doneCount ?? snap.served ?? 0;
    case "reneged": return preferMetricValue(summary?.reneged, totals?.reneged) ?? renegedCount ?? snap.reneged ?? 0;
    case "balked":  return preferMetricValue(summary?.balked, totals?.balked) ?? balkedCount ?? snap.balked ?? 0;
    case "waiting": return customers.filter(e => e.status === "waiting").length;
    case "clock":   return parseFloat(snap.clock).toFixed(1);
    case "active":  return customers.filter(e => e.status !== "done" && e.status !== "reneged" && e.status !== "balked").length;
    case "avgWait": return summary?.avgWait != null ? +summary.avgWait.toFixed(1) : "—";
    default:        return "—";
  }
}

function KpiSlot({ metricKey, snap, entities, summary, totals, onEdit }) {
  const { C } = useTheme();
  const KPI_METRICS = {
    arrived: { label: "Arrived total", color: C.kpiArr },
    served:  { label: "Served total",  color: C.kpiSvc },
    reneged: { label: "Reneged total", color: C.danger },
    balked:  { label: "Balked total",  color: C.balked },
    waiting: { label: "Waiting now",   color: C.bEvent },
    clock:   { label: "Sim Clock",     color: C.server },
    active:  { label: "Active now",    color: C.cEvent  },
    avgWait: { label: "Avg wait time", color: C.amber   },
  };
  const [hovered,  setHovered]  = useState(false);
  const [editing,  setEditing]  = useState(false);
  const meta  = KPI_METRICS[metricKey] || { label: metricKey, color: C.muted };
  const value = snap ? resolveKpiValue(metricKey, snap, entities, summary, totals) : "—";

  return (
    <div
      style={{
        background: C.panel, border: `1px solid ${C.border}`,
        borderTop: `3px solid ${meta.color}`,
        borderRadius: 8, padding: "10px 12px",
        textAlign: "center", position: "relative",
        display: "flex", flexDirection: "column", justifyContent: "center",
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); setEditing(false); }}
    >
      {hovered && (
        <button
          aria-label={`Change ${meta.label} slot`}
          onClick={() => setEditing(e => !e)}
          style={{ position: "absolute", top: 4, right: 6, background: "none",
            border: "none", color: C.muted, cursor: "pointer", fontSize: 11, padding: 2, lineHeight: 1 }}
        >
          ✎
        </button>
      )}
      {editing && (
        <div style={{ position: "absolute", top: "100%", right: 0, zIndex: 20,
          background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6,
          padding: 4, minWidth: 120, boxShadow: "0 4px 16px rgba(0,0,0,0.35)" }}>
          {Object.entries(KPI_METRICS).map(([k, m]) => (
            <div key={k}
              onClick={() => { onEdit(k); setEditing(false); }}
              style={{ padding: "5px 10px", cursor: "pointer", fontSize: 11,
                color: k === metricKey ? C.accent : C.text, fontFamily: SANS,
                borderRadius: 4, background: k === metricKey ? `${C.accent}18` : "none" }}>
              {m.label}
            </div>
          ))}
        </div>
      )}
      <div style={{ fontSize: 10, color: C.muted, fontWeight: 600, letterSpacing: "0.8px", marginBottom: 6, fontFamily: SANS }}>
        {meta.label.toUpperCase()}
      </div>
      <div style={{ fontSize: 24, color: meta.color, fontWeight: 700, lineHeight: 1, fontFamily: FONT }}>{value}</div>
    </div>
  );
}

// ── Token animation helpers (F9C.6) ──────────────────────────────────────────

let _tokenSeq = 0;
const nextTokenId = () => ++_tokenSeq;

function entityTypeColor(typeName) {
  let hash = 0;
  for (const ch of String(typeName || "")) hash = (hash * 31 + ch.charCodeAt(0)) & 0xffffffff;
  return TOKEN_COLORS[Math.abs(hash) % TOKEN_COLORS.length];
}

const MAX_TOKENS_PER_EDGE = 5;
const TOKEN_TTL_MS = 350;

// Compare consecutive snaps to detect entity routing transitions. Returns
// { events, queuePulses }: `events` are edge-token spawns (unchanged shape,
// plus an optional `outcomeStatus` on terminal fires so the caller can color
// a reneged/balked token differently from a normal completion); `queuePulses`
// is a { [queueName]: { status, key } } map for the "entity reneged/balked
// straight out of a queue, no activity involved" case — there's no edge to
// animate a token along here (it happened while still `waiting`), so this is
// a separate, queue-local signal instead. `key` is the entity id — strictly
// increasing per queue, same convention ExecuteSourceNode's `arrivalKey`
// pulse detection already relies on.
export function detectRoutingEvents(prevSnap, currSnap, graph) {
  const events = [];
  /** @type {Record<string, {status: string, key: number}>} */
  const queuePulses = {};
  const prevById = new Map((prevSnap.entities || []).map(e => [e.id, e]));
  const edges = graph.edges || [];
  const nodes = graph.nodes || [];

  const findEdge = (predicate) => edges.find(predicate);
  const nodeById = new Map(nodes.map(n => [n.id, n]));

  // Which activity node(s) an entity could just have left, given the queue it
  // joined before starting service (claimServerForEntity sets entity.lastQueue
  // to that queue and never touches it again until the entity's next queue
  // join — see src/engine/entities.js — so it survives unchanged through the
  // whole service/delay duration up to the exact routing/completion moment
  // this function inspects). A queue usually feeds one activity; when several
  // share it this is best-effort (first match) — the same class of
  // imprecision routing branches sharing a destination queue already have.
  const activityIdsFedByQueue = (queueName) => {
    if (!queueName) return [];
    return edges
      .filter(e => e.source === "condition" && nodeById.get(e.from)?.label === queueName)
      .map(e => e.to);
  };

  const pushArrivalEdge = (queueName, entityType) => {
    const edge = findEdge(e =>
      e.source === "arrival" && nodeById.get(e.to)?.label === queueName);
    if (edge) events.push({ edgeId: edge.id, entityType });
  };
  const pushSeizeEdge = (queueName, entityType) => {
    const edge = findEdge(e =>
      e.source === "condition" && nodeById.get(e.from)?.label === queueName);
    if (edge) events.push({ edgeId: edge.id, entityType });
  };

  for (const curr of currSnap.entities || []) {
    if (curr.role === "server") continue;
    const prev = prevById.get(curr.id);
    const wasActive = prev && prev.status !== "waiting" && prev.status !== "done" && prev.status !== "reneged" && prev.status !== "balked";
    const currActive = curr.status !== "waiting" && curr.status !== "done" && curr.status !== "reneged" && curr.status !== "balked";

    if (!prev) {
      // New entity arrived → Source → Queue edge. When the entity was seized
      // in its very arrival cycle (Phase B arrives, Phase C claims — the
      // common case on a non-saturated model), `queue` is already deleted and
      // `lastQueue` holds the arrival queue: animate the arrival hop AND the
      // seize hop, since both happened between these two snapshots.
      if (curr.queue) {
        pushArrivalEdge(curr.queue, curr.type);
      } else if (currActive && curr.lastQueue) {
        pushArrivalEdge(curr.lastQueue, curr.type);
        pushSeizeEdge(curr.lastQueue, curr.type);
      }
    } else if (prev.status === "waiting" && curr.status !== "waiting"
               && curr.status !== "done" && curr.status !== "reneged" && curr.status !== "balked") {
      // Entity seized from queue → Queue → Activity edge
      pushSeizeEdge(prev.queue, curr.type);
    } else if (wasActive && currActive
               && (prev.lastQueue !== curr.lastQueue || prev.serviceStart !== curr.serviceStart)) {
      // Routed AND re-seized within one engine cycle: the snapshot is taken
      // after Phase C, so the intermediate "waiting" state is never observable
      // — the entity goes serving(lastQueue=Q1) → serving(lastQueue=Q2)
      // directly. This is the dominant case on any non-saturated model.
      // A changed serviceStart with an unchanged lastQueue is a loop-back to
      // the same queue (re-claim resets serviceStart — engine/entities.js).
      const activityIds = activityIdsFedByQueue(prev.lastQueue ?? prev.queue);
      const destQueue = curr.lastQueue;
      const routingEdge = findEdge(e => e.source === "routing" && activityIds.includes(e.from)
                              && nodeById.get(e.to)?.label === destQueue)
        || findEdge(e => e.source === "routing" && nodeById.get(e.to)?.label === destQueue);
      if (routingEdge) events.push({ edgeId: routingEdge.id, entityType: curr.type });
      pushSeizeEdge(destQueue, curr.type);
    } else if (wasActive && curr.status === "waiting" && curr.queue) {
      // Entity routed onward to another queue (plain RELEASE, conditional
      // routing[], or probabilisticRouting[]) → Activity → Queue "routing" edge
      const activityIds = activityIdsFedByQueue(prev.lastQueue ?? prev.queue);
      const edge = findEdge(e => e.source === "routing" && activityIds.includes(e.from)
                              && nodeById.get(e.to)?.label === curr.queue)
        // Best-effort fallback only if activity-scoping resolves nothing — this
        // closes a previously-zero-events case, so any correct-destination
        // match is an improvement over no token at all.
        || findEdge(e => e.source === "routing" && nodeById.get(e.to)?.label === curr.queue);
      if (edge) events.push({ edgeId: edge.id, entityType: curr.type });
    } else if (wasActive && (curr.status === "done" || curr.status === "reneged" || curr.status === "balked")) {
      // Entity completed (or balked/blocked trying to rejoin after being
      // served/delayed) → Activity → Sink edge, scoped to the activity it
      // actually left. No unscoped fallback here — an entity reneging or
      // balking directly out of a queue (never entering an activity) has no
      // edge to animate; that case is handled below via queuePulses instead.
      const activityIds = activityIdsFedByQueue(prev.lastQueue ?? prev.queue);
      const edge = findEdge(e => e.source === "terminal" && activityIds.includes(e.from));
      if (edge) {
        const outcomeStatus = curr.status !== "done" ? curr.status : undefined;
        events.push({ edgeId: edge.id, entityType: curr.type, outcomeStatus });
      }
    } else if (prev.status === "waiting" && (curr.status === "reneged" || curr.status === "balked") && prev.queue) {
      // Entity reneged/balked directly out of a queue, never having entered
      // an activity — no edge exists to animate a token along (see comment
      // above), so pulse the Queue node itself instead.
      const existing = queuePulses[prev.queue];
      if (!existing || curr.id > existing.key) {
        queuePulses[prev.queue] = { status: curr.status, key: curr.id };
      }
    }
  }
  return { events, queuePulses };
}

// ── Return a short human-readable label for the inter-arrival distribution of a b-event.
function getInterArrivalLabel(bEvent) {
  if (!bEvent) return null;
  const schedules = Array.isArray(bEvent.schedules) ? bEvent.schedules
    : Array.isArray(bEvent.schedule) ? bEvent.schedule
    : [];
  return formatDistributionLabel(schedules);
}

// Parse customer type from a b-event's ARRIVE(CustomerType, ...) effect.
// effectText (model/macroParser.js) is the canonical, fully-tolerant effect
// parser already reused by graph.js/validation.js/simpy-export.js — handles
// every shape effect.effect (an .effect-wrapper object, and an args-less
// object with individual named fields) that a hand-rolled string/array/
// {macro,args}-only parser here would silently drop.
function parseArriveCustomerType(bEvent) {
  if (!bEvent) return null;
  const effect = bEvent.effect || bEvent.effects || bEvent.schedule || bEvent.action || "";
  const text = effectText(effect);
  const match = text.match(/ARRIVE\s*\(\s*([^,)]+)/i);
  return match ? match[1].trim() : null;
}

function LiveBadge({ value, label, color }) {
  const { C } = useTheme();
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
      <div style={{
        background: `${color}22`,
        border: `1px solid ${color}66`,
        borderRadius: 4,
        padding: "2px 6px",
        fontSize: 13,
        fontWeight: 700,
        fontFamily: FONT,
        color,
        minWidth: 20,
        textAlign: "center",
      }}>
        {value}
      </div>
      <span style={{ fontSize: 9, color: C.muted, fontFamily: SANS }}>{label}</span>
    </div>
  );
}

function LiveNodeMetric({ type, live }) {
  const { C } = useTheme();
  if (!live) return null;

  if (type === "queue") {
    const depth = live.depth ?? 0;
    return (
      <LiveBadge
        value={depth}
        label="waiting"
        color={depth > 0 ? C.amber : C.muted}
      />
    );
  }

  if (type === "activity") {
    return (
      <div style={{ display: "flex", gap: 5 }}>
        <LiveBadge
          value={live.busy ?? 0}
          label="busy"
          color={(live.busy ?? 0) > 0 ? C.amber : C.muted}
        />
        <LiveBadge
          value={live.idle ?? 0}
          label="idle"
          color={(live.idle ?? 0) > 0 ? C.green : C.muted}
        />
      </div>
    );
  }

  if (type === "sink") {
    return (
      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
        <LiveBadge value={live.served ?? 0} label="served" color={C.green} />
        {(live.reneged ?? 0) > 0 && (
          <LiveBadge value={live.reneged} label="reneged" color={C.red} />
        )}
      </div>
    );
  }

  if (type === "source" && live.clock != null) {
    return (
      <div style={{ fontSize: 9, color: C.muted, fontFamily: FONT }}>
        t = {typeof live.clock === "number" ? live.clock.toFixed(1) : "—"}
      </div>
    );
  }

  // "container" has its own dedicated ExecuteContainerNode component (registered
  // in FLOW_NODE_TYPE below) and never falls through to this generic LiveNode path.

  return null;
}

function LiveNode({ data }) {
  const { C } = useTheme();
  const NODE_COLOR = { source: C.green, queue: C.cEvent, activity: C.purple, sink: C.red };
  const color = NODE_COLOR[data.type] || C.accent;
  const hasTarget = data.type !== "source";
  const hasSource = data.type !== "sink";

  return (
    <div style={{
      width: 160,
      minHeight: 78,
      background: C.surface,
      border: `1.5px solid ${color}44`,
      borderLeft: `4px solid ${color}`,
      borderRadius: 6,
      color: C.text,
      display: "flex",
      flexDirection: "column",
      gap: 5,
      padding: "9px 10px",
      fontFamily: SANS,
      fontSize: 11,
      position: "relative",
    }}>
      {hasTarget && (
        <Handle
          type="target"
          position={Position.Left}
          style={{ width: 8, height: 8, background: color, borderColor: C.bg, pointerEvents: "none" }}
        />
      )}
      <div style={{ color, fontSize: 9, fontWeight: 700, letterSpacing: 1.2, textTransform: "uppercase" }}>
        {data.type}
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.35, color: C.text }}>
        {data.label}
      </div>
      {data.sublabel && !data.liveData && (
        <div style={{ color: C.muted, fontSize: 10, lineHeight: 1.4 }}>{data.sublabel}</div>
      )}
      {data.liveData && (
        <div style={{ marginTop: 2 }}>
          <LiveNodeMetric type={data.type} live={data.liveData} />
        </div>
      )}
      {hasSource && (
        <Handle
          type="source"
          position={Position.Right}
          style={{ width: 8, height: 8, background: color, borderColor: C.bg, pointerEvents: "none" }}
        />
      )}
    </div>
  );
}

const liveNodeTypes = {
  liveNode:      LiveNode,
  sourceNode:    ExecuteSourceNode,
  queueNode:     ExecuteQueueNode,
  activityNode:  ExecuteActivityNode,
  sinkNode:      ExecuteSinkNode,
  containerNode: ExecuteContainerNode,
  sectionPanel:  SectionPanelNode,
  sectionCard:   SectionCardNode,
};

const edgeTypes = { animatedEdge: AnimatedEdge };

const FLOW_NODE_TYPE = { source: "sourceNode", queue: "queueNode", activity: "activityNode", sink: "sinkNode", container: "containerNode" };

// A state variable reads as an ON/OFF switch when its value is exactly 0 or 1
// (the common flag case — e.g. hormuzOpen / closureEnabled); any other numeric
// value is shown with magnitude-based precision (formatReadout). `on` is null
// for the numeric case.
export function classifySwitch(value) {
  if (value === 1) return { on: true, label: "ON" };
  if (value === 0) return { on: false, label: "OFF" };
  return { on: null, label: formatReadout(value) };
}

// HUD readout of every declared state variable. The pill flashes when its value
// changes so a switch trip (e.g. hormuzOpen 1 → 0) is unmistakable.
function SwitchStrip({ stateVariables, values, flashNames }) {
  const { C } = useTheme();
  if (!stateVariables?.length) return null;
  return (
    <div data-testid="switch-strip" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      <span style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: "0.8px", fontWeight: 600 }}>
        STATE VARIABLES
      </span>
      {stateVariables.map(sv => {
        const { on, label } = classifySwitch(values[sv.name]);
        const flashing = flashNames.has(sv.name);
        const color = on === true ? C.green : on === false ? C.muted : C.accent;
        return (
          <div
            key={sv.name}
            title={sv.description || undefined}
            style={{
              display: "flex", alignItems: "center", gap: 6,
              background: flashing ? `${C.amber}22` : C.panel,
              border: `1px solid ${flashing ? C.amber : C.border}`,
              borderRadius: 999, padding: "3px 10px",
              transition: "background 0.3s, border-color 0.3s",
            }}
          >
            <span style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: 0.5 }}>
              {sv.name}
            </span>
            <span style={{ fontSize: 12, fontWeight: 700, color, fontFamily: FONT }}>
              {label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function toFlowNode(node) {
  return {
    id: node.id,
    type: node.virtual ? "sectionCard" : FLOW_NODE_TYPE[node.type] || "liveNode",
    position: { x: node.x || 0, y: node.y || 0 },
    data: node,
    selectable: false,
    draggable: false,
  };
}

function toFlowEdge(edge, C) {
  // Sections view: one arrow per pair of stages; links back to an earlier stage are dashed.
  // Loops and return links share Draw's dashed amber look, so a customer coming back reads the same in both.
  const returning = edge.returning === true || edge.loop === true;
  const stroke = returning ? C.amber : C.muted;
  const label = edge.virtual ? edge.label : edge.loop ? edge.loopLabel : undefined;
  return {
    id: edge.id,
    source: edge.from,
    target: edge.to,
    ...(label ? { label, labelStyle: { fill: C.text, fontSize: 10 }, labelBgStyle: { fill: C.bg } } : {}),
    markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
    style: { stroke, strokeWidth: returning ? 2 : 1.5, strokeDasharray: returning ? "8,4" : undefined },
  };
}

// Rendered inside <ReactFlow> so it can wire `fitNodeRef` via useReactFlow(),
// and hosts the node-search box + (optional) Sections toggle in one top-left panel.
function ExecuteCanvasToolbar({
  fitNodeRef,
  nodeSearchQuery,
  onSearchChange,
  onSearchKeyDown,
  searchMatches,
  onSelectResult,
  hasSections,
  showSections,
  onToggleSections,
  sectionsView,
  onChangeView,
}) {
  const { C } = useTheme();
  useFitNodeRef({ fitNodeRef, defaultWidth: EXEC_NODE_WIDTH, defaultHeight: 120 });

  return (
    <Panel position="top-left" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ position: "relative" }}>
        <input
          type="search"
          aria-label="Search canvas nodes"
          placeholder="Find a node…"
          value={nodeSearchQuery}
          onChange={onSearchChange}
          onKeyDown={onSearchKeyDown}
          style={{
            background: C.surface,
            border: `1px solid ${C.border}`,
            borderRadius: 4,
            color: C.text,
            fontFamily: SANS,
            fontSize: 11,
            padding: "5px 8px",
            width: 160,
          }}
        />
        {nodeSearchQuery.trim() && (
          <div
            role="listbox"
            aria-label="Node search results"
            style={{
              background: C.surface,
              border: `1px solid ${C.border}`,
              borderRadius: 4,
              boxShadow: "0 4px 12px rgba(0,0,0,0.25)",
              left: 0,
              maxHeight: 220,
              overflowY: "auto",
              position: "absolute",
              top: "calc(100% + 4px)",
              width: 220,
              zIndex: 20,
            }}
          >
            {searchMatches.length === 0 ? (
              <div style={{ color: C.muted, fontFamily: SANS, fontSize: 11, padding: "8px 10px" }}>
                No matching nodes.
              </div>
            ) : (
              <>
                {searchMatches.slice(0, 8).map(node => (
                  <div
                    key={node.id}
                    role="option"
                    onClick={() => onSelectResult(node)}
                    style={{ color: C.text, cursor: "pointer", fontFamily: SANS, fontSize: 11, padding: "6px 10px" }}
                  >
                    <span>{node.label}</span>
                    <span style={{ color: C.muted, marginLeft: 6, fontSize: 10 }}>{node.type}</span>
                  </div>
                ))}
                {searchMatches.length > 8 && (
                  <div style={{ color: C.muted, fontFamily: SANS, fontSize: 10, padding: "4px 10px" }}>
                    +{searchMatches.length - 8} more
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
      {hasSections && showSections && (
        <div role="group" aria-label="Canvas view" style={{ display: "flex" }}>
          {[["detail", "Detail"], ["sections", "Sections"]].map(([id, label], i) => {
            const active = (id === "sections") === sectionsView;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeView(id)}
                style={{
                  background: active ? `${C.accent}22` : C.surface,
                  border: `1px solid ${active ? C.accent : C.border}`,
                  borderLeft: i ? "none" : undefined,
                  borderRadius: i ? "0 4px 4px 0" : "4px 0 0 4px",
                  color: active ? C.accent : C.muted,
                  cursor: "pointer", fontFamily: SANS, fontSize: 10, fontWeight: 700, padding: "5px 9px",
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}
      {hasSections && !sectionsView && (
        <button
          type="button"
          aria-pressed={showSections}
          onClick={onToggleSections}
          title={showSections ? "Hide section outlines" : "Show section outlines"}
          style={{
            background: showSections ? `${C.accent}22` : C.surface,
            border: `1px solid ${showSections ? C.accent : C.border}`,
            borderRadius: 4,
            color: showSections ? C.accent : C.muted,
            cursor: "pointer",
            fontFamily: SANS,
            fontSize: 10,
            fontWeight: 700,
            padding: "5px 9px",
          }}
        >
          Outlines
        </button>
      )}
    </Panel>
  );
}

export function ExecuteCanvas({
  model, snap, summary,
  animationEnabled = true,
  kpiSlots = DEFAULT_KPI_SLOTS,
  onKpiSlotChange,
  onNodeSelect,
  selectedNodeDetail,
  onNodeDetailSelect,
  onEntitySelect,
  batchActive = false,
}) {
  const { C } = useTheme();
  const baseGraph = useMemo(() => deriveGraphFromModel(model), [model]);
  // Ref set by ExecuteCanvasToolbar (inside ReactFlow) to expose fitView for specific nodes
  const fitNodeRef = useRef(null);
  const [nodeSearchQuery, setNodeSearchQuery] = useState("");
  const searchMatches = useMemo(() => searchGraphNodes(baseGraph.nodes, nodeSearchQuery), [baseGraph.nodes, nodeSearchQuery]);
  const matchedNodeIds = useMemo(() => new Set(searchMatches.map(n => n.id)), [searchMatches]);
  const cumulativeGraphTotals = useMemo(() => {
    if (!snap) return { arrived: 0, served: 0, reneged: 0 };
    const eventCounts = snap.eventCounts || {};
    const sourceRefs = new Set(
      (baseGraph.nodes || [])
        .filter(node => node.type === "source" && node.refId)
        .map(node => node.refId)
    );
    const sinkRefs = new Set(
      (baseGraph.nodes || [])
        .filter(node => node.type === "sink" && node.refId)
        .map(node => node.refId)
    );
    const arrived = [...sourceRefs].reduce((sum, refId) => sum + (eventCounts[refId] || 0), 0);
    const served = [...sinkRefs].reduce((sum, refId) => sum + (eventCounts[refId] || 0), 0);
    return { arrived, served, reneged: snap.reneged ?? 0 };
  }, [baseGraph.nodes, snap]);
  // Height: auto-fill the viewport by default; a manual drag overrides and is
  // remembered (des.canvas.height), matching how BottomPanel persists its height.
  const canvasWrapRef = useRef(null);
  const inspectorSize = useResizableWidth({ storageKey: "flow.runInspectorWidth", defaultWidth: 340, min: 280, max: 560 });
  const isNarrowViewport = useViewport().width < BP.mobile;
  const [autoFillHeight, setAutoFillHeight] = useState(null);
  const [userCanvasHeight, setUserCanvasHeight] = useState(() => {
    try {
      const stored = parseInt(localStorage.getItem("des.canvas.height") || "", 10);
      return Number.isFinite(stored) ? Math.max(CANVAS_DRAG_MIN, Math.min(CANVAS_DRAG_MAX, stored)) : null;
    } catch { return null; }
  });
  const canvasHeight = userCanvasHeight ?? autoFillHeight ?? 480;
  const [showSections, setShowSections] = useState(() => {
    try { return localStorage.getItem("des.sections.show") !== "0"; } catch { return true; }
  });
  const [focusedSectionId, setFocusedSectionId] = useState(null);
  // Detail | Sections choice, shared with Draw and remembered per model.
  const viewStorageKey = model?.id ? `des.sections.view.${model.id}` : null;
  const [sectionsViewChoice, setSectionsViewChoice] = useState(() => {
    try { return viewStorageKey ? localStorage.getItem(viewStorageKey) === "sections" : false; } catch { return false; }
  });
  const hasModelSections = (baseGraph.sectionPanels?.length ?? 0) > 0;
  // Sections whose card has been expanded to its detail nodes while the Sections view is on.
  // Any other section stays a card, so the canvas can mix cards and detail (as Draw does).
  const [expandedSectionIds, setExpandedSectionIds] = useState(() => new Set());
  const sectionIds = useMemo(() => (baseGraph.sectionPanels || []).map(p => p.sectionId), [baseGraph.sectionPanels]);
  const collapsedIds = useMemo(
    () => (sectionsViewChoice && showSections && hasModelSections ? sectionIds.filter(id => !expandedSectionIds.has(id)) : []),
    [sectionsViewChoice, showSections, hasModelSections, sectionIds, expandedSectionIds]
  );
  const anyCollapsed = collapsedIds.length > 0;
  // Every section is a card: the Sections view proper, laid out in flow order.
  const sectionsView = anyCollapsed && collapsedIds.length === sectionIds.length;
  const changeView = useCallback((id, focusSectionId = null) => {
    setSectionsViewChoice(id === "sections");
    setExpandedSectionIds(new Set());
    setFocusedSectionId(focusSectionId);
    try { if (viewStorageKey) localStorage.setItem(viewStorageKey, id); } catch { /* storage unavailable (private mode) — non-critical */ }
  }, [viewStorageKey]);
  const expandSection = useCallback(id => {
    setExpandedSectionIds(prev => new Set([...prev, id]));
    setFocusedSectionId(id);
  }, []);
  const dragStateRef = useRef(null);

  useEffect(() => { if (!showSections) setFocusedSectionId(null); }, [showSections]);

  // Restore the viewport the user last had on the Draw canvas, so switching
  // Design → Run shows the model at the same place and scale. Both canvases
  // share coordinates (computeExecuteLayout preserves saved Draw positions).
  // The key is per-browser, so a first visit or another device falls back to
  // fit-all. Run never writes this key — Draw owns it.
  const drawViewport = useMemo(() => {
    try { return JSON.parse(localStorage.getItem(`des.vp.${model?.id}`) || "null"); } catch { return null; }
  }, [model?.id]);

  const hasSnap = Boolean(snap);
  useLayoutEffect(() => {
    const measure = () => {
      const el = canvasWrapRef.current;
      if (!el) return;
      setAutoFillHeight(computeCanvasFillHeight(el.getBoundingClientRect().top, window.innerHeight));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, [hasSnap]);

  useEffect(() => {
    const pointerY = (event) => (event.touches ? event.touches[0]?.clientY : event.clientY);
    const handlePointerMove = (event) => {
      if (!dragStateRef.current) return;
      const y = pointerY(event);
      if (y == null) return;
      const nextHeight = Math.max(CANVAS_DRAG_MIN, Math.min(CANVAS_DRAG_MAX, dragStateRef.current.startHeight + (y - dragStateRef.current.startY)));
      dragStateRef.current.lastHeight = nextHeight;
      setUserCanvasHeight(nextHeight);
    };
    const handlePointerUp = () => {
      if (dragStateRef.current?.lastHeight != null) {
        try { localStorage.setItem("des.canvas.height", String(dragStateRef.current.lastHeight)); } catch { /* storage unavailable (private mode) — non-critical */ }
      }
      dragStateRef.current = null;
    };
    window.addEventListener("mousemove", handlePointerMove);
    window.addEventListener("mouseup", handlePointerUp);
    window.addEventListener("touchmove", handlePointerMove);
    window.addEventListener("touchend", handlePointerUp);
    return () => {
      window.removeEventListener("mousemove", handlePointerMove);
      window.removeEventListener("mouseup", handlePointerUp);
      window.removeEventListener("touchmove", handlePointerMove);
      window.removeEventListener("touchend", handlePointerUp);
    };
  }, []);

  const startResize = (event) => {
    event.preventDefault();
    const startY = event.touches ? event.touches[0]?.clientY : event.clientY;
    if (startY == null) return;
    dragStateRef.current = { startY, startHeight: canvasHeight };
  };

  // Jump to a node picked from the search results dropdown: pan/select it,
  // expand its section overlay if collapsed, and sync the same selection
  // state a direct node click would (drives BottomPanel's log filter + sidebar).
  const selectSearchResult = (node) => {
    fitNodeRef.current?.(node.id);
    setFocusedSectionId(node.sectionId ?? null);
    onNodeSelect?.(node.label ?? null);
    if (node.type === "queue" || node.type === "activity") {
      onNodeDetailSelect?.({
        nodeType: node.type === "queue" ? "queueNode" : "activityNode",
        label: node.label ?? null,
        refId: node.refId ?? null,
      });
    }
    setNodeSearchQuery("");
  };

  // Build c-event id → { serverTypes, capacities, ceventName } for activity node enrichment.
  const serverTypeIndex = useMemo(
    () => buildServerTypeIndex(model.cEvents, model.entityTypes),
    [model.cEvents, model.entityTypes]
  );

  // Build source node id → { bEvent, customerType, interArrivalLabel } for source enrichment
  const sourceIndex = useMemo(() => {
    const index = new Map();
    for (const node of baseGraph.nodes) {
      if (node.type !== "source") continue;
      const bEvent = (model.bEvents || []).find(e => e.id === node.refId);
      if (!bEvent) continue;
      index.set(node.id, {
        bEventId: bEvent.id,
        customerType: parseArriveCustomerType(bEvent),
        interArrivalLabel: getInterArrivalLabel(bEvent),
      });
    }
    return index;
  }, [baseGraph.nodes, model.bEvents]);

  // ── Token animation (F9C.6) ─────────────────────────────────────────────
  const [edgeTokens, setEdgeTokens] = useState({});
  // Per-queue "just reneged/balked, never entered an activity" pulse signal
  // (see detectRoutingEvents) — threaded into that queue node's liveData below.
  const [queuePulses, setQueuePulses] = useState({});
  const prevSnapRef = useRef(null);

  useEffect(() => {
    if (!animationEnabled || !snap) {
      prevSnapRef.current = snap;
      return;
    }
    const prev = prevSnapRef.current;
    if (prev) {
      const { events, queuePulses: newPulses } = detectRoutingEvents(prev, snap, baseGraph);
      if (Object.keys(newPulses).length > 0) {
        setQueuePulses(current => ({ ...current, ...newPulses }));
      }
      if (events.length > 0) {
        const spawned = events.map(ev => ({
          id: nextTokenId(),
          edgeId: ev.edgeId,
          // A reneged/balked terminal token is colored by outcome, not entity
          // type — distinct from a normal (green-ish, per-type) completion.
          color: ev.outcomeStatus === "reneged" ? C.reneged
            : ev.outcomeStatus === "balked" ? C.balked
            : entityTypeColor(ev.entityType),
        }));
        setEdgeTokens(prev => {
          const next = { ...prev };
          for (const t of spawned) {
            const existing = next[t.edgeId] || [];
            next[t.edgeId] = [...existing, t].slice(-MAX_TOKENS_PER_EDGE);
          }
          return next;
        });
        const ids = new Set(spawned.map(t => t.id));
        setTimeout(() => {
          setEdgeTokens(prev => {
            const next = { ...prev };
            for (const eid of Object.keys(next)) {
              next[eid] = next[eid].filter(t => !ids.has(t.id));
            }
            return next;
          });
        }, TOKEN_TTL_MS);
      }
    }
    prevSnapRef.current = snap;
  }, [snap, animationEnabled, baseGraph]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sections view: one live card per section (flow-ordered, laid out by the projection).
  const activeGraph = useMemo(
    () => anyCollapsed
      ? projectCollapsedSections(baseGraph, new Set(collapsedIds), { compact: sectionsView })
      : baseGraph,
    [anyCollapsed, collapsedIds, sectionsView, baseGraph]
  );
  const layoutedNodes = useMemo(
    () => computeExecuteLayout(activeGraph.nodes, activeGraph.edges),
    [activeGraph]
  );

  // Lookup used for edge dimming — keyed by graph node id
  const nodeById = useMemo(() => new Map(layoutedNodes.map(n => [n.id, n])), [layoutedNodes]);

  // Bounding-box panels for each section, computed from execute-layout positions.
  // Cannot reuse graph.sectionPanels — those use design-canvas (smaller, uniform) dimensions.
  const sectionPanels = useMemo(() => {
    if (!showSections || sectionsView || !(model.sections?.length)) return [];
    const SECTION_PAD = 24;
    const SECTION_LABEL_H = 22;
    return model.sections.filter(sec => !collapsedIds.includes(sec.id)).map(sec => {
      const members = layoutedNodes.filter(n => n.sectionId === sec.id && !n.virtual);
      if (!members.length) return null;
      const minX = Math.min(...members.map(n => n.x));
      const minY = Math.min(...members.map(n => n.y));
      const maxX = Math.max(...members.map(n => n.x + EXEC_NODE_WIDTH));
      const maxY = Math.max(...members.map(n => n.y + EXEC_CARD_HEIGHT));
      return {
        id: `section-panel:${sec.id}`,
        sectionId: sec.id,
        name: sec.name || sec.id,
        color: sec.color || "#888",
        x: minX - SECTION_PAD,
        y: minY - SECTION_PAD - SECTION_LABEL_H,
        width: (maxX - minX) + SECTION_PAD * 2,
        height: (maxY - minY) + SECTION_PAD * 2 + SECTION_LABEL_H,
      };
    }).filter(Boolean);
  }, [showSections, sectionsView, model.sections, layoutedNodes, collapsedIds]);

  // Current value of every declared state variable (snapshot scalar, falling
  // back to the declared initial value before the first step).
  const switchValues = useMemo(() => {
    const out = {};
    for (const sv of model.stateVariables || []) {
      const hasScalar = snap?.scalars && Object.prototype.hasOwnProperty.call(snap.scalars, sv.name);
      const raw = hasScalar ? snap.scalars[sv.name] : sv.initialValue;
      const num = typeof raw === "number" ? raw : Number(raw);
      out[sv.name] = Number.isFinite(num) ? num : raw;
    }
    return out;
  }, [model.stateVariables, snap]);

  // Only state variables the modeller opted into the State variables readout
  // (State Variables editor → "Show on run canvas"; stored as showInSwitches). Undefined means
  // shown, so pre-existing models keep their full readout.
  const switchVars = useMemo(
    () => (model.stateVariables || []).filter(sv => sv.showInSwitches !== false),
    [model.stateVariables],
  );

  // State variables that decide each activity node's conditional routing —
  // used to badge the node with the switch(es) it responds to.
  const switchDeps = useMemo(
    () => computeRoutingSwitchDeps(baseGraph, model),
    [baseGraph, model],
  );

  // Live numbers for the Sections view's cards. Activity utilisation comes from the
  // same live data the detail nodes show, so the two views never disagree.
  const sectionStats = useMemo(() => {
    if (!snap || (!anyCollapsed && selectedNodeDetail?.nodeType !== "sectionNode")) return new Map();
    const activityLive = new Map();
    for (const node of baseGraph.nodes) {
      if (node.type === "activity") activityLive.set(node.id, deriveActivityLiveData(snap, node.refId, serverTypeIndex, model));
    }
    return computeSectionLiveStats({ nodes: baseGraph.nodes, snap, activityLive });
  }, [anyCollapsed, snap, baseGraph.nodes, serverTypeIndex, model, selectedNodeDetail]);

  // The section card picked for the inspector: its description and live numbers.
  const selectedSectionDetail = useMemo(() => {
    if (selectedNodeDetail?.nodeType !== "sectionNode") return null;
    const panel = (baseGraph.sectionPanels || []).find(p => p.sectionId === selectedNodeDetail.refId);
    return {
      description: panel?.description || "",
      stats: sectionStats.get(selectedNodeDetail.refId) ?? null,
      timeUnit: model.timeUnit,
    };
  }, [selectedNodeDetail, baseGraph.sectionPanels, sectionStats, model.timeUnit]);

  // { entity type name → icon key } for arriving types with an icon set; queues
  // draw those entities as icons instead of dots (shared/entityIcons.jsx).
  const queueTypeIcons = useMemo(() => {
    const out = {};
    for (const t of model.entityTypes || []) {
      const k = (t?.role || "customer") !== "server" ? resolveEntityIconKey(t?.icon) : null;
      if (k && t.name) out[t.name] = k;
    }
    return out;
  }, [model.entityTypes]);

  const flowNodes = useMemo(() => {
    const entities = snap?.entities || [];
    const waiting = entities.filter(e => e.status === "waiting");

    const mapped = layoutedNodes.map(node => {
      let liveData = null;
      if (snap) {
        if (node.type === "queue") {
          const queueEntities = waiting.filter(e => e.queue === node.label);
          const qDef = (model.queues || []).find(q => q.name === node.label);
          const cap = qDef?.capacity ? parseInt(qDef.capacity, 10) : null;
          liveData = {
            depth: queueEntities.length,
            capacity: Number.isFinite(cap) && cap > 0 ? cap : null,
            entities: queueEntities,
            discipline: qDef?.discipline ?? null,
            customerType: qDef?.customerType ?? null,
            typeIcons: queueTypeIcons,
            clock: snap.clock,
            renegeBalkPulse: queuePulses[node.label] ?? null,
          };
        } else if (node.type === "activity") {
          liveData = deriveActivityLiveData(snap, node.refId, serverTypeIndex, model);
        } else if (node.type === "sink") {
          const customers = entities.filter(e => e.role !== "server");
          const withSojourn = customers.filter(e => e.sojournTime != null);
          const meanSojourn = withSojourn.length
            ? withSojourn.reduce((s, e) => s + e.sojournTime, 0) / withSojourn.length
            : null;
          const throughputPerHour = snap.clock > 0
            ? (snap.served / snap.clock) * 60
            : null;
          // Per-sink count from eventCounts (B-Event fire count for COMPLETE/RENEGE)
          const sinkFireCount = node.refId ? (snap.eventCounts?.[node.refId] ?? 0) : 0;
          // Reneged/balked aren't tied to any one particular sink (a renege
          // timer or a balk can fire from any queue in the model, unrelated
          // to which sink an entity would eventually have reached) — shown
          // as the run's global running total on every sink, same "global
          // count, shown per node" convention the BottomPanel's per-queue
          // Reneged/Balked cards already use. (This replaces a previous
          // `reneged: 0` placeholder that was never actually wired up.)
          liveData = {
            served: sinkFireCount,
            reneged: snap.reneged ?? 0,
            balked: snap.balked ?? 0,
            throughputPerHour,
            meanSojourn,
          };
        } else if (node.type === "source") {
          const src = sourceIndex.get(node.id);
          // arrivalKey: max entity id among this source's customer type.
          // Strictly increases on each arrival, used by ExecuteSourceNode for pulse detection.
          const typeEntities = src?.customerType
            ? entities.filter(e => e.type === src.customerType && e.role !== "server")
            : [];
          const arrivalKey = typeEntities.length
            ? Math.max(...typeEntities.map(e => e.id))
            : 0;
          // Per-source arrival total from eventCounts (the ARRIVE b-event's fire
          // count) — same lookup the sink branch above already uses for its own
          // "served" count (node.refId is this source's ARRIVE b-event id).
          const arrivedCount = node.refId ? (snap.eventCounts?.[node.refId] ?? 0) : 0;
          liveData = {
            clock: snap.clock,
            nextArrivalTime: src?.bEventId != null ? (snap.nextArrivals?.[src.bEventId] ?? null) : null,
            interArrivalLabel: src?.interArrivalLabel ?? null,
            arrivalKey,
            arrived: arrivedCount,
          };
        } else if (node.type === "container") {
          // Live level/capacity from snap.containers when available, falling
          // back to the container type's static initialLevel/capacity before
          // the first FILL/DRAIN. `clock` drives ExecuteContainerNode's level
          // history (its trend line).
          const live = snap.containers?.[node.refId];
          const ct = (model.containerTypes || []).find(c => c.id === node.refId);
          const level = live?.level ?? (ct?.initialLevel != null ? Number(ct.initialLevel) : 0);
          const capacity = live?.capacity ?? (ct?.capacity != null ? Number(ct.capacity) : null);
          // The trend shows the last 10% of the run (in sim time), so the node
          // needs the run length and its unit.
          const runLength = Number(model.experimentDefaults?.maxSimTime);
          liveData = {
            level,
            capacity: Number.isFinite(capacity) ? capacity : null,
            clock: snap.clock,
            trendWindow: Number.isFinite(runLength) && runLength > 0 ? runLength * 0.1 : null,
            timeUnit: model.timeUnit || "minutes",
          };
        }
      }
      const dimmed = (showSections && focusedSectionId != null && node.sectionId !== focusedSectionId) ||
        (matchedNodeIds.size > 0 && !(node.memberNodeIds || [node.id]).some(id => matchedNodeIds.has(id)));
      if (node.virtual) {
        return {
          ...toFlowNode(node),
          data: {
            ...node,
            liveData: sectionStats.get(node.sectionId) ?? null,
            timeUnit: model.timeUnit || "minutes",
            onShowDetail: () => expandSection(node.sectionId),
          },
          style: { opacity: dimmed ? 0.15 : 1, transition: "opacity 200ms" },
        };
      }
      const depNames = node.type === "activity" ? switchDeps.get(node.id) : null;
      const switchBadges = depNames?.length
        ? depNames.map(name => ({ name, value: switchValues[name], ...classifySwitch(switchValues[name]) }))
        : null;
      return {
        ...toFlowNode(node),
        data: { ...node, liveData, switchBadges },
        style: { opacity: dimmed ? 0.15 : 1, transition: "opacity 200ms" },
      };
    });

    if (showSections && sectionPanels.length) {
      const panelFlowNodes = sectionPanels.map(panel => ({
        id: panel.id,
        type: "sectionPanel",
        position: { x: panel.x, y: panel.y },
        width: panel.width,
        height: panel.height,
        data: {
          ...panel,
          isFocused: focusedSectionId === panel.sectionId,
          onToggleFocus: () => setFocusedSectionId(id => id === panel.sectionId ? null : panel.sectionId),
        },
        selectable: false,
        draggable: false,
        focusable: false,
        style: { width: panel.width, height: panel.height },
      }));
      return [...panelFlowNodes, ...mapped];
    }

    return mapped;
  }, [snap, layoutedNodes, serverTypeIndex, sourceIndex, showSections, focusedSectionId, sectionPanels, matchedNodeIds, queuePulses, queueTypeIcons, switchDeps, switchValues, sectionStats, expandSection, model.timeUnit]);

  // Live conditional-routing branch state (state-variable-driven diversion).
  // Evaluated from the snapshot so the canvas can show which branch is live.
  const branchStates = useMemo(
    () => computeRoutingBranchStates(baseGraph, model, snap),
    [baseGraph, model, snap],
  );

  // Flash a switch pill briefly when its value changes — the trip is the point.
  const [flashSwitches, setFlashSwitches] = useState(() => new Set());
  const prevSwitchValuesRef = useRef(null);
  useEffect(() => {
    const prev = prevSwitchValuesRef.current;
    prevSwitchValuesRef.current = switchValues;
    if (!prev) return;
    const changed = Object.keys(switchValues).filter(name => prev[name] !== switchValues[name]);
    if (!changed.length) return;
    setFlashSwitches(current => new Set([...current, ...changed]));
    for (const name of changed) {
      setTimeout(() => {
        setFlashSwitches(current => {
          if (!current.has(name)) return current;
          const next = new Set(current);
          next.delete(name);
          return next;
        });
      }, 700);
    }
  }, [switchValues]);

  const flowEdges = useMemo(() => activeGraph.edges.map(edge => {
    const base = {
      ...toFlowEdge(edge, C),
      type: animationEnabled && !edge.virtual ? "animatedEdge" : undefined,
      data: animationEnabled && !edge.virtual ? { tokens: edgeTokens[edge.id] || [] } : undefined,
    };
    const branchState = branchStates.get(edge.id);
    if (branchState) {
      if (branchState.active) {
        base.style = { ...base.style, stroke: C.green, strokeWidth: 2.5, opacity: 1 };
        base.markerEnd = { type: MarkerType.ArrowClosed, color: C.green };
      } else if (branchState.resolvable) {
        base.style = { ...base.style, stroke: C.muted, strokeWidth: 1.5, opacity: 0.45, strokeDasharray: "4 4" };
        base.markerEnd = { type: MarkerType.ArrowClosed, color: C.muted };
      }
    }
    if (showSections && focusedSectionId != null) {
      const fromNode = nodeById.get(edge.from);
      const toNode = nodeById.get(edge.to);
      if (fromNode?.sectionId !== focusedSectionId && toNode?.sectionId !== focusedSectionId) {
        return { ...base, style: { ...base.style, opacity: 0.08, transition: "opacity 200ms" } };
      }
    }
    return base;
  }), [activeGraph.edges, animationEnabled, edgeTokens, C, showSections, focusedSectionId, nodeById, branchStates]);

  // No derivable nodes — caller renders VisualView fallback
  if (!baseGraph.nodes.length) return null;

  const allEntities = snap?.entities || [];
  const customers = allEntities.filter(e => e.role !== "server");
  const waiting = customers.filter(e => e.status === "waiting");
  const wallClock = model?.epoch && snap?.clock != null
    ? formatSimWallTime(snap.clock, model.epoch, model.timeUnit || "minutes")
    : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {snap && (
        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 10, alignItems: "stretch" }}>
          <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderTop: `3px solid ${C.purple}`, borderRadius: 8, padding: "10px 14px", textAlign: "center", minWidth: 110, display: "flex", flexDirection: "column", justifyContent: "center" }}>
            <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: "0.8px", fontWeight: 600, marginBottom: 6 }}>SIM CLOCK</div>
            <div style={{ fontSize: 24, fontWeight: 700, color: C.purple, fontFamily: FONT, lineHeight: 1, fontFeatureSettings: '"tnum"' }}>
              {parseFloat(snap.clock).toFixed(0)}
            </div>
            {wallClock && (
              <div style={{ marginTop: 5, fontSize: 11, color: C.muted, fontFamily: FONT, lineHeight: 1.4 }}>
                {wallClock}
              </div>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(100px, 1fr))", gap: 10 }}>
            {kpiSlots.slice(0, 6).map((key, i) => (
              <KpiSlot
                key={i}
                metricKey={key}
                snap={snap}
                entities={allEntities}
                summary={summary}
                totals={cumulativeGraphTotals}
                onEdit={newKey => onKpiSlotChange?.(i, newKey)}
              />
            ))}
          </div>
        </div>
      )}

      <SwitchStrip
        stateVariables={switchVars}
        values={switchValues}
        flashNames={flashSwitches}
      />

      <div style={{
        display: "flex",
        position: "relative",
        height: canvasHeight,
        width: "100%",
        background: C.bg,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        overflow: "hidden",
      }}>
        <div
          ref={canvasWrapRef}
          aria-label="Execute canvas"
          style={{ flex: 1, minWidth: 0, height: "100%" }}
        >
          <ReactFlow
            key={sectionsView ? "sections" : "detail"}
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={liveNodeTypes}
            edgeTypes={edgeTypes}
            {...(drawViewport && !sectionsView
              ? { defaultViewport: drawViewport }
              : { fitView: true, fitViewOptions: { padding: 0.18, duration: 0 } })}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable
            panOnScroll
            minZoom={0.1}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
            onNodeClick={(_, node) => {
              if (node.type === "sectionPanel") return;
              if (node.type === "sectionCard") {
                onNodeDetailSelect?.({ nodeType: "sectionNode", label: node.data?.label ?? null, refId: node.data?.sectionId ?? null });
                return;
              }
              onNodeSelect?.(node.data?.label ?? null);
              if (node.type === "queueNode" || node.type === "activityNode" || node.type === "queue" || node.type === "activity") {
                onNodeDetailSelect?.({
                  nodeType: node.type === "queue" ? "queueNode" : node.type === "activity" ? "activityNode" : node.type,
                  label: node.data?.label ?? node.label ?? null,
                  refId: node.refId ?? node.data?.refId ?? null,
                });
              }
            }}
            onPaneClick={() => { setFocusedSectionId(null); onNodeSelect?.(null); onNodeDetailSelect?.(null); }}
          >
            <Background color={C.border} gap={24} size={1} />
            <Controls showInteractive={false} />
            <ExecuteCanvasToolbar
              fitNodeRef={fitNodeRef}
              nodeSearchQuery={nodeSearchQuery}
              onSearchChange={ev => setNodeSearchQuery(ev.target.value)}
              onSearchKeyDown={ev => {
                if (ev.key === "Enter" && searchMatches.length === 1) {
                  selectSearchResult(searchMatches[0]);
                } else if (ev.key === "Escape") {
                  setNodeSearchQuery("");
                }
              }}
              searchMatches={searchMatches}
              onSelectResult={selectSearchResult}
              hasSections={hasModelSections}
              showSections={showSections}
              sectionsView={sectionsView}
              onChangeView={changeView}
              onToggleSections={() => setShowSections(prev => {
                const next = !prev;
                try { localStorage.setItem("des.sections.show", next ? "1" : "0"); } catch { /* storage unavailable (private mode) — non-critical */ }
                return next;
              })}
            />
          </ReactFlow>
        </div>
        <DockedSidePanel
          open={Boolean(selectedNodeDetail)}
          size={inspectorSize}
          resizeLabel="Resize inspector"
          overlay={isNarrowViewport}
        >
          <NodeDetailSidebar
            selectedNode={selectedNodeDetail}
            onClose={() => onNodeDetailSelect?.(null)}
            onEntitySelect={onEntitySelect}
            snap={snap}
            serverTypeIndex={serverTypeIndex}
            model={model}
            sectionDetail={selectedSectionDetail}
          />
        </DockedSidePanel>
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize canvas"
        onMouseDown={startResize}
        onTouchStart={startResize}
        style={{
          height: 10,
          cursor: "ns-resize",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          marginTop: 4,
        }}
      >
        <div style={{ width: 44, height: 3, borderRadius: 999, background: C.border }} />
      </div>
    </div>
  );
}
