// ui/public/publicRunEstimate.js — the time disclosure shown before a public
// run or experiment (ADR-027). Public runs are not gated by plan/tier
// budgets; time is the only cost, so the page estimates it up front.
const SCANS_PER_SECOND = 150000;

/**
 * Rough wall-clock estimate from the complexity estimator. A guide, not a
 * measurement — the scan throughput constant is deliberately conservative.
 * @param {Record<string, any>|null|undefined} complexityEstimate
 * @param {number} [replications]
 */
export function estimatePublicRun(complexityEstimate, replications = 1) {
  const runs = Math.max(1, Number(replications) || 1);
  const perRepScans = Number(complexityEstimate?.estimatedCEventScans);
  const totalScans = Number(complexityEstimate?.totalEstimatedScans);
  // Prefer scans per replication × the runs being estimated, so an experiment
  // with more points/replications than the release defaults is costed
  // correctly; fall back to the estimator's whole-run total.
  const scans = Number.isFinite(perRepScans) && perRepScans > 0
    ? perRepScans * runs
    : (Number.isFinite(totalScans) && totalScans > 0 ? totalScans : 0);
  const seconds = scans > 0 ? Math.max(0.2, scans / SCANS_PER_SECOND) : 0;
  return { runs, seconds, long: seconds >= 10 };
}

/**
 * @param {{ runs: number, seconds: number }} estimate
 */
export function formatRunEstimate(estimate) {
  const runs = Math.max(1, Number(estimate?.runs) || 1);
  const runsText = `${runs} run${runs === 1 ? "" : "s"}`;
  const seconds = Number(estimate?.seconds) || 0;
  if (!(seconds > 0)) return runsText;
  if (seconds < 1) return `${runsText} · under 1 second`;
  if (seconds < 90) {
    const rounded = Math.max(1, Math.round(seconds));
    return `${runsText} · about ${rounded} second${rounded === 1 ? "" : "s"}`;
  }
  const minutes = Math.round(seconds / 60);
  return `${runsText} · about ${minutes} minute${minutes === 1 ? "" : "s"}`;
}
