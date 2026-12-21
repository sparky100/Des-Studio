// visual-designer/graph.js — canonical model_json to visual graph helpers
//
// Graph topology is derived from the canonical DES model. Persisted
// model.graph data is used only for layout metadata such as node positions.

import dagre from "@dagrejs/dagre";
import { classifyActivityEffect, clean, effectText, macroCalls } from "../../model/macroParser.js";
import { conditionLabel, extractQueueNamesFromCondition } from "../../model/conditionFormat.js";
import { formatDistributionDescription, formatDistributionLabel, formatDistributionSummary } from "../../model/distributionFormat.js";
import { hasBalking, hasReneging } from "../../model/balkRenegeFormat.js";
// Pure constants module (imports only dagre) — safe to share with Draw per
// ADR-020: no Execute *components* cross into the designer.
import { EXEC_CARD_WIDTH, EXEC_CARD_HEIGHT } from "../execute/executeLayout.js";

// Every Draw object renders at one standard size, matching the one fixed
// size every Run-canvas card now renders at too (EXEC_CARD_WIDTH/HEIGHT) —
// no per-type or content-driven variance on either canvas.
export const NODE_WIDTH = EXEC_CARD_WIDTH; // 160 — matches the Run canvas's card width
export const NODE_HEIGHT = EXEC_CARD_HEIGHT; // 155 — matches the Run canvas's card height
export const ALIGN_GAP = 48;   // gap between a selected node and a newly palette-added node
const DAGRE_RANK_SEP = 50;   // gap between right edge of one rank and left edge of next
const DAGRE_NODE_SEP = 36;   // gap between nodes within the same rank
const DAGRE_MARGIN_X = 40;
const DAGRE_MARGIN_Y = 80;

export const VISUAL_NODE_TYPES = {
  SOURCE: "source",
  QUEUE: "queue",
  ACTIVITY: "activity",
  SINK: "sink",
  CONTAINER: "container",
};

// True for an edge representing one of an Activity's outgoing routes (a plain
// single-destination completion, or one branch of a routing/probabilisticRouting
// array) — the kind of edge whose conditions/probability the RouteEdgeDialog can
// edit. Shared by FlowDiagramReactFlow (to suppress the inline delete button,
// since the dialog owns deletion for these) and VisualDesignerPanel (to decide
// whether a click should open the dialog) so the two checks can't drift apart.
export function isActivityRouteEdge(edge, fromNodeType) {
  return fromNodeType === VISUAL_NODE_TYPES.ACTIVITY && (edge?.source === "routing" || edge?.source === "terminal");
}

function norm(value = "") {
  return clean(value).toLowerCase();
}

function nodeId(type, refId) {
  return `${type}:${refId || "derived"}`;
}

function edgeId(from, to, suffix = "") {
  return `edge:${from}->${to}${suffix ? `:${suffix}` : ""}`;
}

// COMPLETE/FINISH end an entity's service normally; RENEGE/RENEGE_OLDEST end it
// via abandonment (finishServiceForPair is the shared engine implementation for
// COMPLETE/FINISH). Centralized here so bEvents.forEach's sink creation and the
// cSchedules terminal-edge derivation below can't drift on which macros count
// as "exit" vs "reneging".
function isCompletionOrRenegeMacro(macro) {
  return macro === "COMPLETE" || macro === "RENEGE" || macro === "FINISH" || macro === "RENEGE_OLDEST";
}
function isRenegeMacro(macro) {
  return macro === "RENEGE" || macro === "RENEGE_OLDEST";
}

// Server types and queues an activity can claim. Shared by the canvas edge
// derivation and the priority-visibility rule below, so the two can't disagree
// about which resources an activity actually uses.
function activityResourceRefs(event, queueByName) {
  const calls = macroCalls(event.effect);
  const serverNames = [...new Set(
    calls
      .filter(call => call.macro === "ASSIGN" || call.macro === "COSEIZE")
      .flatMap(call => (call.macro === "ASSIGN" ? call.args.slice(1, 2) : call.args.slice(1)))
      .map(clean)
      .filter(Boolean)
  )];
  const queueRefs = [
    ...extractQueueNamesFromCondition(event.condition),
    // ASSIGN/DELAY/JOIN/COSEIZE/BATCH all carry their source queue as args[0].
    // JOIN and BATCH previously only picked up an incoming edge "by accident"
    // when the condition text happened to repeat the same queue name — a
    // condition that omits it silently dropped the edge.
    ...calls
      .filter(call => ["ASSIGN", "DELAY", "JOIN", "COSEIZE", "BATCH"].includes(call.macro))
      .map(call => call.args[0])
      .filter(queueName => queueName && queueByName.has(norm(queueName))),
    // MATCH consumes from two source queues at args[1] and args[3] — args[0]/
    // args[2] are entity type names, not queues.
    ...calls
      .filter(call => call.macro === "MATCH")
      .flatMap(call => [call.args[1], call.args[3]])
      .filter(queueName => queueName && queueByName.has(norm(queueName))),
  ];
  return {
    calls,
    serverNames,
    queueRefs: [...new Set(queueRefs.map(clean).filter(Boolean))],
  };
}

// Detail line + hover tooltip for a distribution declared on schedule rows.
// The visible line is a verb-first plain-English summary; the tooltip keeps
// the full parameter breakdown and compact distribution notation.
function distributionDetail(schedules, mode, timeUnit) {
  const detail = formatDistributionSummary(schedules, { mode, timeUnit });
  if (!detail) return {};
  const label = formatDistributionLabel(schedules);
  const description = formatDistributionDescription(schedules, { timeUnit }) || label;
  const detailTitle = description && label && description !== label
    ? `${description} (${label})`
    : (description || detail);
  return { detail, detailTitle };
}

// RELEASE_COSEIZED's bracketed type list contains commas, which macroCalls'
// naive comma-split breaks apart — the target queue is the trailing argument.
function releaseCoseizedQueue(effect) {
  return effectText(effect).match(/RELEASE_COSEIZED\s*\(\s*\[[^\]]+\]\s*,\s*([^,)]+)\)/i)?.[1]?.trim();
}

function layoutById(graph = {}) {
  return new Map((graph.nodes || []).map(node => [node.id, node]));
}

