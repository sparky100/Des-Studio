// ui/public/PublicElementInspector.jsx — plain-English detail for one element
// of a published model: what it is, and (when a run has finished) its own
// numbers. Read-only; the visitor never edits the model.
import { Btn } from "../shared/components.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";
import { serverTypesForActivity } from "./PublicDiagram.jsx";
import { ProvenanceBadge, provenanceForNode } from "./PublicModelBrief.jsx";

const SANS = "Inter,'Segoe UI',Arial,sans-serif";

const TYPE_LABELS = { source: "Arrival", queue: "Queue", activity: "Activity", sink: "Exit", container: "Container" };

const DISCIPLINE_LABELS = {
  FIFO: "First in, first out",
  LIFO: "Last in, first out",
  PRIORITY: "Highest priority first",
  SPT: "Shortest processing time first",
  EDD: "Earliest due date first",
};

function disciplineLabel(value) {
  const key = String(value || "FIFO").trim();
  if (key.toUpperCase().startsWith("PRIORITY(")) return "Highest priority first (by a chosen attribute)";
  return DISCIPLINE_LABELS[key.toUpperCase()] || key;
}

function fmt(value, digits = 1) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "—";
}

function arr(value) {
  return Array.isArray(value) ? value.join("; ") : String(value || "");
}

/**
 * Describe one graph node in plain English, plus its own statistics from the
 * latest active run when there is one.
 * @param {any} node
 * @param {Record<string, any>} model
 * @param {Record<string, any>|null} [results]
 * @param {number} [replications]
 * @returns {{ typeLabel: string, title: string, lines: string[], stats: Array<{ label: string, value: string }> }}
 */
