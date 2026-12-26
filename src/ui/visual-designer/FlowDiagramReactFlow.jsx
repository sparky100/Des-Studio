import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  SelectionMode as ReactFlowSelectionMode,
  useStoreApi,
} from "../shared/xyflow.js";
import "@xyflow/react/dist/style.css";
import { validateVisualConnection } from "./graph-operations.js";
import { isActivityRouteEdge, NODE_WIDTH, NODE_HEIGHT, findOverlappingSections, projectCollapsedSections } from "./graph.js";
// Pure layout utility shared with the Execute canvas (see executeLayout.js's
// own comment) — importing from this constants-only module, not from
// ExecuteCanvas.jsx itself, keeps ADR-020's Draw/Execute component boundary intact.
import { computeCanvasFillHeight } from "../execute/executeLayout.js";
import { computeAlignmentGuides } from "./alignmentGuides.js";
import { computeLoopRailYById } from "./loopEdgeRouting.js";
import { useTheme } from "../shared/ThemeContext.jsx";
import { useFitNodeRef } from "../shared/useFitNodeRef.js";
import { SectionPanelNode, SectionPanelControlsNode } from "./SectionPanelNode.jsx";
import { SANS, SPACE, RADIUS, TYPO } from "../shared/tokens.js";

// Nothing docks below the Draw canvas the way Execute's BottomPanel does —
// just its own container margin/padding, so this is much smaller than
// ExecuteCanvas's 64px reserved-bottom (space for a collapsed BottomPanel bar).
const DRAW_CANVAS_RESERVED_BOTTOM = 24;

function colorForNodeType(type, C) {
  return { source: C.green, queue: C.cEvent, activity: C.purple, sink: C.red, container: C.amber }[type] || C.accent;
}

// Badges that flag something worth a second look — an opt-in behavior
// (balking/reneging), a conditional branch ("when"), or an activity type
// Draw can't fully edit (delay/advanced) — render amber, same as the
// original "when" badge. Everything else (discipline, feed, route counts,
// "preempts") stays the neutral accent color.
const ATTENTION_BADGES = new Set(["when", "balks", "reneges", "delay", "advanced"]);

// Below this zoom a card collapses to its type and name only. At smaller
// scales the 9–10px detail lines are unreadable anyway, so hiding them keeps
// a zoomed-out overview legible; the full detail returns as you zoom back in,
// and the Inspector always has everything on selection.
const ZOOM_DETAIL_MIN = 0.6;

function DesNode({ data, selected }) {
  const { C } = useTheme();
  const [hovered, setHovered] = useState(false);
  const color = colorForNodeType(data.type, C);
  const hasTarget = data.type !== "source" && data.type !== "container";
  const hasSource = data.type !== "sink" && data.type !== "container";
  const hasError = !!data.hasError;
  const compactZoom = !!data.compactZoom;
  // Segments of a " · "-joined sublabel stay unbroken (e.g. "Priority 2" never
  // splits between the word and the number); the line can only wrap between
  // segments, with the separator trailing the segment before the break.
  const sublabelSegments = data.sublabel ? String(data.sublabel).split(/\s*·\s*/).filter(Boolean) : [];
  const accessibleLabel = [
    data.type,
    data.label,
    data.sublabel,
    data.detail,
    ...(data.badges || []),
  ].filter(Boolean).join(", ");
  return (
    <div
      role="group"
      aria-label={accessibleLabel || undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
      position: "relative",
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      overflow: "hidden",
      background: data.sectionColor
        ? `linear-gradient(${data.sectionColor}18, ${data.sectionColor}18), ${C.surface}`
        : C.surface,
      border: `1.5px solid ${hasError && !selected ? C.red : selected ? color : hovered ? `${color}cc` : `${color}44`}`,
      borderLeft: `4px solid ${hasError && !selected ? C.red : color}`,
      borderRadius: 6,
      boxShadow: selected
        ? `0 0 0 3px ${color}88, 0 0 10px ${color}44`
        : hovered
          ? `0 0 0 3px ${color}66`
          : hasError
            ? `0 0 0 2px ${C.red}44`
            : "none",
      color: C.text,
      cursor: "pointer",
      display: "flex",
      flexDirection: "column",
      gap: 5,
      // Extra right padding clears the source handle: React Flow centers a
      // right-side handle on the node's border (translate(50%, -50%)), so it
      // intrudes ~8px into the box — plain 8px padding let text run flush up
      // to that point.
      padding: "8px 16px 8px 8px",
      fontFamily: SANS,
      fontSize: 10,
    }}>
      {hasError && (
        <div
          aria-hidden="true"
          title={data.errorMessage || "This node has a validation issue — see the Validate tab for details."}
          style={{
            position: "absolute",
            top: -5,
            right: -5,
            width: 14,
            height: 14,
            borderRadius: "50%",
            background: C.red,
            border: `2px solid ${C.bg}`,
            color: C.bg,
            fontSize: 8,
            fontWeight: 900,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "help",
          }}
        >!</div>
      )}
      {data.sectionColor && (
        <div
          aria-hidden="true"
          title={`Section: ${data.sectionId || ""}`}
          style={{
            position: "absolute",
            // The error badge owns the top-right corner; a node that has both
            // moves its section dot to the bottom-right so they never collide.
            ...(hasError ? { bottom: -5 } : { top: -5 }),
            right: -5,
            width: hasError ? 11 : 13,
            height: hasError ? 11 : 13,
            borderRadius: "50%",
            background: data.sectionColor,
            border: `2px solid ${C.bg}`,
            boxShadow: `0 0 0 1px ${data.sectionColor}88`,
          }}
        />
      )}
      {hasTarget && (
        <Handle
          type="target"
          position={Position.Left}
          title="Drop here to connect"
          style={{ width: 16, height: 16, background: color, borderColor: C.bg }}
        />
      )}
      <div style={{
        color,
        fontSize: 9,
        fontWeight: 700,
        letterSpacing: 1,
        textTransform: "uppercase",
      }}>
        {data.type}
      </div>
      <div
        title={data.label}
        style={{
          fontSize: 13,
          fontWeight: 700,
          lineHeight: 1.3,
          overflow: "hidden",
          overflowWrap: "anywhere",
          display: "-webkit-box",
          WebkitBoxOrient: "vertical",
          WebkitLineClamp: 2,
        }}
      >{data.label}</div>
      {!compactZoom && sublabelSegments.length > 0 && (
        <div
          title={data.sublabel}
          style={{
            display: "flex",
            flexWrap: "wrap",
            columnGap: 3,
            rowGap: 1,
            color: C.text,
            fontSize: 10,
            fontWeight: 600,
            lineHeight: 1.35,
            minWidth: 0,
          }}
        >
          {sublabelSegments.map((segment, index) => (
            <span
              key={`${segment}-${index}`}
              style={{
                // "Priority 2" stays whole; any other segment can wrap at its
                // spaces (e.g. a long "Child waits for Photographer").
                whiteSpace: /^Priority\s/.test(segment) ? "nowrap" : "normal",
                overflowWrap: "anywhere",
                maxWidth: "100%",
              }}
            >
              {segment}{index < sublabelSegments.length - 1 ? " ·" : ""}
            </span>
          ))}
        </div>
      )}
      {!compactZoom && !!data.detail && (
        <div
          title={data.detailTitle || data.detail}
          style={{ color: C.muted, fontSize: 10, lineHeight: 1.35, wordBreak: "break-word" }}
        >{data.detail}</div>
      )}
      {!compactZoom && !!data.badges?.length && (
        <div style={{ display: "flex", gap: 3, flexWrap: "wrap", marginTop: 2 }}>
          {data.badges.map(badge => {
            const attention = ATTENTION_BADGES.has(badge);
            return (
            <span
              key={badge}
              style={{
                background: attention ? `${C.amber}22` : `${C.accent}22`,
                border: `1px solid ${attention ? C.amber : C.accent}`,
                borderRadius: 999,
                color: attention ? C.amber : C.accent,
                fontSize: 9,
                fontWeight: 700,
                padding: "1px 5px",
                letterSpacing: 0.5,
              }}
            >
              {badge}
            </span>
            );
          })}
        </div>
      )}
      {hasSource && (
        <Handle
          type="source"
          position={Position.Right}
          title="Drag from here to connect to another node"
          style={{ width: 16, height: 16, background: color, borderColor: C.bg }}
        />
      )}
    </div>
  );
}

