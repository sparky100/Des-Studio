// ui/PublishPanel.jsx — the owner's publish controls (ADR-022).
//
// Publishing is its own act, separate from the visibility toggle: this
// produces a documented, versioned, publicly reachable page, and the panel
// says plainly what that costs before the button is pressed.
//
// The disclosure is not decoration. The model JSON is the payload — the
// public surface runs the model in the visitor's browser — so a published
// model IS a readable model. The owner is told that before they act, not
// after.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Btn, InfoBox } from "./shared/components.jsx";
import { ParamBrowserPanel } from "./shared/ParamBrowserPanel.jsx";
import { useTheme } from "./shared/ThemeContext.jsx";
import { useToast } from "./shared/ToastContext.jsx";
import { enumerateSweepableParams } from "../engine/sweep-params.js";
import { resolveExposedParams } from "../engine/exposed-params.js";
import { PUBLIC_OUTCOME_METRICS } from "../engine/published-experiments.js";
import { coverageSummary } from "../engine/backing-links.js";
import { checkPublicRun } from "../engine/published-run-check.js";
import { validateModel } from "../engine/validation.js";
import { computePublishBaseline } from "./public/publishBaseline.js";
import { estimatePublicRun, formatRunBasis, formatRunEstimate } from "./public/publicRunEstimate.js";
import { createVersion, fetchModelSchedules, getNextVersion, listVersions } from "../db/models.js";
import {
  PUBLISH_CATEGORIES,
  PUBLISH_LICENCES,
  PUBLISH_STATUS,
  buildPublishedSchedulesMap,
  deletePublishedModel,
  getPublishedSettings,
  listPublishedModelsForOwner,
  publishModel,
  savePublishedSettings,
  unpublishPublishedModel,
  withdrawPublishedModel,
} from "../db/published.js";

const inputStyle = (C) => ({
  background: C.bg, border: `1px solid ${C.border}`, borderRadius: 4,
  color: C.text, fontFamily: "Inter,'Segoe UI',Arial,sans-serif", fontSize: 12,
  padding: "6px 8px", width: "100%", boxSizing: "border-box",
});