export function describeElement(node, model, results = null, replications = 1) {
  const typeLabel = TYPE_LABELS[node.type] || "Element";
  const title = node.label || typeLabel;
  const lines = [];
  const stats = [];
  const summary = results?.summary || {};
  const reps = Math.max(1, Number(replications) || 1);
  const perRun = (total) => (Number.isFinite(Number(total)) ? fmt(Number(total) / reps, Number(total) / reps === Math.round(Number(total) / reps) ? 0 : 1) : "—");

  if (node.type === "queue") {
    const queue = (model?.queues || []).find(q => q.id === node.refId);
    if (!queue) return { typeLabel, title, lines, stats };
    lines.push(`Customers wait here in order: ${disciplineLabel(queue.discipline)}.`);
    lines.push(queue.capacity ? `It holds at most ${queue.capacity} waiting.` : "It has no fixed length limit.");
    if (queue.customerType) lines.push(`It serves ${queue.customerType}.`);
    if (queue.overflowDestination) lines.push(`When full, arrivals go to ${queue.overflowDestination}.`);
    if (node.detail) lines.push(node.detail);
    if (results) {
      const peak = results.runtimeMetrics?.max_queue_length_by_queue?.[queue.name];
      if (Number.isFinite(Number(peak))) stats.push({ label: "Peak queue length", value: String(Math.round(Number(peak))) });
      const rejections = results.perQueue?.[queue.name];
      if (rejections) {
        const balked = Number(rejections.balkCount) || 0;
        const blocked = Number(rejections.blockingCount) || 0;
        if (balked > 0) stats.push({ label: "Walked away (balked)", value: perRun(balked) });
        if (blocked > 0) stats.push({ label: "Turned away when full (blocked)", value: perRun(blocked) });
      }
    }
    return { typeLabel, title, lines, stats };
  }

  if (node.type === "activity") {
    const cEvent = (model?.cEvents || []).find(c => c.id === node.refId);
    lines.push(cEvent?.name ? `“${cEvent.name}” starts service whenever its condition is met.` : "Service starts whenever this activity's condition is met.");
    const servers = serverTypesForActivity(cEvent, model);
    if (servers.length) {
      lines.push(`Uses ${servers.map(type => `${type.name}${type.count != null ? ` (${type.count} servers)` : ""}`).join(", ")}.`);
    }
    if (node.detail) lines.push(node.detail);
    if (results) {
      for (const type of servers) {
        const util = summary.perResource?.[type.name]?.utilisation;
        if (Number.isFinite(Number(util))) {
          stats.push({ label: `${type.name} average utilisation`, value: `${Math.round(Number(util) * 100)}%` });
        }
      }
      const started = summary.activityCounts?.[cEvent?.id]?.count;
      if (Number.isFinite(Number(started))) stats.push({ label: "Started per run", value: perRun(started) });
    }
    return { typeLabel, title, lines, stats };
  }

  if (node.type === "source") {
    const bEvent = (model?.bEvents || []).find(event => event.id === node.refId);
    if (node.sublabel) lines.push(`${node.sublabel}.`);
    else if (bEvent) lines.push("New customers enter the model here.");
    else lines.push("New customers enter the model here.");
    if (node.detail) lines.push(`Arrival timing: ${node.detail}`);
    if (results) stats.push({ label: "Arrived per run", value: perRun(summary.total) });
    return { typeLabel, title, lines, stats };
  }

  if (node.type === "sink") {
    const bEvent = (model?.bEvents || []).find(event => event.id === node.refId);
    const reneging = /\bRENEGE(_OLDEST)?\s*\(/.test(arr(bEvent?.effect));
    lines.push(reneging
      ? "Customers who give up waiting leave the model here."
      : "Customers who finish their journey leave the model here.");
    if (node.sublabel) lines.push(node.sublabel);
    if (results) {
      stats.push(reneging
        ? { label: "Left without service, per run", value: perRun(summary.reneged) }
        : { label: "Served, per run", value: perRun(summary.served) });
    }
    return { typeLabel, title, lines, stats };
  }

  if (node.type === "container") {
    const container = (model?.containerTypes || []).find(c => c.id === node.refId);
    lines.push("A store whose level changes as events add to it or drain it.");
    if (container?.capacity != null) lines.push(`Capacity: ${container.capacity}${container.initialLevel != null ? `, starting at ${container.initialLevel}` : ""}.`);
    if (results && container) {
      const levels = summary.containerLevels?.[container.name || container.id];
      if (levels) {
        if (Number.isFinite(Number(levels.avg))) stats.push({ label: "Average level", value: fmt(levels.avg, 1) });
        if (Number.isFinite(Number(levels.final))) stats.push({ label: "Level at end", value: fmt(levels.final, 1) });
      }
    }
    return { typeLabel, title, lines, stats };
  }

  return { typeLabel, title, lines, stats };
}

/**
 * @param {{ model: Record<string, any>, node: any, results?: Record<string, any>|null, replications?: number, registers?: Record<string, any>|null, onClose?: () => void }} props
 */
export function PublicElementInspector({ model, node, results = null, replications = 1, registers = null, onClose }) {
  const { C } = useTheme();
  if (!node) return null;
  const detail = describeElement(node, model, results, replications);
  const journeyLines = [];
  if (node.upstreamLabels?.length) journeyLines.push(`Comes from ${node.upstreamLabels.join(", ")}.`);
  if (node.downstreamLabels?.length) journeyLines.push(`Goes next to ${node.downstreamLabels.join(", ")}.`);
  const lines = [...journeyLines, ...detail.lines];
  const provenance = provenanceForNode(node.type, node.refId, registers);
  return (
    <aside
      role="region"
      aria-label={`${detail.typeLabel} details: ${detail.title}`}
      style={{
        background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px",
        display: "flex", flexDirection: "column", gap: 6,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.2, color: C.muted, fontFamily: SANS, textTransform: "uppercase" }}>
          {detail.typeLabel}
        </span>
        <span style={{ fontSize: 13, fontWeight: 700, color: C.text, fontFamily: SANS }}>{detail.title}</span>
        <ProvenanceBadge provenance={provenance} C={C} />
        {onClose && (
          <span style={{ marginLeft: "auto" }}>
            <Btn small variant="ghost" ariaLabel="Close element details" onClick={onClose}>Close</Btn>
          </span>
        )}
      </div>
      {lines.map((line, index) => (
        <div key={index} style={{ fontSize: 12, color: C.text, fontFamily: SANS, lineHeight: 1.6 }}>{line}</div>
      ))}
      {detail.stats.length > 0 ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
          {detail.stats.map(stat => (
            <div key={stat.label} style={{
              border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 8px",
              fontSize: 11, color: C.muted, fontFamily: SANS,
            }}>
              {stat.label}: <strong style={{ color: C.text }}>{stat.value}</strong>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
          Run the model to see numbers for this element.
        </div>
      )}
    </aside>
  );
}