function SubmodelNode({ data }) {
  const { C } = useTheme();
  return <div style={{ width: NODE_WIDTH, height: NODE_HEIGHT, boxSizing: "border-box", padding: SPACE.sm, borderRadius: RADIUS.md, background: C.surface, color: C.text, border: `2px solid ${data.hasError ? C.red : data.sectionColor || C.accent}`, fontFamily: SANS, ...TYPO.body, display: "flex", flexDirection: "column", gap: SPACE.sm }} title={[data.errorMessage, data.description].filter(Boolean).join("\n") || undefined} onDoubleClick={e => { e.stopPropagation(); data.onExpand(); }}>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <strong title={data.label} style={{ minHeight: 0, overflow: "hidden", overflowWrap: "anywhere", display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 2 }}>{data.label}</strong>
    <p style={{ margin: 0, flexShrink: 0 }}>{data.sublabel}</p>
    <button type="button" aria-label={`Show detail: ${data.label}`} style={{ marginTop: "auto", padding: SPACE.xs, flexShrink: 0, whiteSpace: "normal", overflowWrap: "anywhere", background: C.panel, color: C.text, border: `1px solid ${C.border}`, borderRadius: RADIUS.sm, fontFamily: SANS, ...TYPO.caption, cursor: "pointer" }} onClick={e => { e.stopPropagation(); data.onExpand(); }}>Show detail</button>
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </div>;
}

