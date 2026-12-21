// ui/public/PublicLiveRun.jsx — let a visitor watch one illustrative run of a
// published model (ADR-027, Phase 1). It is deliberately NOT the statistical
// answer: one seeded run doesn't stand in for the model's N-replication
// result, so it is framed as illustrative throughout and never persists
// anything.
//
// The stepper follows the same pattern as StakeholderRunCanvas: buildEngine +
// setInterval(doStep, speed) minus any save-on-completion branch. When the
// visitor prefers reduced motion, the run starts paused and only advances on
// explicit Play/Step.
import { useCallback, useEffect, useRef, useState } from "react";
import { buildEngine } from "../../engine/index.js";
import { estimateMaxCycles } from "../../engine/complexity-estimator.js";
import { prefersReducedMotion } from "../shared/hooks.js";
import { Btn } from "../shared/components.jsx";
import { useTheme } from "../shared/ThemeContext.jsx";
import { PublicDiagram } from "./PublicDiagram.jsx";

const SANS = "Inter,'Segoe UI',Arial,sans-serif";
const SPEEDS = [
  { value: 700, label: "Slow" },
  { value: 350, label: "Normal" },
  { value: 100, label: "Fast" },
];

/**
 * @param {{
 *   model: Record<string, any>,
 *   schedulesMap: Record<string, any>,
 *   settings: { seed?: number, warmupPeriod?: number, maxSimTime?: number|null, terminationMode?: string, terminationCondition?: any },
 *   complexityEstimate?: Record<string, any>|null,
 *   maxCEventScans?: number|null,
 *   onExit?: () => void,
 * }} props
 */
export function PublicLiveRun({ model, schedulesMap = {}, settings = {}, complexityEstimate = null, maxCEventScans = null, onExit }) {
  const { C } = useTheme();
  const [reducedMotion] = useState(() => prefersReducedMotion());
  const [mode, setMode] = useState(reducedMotion ? "paused" : "running"); // running | paused | done | error
  const [speedMs, setSpeedMs] = useState(350);
  const [snap, setSnap] = useState(null);
  const engineRef = useRef(null);
  const timerRef = useRef(null);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const initEngine = useCallback(() => {
    stopTimer();
    try {
      engineRef.current = buildEngine(
        model,
        settings.seed ?? 0,
        settings.warmupPeriod ?? 0,
        settings.terminationMode === "condition" ? null : (settings.maxSimTime ?? 500),
        settings.terminationMode === "condition" ? settings.terminationCondition : null,
        estimateMaxCycles(complexityEstimate || {}),
        5000,
        false,
        undefined,
        {
          schedulesMap,
          collectTrace: false,
          maxCEventScans: maxCEventScans ?? undefined,
        }
      );
      setSnap(engineRef.current.getSnap());
      setMode(reducedMotion ? "paused" : "running");
    } catch {
      engineRef.current = null;
      setSnap(null);
      setMode("error");
    }
  }, [model, settings, schedulesMap, complexityEstimate, maxCEventScans, reducedMotion, stopTimer]);

  const doStep = useCallback(() => {
    if (!engineRef.current) return;
    const result = engineRef.current.step();
    setSnap(result.snap);
    if (result.done) {
      stopTimer();
      setMode("done");
    }
  }, [stopTimer]);

  useEffect(() => {
    initEngine();
    return stopTimer;
    // Run once on mount (and whenever the model/settings identities change
    // through a fresh mount by the parent).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (mode !== "running") return undefined;
    timerRef.current = setInterval(doStep, speedMs);
    return () => { if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; } };
  }, [mode, speedMs, doStep]);

  const clock = Number(snap?.clock);
  const served = Number(snap?.served);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Btn small variant="ghost" onClick={onExit}>← Back to the map</Btn>
        {mode === "running" ? (
          <Btn small variant="ghost" onClick={() => setMode("paused")}>Pause</Btn>
        ) : (mode === "paused") && (
          <Btn small variant="ghost" onClick={() => setMode("running")}>Play</Btn>
        )}
        {mode !== "running" && mode !== "done" && (
          <Btn small variant="ghost" onClick={doStep}>Step</Btn>
        )}
        {(mode === "paused" || mode === "done" || mode === "error") && (
          <Btn small variant="ghost" onClick={initEngine}>Reset</Btn>
        )}
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: C.muted, fontFamily: SANS }}>
          Speed
          <select
            aria-label="Animation speed"
            value={speedMs}
            onChange={event => setSpeedMs(Number(event.target.value))}
            style={{
              background: C.bg, border: `1px solid ${C.border}`, borderRadius: 6, color: C.text,
              fontFamily: SANS, fontSize: 11, padding: "4px 6px",
            }}
          >
            {SPEEDS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <span style={{ fontSize: 12, color: C.text, fontFamily: SANS, fontWeight: 600 }}>
          {Number.isFinite(clock) ? `t = ${clock.toFixed(1)}` : "t = —"}
          {Number.isFinite(served) ? ` · ${Math.round(served)} served` : ""}
        </span>
      </div>

      {mode === "error" ? (
        <div role="alert" style={{ fontSize: 12, color: C.amber, fontFamily: SANS, lineHeight: 1.6 }}>
          This model can&apos;t be watched right now. You can still run it below.
        </div>
      ) : (
        <PublicDiagram model={model} snap={snap} />
      )}

      <div style={{ fontSize: 11, color: C.muted, fontFamily: SANS, lineHeight: 1.5 }}>
        Watching one illustrative run — not the statistical result.
        {mode === "done" ? " Run it below for the full result." : ""}
      </div>
    </div>
  );
}
