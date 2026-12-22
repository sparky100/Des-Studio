# ADR-027: Published Simulator as an Experiment Bench

**Date:** 2026-12-21
**Status:** Accepted
**Sprint:** 101 (planned)
**Amends:** ADR-025 (public payload whitelist and public surface rules); builds on ADR-022 (publishing as a first-class act)
**Implementation plan:** [`docs/plans/published-simulator-workbench-plan.md`](../plans/published-simulator-workbench-plan.md)

## Context

ADR-022 made publishing its own act — a documented, versioned, publicly reachable artefact — and ADR-025 made the public model page, the gallery and the published simulator reachable without an account. It also fixed the shape of the public surface: the payload is an explicit whitelist, the release is pinned to a version snapshot, and all execution stays in the visitor's browser (no server-side runs, no per-viewer cost).

What the published simulator does today is a document with a Run button:

- `PublicDiagram` draws a **static SVG** of the model — box, label, type. No counts, no utilisation, no inspection.
- `PublicSimulator` offers the owner's exposed parameter paths as plain number inputs, a single **Run** button using the model's `experimentDefaults` (`publishedRunSettings`: seed, replications, duration, warmup all fixed), and `ResultsWorkspace` output. Every run replaces the last one.
- There is **no experiment of any kind** on the public surface: no range sweep, no sensitivity, no scenario comparison, no 2-D map. Run settings cannot be varied at all.
- There is **no live run**: the internal stakeholder view already has "Watch it run" (`StakeholderRunCanvas`), the public page does not.
- Several capabilities are computed and then not shown: goal outcomes are built in `PublicSimulator` and never rendered.
- The public page's most distinctive asset — the evidence and assumption register — is another stack of text panels below a diagram that does not move.

Meanwhile the product already contains, internally, most of what is missing on the public page: `StakeholderRunCanvas` (live watch), `runSweep`/`run2DSweep` with `generateSweepValues`/`generate2DSweepValues` and the sweep views, scenario comparison, goals (`buildGoalOutcomes`), and complexity estimation (`estimateRunComplexity`, `checkPublishedRun`).

The competitive context is that published simulation models in current tools are **instruments for a non-modeller to play with**, with the author curating the levers and outputs:

| Pattern | Examples |
|---|---|
| "Flight simulator" interface with author-curated sliders, graphs and dashboards | Vensim Model Reader / web publishing, Stella/iThink Player, GoldSim Player + Dashboard Authoring, Analytica Player |
| Web experiments — parameter variation, Monte Carlo, optimisation, dashboards, compare runs | AnyLogic Cloud |
| Shareable stakeholder dashboards over an uploaded model | Simul8 cloud sharing / dashboards, FlexSim Experimenter + dashboards |
| Public, remixable models with sliders, sensitivity and embeds | Insight Maker |

Flow's differentiator is that a published model is *readable* — its logic and its evidence are public — not that it is only readable.

## Decision

### 1. The published model page has two modes: Explore and About

**Explore** is the working surface, first on the page: the live model, the author's baseline result, the curated settings, the featured experiments, and kept run attempts with comparison. **About** was initially a second tab holding what the page already publishes: description, organisation, the evidence and assumption register, release notes, citation and licence. Nothing is removed; provenance remains first-class and one click away.

> **Amendment 2026-12-22:** The separate About tab was removed. The page is a single working surface: the title, summary and derived Model brief (any extra description, flow, run basis without the seed, key inputs with provenance badges and trust summary) sit at the top, immediately followed by the simulator. The full register/citation About pane is no longer rendered.

### 2. The model is alive and inspectable

- A **live "Watch it run"** view animates an execution on the public page: queue depths, busy servers, entity movement, clock, with pause/speed/step and a reduced-motion alternative. It reuses the pattern already built for stakeholders (`StakeholderRunCanvas`) and is lazy-loaded.
- The model map is **clickable**: a node shows a plain-English description of the element and, after a run, its own statistics (queue peak/wait, server utilisation, etc.).

### 3. The author's baseline result is shown immediately

A **baseline result snapshot** is computed in the owner's browser at publish time, using the release's own defaults (seed, replications, duration, warmup), and stored inside the pinned release snapshot in `published_models.public_payload`.

- The snapshot is trimmed: summary aggregates, confidence intervals, goal outcomes, per-queue/per-server tables and chart series on the existing coarse time-series grid (150 points). No per-replication, per-entity or log detail.
- It is labelled **"Baseline"** on the page. The visitor can re-run the baseline locally to check it; that re-run is labelled as the live re-run.
- Existing published releases without a baseline keep today's behaviour (Run first) until the owner re-publishes.
- Baseline computation is part of the publish action: the Publish panel shows progress and can cancel, and the publish button is disabled while it runs.

