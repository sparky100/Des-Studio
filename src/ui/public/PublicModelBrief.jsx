// ui/public/PublicModelBrief.jsx — the compact explanation of a published
// model shown above the simulator (ADR-027 follow-up).
//
// Everything here is derived from the pinned release payload the visitor
// already receives — summary/description, the model itself, exposed settings,
// registers and backing links — so no schema change is needed. It answers,
// in one glance: what is this model for, how does flow move through it, what
// drives it, what is the run basis (length and warm-up in the model's time
// unit), and how much of it is backed by a checkable source.
import { useMemo } from "react";
import { macroCalls } from "../../model/macroParser.js";
import { resolveExposedParams } from "../../engine/exposed-params.js";
import { publishedRunSettings } from "../../engine/published-run-check.js";
import { backingStatus, buildBackableUnits } from "../../engine/backing-links.js";
import { formatDistributionDescription } from "../../model/distributionFormat.js";
import { formatRunBasis } from "./publicRunEstimate.js";
import { serverTypesForActivity } from "./PublicDiagram.jsx";
import { Btn } from "../shared/components.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";

const SANS = "Inter,'Segoe UI',Arial,sans-serif";

const STATUS_RANK = { unbacked: 1, assumed: 2, evidenced: 3 };

function registersOf(payload) {
  const registers = payload?.registers || null;
  if (!registers || (!registers.evidence?.length && !registers.assumptions?.length && !registers.backingLinks?.length)) return null;
  return registers;
}

function contestedAssumptionIds(registers) {
  return new Set((registers?.assumptions || []).filter(a => a?.contested).map(a => String(a.id)));
}

/**
 * Best backing status across candidate (targetType, targetId, targetPath)
 * triples, plus whether any linked assumption is contested.
 * @param {any[]} links
 * @param {Set<string>} contestedIds
 * @param {Array<{ targetType: string, targetId: string, targetPath?: string }>} candidates
 */
function bestStatus(links, contestedIds, candidates) {
  let best = "unbacked";
  let contested = false;
  const byId = new Map((links || []).map(link => [String(link?.recordId), link]));
  for (const candidate of candidates) {
    if (!candidate?.targetType || candidate.targetId == null || candidate.targetId === "") continue;
    const status = backingStatus(links, candidate.targetType, candidate.targetId, candidate.targetPath);
    if ((STATUS_RANK[status] || 0) > (STATUS_RANK[best] || 0)) best = status;
    for (const link of links || []) {
      if (link?.recordType !== "assumption") continue;
      if (link.targetType !== candidate.targetType || String(link.targetId) !== String(candidate.targetId)) continue;
      if (candidate.targetPath !== undefined && link.targetPath && link.targetPath !== candidate.targetPath) continue;
      if (contestedIds.has(String(link.recordId))) contested = true;
    }
    void byId;
  }
  return { status: best, contested };
}

/**
 * Map an exposed (sweepable) parameter to candidate backable units.
 * Parameter paths in backing links are element-relative (e.g. "count",
 * "schedules[0].distParams.mean"), while sweep paths are model-relative.
 * @param {any} param
 * @param {Record<string, any>} model
 * @param {any[]} units
 */