// Custom edge that renders labels via EdgeLabelRenderer (HTML portal) instead
// of the built-in SVG EdgeText which relies on getBBox() — a measurement that
// returns zero on some browsers/mobile, permanently hiding the label.
// Labels are offset perpendicular to the edge direction so they sit in the
// open space between node rows rather than overlapping with node bodies.
function DesEdge({
  id, sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition,
  label, labelStyle, labelBgStyle, labelBgPadding,
  style, markerEnd, selected, interactionWidth,
  data,
}) {
  const { C } = useTheme();
  // Rework/loop-back edges get a dedicated horizontal rail below every node
  // on the canvas (see loopEdgeRouting.js) instead of the default bezier,
  // which would otherwise bow out and cut across whatever sits between a
  // downstream Activity and the earlier Queue it loops back to.
  const loopRailY = data?.loopRailY;
  const [edgePath, labelX, labelY] = loopRailY != null
    ? getSmoothStepPath({
        sourceX, sourceY, sourcePosition,
        targetX, targetY, targetPosition,
        centerY: loopRailY,
        borderRadius: 12,
      })
    : getBezierPath({
        sourceX, sourceY, sourcePosition,
        targetX, targetY, targetPosition,
      });
  // For upward edges push label down into the row gap; for downward push up.
  // Horizontal edges (same Y) keep the label at the geometric midpoint. Loop
  // edges already sit correctly on their rail, so no further nudge is needed.
  const yOffset = loopRailY != null ? 0 : targetY < sourceY ? 20 : targetY > sourceY ? -20 : 0;
  const edgeStyle = selected
    ? { ...style, stroke: C.accent, strokeWidth: (style?.strokeWidth || 1.5) + 1 }
    : style;
  // Delete button appears at midpoint when edge is selected
  const btnX = labelX;
  const btnY = labelY + yOffset + (label ? 18 : 0);
  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={edgeStyle} interactionWidth={interactionWidth} />
      {label && (
        <EdgeLabelRenderer>
          <span
            className="nodrag nopan"
            style={{
              position: "absolute",
              transform: `translate(-50%,-50%) translate(${labelX}px,${labelY + yOffset}px)`,
              background: labelBgStyle?.fill ?? "transparent",
              borderRadius: 3,
              color: labelStyle?.fill,
              fontFamily: labelStyle?.fontFamily,
              fontSize: labelStyle?.fontSize,
              fontWeight: labelStyle?.fontWeight,
              lineHeight: 1.3,
              padding: labelBgPadding ? `${labelBgPadding[1]}px ${labelBgPadding[0]}px` : "3px 6px",
              pointerEvents: "none",
              userSelect: "none",
              maxWidth: 160,
              whiteSpace: "normal",
              wordBreak: "break-word",
              textAlign: "center",
            }}
          >
            {label}
          </span>
        </EdgeLabelRenderer>
      )}
      {selected && data?.onDelete && (
        <EdgeLabelRenderer>
          <button
            className="nodrag nopan"
            title="Delete connection (or press Delete / Backspace)"
            onClick={e => { e.stopPropagation(); data.onDelete(id); }}
            style={{
              position: "absolute",
              pointerEvents: "all",
              transform: `translate(-50%,-50%) translate(${btnX}px,${btnY}px)`,
              background: C.red,
              border: "none",
              borderRadius: "50%",
              width: 18,
              height: 18,
              cursor: "pointer",
              color: "#fff",
              fontFamily: SANS,
              fontSize: 11,
              fontWeight: 700,
              lineHeight: "18px",
              textAlign: "center",
              padding: 0,
              boxShadow: "0 1px 4px rgba(0,0,0,0.3)",
            }}
          >
            ×
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { desNode: DesNode, submodel: SubmodelNode, sectionPanel: SectionPanelNode, sectionControls: SectionPanelControlsNode };
const edgeTypes = { desEdge: DesEdge };

function toFlowNode(node) {
  return {
    id: node.id,
    type: node.virtual ? "submodel" : "desNode",
    position: { x: node.x || 0, y: node.y || 0 },
    data: node,
  };
}

function toFlowEdge(edge, C) {
  const isLoop          = edge.loop === true || edge.returning === true;
  const isFallback      = edge.label === "fallback";
  const isOverflow      = edge.label === "overflow";
  const isProbabilistic = typeof edge.label === "string" && edge.label.endsWith("%");

  // Loops, fallback, and overflow are "special path" edges — amber + dashed.
  const isSpecial   = isLoop || isFallback || isOverflow;
  const strokeColor = isSpecial ? C.amber : C.muted;

  const label = edge.returning
    ? edge.label
    : isLoop
      ? edge.loopLabel || `↻ rework (max ${edge.maxLoopCount || 3}x)`
      : edge.label || undefined;

  return {
    id: edge.id,
    type: "desEdge",
    source: edge.from,
    target: edge.to,
    label,
    markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor },
    style: {
      stroke: strokeColor,
      strokeWidth: isLoop ? 2 : 1.5,
      strokeDasharray: isLoop ? "8,4" : (isFallback || isOverflow) ? "5,3" : undefined,
    },
    labelStyle: {
      fill: isSpecial ? C.amber : C.accent,
      fontFamily: SANS,
      fontSize: 11,
      fontWeight: (isLoop || isProbabilistic) ? 700 : undefined,
    },
    labelBgStyle: { fill: C.bg, fillOpacity: 0.9 },
    labelBgPadding: [3, 6],
  };
}

// Dashed "smart guide" lines shown while dragging a single node, wherever it
// aligns with another node's edge/center (see alignmentGuides.js). Rendered
// as a sibling of <ReactFlow>, not a child — flowToScreenPosition's output is
// document-relative, so it's converted to wrapper-relative pixels via the
// wrapper div's own bounding rect.
function AlignmentGuidesOverlay({ guides, reactFlowInstance, wrapperRef, C }) {
  if (!guides.length || !reactFlowInstance || !wrapperRef.current) return null;
  const rect = wrapperRef.current.getBoundingClientRect();
  return (
    <svg width="100%" height="100%" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 6 }}>
      {guides.map((g, i) => {
        const from = g.orientation === "vertical"
          ? reactFlowInstance.flowToScreenPosition({ x: g.position, y: g.from })
          : reactFlowInstance.flowToScreenPosition({ x: g.from, y: g.position });
        const to = g.orientation === "vertical"
          ? reactFlowInstance.flowToScreenPosition({ x: g.position, y: g.to })
          : reactFlowInstance.flowToScreenPosition({ x: g.to, y: g.position });
        return (
          <line key={i}
            x1={from.x - rect.left} y1={from.y - rect.top}
            x2={to.x - rect.left} y2={to.y - rect.top}
            stroke={C.pink} strokeWidth={1} strokeDasharray="4,4" />
        );
      })}
    </svg>
  );
}

