// ui/public/PublicModelPage.jsx — a published model's public page (ADR-025,
// ADR-027).
//
// This is the page a stranger opens. It is NOT the app: no editor, no tabs
// to edit, no run history, no owner's other models. It shows the model as a
// published work: a compact brief at the top, then the live, inspectable
// model, the settings the author exposed, and the working simulator with its
// outcome-first results.
//
// The thing that makes it different from every other DES tool's public page
// is the register: the evidence and assumptions behind the model, and how
// much of it is evidenced. Every other tool publishes parameters; this
// publishes the provenance of those parameters.
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchPublishedModel } from "../../db/published.js";
import { coverageSummary } from "../../engine/backing-links.js";
import { useTheme } from "../shared/ThemeContext.jsx";
import { PublicNotFound, PublicShell } from "./publicChrome.jsx";
import { PublicSimulator } from "./PublicSimulator.jsx";
import { PublicModelBrief } from "./PublicModelBrief.jsx";
import { parseResultLink } from "./resultLinks.js";

const SANS = "Inter,'Segoe UI',Arial,sans-serif";

const CATEGORY_LABELS = {
  healthcare: "Healthcare",
  logistics: "Logistics",
  manufacturing: "Manufacturing",
  service: "Service systems",
  transport: "Transport",
  retail: "Retail",
  education: "Education",
  "public-sector": "Public sector",
  other: "Other",
};

export function PublicModelPage({ modelId, onBack, onOpenInFlow }) {
  const { C } = useTheme();
  const [status, setStatus] = useState("loading");
  const [payload, setPayload] = useState(null);

  const load = useCallback(async () => {
    if (!modelId) { setStatus("missing"); return; }
    setStatus("loading");
    try {
      const p = await fetchPublishedModel(modelId);
      // A draft, a withdrawn model and one that never existed all resolve to
      // null — the page must not tell a stranger which (ADR-025).
      if (!p) { setPayload(null); setStatus("missing"); return; }
      setPayload(p);
      setStatus("ready");
    } catch (err) {
      setStatus("error");
    }
  }, [modelId]);

  useEffect(() => { load(); }, [load]);

  const coverage = useMemo(() => {
    if (!payload?.model) return null;
    if (!payload.registers) return null;
    return coverageSummary({ ...payload.model, ...payload.registers }, { schedules: payload.schedules || [] });
  }, [payload]);

  // A result link carries settings only (ADR-027): encoded parameter values
  // keyed by path, an experiment id and a build fingerprint. The simulator
  // reconciles them against this release and never auto-runs.
  const sharedLink = useMemo(() => {
    if (typeof window === "undefined") return null;
    const parsed = parseResultLink(window.location.hash);
    return parsed && parsed.modelId === modelId ? parsed : null;
  }, [modelId]);

  if (status === "loading") {
    return (
      <PublicShell onBack={onBack}>
        <div style={{ fontSize: 13, color: C.muted, fontFamily: SANS }}>Loading…</div>
      </PublicShell>
    );
  }

  if (status === "missing") {
    return (
      <PublicShell onBack={onBack} onOpenInFlow={onOpenInFlow ? () => onOpenInFlow(modelId) : undefined}>
        <PublicNotFound what="model" />
      </PublicShell>
    );
  }

  if (status === "error") {
    return (
      <PublicShell onBack={onBack}>
        <PublicNotFound what="model" />
      </PublicShell>
    );
  }

  const p = payload;
  const publishedDate = p.published_at ? new Date(p.published_at) : null;

  return (
    <PublicShell onBack={onBack} onOpenInFlow={onOpenInFlow ? () => onOpenInFlow(modelId) : undefined}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

        {/* Title and identity */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {p.cover_image_url && (
            <img
              src={p.cover_image_url}
              alt=""
              style={{ width: "100%", maxHeight: 260, objectFit: "cover", borderRadius: 10, border: `1px solid ${C.border}` }}
            />
          )}
          <h1 style={{ fontSize: 26, fontWeight: 700, color: C.text, fontFamily: SANS, margin: 0, lineHeight: 1.25 }}>
            {p.title}
          </h1>
          {p.summary && (
            <p style={{ fontSize: 15, color: C.muted, fontFamily: SANS, lineHeight: 1.6, margin: 0 }}>
              {p.summary}
            </p>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {p.category && (
              <span style={{
                fontSize: 11, fontWeight: 700, color: C.accent, fontFamily: SANS,
                border: `1px solid ${C.accent}55`, borderRadius: 4, padding: "2px 8px",
              }}>
                {CATEGORY_LABELS[p.category] || p.category}
              </span>
            )}
            {p.author && (
              <span style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>
                by {p.author}
              </span>
            )}
            {publishedDate && (
              <span style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>
                · published {publishedDate.toISOString().slice(0, 10)}
              </span>
            )}
            {p.released_version && (
              <span style={{ fontSize: 12, color: C.muted, fontFamily: SANS }}>
                · release v{p.released_version}
              </span>
            )}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <a
            href={`#model/${modelId}?view=1`}
            style={{ fontSize: 12, fontWeight: 700, color: C.accent, fontFamily: SANS, textDecoration: "underline", textUnderlineOffset: 2 }}
          >
            Open as a viewer in Flow
          </a>
          <span style={{ fontSize: 11, color: C.muted, fontFamily: SANS }}>
            Opens the simplified viewer in Flow (sign-in required) — no copy needed.
          </span>
        </div>

        <PublicModelBrief payload={p} coverage={coverage} />

        <PublicSimulator payload={p} sharedLink={sharedLink} />
      </div>
    </PublicShell>
  );
}