export function provenanceCandidatesForParam(param, model, units = []) {
  const targetId = param?.targetId;
  switch (param?.type) {
    case "entityTypeCount":
      return [{ targetType: "entity_type", targetId, targetPath: "count" }, { targetType: "entity_type", targetId }];
    case "shiftCapacity":
      return [{ targetType: "entity_type", targetId, targetPath: `shiftSchedule[${param.periodIndex}].capacity` }, { targetType: "entity_type", targetId }];
    case "schedulePatternPeriodCapacity":
      return [{ targetType: "entity_type", targetId, targetPath: `schedulePattern.periods[${param.periodIndex}].capacity` }, { targetType: "entity_type", targetId }];
    case "schedulePatternBaseCapacity":
      return [{ targetType: "entity_type", targetId, targetPath: "schedulePattern.baseCapacity" }, { targetType: "entity_type", targetId }];
    case "schedulePatternDefaultCapacity":
      return [{ targetType: "entity_type", targetId, targetPath: "schedulePattern.defaultCapacity" }, { targetType: "entity_type", targetId }];
    case "queueCapacity":
      return [{ targetType: "queue", targetId, targetPath: "capacity" }, { targetType: "queue", targetId }];
    case "containerCapacity":
      return [{ targetType: "container_type", targetId, targetPath: "capacity" }, { targetType: "container_type", targetId }];
    case "containerInitialLevel":
      return [{ targetType: "container_type", targetId, targetPath: "initialLevel" }, { targetType: "container_type", targetId }];
    case "stateVarInit": {
      const unit = units.find(entry => entry.targetType === "state_variable" && entry.element?.name === targetId)
        || units.find(entry => entry.targetType === "state_variable" && String(entry.targetId) === String(targetId));
      const id = unit?.targetId ?? targetId;
      return [{ targetType: "state_variable", targetId: id, targetPath: "initialValue" }, { targetType: "state_variable", targetId: id }];
    }
    case "bEventDistParam": {
      const bEvent = (model?.bEvents || []).find(event => event.id === targetId);
      const rowCount = Math.max(1, (bEvent?.schedules || []).length);
      const candidates = Array.from({ length: rowCount }, (_, i) => ({
        targetType: "b_event", targetId, targetPath: `schedules[${i}].distParams.${param.paramKey}`,
      }));
      candidates.push({ targetType: "b_event", targetId });
      return candidates;
    }
    case "cEventDistParam": {
      const cEvent = (model?.cEvents || []).find(event => event.id === targetId);
      const rowCount = Math.max(1, (cEvent?.cSchedules || []).length);
      const candidates = Array.from({ length: rowCount }, (_, i) => ({
        targetType: "c_event", targetId, targetPath: `cSchedules[${i}].distParams.${param.paramKey}`,
      }));
      candidates.push({ targetType: "c_event", targetId });
      return candidates;
    }
    case "bEventPiecewisePeriodParam":
      return [{ targetType: "b_event", targetId }];
    case "cEventPiecewisePeriodParam":
      return [{ targetType: "c_event", targetId }];
    default:
      return [];
  }
}

/**
 * @param {any} param
 * @param {Record<string, any>|null} registers
 * @param {Record<string, any>} model
 * @param {any[]} [units]
 */
export function provenanceForParam(param, registers, model, units = []) {
  if (!registers) return null;
  const candidates = provenanceCandidatesForParam(param, model, units);
  if (!candidates.length) return null;
  return bestStatus(registers.backingLinks || [], contestedAssumptionIds(registers), candidates);
}

/**
 * @param {string} nodeType
 * @param {string|null|undefined} refId
 * @param {Record<string, any>|null} registers
 */
export function provenanceForNode(nodeType, refId, registers) {
  if (!registers || !refId) return null;
  const targetType = {
    queue: "queue", activity: "c_event", source: "b_event", sink: "b_event", container: "container_type",
  }[nodeType];
  if (!targetType) return null;
  return bestStatus(registers.backingLinks || [], contestedAssumptionIds(registers), [{ targetType, targetId: refId }]);
}

/**
 * @param {{ status?: string|null, contested?: boolean }} provenance
 */
export function provenanceLabel(provenance) {
  if (!provenance) return null;
  if (provenance.contested) return "Contested assumption";
  if (provenance.status === "evidenced") return "Evidenced";
  if (provenance.status === "assumed") return "Assumption only";
  return "No source recorded";
}

export function ProvenanceBadge({ provenance, C: themeC }) {
  const { C } = useTheme();
  const colors = themeC || C;
  const label = provenanceLabel(provenance);
  if (!label) return null;
  const color = provenance.contested || provenance.status === "assumed"
    ? colors.amber
    : provenance.status === "evidenced" ? colors.green : colors.muted;
  return (
    <span
      title={provenance.status === "unbacked" ? "No evidence or assumption is attached to this in the published register." : "See Sources and assumptions in About this model."}
      style={{
        display: "inline-flex", alignItems: "center", fontSize: 10, fontWeight: 700, fontFamily: SANS,
        color, border: `1px solid ${color}66`, borderRadius: 999, padding: "1px 7px", whiteSpace: "nowrap",
      }}
    >
      {label}
    </span>
  );
}

function effectCalls(effect) {
  try {
    return macroCalls(effect || []);
  } catch {
    return [];
  }
}