// Dagre reserves a uniform NODE_WIDTH x NODE_HEIGHT box per node. Since that
// standard size is already the largest size any object needs at run time,
// Draw's own box is always at least as big as the Run canvas's card for the
// same object — both canvases anchor cards at the same top-left x/y, so
// auto-laid nodes (imported/AI-generated models, "Layout" reset) can never
// overlap on either canvas.
// A fresh object per call — dagre attaches x/y onto whatever label object
// setNode is given, so nodes must never share one object reference.
function layoutBoxSize() {
  return { width: NODE_WIDTH, height: NODE_HEIGHT };
}

function withLayout(nodes, edges, graph = {}) {
  const stored = layoutById(graph);

  const g = new dagre.graphlib.Graph();
  g.setGraph({
    rankdir: "LR",
    ranksep: DAGRE_RANK_SEP,
    nodesep: DAGRE_NODE_SEP,
    marginx: DAGRE_MARGIN_X,
    marginy: DAGRE_MARGIN_Y,
    acyclicer: "greedy",
    ranker: "network-simplex",
  });
  g.setDefaultEdgeLabel(() => ({}));

  nodes.forEach(node => g.setNode(node.id, layoutBoxSize(node.type)));

  // Exclude loop (back) edges — dagre handles them poorly and they're
  // already styled separately in the renderer.
  edges.forEach(edge => {
    if (!edge.loop && !edge.returning && g.hasNode(edge.from) && g.hasNode(edge.to)) {
      g.setEdge(edge.from, edge.to);
    }
  });

  dagre.layout(g);

  return nodes.map(node => {
    const saved = stored.get(node.id);
    if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
      return { ...node, x: saved.x, y: saved.y };
    }
    const pos = g.node(node.id);
    const box = layoutBoxSize(node.type);
    return {
      ...node,
      x: pos ? Math.round(pos.x - box.width / 2) : DAGRE_MARGIN_X,
      y: pos ? Math.round(pos.y - box.height / 2) : DAGRE_MARGIN_Y,
    };
  });
}

// Section-aware automatic layout. Each section's members are laid out together in
// their own block, and the blocks are then placed with the same flow layout, so
// section boxes can't cross one another. Blocks are padded the way the section
// boxes are drawn (buildSectionPanels), so the boxes keep clear of each other.
const SECTION_BLOCK_PAD_X = 24;
const SECTION_BLOCK_PAD_TOP = 46;   // box padding plus the section label
const SECTION_BLOCK_PAD_BOTTOM = 24;
const LOOP_LANE_BLOCK_H = 28;

function dagreLayout(nodes, edges, sizes) {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", ranksep: DAGRE_RANK_SEP, nodesep: DAGRE_NODE_SEP, marginx: 0, marginy: 0, acyclicer: "greedy", ranker: "network-simplex" });
  g.setDefaultEdgeLabel(() => ({}));
  nodes.forEach(id => g.setNode(id, { ...sizes.get(id) }));
  edges.forEach(([from, to]) => { if (from !== to) g.setEdge(from, to); });
  dagre.layout(g);
  const out = new Map();
  nodes.forEach(id => {
    const pos = g.node(id);
    const size = sizes.get(id);
    out.set(id, { x: pos.x - size.width / 2, y: pos.y - size.height / 2 });
  });
  return out;
}