// After a box-drag, React Flow activates an internal "nodes selection" rect
// covering the selection's bounding box (never for click-built selections).
// Clicks in the gaps between the selected nodes land on that rect instead of
// the pane, so onPaneClick doesn't fire and the selection can't be cleared by
// clicking empty space inside it. This component's selection model is fully
// controlled (selected props + onNodeSelectionChange) and never needs the
// overlay, so flip the flag back off whenever React Flow turns it on.
// Group-drag still works by dragging any selected node directly.
function SelectionRectSuppressor() {
  const store = useStoreApi();
  useEffect(() => {
    if (store.getState().nodesSelectionActive) store.setState({ nodesSelectionActive: false });
    return store.subscribe(state => {
      if (state.nodesSelectionActive) store.setState({ nodesSelectionActive: false });
    });
  }, [store]);
  return null;
}

function CanvasControls({ toolbarEl, canEdit, onResetLayout, onTidySections, overlappingSections = [], hasSections, connecting, fitNodeRef, fitAllRef, focusSectionRef, setFocusedSectionId, onOverview, onExpandAll, sectionsView, detailView = !sectionsView }) {
  const { C } = useTheme();
  const [showShortcuts, setShowShortcuts] = useState(false);
  const panelBtnStyle = {
    background: C.surface, border: `1px solid ${C.border}`, borderRadius: 4,
    color: C.muted, cursor: "pointer", fontFamily: SANS,
    fontSize: 10, fontWeight: 600, letterSpacing: 0.5, padding: "5px 9px",
    flexShrink: 0, whiteSpace: "nowrap",
  };
  const { fitView } = useFitNodeRef({ fitNodeRef, fitAllRef });

  if (focusSectionRef) {
    focusSectionRef.current = (sectionId) => setFocusedSectionId(sectionId ?? null);
  }

  // The tools live in their own strip above the canvas (rendered through a
  // portal so they keep React Flow's context) instead of floating over the
  // diagram, where they used to wrap onto two rows and cover section headings.
  const tools = (
    <>
        {onOverview && onExpandAll && (
          <div role="group" aria-label="Canvas view" style={{ display: "flex", gap: 0, flexShrink: 0 }}>
            <button type="button" aria-pressed={detailView} style={{ ...panelBtnStyle, borderRadius: "4px 0 0 4px", background: detailView ? `${C.accent}22` : panelBtnStyle.background, color: detailView ? C.accent : panelBtnStyle.color }} onClick={onExpandAll}>Detail</button>
            <button type="button" aria-pressed={sectionsView} style={{ ...panelBtnStyle, borderRadius: "0 4px 4px 0", borderLeft: "none", background: sectionsView ? `${C.accent}22` : panelBtnStyle.background, color: sectionsView ? C.accent : panelBtnStyle.color }} onClick={onOverview}>Sections</button>
          </div>
        )}
        <button
          type="button"
          style={panelBtnStyle}
          title="Fit all nodes within the canvas viewport"
          onClick={() => fitView({ padding: 0.15, duration: 300 })}
        >
          ⊡ Fit
        </button>
        {canEdit && onTidySections && hasSections && (
          <button
            type="button"
            style={panelBtnStyle}
            title="Re-lay out sections so their boxes don't overlap (undo with Ctrl+Z)"
            onClick={onTidySections}
          >
            ⊞ Tidy sections
          </button>
        )}
        {overlappingSections.length > 0 && (
          <span role="status" style={{ ...panelBtnStyle, color: C.amber, cursor: "default" }}>
            ⚠ {overlappingSections.length} overlapping section{overlappingSections.length === 1 ? "" : "s"}: {overlappingSections.map(p => `${p.a} / ${p.b}`).join(", ")}
          </span>
        )}
        {canEdit && onResetLayout && (
          <button
            type="button"
            style={panelBtnStyle}
            title="Clear saved positions and re-derive the auto-layout"
            onClick={onResetLayout}
          >
            ↺ Layout
          </button>
        )}
        <button
          type="button"
          style={panelBtnStyle}
          title="Show canvas shortcuts"
          aria-pressed={showShortcuts}
          onClick={() => setShowShortcuts(prev => !prev)}
        >
          ? Keys
        </button>
    </>
  );

  return (
    <>
      {toolbarEl && createPortal(tools, toolbarEl)}
      {showShortcuts && (
        <Panel position="bottom-center">
          <div style={{
            background: C.surface,
            border: `1px solid ${C.border}`,
            borderRadius: 5,
            color: C.muted,
            fontFamily: SANS,
            fontSize: 10,
            fontWeight: 600,
            padding: "5px 12px",
            whiteSpace: "nowrap",
          }}>
            Connect: drag from the <strong>●</strong> handle on a node's right edge to another node's left handle &nbsp;·&nbsp; Click an activity's outgoing connection to edit its conditions/probabilities, or press Del / click the <strong style={{color:"#e55"}}>×</strong> button to delete &nbsp;·&nbsp; Shift/Ctrl-click = add or remove a node from the selection &nbsp;·&nbsp; Drag canvas = pan &nbsp;·&nbsp; Scroll = pan &nbsp;·&nbsp; Ctrl+Scroll = zoom
          </div>
        </Panel>
      )}
      {connecting && (
        <Panel position="top-center">
          <div style={{
            background: C.surface,
            border: `1px solid ${C.accent}55`,
            borderRadius: 5,
            color: C.accent,
            fontFamily: SANS,
            fontSize: 10,
            fontWeight: 600,
            padding: "5px 12px",
            pointerEvents: "none",
            whiteSpace: "nowrap",
          }}>
            Drag to a compatible handle to connect
          </div>
        </Panel>
      )}
    </>
  );
}