function flowSummary(model) {
  const customers = (model?.entityTypes || []).filter(type => type.role !== "server");
  const servers = (model?.entityTypes || []).filter(type => type.role === "server");
  const queues = model?.queues || [];
  const activities = model?.cEvents || [];
  const names = items => (items.length && items.length <= 3 ? items.map(item => item.name || item.id).join(", ") : null);
  const customerText = names(customers) || `${customers.length} customer type${customers.length === 1 ? "" : "s"}`;
  const queueText = `${queues.length} queue${queues.length === 1 ? "" : "s"}`;
  const serverText = names(servers) || `${servers.length} resource type${servers.length === 1 ? "" : "s"}`;
  return `${customerText} arrive, wait in ${queueText}, and are served by ${serverText} across ${activities.length} activit${activities.length === 1 ? "y" : "ies"}.`;
}

/**
 * Derive the brief's key-input rows from the published payload.
 * @param {Record<string, any>} payload
 */
export function buildKeyInputs(payload) {
  const model = payload?.model || {};
  const registers = registersOf(payload);
  const modelWithExposed = { ...model, exposedParams: payload?.exposed_params || [] };
  const { resolved } = resolveExposedParams(modelWithExposed);
  const units = buildBackableUnits(model, { schedules: payload?.schedules || [] });
  const timeUnit = model.timeUnit || "minutes";
  const rows = [];
  const seenServerCounts = new Set();

  for (const param of resolved) {
    const current = param.currentValue === Infinity ? "unlimited" : param.currentValue;
    const range = param.min != null || param.max != null
      ? ` · allowed ${param.min ?? "…"}–${param.max ?? "…"}`
      : "";
    rows.push({
      key: `exposed:${param.path}`,
      label: param.displayLabel || param.label || param.path,
      detail: `Standard ${current}${range}`,
      provenance: provenanceForParam(param, registers, model, units),
    });
    if (param.type === "entityTypeCount") seenServerCounts.add(param.targetId);
  }

  for (const bEvent of model.bEvents || []) {
    const arrive = effectCalls(bEvent.effect).find(call => call.macro === "ARRIVE");
    if (!arrive) continue;
    const customer = arrive.args?.[0] || "Customers";
    const queue = arrive.args?.[1] || arrive.args?.[0] || "";
    const timing = formatDistributionDescription(bEvent.schedules || [], { timeUnit });
    rows.push({
      key: `arrival:${bEvent.id}`,
      label: `${bEvent.name || `${customer} arrivals`}`,
      detail: `${customer}${/s$/i.test(customer) ? " arrive" : " arrives"}${queue ? ` into ${queue}` : ""}${timing ? ` — ${timing}` : ""}`,
      provenance: provenanceForNode("source", bEvent.id, registers),
    });
  }

  for (const cEvent of model.cEvents || []) {
    const servers = serverTypesForActivity(cEvent, model);
    const timing = formatDistributionDescription(cEvent.cSchedules || [], { timeUnit });
    if (!servers.length && !timing) continue;
    rows.push({
      key: `service:${cEvent.id}`,
      label: cEvent.name || cEvent.id,
      detail: `${servers.length ? `Served by ${servers.map(type => type.name).join(", ")}` : "Activity"}${timing ? ` — ${timing}` : ""}`,
      provenance: provenanceForNode("activity", cEvent.id, registers),
    });
  }

  for (const type of model.entityTypes || []) {
    if (type.role !== "server" || seenServerCounts.has(type.id)) continue;
    const detail = Array.isArray(type.shiftSchedule) && type.shiftSchedule.length
      ? `Shift pattern (${type.shiftSchedule.length} period${type.shiftSchedule.length === 1 ? "" : "s"})`
      : `${type.count ?? 1} server${Number(type.count) === 1 ? "" : "s"}`;
    rows.push({
      key: `server:${type.id}`,
      label: type.name || type.id,
      detail,
      provenance: provenanceForParam({ type: "entityTypeCount", targetId: type.id }, registers, model, units),
    });
  }

  for (const queue of model.queues || []) {
    if (queue.capacity === "" || queue.capacity == null) continue;
    rows.push({
      key: `queue:${queue.id}`,
      label: queue.name || queue.id,
      detail: `Capacity ${queue.capacity} · ${queue.discipline || "FIFO"}`,
      provenance: provenanceForParam({ type: "queueCapacity", targetId: queue.id }, registers, model, units),
    });
  }

  return rows;
}

/**
 * @param {Record<string, any>} payload
 * @param {Record<string, any>|null} [coverage]
 */