### 4. Visitor run settings are locked to the release defaults

A visitor cannot change replications, seed, duration or warmup. Every visitor run — baseline re-run, single run, experiment point — uses the release's fixed run settings. This is what makes a settings link reproduce a result without carrying run settings.

### 5. No plan/tier budget on the public path — time is the only cost

A public run executes in the visitor's browser and writes nothing to the database, so plan admission tiers have no cost to protect on this path.

- The public path is **not gated by a tier budget** (the `published` admission tier no longer blocks or restricts public runs/experiments; it may be retired from the public path).
- Instead, the page shows a **time estimate** before a run or experiment (from `estimateRunComplexity`), with progress and cancel. Long runs are warned, not blocked.
- Only **non-termination / runaway safety ceilings** remain (engine runtime cycle/scan stops, memory limits), and they are worded as safety stops, not as tier limits.
- The baseline computation at publish follows the same rule: time, progress, cancel — no tier budget.

### 6. Visitor runs are never persisted

Nothing a visitor runs is written to the database: no `simulation_runs` row, no `share_links` row, no per-visitor storage. Results live in the browser tab for the visit; comparisons between a visitor's attempts are in-memory; exports (report, CSV) are local files. The only result stored in the database is the author's baseline inside the pinned release payload (§3).

### 7. Result links encode settings, not results

- A **result link** is the public model URL plus compact encoded state: **exposed parameter values keyed by parameter path**, the **experiment id** when the sender was viewing a published experiment, and the **release + engine/build fingerprint**. It carries no sweep grid, no seed (the release fixes it), and no tab/UI state.
- On open, values are clamped to the release's min/max and unknown or removed paths are dropped and flagged — never applied to a different setting.
- Opening a result link shows the encoded settings and the author's baseline first, with **"Run with these settings"** (or **"Re-run baseline"** when the link changes no settings). It does not auto-run and always lands on the standard Explore view.
- Withdrawn/unpublished releases behave as today: links dead-end indistinguishably from a model that never existed.

### 8. Published experiments are a fixed menu, built from exposed settings

Four experiment kinds are offered, all over author-exposed settings only:

| Experiment | What it is |
|---|---|
| **Test a range** | 1-D sweep of one exposed setting across a few points, charted against a chosen outcome with confidence bands |
| **Which setting matters most** | One-at-a-time sensitivity across a capped subset of exposed settings (tornado) |
| **Compare scenarios** | Named sets of exposed values — author presets, or the visitor's own saved attempts — side by side with deltas and confidence intervals |
| **Two-setting map** | 2-D grid of two exposed settings, coloured by a chosen outcome, cell detail on click |

Experiments reuse the existing engine runner (`runSweep`, `run2DSweep`, `generateSweepValues`, `generate2DSweepValues`) and the existing confidence-interval summarisation. Grid size, participating-setting count and point count are capped by the estimated visitor time, and every experiment shows its estimate before running, supports cancel and allows partial results. Integer-valued settings (queue/container capacities) require integer steps.

### 9. Author curation mirrors the Business view curation

The publish controls reuse the Access tab's Business view curation pattern rather than introducing an experiment builder:

- `ParamBrowserPanel` picker, **"+ Add adjustable setting"**, per-setting visitor label, minimum and maximum, with the same orphan-path handling for settings that no longer exist in the model.
- A **preset scenario** is a named set of already-exposed values.
- A **featured experiment** is chosen from the fixed menu above and attached to exposed settings, with a **headline outcome metric** and optional short guidance ("what to try first").
- The author chooses which outcome cards lead the result and whether goal outcomes are shown to visitors.
- No formulas, scripts, free-text logic or arbitrary experiment definitions.

### 10. Everything lives in the pinned release snapshot

On publish, `public_payload` carries: the model, schedules, registers (as now), exposed settings with visitored labels and ranges, published scenarios, featured experiments, headline metrics, goal visibility, the baseline result, and the engine/build fingerprint. Editing any of these reaches the public only on the next Publish — the Publish panel's existing statement that edits do not change what the public sees until Publish again continues to apply.

### 11. Payload additions are an explicit whitelist change, validated server-side

This ADR amends ADR-025's public payload field list deliberately. New fields are built from an explicit field list, validated when `publish_model` assembles the snapshot — shape, allowlisted experiment kinds, referenced exposed parameter paths, numeric ranges, integer-step validity, and the baseline snapshot size cap — and the public page renders them defensively. Payload field-list contract tests (tied to `MODEL_JSON_FIELDS`) and DB round-trip tests are updated in the same change.