export function FlowDiagramReactFlow({
  graph: canonicalGraph,
  viewStorageKey = null,
  canEdit = false,
  selectedNodeId = null,
  selectedNodeIds = [],
  selectedEdgeId = null,
  errorNodeIds,
  fitNodeRef,
  fitAllRef,
  focusSectionRef,
  matchedNodeIds,
  showSections = true,
  onNodeSelect,
  onNodeSelectionChange,
  onEdgeSelect,
  onDeleteEdge,
  onNodesMove,
  onNodeMeasure,
  onViewportChange,
  onConnectNodes,
  onDropNode,
  onResetLayout,
  onTidySections,
}) {
  const { C } = useTheme();
  const [dragOver, setDragOver] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [focusedSectionId, setFocusedSectionId] = useState(null);
  const savedView = useMemo(() => {
    try { return viewStorageKey ? localStorage.getItem(viewStorageKey) : null; } catch { return null; }
  }, [viewStorageKey]);
  const [collapsedIds, setCollapsedIds] = useState(() => savedView === "sections" ? new Set((canonicalGraph.sectionPanels || []).map(p => p.sectionId)) : new Set());
  const [compact, setCompact] = useState(() => savedView === "sections" && (canonicalGraph.sectionPanels?.length ?? 0) > 0);
  // Every section collapsed is the Sections view, however it was reached (the switch or
  // each section's chevron), so it gets the same flow-ordered layout and the same label.
  const sectionIds = useMemo(() => (canonicalGraph.sectionPanels || []).map(p => p.sectionId), [canonicalGraph.sectionPanels]);
  const allCollapsed = sectionIds.length > 0 && sectionIds.every(id => collapsedIds.has(id));
  const effectiveCompact = compact || allCollapsed;
  const graph = useMemo(() => projectCollapsedSections(canonicalGraph, showSections ? collapsedIds : new Set(), { compact: effectiveCompact }), [canonicalGraph, collapsedIds, showSections, effectiveCompact]);
  const projected = graph !== canonicalGraph;
  const overlappingSections = useMemo(() => findOverlappingSections(canonicalGraph.sectionPanels || []), [canonicalGraph.sectionPanels]);
  const changeCollapse = useCallback((ids, overview = false) => {
    setFocusedSectionId(null);
    onNodeSelect?.(null);
    onNodeSelectionChange?.([]);
    onEdgeSelect?.(null);
    setCollapsedIds(ids);
    setCompact(overview);
    const everySection = overview || (sectionIds.length > 0 && sectionIds.every(id => ids.has(id)));
    try { if (viewStorageKey) localStorage.setItem(viewStorageKey, everySection ? "sections" : "detail"); } catch { /* storage unavailable (private mode) — non-critical */ }
  }, [onNodeSelect, onNodeSelectionChange, onEdgeSelect, viewStorageKey, sectionIds]);
  const expandSection = useCallback(id => {
    setCollapsedIds(prev => new Set([...prev].filter(value => value !== id)));
    setCompact(false);
    try { if (viewStorageKey) localStorage.setItem(viewStorageKey, "detail"); } catch { /* storage unavailable (private mode) — non-critical */ }
  }, [viewStorageKey]);
  const [alignmentGuides, setAlignmentGuides] = useState([]);
  // Live positions for nodes mid-drag. Nodes are fully controlled (positions
  // derive from the graph), so without echoing React Flow's position changes
  // back into the nodes prop a dragged node wouldn't visibly move until drop —
  // and the alignment guides would draw next to a node that isn't there.
  const [dragPositions, setDragPositions] = useState({});
  const [zoomCollapsed, setZoomCollapsed] = useState(false);
  const [reactFlowInstance, setReactFlowInstance] = useState(null);
  const wrapperRef = useRef(null);
  const canvasRef = useRef(null);
  const [toolbarEl, setToolbarEl] = useState(null);
  const previousViewRef = useRef({ collapsedIds, compact, showSections });
  useEffect(() => {
    const previous = previousViewRef.current;
    previousViewRef.current = { collapsedIds, compact, showSections };
    if (previous.collapsedIds === collapsedIds && previous.compact === compact && previous.showSections === showSections) return;
    if (focusedSectionId != null) return;
    const frame = requestAnimationFrame(() => {
      if (projected) reactFlowInstance?.fitView({ padding: 0.15, duration: 0 });
      else if (reactFlowInstance?.setViewport) {
        suppressViewportSyncRef.current = true;
        reactFlowInstance.setViewport(canonicalGraph.viewport || { x: 0, y: 0, zoom: 1 });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [collapsedIds, compact, showSections, projected, reactFlowInstance, canonicalGraph.viewport, focusedSectionId]);
  // Auto-fill height (F9C.9-style, mirroring ExecuteCanvas.jsx's own canvas):
  // measured live from the canvas's actual position rather than a static
  // "100vh - 260px" guess capped at 900px, which clipped the canvas well
  // short of the viewport on a tall screen. Nothing sits below this canvas
  // the way Execute's BottomPanel does, so the reserved-bottom here is just
  // room for the container's own margin, not Execute's 64px BottomPanel bar.
  const [autoFillHeight, setAutoFillHeight] = useState(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = wrapperRef.current;
      if (!el) return;
      setAutoFillHeight(computeCanvasFillHeight(el.getBoundingClientRect().top, window.innerHeight, DRAW_CANVAS_RESERVED_BOTTOM));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, []);
  const suppressViewportSyncRef = useRef(true);
  const nodeClickHandledRef = useRef(false);
  const boxSelectingRef = useRef(false);
  const boxSelectIdsRef = useRef([]);
  const onNodeMeasureRef = useRef(onNodeMeasure);
  onNodeMeasureRef.current = onNodeMeasure;
  const selectedSet = useMemo(() => new Set(selectedNodeIds.length ? selectedNodeIds : (selectedNodeId ? [selectedNodeId] : [])), [selectedNodeId, selectedNodeIds]);

  // Clear section focus when sections overlay is toggled off
  useEffect(() => {
    if (!showSections) setFocusedSectionId(null);
  }, [showSections]);

  // Lookup used by edge dimming — keyed by graph node id
  const nodeById = useMemo(() => new Map((graph.nodes || []).map(n => [n.id, n])), [graph.nodes]);

  // Build React Flow nodes. Section panel nodes are prepended so they sit
  // behind regular nodes (DOM order = z-stacking when z-index is equal).
  const nodes = useMemo(() => {
    const flowNodes = (graph.nodes || []).map(node => {
      const base = toFlowNode(node);
      const representedIds = node.memberNodeIds || [node.id];
      const hasError = representedIds.some(id => errorNodeIds?.has(id));
      const errorMessage = hasError ? representedIds.flatMap(id => errorNodeIds.get?.(id) || []).join(" · ") : undefined;
      const dimmed = (showSections && focusedSectionId != null && node.sectionId !== focusedSectionId) ||
        (matchedNodeIds && matchedNodeIds.size > 0 && !representedIds.some(id => matchedNodeIds.has(id)));
      return {
        ...base,
        position: dragPositions[node.id] ?? base.position,
        selected: selectedSet.has(node.id),
        selectable: !node.virtual,
        draggable: canEdit && !projected,
        connectable: canEdit && !node.virtual,
        data: {
          ...base.data,
          onExpand: () => expandSection(node.sectionId),
          hasError,
          errorMessage,
          compactZoom: zoomCollapsed,
          sectionColor: showSections ? base.data.sectionColor : undefined,
          sectionId: showSections ? base.data.sectionId : undefined,
        },
        style: { opacity: dimmed ? 0.15 : 1, transition: "opacity 200ms" },
      };
    });

    if (showSections && graph.sectionPanels?.length) {
      // Boxes sit under the nodes, larger ones lowest so a nested section stays visible.
      // Each section's chevron and label are a separate node above everything, so
      // overlapping sections or nodes can't hide them.
      const byArea = [...graph.sectionPanels].sort((p, q) => q.width * q.height - p.width * p.height);
      const rank = new Map(byArea.map((panel, i) => [panel.id, i]));
      const panelNodes = graph.sectionPanels.flatMap(panel => {
        const data = {
          ...panel,
          isFocused: focusedSectionId === panel.sectionId,
          onToggleFocus: () => setFocusedSectionId(id => id === panel.sectionId ? null : panel.sectionId),
          onCollapse: () => changeCollapse(new Set([...collapsedIds, panel.sectionId])),
          controlsSeparate: true,
        };
        return [
          {
            id: panel.id,
            type: "sectionPanel",
            position: { x: panel.x, y: panel.y },
            width: panel.width,
            height: panel.height,
            data,
            selectable: false,
            draggable: false,
            focusable: false,
            style: { width: panel.width, height: panel.height },
          },
          {
            id: `${panel.id}:controls`,
            type: "sectionControls",
            position: { x: panel.x + 8, y: panel.y + 5 },
            data,
            selectable: false,
            draggable: false,
            focusable: false,
            zIndex: 1000 + (graph.sectionPanels.length - rank.get(panel.id)),
          },
        ];
      });
      return [...panelNodes, ...flowNodes];
    }

    return flowNodes;
  }, [graph.nodes, graph.sectionPanels, errorNodeIds, showSections, focusedSectionId, selectedSet, matchedNodeIds, dragPositions, collapsedIds, projected, canEdit, changeCollapse, expandSection, zoomCollapsed]);

  // Ref-synced copy of `nodes` so onNodeDrag/onNodeDragStop's alignment-guide
  // computation always reads current node positions, not a stale closure
  // captured whenever those handlers were last created.
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  const loopRailYById = useMemo(() => computeLoopRailYById(graph.nodes, graph.edges, graph.sectionPanels), [graph.nodes, graph.edges, graph.sectionPanels]);

  const edges = useMemo(() => {
    return (graph.edges || []).map(e => {
      // An activity's outgoing route (single-destination or one branch of a
      // routing/probabilisticRouting array) opens the RouteEdgeDialog on click —
      // deletion for these is handled inside that dialog instead of the inline
      // canvas button, so the two affordances never compete on the same click.
      const opensRouteDialog = isActivityRouteEdge(e, nodeById.get(e.from)?.type);
      const flowEdge = {
        ...toFlowEdge(e, C),
        selected: !e.virtual && selectedEdgeId === e.id,
        selectable: !e.virtual,
        focusable: !e.virtual,
        interactionWidth: 20,
        data: {
          onDelete: canEdit && !e.virtual && !opensRouteDialog ? onDeleteEdge : null,
          loopRailY: loopRailYById.get(e.id),
        },
      };
      if (showSections && focusedSectionId != null) {
        const fromNode = nodeById.get(e.from);
        const toNode = nodeById.get(e.to);
        const fromIn = fromNode?.sectionId === focusedSectionId;
        const toIn = toNode?.sectionId === focusedSectionId;
        if (!fromIn && !toIn) {
          return {
            ...flowEdge,
            style: { ...flowEdge.style, opacity: 0.08, transition: "opacity 200ms" },
            labelStyle: { ...flowEdge.labelStyle, opacity: 0.08 },
          };
        }
      }
      return flowEdge;
    });
  }, [graph.edges, C, showSections, focusedSectionId, nodeById, selectedEdgeId, canEdit, onDeleteEdge, loopRailYById]);

  const isValidConnection = useCallback(connection => {
    if (nodeById.get(connection.source)?.virtual || nodeById.get(connection.target)?.virtual) return false;
    const validation = validateVisualConnection(graph, connection.source, connection.target);
    connection._validation = validation;
    return validation.ok;
  }, [graph, nodeById]);

  return (
    <div
      ref={wrapperRef}
      aria-label="Visual Designer canvas"
      onDragOver={event => {
        if (!canEdit || projected) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={event => {
        setDragOver(false);
        if (!canEdit || projected) return;
        const type = event.dataTransfer.getData("application/simmodlr-node");
        if (!type) return;
        event.preventDefault();
        const rect = (canvasRef.current || event.currentTarget).getBoundingClientRect();
        const viewport = graph.viewport || { x: 0, y: 0, zoom: 1 };
        const zoom = viewport.zoom || 1;
        onDropNode?.(type, {
          x: Math.round((event.clientX - rect.left - (viewport.x || 0)) / zoom),
          y: Math.round((event.clientY - rect.top - (viewport.y || 0)) / zoom),
        });
      }}
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        // Falls back to the old static clamp for the one frame before the
        // first live measurement completes, avoiding a flash of an unsized
        // canvas — computeCanvasFillHeight (a live measurement, not a fixed
        // upper bound) takes over immediately after.
        height: autoFillHeight != null ? `${autoFillHeight}px` : "clamp(400px, calc(100vh - 260px), 900px)",
        minHeight: 380,
        width: "100%",
        boxSizing: "border-box",
        background: dragOver ? `${C.accent}06` : C.bg,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        overflow: "hidden",
        boxShadow: dragOver ? `inset 0 0 0 2px ${C.accent}` : "none",
      }}
      id="flow-diagram-canvas"
    >
      <div
        ref={setToolbarEl}
        role="toolbar"
        aria-label="Canvas tools"
        style={{
          alignItems: "center", background: C.surface, borderBottom: `1px solid ${C.border}`,
          display: "flex", flex: "none", flexWrap: "wrap", gap: 5, padding: "5px 8px",
        }}
      />
      <div ref={canvasRef} style={{ flex: 1, minHeight: 0, position: "relative" }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={instance => {
          setReactFlowInstance(instance);
          const initialZoom = instance?.getViewport?.().zoom;
          if (typeof initialZoom === "number") setZoomCollapsed(initialZoom < ZOOM_DETAIL_MIN);
        }}
        onMove={(_, viewport) => {
          if (typeof viewport?.zoom === "number") setZoomCollapsed(viewport.zoom < ZOOM_DETAIL_MIN);
        }}
        defaultViewport={graph.viewport || { x: 0, y: 0, zoom: 1 }}
        minZoom={0.1}
        maxZoom={2}
        nodesDraggable={canEdit}
        nodesConnectable={canEdit}
        deleteKeyCode={null}
        elementsSelectable
        edgesFocusable={canEdit}
        selectionOnDrag={canEdit}
        // Without this, React Flow's default selectionKeyCode of 'Shift' turns
        // Shift+click ON A NODE into a zero-pixel rubber-band selection that
        // wipes the existing selection and swallows the click before
        // onNodeClick's toggle can run. Box-select survives via selectionOnDrag;
        // Shift/Ctrl/Cmd+click all toggle uniformly through onNodeClick.
        selectionKeyCode={null}
        selectionMode={ReactFlowSelectionMode.Partial}
        panOnDrag={canEdit ? [1, 2] : true}
        panActivationKeyCode="Space"
        multiSelectionKeyCode={["Shift", "Control", "Meta"]}
        panOnScroll
        isValidConnection={isValidConnection}
        onNodeClick={(event, node) => {
          if (node.data?.virtual) return;
          if (node.type === "sectionPanel") return;
          nodeClickHandledRef.current = true;
          const toggle = !!(event?.shiftKey || event?.ctrlKey || event?.metaKey);
          onNodeSelect?.(node.id, { toggle });
        }}
        onPaneClick={() => {
          setFocusedSectionId(null);
          onNodeSelect?.(null);
          onEdgeSelect?.(null);
        }}
        onEdgeClick={(_, edge) => { if (!graph.edges.find(e => e.id === edge.id)?.virtual) onEdgeSelect?.(edge.id); }}
        onSelectionStart={() => {
          boxSelectingRef.current = true;
        }}
        onSelectionEnd={() => {
          boxSelectingRef.current = false;
          onNodeSelectionChange?.(boxSelectIdsRef.current);
        }}
        onSelectionChange={({ nodes: selectedNodes = [] }) => {
          // onNodeClick handles single-node selection; skip here to avoid overwriting it
          // with stale controlled `selected` props before React re-renders
          if (nodeClickHandledRef.current) {
            nodeClickHandledRef.current = false;
            return;
          }
          // Box-selection: since nodes are fully controlled (selected prop comes from
          // selectedSet), the node objects here are our own props echoed back — their
          // `.selected` field is always stale/false. Membership in this array IS the
          // signal that ReactFlow considers them selected, so don't re-check `.selected`.
          const ids = selectedNodes.filter(node => node.type !== "sectionPanel" && !node.data?.virtual).map(node => node.id);
          if (boxSelectingRef.current) {
            // Defer applying mid-drag updates: feeding them back into the controlled
            // `nodes` prop while ReactFlow is still computing the drag-box intersection
            // races with ReactFlow's own internal selection state and causes flicker.
            // Commit only the final set once the drag ends (onSelectionEnd).
            boxSelectIdsRef.current = ids;
          } else {
            onNodeSelectionChange?.(ids);
          }
        }}
        onNodesChange={changes => {
          // Capture actual rendered node sizes so align/distribute can work with real
          // heights (DesNode grows beyond NODE_HEIGHT when badges/sub-labels wrap) instead
          // of assuming every node is exactly NODE_WIDTH x NODE_HEIGHT.
          for (const change of changes) {
            if (change.type === "dimensions" && change.id && change.dimensions) {
              if (nodeById.has(change.id) && !nodeById.get(change.id).virtual) onNodeMeasureRef.current?.(change.id, { width: change.dimensions.width, height: change.dimensions.height });
            }
          }
          // Echo mid-drag position changes back into the controlled nodes so
          // the dragged node moves under the cursor (commit happens on drop,
          // in onNodeDragStop — nothing is written to the graph here).
          const moving = changes.filter(c => c.type === "position" && c.dragging && c.position);
          if (moving.length) {
            setDragPositions(prev => {
              const next = { ...prev };
              for (const c of moving) next[c.id] = c.position;
              return next;
            });
          }
        }}
        onNodeDrag={(_event, node, draggingNodes) => {
          if ((draggingNodes?.length || 1) > 1 || node.type === "sectionPanel") {
            if (alignmentGuides.length) setAlignmentGuides([]);
            return;
          }
          const others = nodesRef.current.filter(n => n.id !== node.id && n.type !== "sectionPanel");
          const zoom = reactFlowInstance?.getViewport().zoom ?? 1;
          setAlignmentGuides(computeAlignmentGuides(node, others, zoom).guides);
        }}
        onNodeDragStop={(_, node, movedNodes = []) => {
          if (projected || node.type === "sectionPanel" || node.data?.virtual) return;
          setAlignmentGuides([]);
          setDragPositions({});
          const moved = movedNodes.length ? movedNodes : [node];
          let movedPositions = moved.map(item => ({ id: item.id, x: item.position.x, y: item.position.y }));
          if (moved.length === 1 && node.type !== "sectionPanel") {
            const others = nodesRef.current.filter(n => n.id !== node.id && n.type !== "sectionPanel");
            const zoom = reactFlowInstance?.getViewport().zoom ?? 1;
            const { snappedPosition } = computeAlignmentGuides(node, others, zoom);
            movedPositions = [{ id: node.id, x: snappedPosition.x, y: snappedPosition.y }];
          }
          onNodesMove?.(movedPositions);
        }}
        onMoveEnd={(_, viewport) => {
          if (projected) return;
          if (suppressViewportSyncRef.current) {
            suppressViewportSyncRef.current = false;
            return;
          }
          onViewportChange?.(viewport);
        }}
        onConnect={connection => { if (isValidConnection(connection)) onConnectNodes?.(connection.source, connection.target); }}
        onConnectStart={() => setConnecting(true)}
        onConnectEnd={() => setConnecting(false)}
        proOptions={{ hideAttribution: true }}
      >
        <SelectionRectSuppressor />
        <Background color={C.border} gap={24} size={1} />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          nodeColor={node => node.type === "sectionPanel" ? "transparent" : colorForNodeType(node.data?.type, C)}
          maskColor={C.overlay}
        />
        <CanvasControls
          toolbarEl={toolbarEl}
          canEdit={canEdit}
          onResetLayout={projected ? null : onResetLayout}
          onTidySections={projected ? null : onTidySections}
          hasSections={canonicalGraph.sectionPanels?.length > 0}
          overlappingSections={overlappingSections}
          connecting={connecting}
          fitNodeRef={fitNodeRef}
          fitAllRef={fitAllRef}
          focusSectionRef={focusSectionRef}
          setFocusedSectionId={id => { if (id) expandSection(id); setFocusedSectionId(id); }}
          onOverview={showSections && canonicalGraph.sectionPanels?.length > 0 ? () => changeCollapse(new Set(canonicalGraph.sectionPanels.map(p => p.sectionId)), true) : null}
          onExpandAll={canonicalGraph.sectionPanels?.length > 0 ? () => changeCollapse(new Set()) : null}
          sectionsView={projected && effectiveCompact}
          detailView={collapsedIds.size === 0 || !showSections}
        />
      </ReactFlow>
      </div>
      <AlignmentGuidesOverlay guides={alignmentGuides} reactFlowInstance={reactFlowInstance} wrapperRef={wrapperRef} C={C} />
    </div>
  );
}