export function buildModelBrief(payload, coverage = null) {
  const model = payload?.model || {};
  const settings = publishedRunSettings(model);
  const description = String(payload?.description || "").trim();
  const summary = String(payload?.summary || "").trim();
  const firstParagraph = description ? description.split(/\n\s*\n/)[0].trim() : "";
  const purpose = firstParagraph && firstParagraph !== summary ? firstParagraph : null;
  const registers = registersOf(payload);
  const contestedCount = registers ? (registers.assumptions || []).filter(a => a?.contested).length : 0;
  // No trust score when nothing is backed at all — a bare 0% adds noise, not
  // information (the About coverage panel applies the same rule).
  const hasBacking = coverage && coverage.total > 0 && (coverage.evidenced + coverage.assumed) > 0;
  return {
    purpose,
    flow: flowSummary(model),
    runBasis: formatRunBasis(settings, model.timeUnit),
    runSettingsLine: `${settings.replications} runs · seed ${settings.seed}`,
    keyInputs: buildKeyInputs(payload),
    trust: hasBacking ? {
      percentEvidenced: coverage.percentEvidenced,
      evidenced: coverage.evidenced,
      assumed: coverage.assumed,
      unbacked: coverage.unbacked,
      contestedCount,
    } : (contestedCount > 0 ? { percentEvidenced: null, evidenced: 0, assumed: 0, unbacked: 0, contestedCount } : null),
    hasRegisters: Boolean(registers),
  };
}

/**
 * @param {{ payload: Record<string, any>, coverage?: Record<string, any>|null, onShowAbout?: () => void }} props
 */
export function PublicModelBrief({ payload, coverage = null, onShowAbout }) {
  const { C } = useTheme();
  const brief = useMemo(() => buildModelBrief(payload, coverage), [payload, coverage]);
  const keyInputs = brief.keyInputs.slice(0, 6);
  const extraInputs = Math.max(0, brief.keyInputs.length - keyInputs.length);

  const facts = [];
  if (brief.flow) facts.push({ label: "How it flows", value: brief.flow });
  facts.push({ label: "Run basis", value: `${brief.runBasis}; ${brief.runSettingsLine}` });
  if (brief.trust) {
    facts.push({
      label: "Trust",
      value: brief.trust.percentEvidenced != null
        ? `${brief.trust.percentEvidenced}% evidenced · ${brief.trust.contestedCount} contested assumption${brief.trust.contestedCount === 1 ? "" : "s"}`
        : `${brief.trust.contestedCount} contested assumption${brief.trust.contestedCount === 1 ? "" : "s"}`,
    });
  }

  return (
    <section aria-label="Model brief" style={{
      background: C.panel, border: `1px solid ${C.border}`, borderRadius: 10, padding: 16,
      display: "flex", flexDirection: "column", gap: 12,
    }}>
      <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS, letterSpacing: 1.2, fontWeight: 700 }}>
        MODEL BRIEF
      </div>
      {brief.purpose && (
        <p style={{ fontSize: 13, color: C.text, fontFamily: SANS, lineHeight: 1.65, margin: 0 }}>
          {brief.purpose}
        </p>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
        {facts.map(fact => (
          <div key={fact.label} style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 10px" }}>
            <div style={{ fontSize: 10, color: C.muted, fontFamily: SANS, fontWeight: 700, letterSpacing: 0.6, textTransform: "uppercase" }}>
              {fact.label}
            </div>
            <div style={{ fontSize: 12, color: C.text, fontFamily: SANS, lineHeight: 1.55, marginTop: 3 }}>
              {fact.value}
            </div>
          </div>
        ))}
      </div>
      {keyInputs.length > 0 && (
        <div>
          <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS, fontWeight: 700, marginBottom: 6 }}>
            Key inputs at standard settings
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {keyInputs.map(row => (
              <div key={row.key} style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", fontSize: 12, fontFamily: SANS, lineHeight: 1.55 }}>
                <strong style={{ color: C.text }}>{row.label}:</strong>
                <span style={{ color: C.muted }}>{row.detail}</span>
                <ProvenanceBadge provenance={row.provenance} C={C} />
              </div>
            ))}
            {extraInputs > 0 && (
              <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
                …and {extraInputs} more in Settings below.
              </div>
            )}
          </div>
        </div>
      )}
      {brief.hasRegisters && onShowAbout && (
        <div>
          <Btn small variant="ghost" onClick={onShowAbout}>See sources and assumptions</Btn>
        </div>
      )}
    </section>
  );
}