export function PublishPanel({ model, modelId, userId, validation, onClose }) {
  const { C, FONT } = useTheme();
  const toast = useToast();
  // useToast() returns a fresh object on every render when there is no
  // provider (its no-op fallback is built inline), so the toast must not be
  // a dependency of `load` — an unstable callback would re-run the load
  // effect on every render and the panel would never settle.
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [settings, setSettings] = useState(null);
  const [versions, setVersions] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [otherPublished, setOtherPublished] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [exposedPickerOpen, setExposedPickerOpen] = useState(false);
  const [baselineProgress, setBaselineProgress] = useState(null);
  const baselineCancelRef = useRef(null);

  const errors = validation?.errors || [];
  const blockingErrors = errors.length;

  const load = useCallback(async () => {
    if (!modelId) return;
    setLoading(true);
    try {
      const [row, vs, sch] = await Promise.all([
        getPublishedSettings(modelId),
        listVersions(modelId).catch(() => []),
        fetchModelSchedules(modelId).catch(() => []),
      ]);
      setSettings(row);
      setVersions(vs);
      setSchedules(sch || []);
    } catch (err) {
      toastRef.current.error(err?.message || "Could not load the publish settings");
    } finally {
      setLoading(false);
    }
    // The owner's OTHER published models are supplementary — they must not
    // hold up the panel itself, and a failure here is not worth an error.
    listPublishedModelsForOwner(userId)
      .then(mine => setOtherPublished(mine.filter(m => m.modelId !== modelId)))
      .catch(() => {});
  }, [modelId, userId]);

  useEffect(() => { load(); }, [load]);

  const patch = (p) => setSettings(s => ({ ...(s || {}), ...p }));

  const releaseModel = versions.find(version => version.id === settings?.releasedVersionId)?.modelJson || model;
  const coverage = useMemo(() => coverageSummary(releaseModel || {}), [releaseModel]);
  // The check a visitor's browser will apply, made now, so the owner learns
  // BEFORE publishing that a visitor could not run the model as it stands.
  const visitorRun = useMemo(() => {
    if (!releaseModel) return null;
    try {
      return checkPublicRun(releaseModel, buildPublishedSchedulesMap(schedules));
    } catch {
      return null;
    }
  }, [releaseModel, schedules]);
  const sweepable = useMemo(() => enumerateSweepableParams(releaseModel || {}), [releaseModel]);
  const visitorEstimate = visitorRun
    ? estimatePublicRun(visitorRun.complexityEstimate, visitorRun.settings.replications)
    : null;
  const visitorTimeUnit = releaseModel?.timeUnit || model?.timeUnit || "";
  const liveDataSources = useMemo(() => model?.dataSources || [], [model]);

  const status = settings?.status || PUBLISH_STATUS.DRAFT;
  const isPublished = status === PUBLISH_STATUS.PUBLISHED;
  const hasTitle = String(settings?.title || "").trim().length > 0;

  const exposedPaths = new Set((settings?.exposedParams || []).map(p => p.path));
  const exposedEntries = Array.isArray(settings?.exposedParams) ? settings.exposedParams : [];
  const curatedScenarios = Array.isArray(settings?.publishedScenarios) ? settings.publishedScenarios : [];
  const curatedExperiments = Array.isArray(settings?.publishedExperiments) ? settings.publishedExperiments : [];
  const headlineMetrics = Array.isArray(settings?.headlineMetrics) ? settings.headlineMetrics : [];
  const showGoals = settings?.showGoals !== false;
  const curationReleaseModel = useMemo(() => ({
    ...(releaseModel || {}),
    exposedParams: exposedEntries,
  }), [releaseModel, settings?.exposedParams]); // eslint-disable-line react-hooks/exhaustive-deps
  const { resolved: exposedResolved, orphans: exposedOrphans } = useMemo(
    () => resolveExposedParams(curationReleaseModel),
    [curationReleaseModel]
  );
  const updateExposedEntry = (path, changes) => patch({
    exposedParams: exposedEntries.map(entry => entry.path === path ? { ...entry, ...changes } : entry),
  });
  const removeExposedEntry = path => patch({ exposedParams: exposedEntries.filter(entry => entry.path !== path) });
  const addScenario = () => {
    const n = curatedScenarios.length + 1;
    const values = {};
    for (const entry of exposedResolved) {
      const value = Number(entry.currentValue);
      if (Number.isFinite(value)) values[entry.path] = value;
    }
    patch({ publishedScenarios: [...curatedScenarios, { id: `scenario-${n}-${Date.now().toString(36)}`, name: `Scenario ${n}`, values }] });
  };
  const updateScenario = (id, changes) => patch({
    publishedScenarios: curatedScenarios.map(scenario => scenario.id === id ? { ...scenario, ...changes } : scenario),
  });
  const removeScenario = id => patch({ publishedScenarios: curatedScenarios.filter(scenario => scenario.id !== id) });
  const addExperiment = () => {
    const n = curatedExperiments.length + 1;
    patch({
      publishedExperiments: [...curatedExperiments, {
        id: `experiment-${n}-${Date.now().toString(36)}`,
        kind: "range", title: "", guidance: "", metric: "summary.avgWait",
        path: exposedResolved[0]?.path || "",
      }],
    });
  };
  const updateExperiment = (id, changes) => patch({
    publishedExperiments: curatedExperiments.map(experiment => experiment.id === id ? { ...experiment, ...changes } : experiment),
  });
  const removeExperiment = id => patch({ publishedExperiments: curatedExperiments.filter(experiment => experiment.id !== id) });
  const toggleHeadlineMetric = key => {
    const has = headlineMetrics.includes(key);
    if (has) patch({ headlineMetrics: headlineMetrics.filter(item => item !== key) });
    else if (headlineMetrics.length < 4) patch({ headlineMetrics: [...headlineMetrics, key] });
  };
  const EXPERIMENT_KIND_LABELS = {
    range: "Test a range",
    sensitivity: "Which setting matters most",
    scenarios: "Compare scenarios",
    map: "Two-setting map",
  };

  const saveDraft = async () => {
    if (!hasTitle) {
      toastRef.current.error("Give the published model a title first");
      return;
    }
    setBusy(true);
    try {
      const saved = await savePublishedSettings(modelId, userId, {
        title: settings.title,
        summary: settings.summary,
        description: settings.description,
        category: settings.category,
        licence: settings.licence,
        coverImageUrl: settings.coverImageUrl,
        releasedVersionId: settings.releasedVersionId,
        releaseNotes: settings.releaseNotes,
        showEvidenceRegister: settings.showEvidenceRegister,
        exposedParams: settings.exposedParams,
        publishedScenarios: settings.publishedScenarios,
        publishedExperiments: settings.publishedExperiments,
        headlineMetrics: settings.headlineMetrics,
        showGoals: settings.showGoals,
      });
      setSettings(saved);
      toastRef.current.success(isPublished
        ? "Settings saved. Press Publish again to show them on the public page."
        : "Publish settings saved");
    } catch (err) {
      toastRef.current.error(err?.message || "Could not save the publish settings");
    } finally {
      setBusy(false);
    }
  };

  const doPublish = async () => {
    if (blockingErrors) {
      toastRef.current.error("Fix the model errors in Model Health before publishing");
      return;
    }
    if (!acknowledged && !isPublished) {
      toastRef.current.error("Confirm what publishing makes readable first");
      return;
    }
    setBusy(true);
    try {
      // A published model is pinned to a release, so the parameters shown and
      // the provenance shown describe the same thing. If the owner did not
      // pick an existing version, snapshot the current state as one — rather
      // than publishing a release that does not exist.
      let versionId = settings.releasedVersionId || null;
      const selectedVersion = versions.find(version => version.id === versionId);
      if (selectedVersion?.modelJson && validateModel(selectedVersion.modelJson).errors.length) {
        throw new Error("The selected version has model errors. Choose a valid version before publishing.");
      }
      if ((settings.exposedParams || []).some(param => param.min != null && param.max != null && param.min > param.max)) {
        throw new Error("Each visitor parameter's minimum must be no greater than its maximum.");
      }
      if (!versionId) {
        const next = await getNextVersion(modelId);
        const created = await createVersion(modelId, userId, {
          version: next,
          name: `Published release v${next}`,
          notes: settings?.releaseNotes || "Snapshot taken when the model was published.",
          modelJson: model,
          isStructural: false,
        });
        versionId = created.id;
        setVersions(prev => [created, ...prev]);
      }
      let baseline = null;
      const canRunBaseline = visitorRun && visitorRun.admission.hardErrors.length === 0;
      if (canRunBaseline) {
        const modelForBaseline = selectedVersion?.modelJson || model;
        const baselineSchedules = buildPublishedSchedulesMap(schedules);
        baseline = await new Promise((resolve, reject) => {
          setBaselineProgress({ completed: 0, total: visitorRun.settings.replications });
          baselineCancelRef.current = computePublishBaseline({
            model: modelForBaseline,
            schedulesMap: baselineSchedules,
            onProgress: p => setBaselineProgress({
              completed: p?.completed || 0,
              total: p?.total || visitorRun.settings.replications,
            }),
            onComplete: result => {
              setBaselineProgress(null);
              baselineCancelRef.current = null;
              resolve(result);
            },
            onError: err => {
              setBaselineProgress(null);
              baselineCancelRef.current = null;
              reject(new Error(err?.message || "Could not compute the baseline result"));
            },
            onCancelled: () => {
              setBaselineProgress(null);
              baselineCancelRef.current = null;
              reject(Object.assign(new Error("Publishing cancelled — the baseline result was not recorded."), { cancelled: true }));
            },
          });
        });
      }
      await savePublishedSettings(modelId, userId, {
        ...settings,
        releasedVersionId: versionId,
      });
      const published = baseline
        ? await publishModel(modelId, userId, { baseline })
        : await publishModel(modelId, userId);
      setSettings(published);
      setAcknowledged(false);
      toastRef.current.success("Published — your model is now reachable at its public link");
    } catch (err) {
      toastRef.current.error(err?.message || "Could not publish the model");
    } finally {
      setBusy(false);
    }
  };

  const doWithdraw = async () => {
    setBusy(true);
    try {
      const row = await withdrawPublishedModel(modelId, userId);
      setSettings(row);
      toastRef.current.success("Withdrawn — the public page no longer resolves");
    } catch (err) {
      toastRef.current.error(err?.message || "Could not withdraw the model");
    } finally {
      setBusy(false);
    }
  };

  const doUnpublish = async () => {
    setBusy(true);
    try {
      const row = await unpublishPublishedModel(modelId, userId);
      setSettings(row);
      toastRef.current.success("Unpublished — the settings are kept");
    } catch (err) {
      toastRef.current.error(err?.message || "Could not unpublish the model");
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    setBusy(true);
    try {
      await deletePublishedModel(modelId, userId);
      setSettings(null);
      toastRef.current.success("Publish settings removed");
    } catch (err) {
      toastRef.current.error(err?.message || "Could not remove the publish settings");
    } finally {
      setBusy(false);
    }
  };

  // The public link is a DIFFERENT route from the `#model/<id>` link the
  // Access tab copies. That one opens the model in the app and needs an
  // account; this one is the public page, reachable by anyone (ADR-022).
  const publicLink = `${window.location.origin}${window.location.pathname}#/published/${modelId}`;

  const copyPublicLink = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(publicLink);
        toastRef.current.success("Public link copied");
      } else {
        const ta = document.createElement("textarea");
        ta.value = publicLink;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        toastRef.current.success("Public link copied");
      }
    } catch {
      toastRef.current.error("Could not copy the public link");
    }
  };

  if (loading) {
    return <div style={{ fontSize: 12, color: C.muted, fontFamily: FONT }}>Loading publish settings…</div>;
  }

  const statusChip = isPublished
    ? { label: "Published", color: C.green }
    : status === PUBLISH_STATUS.WITHDRAWN
      ? { label: "Withdrawn", color: C.amber }
      : { label: "Not published", color: C.muted };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontSize: 12, color: C.muted, fontFamily: FONT, marginTop: 2 }}>
            Give this model a public, documented page of its own
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{
            fontSize: 11, fontWeight: 700, color: statusChip.color, fontFamily: FONT,
            border: `1px solid ${statusChip.color}55`, borderRadius: 4, padding: "3px 9px",
          }}>{statusChip.label}</span>
          {onClose && <Btn small variant="ghost" onClick={onClose} ariaLabel="Close publishing">Close</Btn>}
        </div>
      </div>

      {isPublished && settings?.publishedAt && (
        <InfoBox color={C.green}>
          Published {new Date(settings.publishedAt).toLocaleString()}. The public page shows
          release {settings.releasedVersionId ? "pinned to your chosen release" : "of the model as saved"}.
          Editing the model, or changing the title, summary, description, licence, release notes or
          visitor settings here, does not change what the public sees until you press Publish again.
        </InfoBox>
      )}

      {blockingErrors > 0 && (
        <InfoBox color={C.red}>
          This model has {blockingErrors} error{blockingErrors !== 1 ? "s" : ""}. Fix them in Model Health before publishing —
          a published model should be one that runs.
        </InfoBox>
      )}

      {liveDataSources.length > 0 && (
        <InfoBox color={C.amber}>
          This model reads from {liveDataSources.length} live data source{liveDataSources.length !== 1 ? "s" : ""}. A visitor
          to your public page cannot reach those — the values would be stale or missing. Consider whether that matters
          before publishing.
        </InfoBox>
      )}

      {/* What the public sees */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
          WHAT THE PUBLIC SEES
        </div>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Title</span>
          <input
            value={settings?.title || ""}
            onChange={e => patch({ title: e.target.value })}
            placeholder="e.g. A&E department, 24-hour model"
            aria-label="Published title"
            style={inputStyle(C)}
          />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>One-line summary</span>
          <input
            value={settings?.summary || ""}
            onChange={e => patch({ summary: e.target.value })}
            placeholder="Shown on the gallery card"
            aria-label="Published summary"
            style={inputStyle(C)}
          />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Description</span>
          <textarea
            value={settings?.description || ""}
            onChange={e => patch({ description: e.target.value })}
            placeholder="What this model is for, what it assumes, and how to read its results."
            aria-label="Published description"
            rows={4}
            style={{ ...inputStyle(C), resize: "vertical", lineHeight: 1.5 }}
          />
        </label>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 180px" }}>
            <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Category</span>
            <select
              value={settings?.category || ""}
              onChange={e => patch({ category: e.target.value || null })}
              aria-label="Published category"
              style={inputStyle(C)}
            >
              <option value="">— none —</option>
              {PUBLISH_CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 220px" }}>
            <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Licence</span>
            <select
              value={settings?.licence || "all-rights-reserved"}
              onChange={e => patch({ licence: e.target.value })}
              aria-label="Published licence"
              style={inputStyle(C)}
            >
              {PUBLISH_LICENCES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 220px" }}>
            <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Cover image URL</span>
            <input
              value={settings?.coverImageUrl || ""}
              onChange={e => patch({ coverImageUrl: e.target.value })}
              placeholder="Optional"
              aria-label="Published cover image URL"
              style={inputStyle(C)}
            />
          </label>
        </div>
      </div>

      {/* The release */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
          THE RELEASE
        </div>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>
            Which version the public sees
          </span>
          <select
            value={settings?.releasedVersionId || ""}
            onChange={e => patch({ releasedVersionId: e.target.value || null })}
            aria-label="Published release"
            style={inputStyle(C)}
          >
            <option value="">Snapshot the model as it is now (taken when you publish)</option>
            {versions.map(v => (
              <option key={v.id} value={v.id}>
                v{v.version}{v.name ? ` — ${v.name}` : ""}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Release notes</span>
          <textarea
            value={settings?.releaseNotes || ""}
            onChange={e => patch({ releaseNotes: e.target.value })}
            placeholder="What changed in this release, and what a reader should know."
            aria-label="Release notes"
            rows={2}
            style={{ ...inputStyle(C), resize: "vertical", lineHeight: 1.5 }}
          />
        </label>
      </div>

      {/* Provenance */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
          PROVENANCE
        </div>
        <label style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
          <input
            type="checkbox"
            checked={settings?.showEvidenceRegister !== false}
            onChange={e => patch({ showEvidenceRegister: e.target.checked })}
            style={{ marginTop: 2 }}
          />
          <span style={{ fontSize: 12, color: C.text, fontFamily: FONT, lineHeight: 1.5 }}>
            Show the evidence and assumption register on the public page
            {coverage.total > 0 && (
              <span style={{ color: C.muted }}>
                {" "}— {coverage.percentEvidenced}% of this model is currently evidenced.
              </span>
            )}
          </span>
        </label>
        <InfoBox color={C.accent}>
          When included, the register lets visitors read the sources and assumptions behind the published version.
        </InfoBox>
      </div>

      {/* Can a visitor run it? */}
      {visitorRun && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="visitor-run-check">
          <div style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
            CAN A VISITOR RUN IT?
          </div>
          {visitorRun.admission.hardErrors.length > 0 ? (
            <InfoBox color={C.red}>
              A visitor would not be able to run this model at its default settings
              ({visitorRun.settings.replications} runs; {formatRunBasis(visitorRun.settings, visitorTimeUnit)}):
              {" "}{visitorRun.admission.hardErrors[0].message} Fix the model or its run defaults, then save a new version.
            </InfoBox>
          ) : visitorEstimate?.long ? (
            <InfoBox color={C.amber}>
              Visitors can run this model at its default settings, but it is heavy
              (about {Math.round(visitorRun.complexityEstimate.estimatedCEventScans).toLocaleString()} scans
              per run, {formatRunEstimate(visitorEstimate)}; {formatRunBasis(visitorRun.settings, visitorTimeUnit)}),
              so it may take a while in their browser. There is no plan limit on runs or run length for visitors.
            </InfoBox>
          ) : (
            <InfoBox color={C.accent}>
              Visitors can run this model at its default settings
              ({visitorRun.settings.replications} runs; {formatRunBasis(visitorRun.settings, visitorTimeUnit)}).
              There is no plan limit on runs or run length for visitors.
            </InfoBox>
          )}
        </div>
      )}

      {/* What a visitor can change — the Business view curation pattern */}
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
            WHAT A VISITOR CAN CHANGE
          </span>
          <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>{exposedEntries.length} exposed</span>
        </div>
        <div style={{
          background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12,
          display: "flex", flexDirection: "column", gap: 8,
        }}>
          <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, lineHeight: 1.5 }}>
            These are the settings a visitor to your public page can change — with a visitor-friendly name,
            minimum and maximum. They are separate from the Business view settings you give collaborators.
          </div>
          {exposedResolved.map(entry => {
            const stored = exposedEntries.find(item => item.path === entry.path) || {};
            const current = entry.currentValue === Infinity ? "unlimited" : entry.currentValue;
            return (
              <div key={entry.path} style={{ display: "flex", flexDirection: "column", gap: 6, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>
                    {entry.label}{entry.subLabel ? ` (${entry.subLabel})` : ""} — currently {current}
                  </div>
                  <Btn small variant="danger" ariaLabel={`Stop exposing ${entry.label}`} onClick={() => removeExposedEntry(entry.path)}>✕</Btn>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input
                    value={stored.businessLabel || ""}
                    onChange={e => updateExposedEntry(entry.path, { businessLabel: e.target.value || undefined })}
                    placeholder={entry.label}
                    aria-label={`Visitor-friendly name for ${entry.label}`}
                    style={{ flex: "1 1 160px", ...inputStyle(C) }}
                  />
                  <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, color: C.muted, fontFamily: FONT }}>
                    Min
                    <input
                      type="number"
                      value={stored.min ?? ""}
                      onChange={e => updateExposedEntry(entry.path, { min: e.target.value === "" ? undefined : Number(e.target.value) })}
                      aria-label={`Minimum for ${entry.label}`}
                      style={{ width: 70, ...inputStyle(C) }}
                    />
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, color: C.muted, fontFamily: FONT }}>
                    Max
                    <input
                      type="number"
                      value={stored.max ?? ""}
                      onChange={e => updateExposedEntry(entry.path, { max: e.target.value === "" ? undefined : Number(e.target.value) })}
                      aria-label={`Maximum for ${entry.label}`}
                      style={{ width: 70, ...inputStyle(C) }}
                    />
                  </label>
                </div>
              </div>
            );
          })}
          {exposedOrphans.map(entry => (
            <div key={entry.path} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: `${C.red}0f`, border: `1px solid ${C.red}44`, borderRadius: 8, padding: "8px 12px" }}>
              <div style={{ fontSize: 12, color: C.red, fontFamily: FONT }}>
                {entry.businessLabel || entry.path} — this setting no longer exists in the model
              </div>
              <Btn small variant="danger" ariaLabel={`Remove missing setting ${entry.businessLabel || entry.path}`} onClick={() => removeExposedEntry(entry.path)}>✕</Btn>
            </div>
          ))}
          {exposedResolved.length === 0 && exposedOrphans.length === 0 && (
            <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, fontStyle: "italic" }}>
              No adjustable settings yet — add one with the picker below.
            </div>
          )}
          {!exposedPickerOpen ? (
            <div>
              <Btn small variant="ghost" ariaLabel="Add an adjustable setting" onClick={() => setExposedPickerOpen(true)}>
                + Add adjustable setting
              </Btn>
            </div>
          ) : (
            <ParamBrowserPanel
              params={sweepable}
              alreadyAdded={exposedPaths}
              onSelect={path => {
                patch({ exposedParams: [...exposedEntries, { path }] });
                setExposedPickerOpen(false);
              }}
              onClose={() => setExposedPickerOpen(false)}
            />
          )}
        </div>

        {/* Visitor scenarios */}
        <div style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
          SCENARIOS VISITORS CAN COMPARE
        </div>
        <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, lineHeight: 1.5 }}>
            Named sets of exposed values visitors can load and compare against the baseline. Up to 12.
          </div>
          {curatedScenarios.map((scenario, index) => (
            <div key={scenario.id} style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <input
                  value={scenario.name || ""}
                  onChange={e => updateScenario(scenario.id, { name: e.target.value })}
                  aria-label={`Name of scenario ${index + 1}`}
                  placeholder="Scenario name"
                  style={{ flex: "1 1 160px", ...inputStyle(C) }}
                />
                <Btn small variant="danger" ariaLabel={`Remove scenario ${index + 1}`} onClick={() => removeScenario(scenario.id)}>✕</Btn>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {exposedResolved.map(entry => (
                  <label key={entry.path} style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: C.muted, fontFamily: FONT }}>
                    {entry.displayLabel || entry.label}
                    <input
                      type="number"
                      aria-label={`${entry.displayLabel || entry.label} for scenario ${index + 1}`}
                      value={scenario.values?.[entry.path] ?? ""}
                      onChange={e => {
                        const nextValues = { ...(scenario.values || {}) };
                        if (e.target.value === "") delete nextValues[entry.path];
                        else nextValues[entry.path] = Number(e.target.value);
                        updateScenario(scenario.id, { values: nextValues });
                      }}
                      style={{ width: 90, ...inputStyle(C) }}
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
          <div>
            <Btn small variant="ghost" onClick={addScenario} disabled={curatedScenarios.length >= 12 || exposedResolved.length === 0}>
              + Add scenario
            </Btn>
          </div>
        </div>

        {/* Featured experiments */}
        <div style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
          FEATURED EXPERIMENTS
        </div>
        <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT, lineHeight: 1.5 }}>
            The experiment menu visitors see, in the order you add them. Choose from the fixed menu:
            Test a range, Which setting matters most, Compare scenarios, Two-setting map. Up to 10.
          </div>
          {curatedExperiments.map((experiment, index) => {
            const kind = experiment.kind || "range";
            const label = `experiment ${index + 1}`;
            const defaultA = experiment.pathA || exposedResolved[0]?.path || "";
            const defaultB = experiment.pathB || exposedResolved.find(entry => entry.path !== defaultA)?.path || "";
            return (
              <div key={experiment.id} style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <select
                    aria-label={`Kind of ${label}`}
                    value={kind}
                    onChange={e => {
                      const nextKind = e.target.value;
                      const changes = { kind: nextKind };
                      if (nextKind === "range") changes.path = experiment.path || exposedResolved[0]?.path || "";
                      if (nextKind === "map") { changes.pathA = defaultA; changes.pathB = defaultB; }
                      updateExperiment(experiment.id, changes);
                    }}
                    style={inputStyle(C)}
                  >
                    {Object.entries(EXPERIMENT_KIND_LABELS).map(([value, text]) => (
                      <option key={value} value={value}>{text}</option>
                    ))}
                  </select>
                  <input
                    value={experiment.title || ""}
                    onChange={e => updateExperiment(experiment.id, { title: e.target.value })}
                    aria-label={`Title of ${label}`}
                    placeholder="Title shown to visitors (optional)"
                    style={{ flex: "1 1 160px", ...inputStyle(C) }}
                  />
                  <Btn small variant="danger" ariaLabel={`Remove ${label}`} onClick={() => removeExperiment(experiment.id)}>✕</Btn>
                </div>
                <input
                  value={experiment.guidance || ""}
                  onChange={e => updateExperiment(experiment.id, { guidance: e.target.value })}
                  aria-label={`What to try first for ${label}`}
                  placeholder="What to try first (optional)"
                  style={inputStyle(C)}
                />
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  {kind === "range" && (
                    <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: C.muted, fontFamily: FONT }}>
                      Setting
                      <select
                        aria-label={`Setting for ${label}`}
                        value={experiment.path || ""}
                        onChange={e => updateExperiment(experiment.id, { path: e.target.value })}
                        style={inputStyle(C)}
                      >
                        {exposedResolved.map(entry => (
                          <option key={entry.path} value={entry.path}>{entry.displayLabel || entry.label}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {kind === "map" && (
                    <>
                      <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: C.muted, fontFamily: FONT }}>
                        First setting
                        <select aria-label={`First setting for ${label}`} value={defaultA} onChange={e => updateExperiment(experiment.id, { pathA: e.target.value })} style={inputStyle(C)}>
                          {exposedResolved.map(entry => <option key={entry.path} value={entry.path}>{entry.displayLabel || entry.label}</option>)}
                        </select>
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: C.muted, fontFamily: FONT }}>
                        Second setting
                        <select aria-label={`Second setting for ${label}`} value={defaultB} onChange={e => updateExperiment(experiment.id, { pathB: e.target.value })} style={inputStyle(C)}>
                          {exposedResolved.map(entry => <option key={entry.path} value={entry.path}>{entry.displayLabel || entry.label}</option>)}
                        </select>
                      </label>
                    </>
                  )}
                  {kind === "sensitivity" && (
                    <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Tests the exposed settings (up to 8) one at a time.</span>
                  )}
                  {kind === "scenarios" && (
                    <span style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Compares the scenarios above with the baseline.</span>
                  )}
                  {kind !== "scenarios" && (
                    <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 10, color: C.muted, fontFamily: FONT }}>
                      Outcome
                      <select
                        aria-label={`Outcome for ${label}`}
                        value={experiment.metric || "summary.avgWait"}
                        onChange={e => updateExperiment(experiment.id, { metric: e.target.value })}
                        style={inputStyle(C)}
                      >
                        {PUBLIC_OUTCOME_METRICS.map(metric => (
                          <option key={metric.key} value={metric.key}>{metric.label}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>
            );
          })}
          <div>
            <Btn small variant="ghost" onClick={addExperiment} disabled={curatedExperiments.length >= 10 || exposedResolved.length === 0}>
              + Add experiment
            </Btn>
          </div>
        </div>

        {/* Outcome cards and goals */}
        <div style={{ background: C.panel, border: `1px solid ${C.border}`, borderRadius: 8, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
            OUTCOME CARDS & GOALS
          </div>
          <div style={{ fontSize: 11, color: C.muted, fontFamily: FONT }}>Outcome cards to lead the results (choose up to 4):</div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {PUBLIC_OUTCOME_METRICS.map(metric => {
              const checked = headlineMetrics.includes(metric.key);
              const disabled = !checked && headlineMetrics.length >= 4;
              return (
                <label key={metric.key} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: C.text, fontFamily: FONT }}>
                  <input
                    type="checkbox"
                    aria-label={`Lead with ${metric.label}`}
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleHeadlineMetric(metric.key)}
                  />
                  {metric.label}
                </label>
              );
            })}
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.text, fontFamily: FONT }}>
            <input
              type="checkbox"
              aria-label="Show goal outcomes to visitors"
              checked={showGoals}
              onChange={e => patch({ showGoals: e.target.checked })}
            />
            Show goal outcomes to visitors
          </label>
        </div>
      </div>

      {/* Disclosure and actions */}
      <div style={{
        background: C.panel, border: `1px solid ${C.amber}44`, borderRadius: 8, padding: "12px 14px",
        display: "flex", flexDirection: "column", gap: 10,
      }}>
        <div style={{ fontSize: 12, color: C.text, fontFamily: FONT, lineHeight: 1.6 }}>
          <strong>Publishing makes this model readable by anyone with the link.</strong> The model
          definition, its parameters and its results are served to the visitor’s browser, so a visitor
          can read how the model works and run it themselves.
          {settings?.showEvidenceRegister !== false && coverage.total > 0 && (
            <> Its evidence and assumption register is published too, so your sources are visible as well as your numbers.</>
          )}{" "}
          Your display name appears as the author, so the model can be cited.
        </div>
        {baselineProgress && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div role="status" style={{ fontSize: 12, color: C.text, fontFamily: FONT }}>
              Recording the baseline result… {baselineProgress.completed} of {baselineProgress.total} runs
            </div>
            <Btn small variant="ghost" onClick={() => baselineCancelRef.current?.cancel?.()}>Cancel baseline</Btn>
          </div>
        )}
        {!isPublished && (
          <label style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={e => setAcknowledged(e.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span style={{ fontSize: 12, color: C.text, fontFamily: FONT }}>
              I understand this model becomes publicly readable
            </span>
          </label>
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Btn variant="primary" onClick={doPublish} disabled={busy || blockingErrors > 0 || !hasTitle}>
            {isPublished ? "Publish again" : "Publish"}
          </Btn>
          <Btn variant="ghost" onClick={saveDraft} disabled={busy || !hasTitle}>Save settings</Btn>
          {isPublished && (
            <>
              <Btn variant="ghost" onClick={doWithdraw} disabled={busy}>Withdraw</Btn>
              <Btn
                variant="ghost"
                disabled={busy}
                ariaLabel="Copy the public link"
                onClick={copyPublicLink}
              >
                Copy public link
              </Btn>
            </>
          )}
          {status !== PUBLISH_STATUS.DRAFT && (
            <Btn variant="ghost" onClick={doUnpublish} disabled={busy}>Unpublish</Btn>
          )}
          {settings && (
            <Btn variant="danger" onClick={doDelete} disabled={busy}>Remove publish settings</Btn>
          )}
        </div>
        {blockingErrors > 0 && (
          <div style={{ fontSize: 11, color: C.amber, fontFamily: FONT }}>
            Publishing is blocked until the model&apos;s errors are fixed.
          </div>
        )}
      </div>

      {/* The owner's other published models */}
      {otherPublished.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.muted, fontFamily: FONT, letterSpacing: 1 }}>
            YOUR OTHER PUBLISHED MODELS
          </div>
          {otherPublished.map(p => (
            <div
              key={p.modelId}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
                background: C.panel, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 10px",
              }}
            >
              <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                <span style={{ fontSize: 12, color: C.text, fontFamily: FONT }}>{p.title}</span>
                <span style={{ fontSize: 10, color: C.muted, fontFamily: FONT }}>
                  {p.status === PUBLISH_STATUS.PUBLISHED
                    ? "Published"
                    : p.status === PUBLISH_STATUS.WITHDRAWN ? "Withdrawn" : "Draft"}
                </span>
              </div>
              {p.status === PUBLISH_STATUS.PUBLISHED && (
                <Btn
                  small
                  variant="ghost"
                  ariaLabel={`Withdraw ${p.title}`}
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await withdrawPublishedModel(p.modelId, userId);
                      setOtherPublished(prev => prev.map(x =>
                        x.modelId === p.modelId ? { ...x, status: PUBLISH_STATUS.WITHDRAWN } : x
                      ));
                      toastRef.current.success("Withdrawn");
                    } catch (err) {
                      toastRef.current.error(err?.message || "Could not withdraw that model");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Withdraw
                </Btn>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