// Returns Map<nodeId, {x, y}> (top-left) for every node.
export function sectionBlockLayout(nodes, edges) {
  const groups = new Map();
  nodes.forEach(node => {
    const key = node.sectionId ? `section:${node.sectionId}` : `node:${node.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  });
  const groupOf = new Map();
  groups.forEach((members, key) => members.forEach(node => groupOf.set(node.id, key)));

  const inner = new Map();   // nodeId -> offset inside its block
  const blockSize = new Map();
  groups.forEach((members, key) => {
    if (!key.startsWith("section:")) {
      const box = layoutBoxSize();
      inner.set(members[0].id, { x: 0, y: 0 });
      blockSize.set(key, box);
      return;
    }
    const ids = members.map(n => n.id);
    const internal = edges
      .filter(e => !e.loop && !e.returning && groupOf.get(e.from) === key && groupOf.get(e.to) === key)
      .map(e => [e.from, e.to]);
    const sizes = new Map(members.map(n => [n.id, layoutBoxSize()]));
    const pos = dagreLayout(ids, internal, sizes);
    const minX = Math.min(...ids.map(id => pos.get(id).x));
    const minY = Math.min(...ids.map(id => pos.get(id).y));
    const maxX = Math.max(...ids.map(id => pos.get(id).x + NODE_WIDTH));
    const maxY = Math.max(...ids.map(id => pos.get(id).y + NODE_HEIGHT));
    const loopLanes = edges.filter(e => e.loop && groupOf.get(e.from) === key && groupOf.get(e.to) === key).length;
    ids.forEach(id => inner.set(id, { x: pos.get(id).x - minX + SECTION_BLOCK_PAD_X, y: pos.get(id).y - minY + SECTION_BLOCK_PAD_TOP }));
    blockSize.set(key, {
      width: (maxX - minX) + SECTION_BLOCK_PAD_X * 2,
      height: (maxY - minY) + SECTION_BLOCK_PAD_TOP + SECTION_BLOCK_PAD_BOTTOM + loopLanes * LOOP_LANE_BLOCK_H,
    });
  });

  const blockEdges = [];
  const seen = new Set();
  edges.forEach(e => {
    if (e.loop || e.returning) return;
    const a = groupOf.get(e.from), b = groupOf.get(e.to);
    if (!a || !b || a === b) return;
    const k = `${a}->${b}`;
    if (seen.has(k)) return;
    seen.add(k);
    blockEdges.push([a, b]);
  });
  const blockTopLeft = dagreLayout([...groups.keys()], blockEdges, blockSize);

  const out = new Map();
  groups.forEach((members, key) => {
    const origin = blockTopLeft.get(key);
    members.forEach(node => {
      const off = inner.get(node.id);
      out.set(node.id, { x: Math.round(origin.x + off.x), y: Math.round(origin.y + off.y) });
    });
  });
  return out;
}

// Re-exported for existing callers (this module used to define it directly;
// it now lives in model/conditionFormat.js so the model-layer balking
// formatter can use it too without src/model importing back into src/ui).
export { conditionLabel };

export function deriveGraphFromModel(model = {}) {
  const bEvents = model.bEvents || [];
  const cEvents = model.cEvents || [];
  const queues = model.queues || [];
  const containerTypes = model.containerTypes || [];
  const dataSources = model.dataSources || [];
  const sections = model.sections || [];
  const graph = model.graph || {};

  // Build a lookup: element id → { sectionId, sectionColor }
  const sectionByElemId = new Map();
  sections.forEach(sec => {
    (sec.memberIds || []).forEach(id => {
      sectionByElemId.set(id, { sectionId: sec.id, sectionColor: sec.color });
    });
  });
  const nodes = [];
  const edges = [];
  const queueByName = new Map(queues.map(queue => [norm(queue.name), queue]));
  const queueNodeByName = new Map();
  const bEventById = new Map(bEvents.map(event => [event.id, event]));
  const sinkNodeByBEventId = new Map();

  // Which server types claim each queue — derived from the same resource refs
  // the activity→queue edges use, so the queue card can say what entities in
  // it are waiting for instead of repeating the source edge's customer type.
  const queueServers = new Map();
  cEvents.forEach(event => {
    const { serverNames, queueRefs } = activityResourceRefs(event, queueByName);
    if (!serverNames.length) return;
    queueRefs.forEach(queueName => {
      const key = norm(queueName);
      if (!queueServers.has(key)) queueServers.set(key, []);
      const list = queueServers.get(key);
      serverNames.forEach(name => {
        if (!list.some(existing => norm(existing) === norm(name))) list.push(name);
      });
    });
  });

  // Entity type that reaches each exit B-event's sink — from the queue the
  // B-event itself releases to, or failing that the queue its upstream
  // activity claims. Lets a sink card say "Child exits" instead of a generic
  // "Completion exit"; unknown types keep the generic fallback.
  const queueCustomerType = name => queueByName.get(norm(name))?.customerType || null;
  const bEventCustomerType = new Map();
  bEvents.forEach(event => {
    const calls = macroCalls(event.effect);
    const releaseQueues = calls.flatMap(call => {
      if (call.macro === "RELEASE") return [call.args[1]];
      if (call.macro === "RELEASE_COSEIZED") return [releaseCoseizedQueue(event.effect)];
      return [];
    });
    const candidateQueues = [
      ...releaseQueues,
      ...(Array.isArray(event.routing) ? event.routing.map(branch => branch?.queueName) : []),
      ...(Array.isArray(event.probabilisticRouting) ? event.probabilisticRouting.map(branch => branch?.queueName) : []),
      event.defaultQueueName,
      event.loopConfig?.exitQueueName,
    ];
    const type = candidateQueues.map(queueCustomerType).find(Boolean);
    if (type && event.id) bEventCustomerType.set(event.id, type);
  });
  cEvents.forEach(event => {
    const type = activityResourceRefs(event, queueByName).queueRefs.map(queueCustomerType).find(Boolean);
    if (!type) return;
    (event.cSchedules || []).forEach(schedule => {
      if (schedule?.eventId && !bEventCustomerType.has(schedule.eventId)) {
        bEventCustomerType.set(schedule.eventId, type);
      }
    });
  });

  queues.forEach(queue => {
    const id = nodeId(VISUAL_NODE_TYPES.QUEUE, queue.id || queue.name);
    queueNodeByName.set(norm(queue.name), id);
    const cap = queue.capacity ? parseInt(queue.capacity, 10) : null;
    const validCap = Number.isFinite(cap) && cap > 0 ? cap : null;
    // Balking/reneging are opt-in and off by default, unlike discipline (every
    // queue has one) — so they're only badged when actually configured,
    // matching the "when"/"feed"/"N routes" conditional-badge convention
    // rather than discipline's always-on one.
    const queueBadges = [queue.discipline || "FIFO"];
    if (hasBalking(queue)) queueBadges.push("balks");
    if (hasReneging(queue)) queueBadges.push("reneges");
    const servers = queueServers.get(norm(queue.name)) || [];
    const customer = queue.customerType || null;
    // Plain-English purpose of the queue: who waits here, and for what.
    const sublabel = customer && servers.length ? `${customer} waits for ${servers.join(", ")}`
      : customer ? `${customer} waits here`
      : servers.length ? `Waits for ${servers.join(", ")}`
      : "Queue";
    // Detail line carries information the edge can't show: a capacity limit
    // (with its overflow destination) and/or the patience timeout that makes
    // waiting entities give up. Both get a plain-English hover tooltip.
    const detailParts = [];
    const detailTitles = [];
    if (validCap) {
      detailParts.push(`cap ${validCap}${queue.overflowDestination ? ` → ${queue.overflowDestination}` : ""}`);
      detailTitles.push(`Holds at most ${validCap}${queue.overflowDestination ? `; anything beyond that goes to ${queue.overflowDestination}` : ""}`);
    }
    if (hasReneging(queue)) {
      const patienceRow = { dist: queue.renegeDist, distParams: queue.renegeDistParams };
      const timeUnit = model.timeUnit || "minutes";
      const patience = formatDistributionSummary([patienceRow], { mode: "patience", timeUnit });
      const patiencePlain = formatDistributionDescription([patienceRow], { timeUnit });
      const patienceLabel = formatDistributionLabel([patienceRow]);
      if (patience) detailParts.push(patience);
      if (patiencePlain) {
        detailTitles.push(
          patienceLabel && patiencePlain !== patienceLabel
            ? `${patiencePlain} (${patienceLabel})`
            : patiencePlain
        );
      }
    }
    nodes.push({
      id,
      type: VISUAL_NODE_TYPES.QUEUE,
      refId: queue.id || null,
      label: queue.name || "Queue",
      sublabel,
      detail: detailParts.length ? detailParts.join(" · ") : undefined,
      detailTitle: detailTitles.length ? detailTitles.join(" · ") : undefined,
      badges: queueBadges,
      capacity: validCap,
    });
  });

  // F11.5: derive overflow edges from queues that have overflowDestination or capacity
  queues.forEach(queue => {
    if (!queue.overflowDestination && !queue.capacity) return;
    const fromId = queueNodeByName.get(norm(queue.name));
    if (!fromId) return;
    if (queue.overflowDestination) {
      const toId = queueNodeByName.get(norm(queue.overflowDestination));
      if (toId && toId !== fromId) {
        edges.push({ id: edgeId(fromId, toId, "overflow"), from: fromId, to: toId, source: "overflow", label: "overflow" });
      }
    } else if (queue.capacity) {
      // capacity set but no overflow destination — show an exit sink
      const exitId = `sink:overflow-exit-${queue.id || queue.name}`;
      if (!nodes.find(n => n.id === exitId)) {
        nodes.push({
          id: exitId,
          type: VISUAL_NODE_TYPES.SINK,
          refId: null,
          label: queue.name ? `${queue.name} Overflow` : "Exit",
          sublabel: queue.customerType ? `${queue.customerType} overflows` : "Overflow exit",
        });
      }
      edges.push({ id: edgeId(fromId, exitId, "overflow"), from: fromId, to: exitId, source: "overflow", label: "overflow" });
    }
  });

  bEvents.forEach(event => {
    const calls = macroCalls(event.effect);
    calls.filter(call => call.macro === "ARRIVE").forEach((call, index) => {
      const customerType = call.args[0] || "Entity";
      const queueName = call.args[1] || customerType;
      const id = nodeId(VISUAL_NODE_TYPES.SOURCE, `${event.id || event.name}-${index}`);
      const targetQueueId = queueNodeByName.get(norm(queueName));
      const hasFeed = dataSources.some(ds => ds.type === "scheduleFeed" && ds.targetBEventId === event.id);
      nodes.push({
        id,
        type: VISUAL_NODE_TYPES.SOURCE,
        refId: event.id || null,
        label: event.name || `${customerType} Arrival`,
        sublabel: `Adds ${customerType} to ${queueName}`,
        ...distributionDetail(event.schedules ?? event.schedule, "arrival", model.timeUnit),
        badges: hasFeed ? ["feed"] : [],
      });
      if (targetQueueId) {
        edges.push({ id: edgeId(id, targetQueueId), from: id, to: targetQueueId, source: "arrival" });
      }
    });

    if (calls.some(call => isCompletionOrRenegeMacro(call.macro))) {
      const id = nodeId(VISUAL_NODE_TYPES.SINK, event.id || event.name);
      sinkNodeByBEventId.set(event.id, id);
      const reneging = calls.some(call => isRenegeMacro(call.macro));
      const sinkCustomer = bEventCustomerType.get(event.id) || null;
      nodes.push({
        id,
        type: VISUAL_NODE_TYPES.SINK,
        refId: event.id || null,
        label: event.name || "Exit",
        sublabel: sinkCustomer
          ? `${sinkCustomer} ${reneging ? "gives up" : "exits"}`
          : reneging ? "Reneging exit" : "Completion exit",
        sinkKind: reneging ? "renege" : "complete",
      });
    }
  });

  // C-event priority is global scan order, not server priority: it only changes
  // which activity fires first when several are ready. Show it on the canvas
  // only where that can happen — a server or queue used by more than one
  // activity — and leave the Inspector/C-Events editor showing it always.
  const serverActivityCount = new Map();
  const queueActivityCount = new Map();
  const countActivityUsage = (map, names) => {
    new Set(names.map(norm).filter(Boolean)).forEach(name => map.set(name, (map.get(name) || 0) + 1));
  };
  cEvents.forEach(event => {
    const refs = activityResourceRefs(event, queueByName);
    countActivityUsage(serverActivityCount, refs.serverNames);
    countActivityUsage(queueActivityCount, refs.queueRefs);
  });

  cEvents.forEach(event => {
    const id = nodeId(VISUAL_NODE_TYPES.ACTIVITY, event.id || event.name);
    const { calls: effectCalls, serverNames, queueRefs: uniqueQueueRefs } = activityResourceRefs(event, queueByName);
    // Single source of truth for Service/Delay/Advanced classification —
    // mirrors VisualNodeInspector.jsx's isDelayActivity/isAdvancedActivity
    // exactly (kind==="delay"; kind==="advanced" with no ASSIGN call at all —
    // a skill-gated ASSIGN(...,...,"Skill") is "advanced" by call shape but
    // still counts as Service here, same as the Inspector) so canvas badge
    // and inspector notice can never disagree. Replaces the previous looser
    // "any DELAY call present" check.
    const effectKind = classifyActivityEffect(event.effect).kind;
    const hasAssignCall = effectCalls.some(c => c.macro === "ASSIGN");
    const isDelay = effectKind === "delay";
    const activityTypeBadge =
      effectKind === "delay" ? "delay"
      : effectKind === "advanced" && !hasAssignCall ? "advanced"
      : effectKind === "empty" ? "not set"
      : "service";

    const hasWhen = (event.cSchedules || []).some(cs => cs.when);
    // Only a server or queue shared with another activity lets scan order
    // change which activity claims it, so only then is priority worth showing.
    const priorityMatters = serverNames.some(name => (serverActivityCount.get(norm(name)) || 0) > 1)
      || uniqueQueueRefs.some(name => (queueActivityCount.get(norm(name)) || 0) > 1);
    const resourceLabel = isDelay ? "Delay" : serverNames.join(", ");
    nodes.push({
      id,
      type: VISUAL_NODE_TYPES.ACTIVITY,
      refId: event.id || null,
      label: event.name || "Activity",
      sublabel: priorityMatters
        ? `${resourceLabel ? `${resourceLabel} · ` : ""}Priority ${event.priority ?? 1}`
        : resourceLabel,
      ...distributionDetail(event.cSchedules, "duration", model.timeUnit),
      badges: [
        // Plain service is what an activity normally is — no badge needed.
        // Only the exceptions (delay, advanced, not set) earn the card space.
        ...(activityTypeBadge === "service" ? [] : [activityTypeBadge]),
        // ASSIGN(Q, Server, PREEMPT, …) — may take a server from lower-ranked work (Sprint 99).
        ...(effectCalls.some(call => call.macro === "ASSIGN" && call.args.some(a => /^PREEMPT$/i.test(clean(a)))) ? ["preempts"] : []),
        ...(hasWhen ? ["when"] : []),
      ],
    });

    uniqueQueueRefs.forEach(queueName => {
      const queueNodeId = queueNodeByName.get(norm(queueName));
      if (queueNodeId) edges.push({ id: edgeId(queueNodeId, id), from: queueNodeId, to: id, source: "condition" });
    });

    // JOIN(SourceQueue, TargetQueue) and MATCH(..., TargetQueue[, predicate]) live
    // on the C-event's OWN effect — their outgoing "merged destination" edge has
    // to be derived here, next to the incoming queueRefs above.
    effectCalls
      .filter(call => call.macro === "JOIN" || call.macro === "MATCH")
      .forEach(call => {
        const targetQueue = call.macro === "JOIN" ? call.args[1] : call.args[4];
        const targetQueueId = targetQueue && queueNodeByName.get(norm(targetQueue));
        if (targetQueueId) {
          edges.push({
            id: edgeId(id, targetQueueId, call.macro === "JOIN" ? "join" : "match"),
            from: id, to: targetQueueId, source: "routing",
          });
        }
      });

    (event.cSchedules || []).forEach(schedule => {
      const bEvent = bEventById.get(schedule.eventId);
      if (!bEvent) return;

      // Helper: get or create a Sink node for null-queueName routing branches.
      // Prefers the existing COMPLETE/RENEGE sink for this bEvent so that the
      // labeled routing edge and the COMPLETE edge point to the same node,
      // preventing an unlabeled COMPLETE edge from rendering on top and hiding
      // the probability/condition label.
      const getExitSinkId = () => {
        const existing = sinkNodeByBEventId.get(bEvent.id);
        if (existing) return existing;
        const syntheticId = `sink:exit-${bEvent.id}`;
        if (!nodes.find(n => n.id === syntheticId)) {
          const exitCustomer = bEventCustomerType.get(bEvent.id) || null;
          nodes.push({
            id: syntheticId,
            type: VISUAL_NODE_TYPES.SINK,
            refId: `route-exit:${bEvent.id || bEvent.name || "unknown"}`,
            label: bEvent.name || "Exit",
            sublabel: exitCustomer ? `${exitCustomer} exits directly` : "Direct exit",
          });
        }
        return syntheticId;
      };

      const calls = macroCalls(bEvent.effect);
      calls.forEach((call, index) => {
        if (call.macro === "RELEASE" || call.macro === "RELEASE_COSEIZED") {
          // Conditional routing table (F10.1)
          if (Array.isArray(bEvent.routing) && bEvent.routing.length > 0) {
            bEvent.routing.forEach((branch, branchIdx) => {
              const c = branch.condition;
              const condLabel = conditionLabel(c);
              if (!branch.queueName) {
                // null queueName = exit system → derive edge to synthetic Sink
                const sinkId = getExitSinkId();
                edges.push({ id: edgeId(id, sinkId, `${schedule.eventId}-${index}-${branchIdx}`), from: id, to: sinkId, source: "terminal", label: condLabel, bEventId: bEvent.id, branchIndex: branchIdx });
              } else {
                const nextQueueId = queueNodeByName.get(norm(branch.queueName));
                if (nextQueueId) edges.push({ id: edgeId(id, nextQueueId, `${schedule.eventId}-${index}-${branchIdx}`), from: id, to: nextQueueId, source: "routing", label: condLabel, bEventId: bEvent.id, branchIndex: branchIdx });
              }
            });
            if (bEvent.defaultQueueName) {
              const defQueueId = queueNodeByName.get(norm(bEvent.defaultQueueName));
              if (defQueueId) edges.push({ id: edgeId(id, defQueueId, `${schedule.eventId}-${index}-default`), from: id, to: defQueueId, source: "routing", label: "fallback", bEventId: bEvent.id, branchIndex: "default" });
            } else if (bEvent.defaultQueueName === null) {
              // Explicit "exit system" default (F10.1) — mirrors the DELAY-completion path below.
              const sinkId = getExitSinkId();
              edges.push({ id: edgeId(id, sinkId, `${schedule.eventId}-${index}-default`), from: id, to: sinkId, source: "terminal", label: "default", bEventId: bEvent.id, branchIndex: "default" });
            }

          // Probabilistic routing table (F10.2)
          } else if (Array.isArray(bEvent.probabilisticRouting) && bEvent.probabilisticRouting.length > 0) {
            bEvent.probabilisticRouting.forEach((branch, branchIdx) => {
              const probLabel = `${Math.round((branch.probability ?? 0) * 100)}%`;
              // bEventId/branchIndex/probability let the canvas edit this branch's
              // probability in place without re-parsing it back out of the label.
              if (!branch.queueName) {
                // null queueName = exit system → synthetic Sink
                const sinkId = getExitSinkId();
                edges.push({ id: edgeId(id, sinkId, `${schedule.eventId}-${index}-${branchIdx}`), from: id, to: sinkId, source: "terminal", label: probLabel, bEventId: bEvent.id, branchIndex: branchIdx, probability: branch.probability ?? 0 });
              } else {
                const nextQueueId = queueNodeByName.get(norm(branch.queueName));
                if (nextQueueId) edges.push({ id: edgeId(id, nextQueueId, `${schedule.eventId}-${index}-${branchIdx}`), from: id, to: nextQueueId, source: "routing", label: probLabel, bEventId: bEvent.id, branchIndex: branchIdx, probability: branch.probability ?? 0 });
              }
            });

          // Single fixed RELEASE(Server, Queue) / RELEASE_COSEIZED([Type1, Type2, ...], Queue)
          } else {
            // RELEASE_COSEIZED's bracketed type list contains commas, which
            // macroCalls' naive comma-split breaks apart — call.args[1] would
            // be the second bracketed type, not the target queue. Re-extract
            // the trailing queue argument straight from the raw effect text.
            const targetQueue = call.macro === "RELEASE_COSEIZED"
              ? releaseCoseizedQueue(bEvent.effect)
              : call.args[1];
            if (targetQueue) {
              const nextQueueId = queueNodeByName.get(norm(targetQueue));
              if (nextQueueId) edges.push({ id: edgeId(id, nextQueueId, `${schedule.eventId}-${index}`), from: id, to: nextQueueId, source: "routing" });
            }
          }
        }
        if (isCompletionOrRenegeMacro(call.macro)) {
          // When the BEvent has a RELEASE macro, add the terminal edge here
          // because the DELAY/no-RELEASE section below won't run.
          // When the BEvent has no RELEASE, the DELAY section handles this
          // edge — skip here to prevent a duplicate.
          const hasRelease = calls.some(c => c.macro === "RELEASE" || c.macro === "RELEASE_COSEIZED");
          if (!hasRelease) return;
          // Skip the unlabeled COMPLETE edge when routing already handles all exits
          // via labeled branches (null queueName). The routing edges already point to
          // the same sink node (via getExitSinkId above), so a second unlabeled edge
          // would render on top and hide the routing label.
          const routingHandlesExit =
            (Array.isArray(bEvent.probabilisticRouting) && bEvent.probabilisticRouting.some(b => !b.queueName)) ||
            (Array.isArray(bEvent.routing) && bEvent.routing.some(b => !b.queueName));
          if (!routingHandlesExit) {
            const sinkId = sinkNodeByBEventId.get(bEvent.id);
            if (sinkId) edges.push({ id: edgeId(id, sinkId, `${schedule.eventId}-${index}`), from: id, to: sinkId, source: "terminal" });
          }
        }
        // SPLIT(EntityType, N, TargetQueue): destination for the *cloned* entities only.
        if (call.macro === "SPLIT") {
          const targetQueue = call.args[2];
          const targetQueueId = targetQueue && queueNodeByName.get(norm(targetQueue));
          if (targetQueueId) {
            edges.push({ id: edgeId(id, targetQueueId, `${schedule.eventId}-${index}-split`), from: id, to: targetQueueId, source: "routing" });
          }
        }
        // UNBATCH(TargetQueue): destination for each restored child entity.
        if (call.macro === "UNBATCH") {
          const targetQueue = call.args[0];
          const targetQueueId = targetQueue && queueNodeByName.get(norm(targetQueue));
          if (targetQueueId) {
            edges.push({ id: edgeId(id, targetQueueId, `${schedule.eventId}-${index}-unbatch`), from: id, to: targetQueueId, source: "routing" });
          }
        }
      });

      // Loop-exit routing (loopConfig.exitQueueName): after maxLoopCount passes
      // through the normal routing/probabilisticRouting target, the entity is
      // instead sent to exitQueueName. This is a distinct destination the
      // calls.forEach loop above never inspects, so without this the exit
      // queue gets no incoming edge at all — same symptom as an unrecognized
      // release macro, but from a different, orthogonal model field.
      if (bEvent.loopConfig?.exitQueueName) {
        const exitQueueId = queueNodeByName.get(norm(bEvent.loopConfig.exitQueueName));
        if (exitQueueId) {
          edges.push({
            id: edgeId(id, exitQueueId, `${schedule.eventId}-loopexit`),
            from: id, to: exitQueueId, source: "routing",
            label: `after ${bEvent.loopConfig.maxLoopCount ?? "N"}×`,
          });
        }
      }

      // ── DELAY completion: B-events with no RELEASE but with routing or COMPLETE ──
      // Standard RELEASE routing is handled inside the calls.forEach above. For DELAY
      // completion B-events the effect has no RELEASE, so we process their routing here.
      const hasRelease = calls.some(c => c.macro === "RELEASE" || c.macro === "RELEASE_COSEIZED");
      if (!hasRelease) {
        if (Array.isArray(bEvent.routing) && bEvent.routing.length > 0) {
          bEvent.routing.forEach((branch, branchIdx) => {
            const condLabel = conditionLabel(branch.condition);
            if (!branch.queueName) {
              const sinkId = getExitSinkId();
              edges.push({ id: edgeId(id, sinkId, `${schedule.eventId}-dr-${branchIdx}`), from: id, to: sinkId, source: "terminal", label: condLabel, bEventId: bEvent.id, branchIndex: branchIdx });
            } else {
              const nextQueueId = queueNodeByName.get(norm(branch.queueName));
              if (nextQueueId) edges.push({ id: edgeId(id, nextQueueId, `${schedule.eventId}-dr-${branchIdx}`), from: id, to: nextQueueId, source: "routing", label: condLabel, bEventId: bEvent.id, branchIndex: branchIdx });
            }
          });
          if (bEvent.defaultQueueName) {
            const defQueueId = queueNodeByName.get(norm(bEvent.defaultQueueName));
            if (defQueueId) edges.push({ id: edgeId(id, defQueueId, `${schedule.eventId}-dr-default`), from: id, to: defQueueId, source: "routing", label: "fallback" });
          } else if (bEvent.defaultQueueName === null) {
            const sinkId = getExitSinkId();
            edges.push({ id: edgeId(id, sinkId, `${schedule.eventId}-dr-default`), from: id, to: sinkId, source: "terminal", label: "default" });
          }
        } else if (Array.isArray(bEvent.probabilisticRouting) && bEvent.probabilisticRouting.length > 0) {
          bEvent.probabilisticRouting.forEach((branch, branchIdx) => {
            const probLabel = `${Math.round((branch.probability ?? 0) * 100)}%`;
            if (!branch.queueName) {
              const sinkId = getExitSinkId();
              edges.push({ id: edgeId(id, sinkId, `${schedule.eventId}-dp-${branchIdx}`), from: id, to: sinkId, source: "terminal", label: probLabel, bEventId: bEvent.id, branchIndex: branchIdx, probability: branch.probability ?? 0 });
            } else {
              const nextQueueId = queueNodeByName.get(norm(branch.queueName));
              if (nextQueueId) edges.push({ id: edgeId(id, nextQueueId, `${schedule.eventId}-dp-${branchIdx}`), from: id, to: nextQueueId, source: "routing", label: probLabel, bEventId: bEvent.id, branchIndex: branchIdx, probability: branch.probability ?? 0 });
            }
          });
        } else {
          // No routing — just COMPLETE/RENEGE on the B-event itself
          const sinkId = sinkNodeByBEventId.get(bEvent.id);
          if (sinkId) edges.push({ id: edgeId(id, sinkId, `${schedule.eventId}-dc`), from: id, to: sinkId, source: "terminal" });
        }
      }
    });
  });

  containerTypes.forEach(ct => {
    const id = ct.id?.trim();
    if (!id) return;
    nodes.push({
      id: nodeId(VISUAL_NODE_TYPES.CONTAINER, id),
      type: VISUAL_NODE_TYPES.CONTAINER,
      refId: id,
      label: id,
      sublabel: ct.capacity != null && ct.capacity !== ""
        ? `cap ${ct.capacity}${ct.initialLevel != null ? `, start ${ct.initialLevel}` : ""}`
        : "unbounded",
      ...sectionByElemId.get(id),
    });
  });

  const dedupedNodes = [...new Map(nodes.map(node => [node.id, node])).values()]
    .map(node => {
      // Direct-exit sinks carry a `route-exit:<bEventId>` refId (see getExitSinkId
      // above) — strip that prefix so they resolve against the same memberId the
      // section actually stores (the raw bEvent id), matching VisualNodeInspector's
      // currentSectionId lookup.
      const elemId = node.refId?.startsWith("route-exit:") ? node.refId.slice("route-exit:".length) : node.refId;
      const sec = elemId ? sectionByElemId.get(elemId) : null;
      return sec ? { ...node, sectionId: sec.sectionId, sectionColor: sec.sectionColor } : node;
    });
  const dedupedEdges = [...new Map(edges.map(edge => [edge.id, edge])).values()];
  const nodeTypeById = new Map(dedupedNodes.map(n => [n.id, n.type]));

  // ── Back-edge auto-detection (F12.6) ───────────────────────────────────────
  // DFS with white/gray/black node coloring (CLRS-style back-edge detection).
  // An edge to a GRAY node — an ancestor still on the current DFS stack — is a
  // genuine back edge that closes a cycle back to that ancestor. An edge to a
  // BLACK node (already fully explored, NOT an ancestor) is a cross/forward
  // edge: it can look identical to a back edge in isolation, but it does not
  // close a cycle, so it must never be marked. A naive "does a reverse path
  // exist" check can't distinguish these: it would evaluate each Activity→Queue
  // edge in isolation, so any cycle ANYWHERE in the graph would cause every
  // edge lying on that cycle to be marked — not just the one edge that
  // actually closes it — and a converging DAG (e.g. two activities feeding one
  // downstream queue) could be falsely flagged if an unrelated cycle existed
  // elsewhere in the model.
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map(dedupedNodes.map(n => [n.id, WHITE]));
  const adjacency = new Map();
  dedupedEdges.forEach(edge => {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge);
  });

  // An Activity with more than one outgoing routing/terminal edge branches —
  // flag it with a "N routes" badge. A plain single-destination RELEASE
  // already produces exactly one such edge, so "1 route" never shows.
  dedupedNodes.forEach(node => {
    if (node.type !== VISUAL_NODE_TYPES.ACTIVITY) return;
    const routeCount = (adjacency.get(node.id) || [])
      .filter(edge => edge.source === "routing" || edge.source === "terminal").length;
    if (routeCount > 1) node.badges.push(`${routeCount} routes`);
  });

  function visit(nodeId) {
    color.set(nodeId, GRAY);
    for (const edge of adjacency.get(nodeId) || []) {
      const targetColor = color.get(edge.to);
      if (targetColor === GRAY) {
        // Genuine back edge. Only Activity→Queue edges (excluding overflow)
        // are eligible for the loop:true treatment.
        if (nodeTypeById.get(edge.from) === VISUAL_NODE_TYPES.ACTIVITY &&
            nodeTypeById.get(edge.to) === VISUAL_NODE_TYPES.QUEUE &&
            edge.source !== "overflow") {
          edge.loop = true;
          edge.maxLoopCount = 3;
          edge.exitQueueName = null;
        }
        continue; // never re-descend into a node still on the stack
      }
      if (targetColor === WHITE) visit(edge.to);
      // BLACK → cross/forward edge, already fully explored: never marked.
    }
    color.set(nodeId, BLACK);
  }

  // Deterministic root order = dedupedNodes array order. Restarting the DFS
  // from every still-WHITE node covers disconnected components/multiple roots.
  dedupedNodes.forEach(node => {
    if (color.get(node.id) === WHITE) visit(node.id);
  });

  // Nodes with no saved position get the section-aware layout; saved positions are kept as they are.
  const savedLayout = layoutById(graph);
  const anySaved = dedupedNodes.some(node => Number.isFinite(savedLayout.get(node.id)?.x));
  let layoutedNodes;
  if (anySaved) {
    layoutedNodes = withLayout(dedupedNodes, dedupedEdges, graph);
  } else {
    const blocks = sectionBlockLayout(dedupedNodes, dedupedEdges);
    layoutedNodes = dedupedNodes.map(node => ({ ...node, ...blocks.get(node.id) }));
  }

  // A loop that starts and ends inside one section is drawn inside that section's box:
  // each gets its own lane under the members, and the box grows to hold the lanes.
  // Every loop is also named for the activity that repeats.
  const placed = new Map(layoutedNodes.map(n => [n.id, n]));
  const internalLoops = new Map();
  dedupedEdges.forEach(edge => {
    if (!edge.loop) return;
    const from = placed.get(edge.from);
    const to = placed.get(edge.to);
    edge.loopLabel = `\u21bb ${from?.label || "Loop"} (up to ${edge.maxLoopCount || 3}\u00d7)`;
    if (from?.sectionId && from.sectionId === to?.sectionId) {
      if (!internalLoops.has(from.sectionId)) internalLoops.set(from.sectionId, []);
      internalLoops.get(from.sectionId).push(edge);
    }
  });

  // Compute bounding-box panel metadata for each section that has placed members.
  const SECTION_PAD = 24;
  const SECTION_LABEL_H = 22;
  const LOOP_LANE_H = 28;
  const LOOP_LANE_FIRST = 18;
  const sectionPanels = sections.map(sec => {
    const members = layoutedNodes.filter(n => n.sectionId === sec.id);
    if (!members.length) return null;
    const minX = Math.min(...members.map(n => n.x));
    const minY = Math.min(...members.map(n => n.y));
    const maxX = Math.max(...members.map(n => n.x + NODE_WIDTH));
    const maxY = Math.max(...members.map(n => n.y + NODE_HEIGHT));
    const loops = internalLoops.get(sec.id) || [];
    loops.forEach((edge, i) => { edge.railY = maxY + LOOP_LANE_FIRST + i * LOOP_LANE_H; });
    return {
      id: `section-panel:${sec.id}`,
      sectionId: sec.id,
      name: sec.name || sec.id,
      color: sec.color || "#888",
      description: sec.description || "",
      x: minX - SECTION_PAD,
      y: minY - SECTION_PAD - SECTION_LABEL_H,
      width: (maxX - minX) + SECTION_PAD * 2,
      height: (maxY - minY) + SECTION_PAD * 2 + SECTION_LABEL_H + loops.length * LOOP_LANE_H,
    };
  }).filter(Boolean);

  return {
    version: 1,
    nodes: layoutedNodes,
    edges: dedupedEdges,
    viewport: graph.viewport || { x: 0, y: 0, zoom: 1 },
    sectionPanels,
  };
}

// Case-insensitive substring match over a node's label, sublabel and type —
// used by the canvas search box in both the Visual Designer and Execute panel.
export function searchGraphNodes(nodes = [], query = "") {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return nodes.filter(node =>
    (node.label || "").toLowerCase().includes(q) ||
    (node.sublabel || "").toLowerCase().includes(q) ||
    (node.type || "").toLowerCase().includes(q)
  );
}

const CONTENT_LABELS = {
  [VISUAL_NODE_TYPES.SOURCE]: ["source", "sources"],
  [VISUAL_NODE_TYPES.QUEUE]: ["queue", "queues"],
  [VISUAL_NODE_TYPES.ACTIVITY]: ["activity", "activities"],
  [VISUAL_NODE_TYPES.SINK]: ["exit", "exits"],
  [VISUAL_NODE_TYPES.CONTAINER]: ["container", "containers"],
};

// "2 queues · 3 activities · 1 exit" — what a section holds, in flow order.
export function summarizeSectionContents(nodes = []) {
  return Object.entries(CONTENT_LABELS)
    .map(([type, [one, many]]) => {
      const n = nodes.filter(node => node.type === type).length;
      return n ? `${n} ${n === 1 ? one : many}` : null;
    })
    .filter(Boolean)
    .join(" · ");
}

// Depth-first walk from the entry nodes (sources, or cards holding one). An edge
// that points back at a node still on the walk's stack goes against the flow of
// entities: the Sections view draws it as a dashed return arrow and lays cards
// out as if it were absent, so stages read left to right in process order.
export function findReturnEdges(nodes, edges, isEntry) {
  const out = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => { if (out.has(e.from) && out.has(e.to)) out.get(e.from).push(e); });
  const state = new Map();
  const back = new Set();
  const visit = id => {
    state.set(id, 1);
    for (const e of out.get(id)) {
      if (state.get(e.to) === 1) back.add(e.id);
      else if (!state.has(e.to)) visit(e.to);
    }
    state.set(id, 2);
  };
  nodes.filter(isEntry).forEach(n => { if (!state.has(n.id)) visit(n.id); });
  nodes.forEach(n => { if (!state.has(n.id)) visit(n.id); });
  return back;
}

export function projectCollapsedSections(graph, collapsedIds = new Set(), { compact = false } = {}) {
  const panels = (graph.sectionPanels || []).filter(p => collapsedIds.has(p.sectionId));
  if (!panels.length) return graph;
  const panelBySection = new Map(panels.map(p => [p.sectionId, p]));
  const endpoint = new Map();
  const members = new Map(panels.map(p => [p.sectionId, []]));
  const memberNodes = new Map(panels.map(p => [p.sectionId, []]));
  const nodes = graph.nodes.filter(node => {
    const panel = panelBySection.get(node.sectionId);
    if (!panel) { endpoint.set(node.id, node.id); return true; }
    endpoint.set(node.id, `submodel:${panel.sectionId}`);
    members.get(panel.sectionId).push(node.id);
    memberNodes.get(panel.sectionId).push(node);
    return false;
  });
  panels.forEach(panel => nodes.push({
    id: `submodel:${panel.sectionId}`, type: "submodel", virtual: true,
    sectionId: panel.sectionId, sectionColor: panel.color, label: panel.name,
    memberNodeIds: members.get(panel.sectionId),
    sublabel: summarizeSectionContents(memberNodes.get(panel.sectionId)),
    description: panel.description || "",
    x: panel.x, y: panel.y,
  }));
  const aggregates = new Map();
  const edges = [];
  graph.edges.forEach(edge => {
    const from = endpoint.get(edge.from), to = endpoint.get(edge.to);
    if (!from || !to) return;
    const changed = from !== edge.from || to !== edge.to;
    if (!changed) { edges.push(edge); return; }
    if (from === to) return;
    const key = JSON.stringify([from, to]);
    if (!aggregates.has(key)) aggregates.set(key, {
      id: `submodel-edge:${key}`, from, to, virtual: true, count: 0, memberEdgeIds: [],
    });
    const aggregate = aggregates.get(key);
    aggregate.count++;
    aggregate.memberEdgeIds.push(edge.id);
  });
  aggregates.forEach(edge => edges.push({ ...edge, label: `${edge.count} link${edge.count === 1 ? "" : "s"}` }));
  const hasSource = new Set(panels.filter(p => memberNodes.get(p.sectionId).some(n => n.type === VISUAL_NODE_TYPES.SOURCE)).map(p => `submodel:${p.sectionId}`));
  const returning = compact ? findReturnEdges(nodes, edges, node => node.type === VISUAL_NODE_TYPES.SOURCE || hasSource.has(node.id)) : new Set();
  const flowEdges = compact ? edges.map(edge => returning.has(edge.id) ? { ...edge, returning: true, label: `↩ ${edge.label}` } : edge) : edges;
  return {
    ...graph,
    displayProjection: true,
    nodes: compact ? withLayout(nodes, flowEdges) : nodes,
    edges: flowEdges,
    sectionPanels: (graph.sectionPanels || []).filter(p => !collapsedIds.has(p.sectionId)),
  };
}

export function graphLayoutFromDerivedGraph(derivedGraph = {}) {
  return {
    version: 1,
    nodes: (derivedGraph.nodes || []).map(node => ({
      id: node.id,
      type: node.type,
      refId: node.refId || null,
      x: node.x,
      y: node.y,
    })),
    viewport: derivedGraph.viewport || { x: 0, y: 0, zoom: 1 },
  };
}

export async function exportCanvasToPng(fitViewFn) {
  try {
    if (typeof fitViewFn === 'function') {
      fitViewFn();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    const el = document.querySelector('.react-flow');
    if (!el) return null;
    const { toPng } = await import('html-to-image');
    return await toPng(el, {
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      filter: node =>
        !node.classList?.contains('react-flow__controls') &&
        !node.classList?.contains('react-flow__minimap') &&
        !node.classList?.contains('react-flow__background') &&
        !node.classList?.contains('run-footprint-ghost') &&
        !node.getAttribute?.('data-id')?.startsWith('section-'),
    });
  } catch (err) {
    console.warn('[flow] Canvas export failed:', err);
    return null;
  }
}

export async function getModelImageDataUrl() {
  return exportCanvasToPng();
}

// Returns [{ a, b }] for each pair of section panels whose boxes overlap, so the
// canvas can warn that a section sits on top of another. Touching edges don't count.
export function findOverlappingSections(sectionPanels = []) {
  const overlaps = [];
  for (let i = 0; i < sectionPanels.length; i += 1) {
    for (let j = i + 1; j < sectionPanels.length; j += 1) {
      const a = sectionPanels[i];
      const b = sectionPanels[j];
      const intersects = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
      if (intersects) overlaps.push({ a: a.name, b: b.name });
    }
  }
  return overlaps;
}