### 12. Release and link fingerprinting

The release snapshot records the app/engine build that produced the baseline; result links record the build they were made on. When a link is opened on a different build, the page states that its settings came from an older run and results may differ slightly. Baseline and live re-run are distinguished by the "Re-run baseline" action and the version note.

### 13. Results lead with plain-English outcomes

The public results surface shows outcome cards first (people served, average wait, peak queue, cost where present), then goal pass/fail chips, then charts, with the full results detail behind an expandable section. Copy follows the plain-English presentation rule (AGENTS.md §7.11).

### 14. Embed remains permitted under ADR-025, delivered as a later phase

A compact iframe embed mode and copyable snippet (ADR-025's iframe allowance) is part of this direction but may ship after the Explore/About workbench.

## Alternatives Considered

- **Persist visitor results / run published models server-side.** Rejected: reintroduces per-viewer cost, run storage and an API to protect, and reverses ADR-022/025. It would also create an anonymous write path that would then need rate limits and expiry.
- **Auto-run on opening a shared result link.** Rejected: surprise compute, and surprise numbers if assumptions differ. Show the settings and baseline, re-run on one click.
- **Encode links by parameter index, or carry the whole grid.** Rejected: index keys break when a re-published release reorders settings; the grid is defined by the release, not by the sender's screen.
- **Tier/plan budgets for published experiments.** Rejected: the admission tiers size database cost, and visitor runs write nothing. Time estimates, progress and cancel are the right control; only non-termination safety ceilings remain.
- **Recompute the baseline on page load instead of storing it.** Rejected: makes every visitor wait before seeing anything. Stored as a trimmed snapshot in the pinned release; re-run verifies it.
- **An experiment builder or formula/script UI for authors.** Rejected: contradicts the no-free-text logic rule and the Business view curation pattern is sufficient for the fixed experiment menu.
- **A read-only copy of the editor on the public page.** Rejected in ADR-025 and still rejected: the public page is a focused visitor bench, not a second app.
- **Publish links carrying seed/run settings.** Rejected: visitor run settings are locked to the release defaults, so the release already implies them.

## Consequences

### Positive

- A published model is something a stranger can play with, understand and cite — not only read.
- Experiments and sensitivity arrive on the public surface from engine and views that already exist.
- No new write path, no visitor persistence, no per-viewer server cost.
- The evidence register stays a differentiator, now paired with an interactive bench.
- Published experiments and baseline are pinned and internally consistent with the model and provenance of the same release.

### Negative

- The public payload grows (scenarios, experiments, baseline result). A baseline size cap and payload tests are required, and a new migration changes `publish_model`.
- Publish time increases by one baseline batch of runs on the owner's machine.
- More public-surface code and a second rendering path to keep current with results components; defensive rendering is required because the payload is author-produced.
- A result link is only reproducible on the same engine build; the fingerprint notice manages the drift rather than eliminating it.

### Rules added to AGENTS.md

- Public runs and experiments are not gated by plan/tier budgets; time estimates, progress and cancel replace admission limits, and only non-termination safety ceilings remain.
- Visitor results are never persisted; result links encode parameter values by path, an experiment id and release/build fingerprint — never results, grids, seed, or UI state — and values are clamped/validated against the release on open.
- Visitor run settings (replications, seed, duration, warmup) are locked to the published release defaults.
- The baseline result is computed in the owner's browser at publish time and stored only in the pinned release snapshot; it is shown as **Baseline** on the page.
- Published experiments, scenarios and headline metrics are snapshotted with the release, validated server-side in `publish_model`, and may only reference exposed settings and the fixed experiment menu.
- The public payload additions in this ADR are an explicit ADR-025 whitelist amendment; any new field needs the same deliberate review and payload contract test update.
- The public page remains a single-surface visitor bench (no separate About tab), not a read-only copy of the app.

## Open Questions

- What does "Copy this published model / Open in Flow" take from a published release — model and registers only (not the recorded baseline or featured experiments)? Needs confirming before Phase 3 implementation.
- Do Business view curation (`model.exposedParams`) and publish curation (`published_models.exposed_params`) stay two independent lists, or share one source?
- Exact `baseline_result` size cap (and total payload cap) after measuring a realistic model snapshot.
- Embed (compact iframe mode + copy snippet) timing and scope.
- Whether to collect coarse anonymous usage counts on the public page (runs, experiments, conversions to Open in Flow), and how.
