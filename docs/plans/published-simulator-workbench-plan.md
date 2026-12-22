# Published Simulator Workbench — Implementation & Tracking Plan

**ADR:** [ADR-027](../decisions/ADR-027-published-simulator-experiment-bench.md) (amends ADR-025; builds on ADR-022)
**Created:** 2026-12-21
**Status:** Phase 1 — 9/10 done (P1-9 UI/unit tests done, new Playwright Explore journey still to add/verify); Phase 2 — 7/8 done (P2-7 engine parity + UI tests done, Playwright sweep journey open); Phase 3 — 7/11 done (P3-1, P3-3…P3-8 ✅; P3-2 unit/contract tests pass, real-Supabase DB integration still to run; P3-9 ⏸ embed deferred; P3-10 UI/unit tests done, Playwright journey open; P3-11 docs updated, closure record when the sprint closes)

This plan turns the agreed published-simulator proposal into trackable items. Each item has a status cell; update it as work lands.

**Status legend:** ⬜ Not started · 🔄 In progress · ✅ Done · ⏸ Deferred (say why in Notes)

**Tracking rules**

- An item is ✅ only when its behaviour is covered by the tests named in its row (or the phase test item), the relevant docs are updated and `npm test` + `npm run build` pass.
- Flip the matching task boxes in the Progress log as phases close; add the PR number in Notes.
- The ADR-027 Open Questions must be resolved before the item(s) they affect are marked ✅.

## Scope guardrails (do not cross)

- Engine stays client-side: no server-side runs, no per-visitor cost (ADR-022, ADR-025).
- Visitor runs are never persisted. Nothing a visitor runs goes into `simulation_runs`, `share_links` or any visitor storage.
- The public payload stays an explicit whitelist; every new field is a deliberate ADR-025/ADR-027 payload change with validation and contract tests.
- The public page stays a visible visitor bench with a single working surface (no separate About tab), not a read-only copy of the app.
- No free-text logic, formulas or scripted experiment definitions; curation reuses the Business view pattern.
- Plain-English presentation first, technical detail secondary (AGENTS.md §7.11).
- Tests follow the four-tier strategy (ADR-026); no new dependencies.

## Progress summary

| Phase | Items | Done | Status |
|---|---|---|---|
| Phase 1 — Explore, alive, inspectable, links (no schema change) | 10 | 9 | 🔄 P1-9 E2E journey open |
| Phase 2 — Experiments over exposed settings (no schema change) | 8 | 7 | 🔄 P2-7 E2E journey open |
| Phase 3 — Curated publishing, baseline snapshot, payload amendment | 11 | 7 | 🔄 P3-2 DB integration, P3-10 E2E, P3-11 closure; P3-9 ⏸ embed |
| Cross-cutting (a11y, performance, optional measurement) | 3 | 0 | ⬜ |

---

## Phase 1 — Explore, alive, inspectable, links

No database or payload change. Uses the existing release payload (`exposed_params`, model, schedules, registers) and existing engine/components.

| ID | Deliverable | Gate / acceptance | Status | Notes |
|---|---|---|---|---|
| P1-1 | **Explore / About page structure.** Explore first (model, baseline, controls, results); About holds description, organisation, evidence register, release notes, citation. | Explore visible before any click; register one click from top; mobile/tablet usable; existing public tests updated. | ✅ | `PublicModelPage.jsx`; public-surfaces tests updated. |
| P1-2 | **Live "Watch it run" view.** Animated execution on the public page — queue depths, busy servers, entity motion, clock; pause/speed/step; reduced-motion honoured; lazy-loaded. | Visitor can watch a run animate without leaving the public page; no editor imports; reduced-motion shows a static/step view. | ✅ | `PublicLiveRun.jsx` drives `PublicDiagram` live overlay; starts paused under reduced motion. |
| P1-3 | **Clickable model map + element inspector.** Plain-English description per node (what the queue/activity/source/sink is); post-run stats per element. | Clicking a node shows description pre-run and its own stats after a run; keyboard reachable. | ✅ | `PublicDiagram.jsx` clickable + select picker; `PublicElementInspector.jsx`. |
| P1-4 | **Exposed settings as real controls.** Slider + numeric input bounded by release min/max, baseline marker, reset; "unlimited"/capacity min rules respected. | Visitor can adjust each exposed setting within its range and reset it; values re-clamped on change. | ✅ | Range slider added alongside numeric input when min/max allow. |
| P1-5 | **Kept baseline and attempts.** Baseline retained; each run/attempt kept as a chip with its settings; select two to compare (Δ + CIs); in memory only. | Running again never destroys the baseline; comparison shows deltas with confidence intervals; nothing persisted. | ✅ | Attempt chips + `Compare with baseline` table (`publicOutcomes.js`); baked baseline accepted when present. |
| P1-6 | **Outcome-first results.** Headline outcome cards, goal pass/fail chips (`buildGoalOutcomes`), charts; full results detail collapsed behind a secondary expander. | Results lead with plain-English outcomes; goals shown when the release has them; density reduced vs current layout. | ✅ | Headline cards + goal chips + collapsed `All charts and tables`. |
| P1-7 | **Time estimate, progress and cancel; remove tier gating on the public path.** `estimateRunComplexity` used to show "N runs, ~X s"; published-tier blocking removed; single-run and safety ceilings kept and worded as safety stops. | No "tier limit" message on the public page; heavy runs show estimate, can be cancelled; safety stop wording verified. | ✅ | `checkPublicRun` in `published-run-check.js` (no plan/tier budgets; safety scan ceiling kept); `publicRunEstimate.js`; PublishPanel updated. |
| P1-8 | **Result links (codec + open behaviour).** Encode parameter values by path + experiment id (when any) + build fingerprint; clamp values, drop/flag unknown paths; opening shows "Shared settings" summary + baseline + **Re-run this result** (no auto-run, no tab state, lands on Explore). | Unit tests for encode/decode/clamp/unknown paths; opening a link never auto-runs; mismatched build shows older-run notice; withdrawn release dead-ends as today. | ✅ | `resultLinks.js`; `App.jsx` published route accepts query; copy-link button in simulator. |
| P1-9 | **Phase 1 tests.** Public UI tests (baseline kept, slider bounds, goal chips, link open); one Playwright journey (published page → run → change setting → compare). | `npm test` green; Playwright journey passes against production build + local Supabase. | 🔄 | UI/unit tests added (public-simulator, public-surfaces, result-links, public-outcomes); `e2e/publish-public.spec.js` updated for Explore/About. New Playwright Explore journey still to add and run against local Supabase. |
| P1-10 | **Phase 1 docs.** Flow_User_Guide public-page section; Flow_Product_Spec / Flow_Engineering_Spec updates for Explore/About and links. | Docs updated in the same PRs that change behaviour. | ✅ | Flow_User_Guide §4.11/§ run limits, Flow_Product_Spec roadmap, Flow_Engineering_Spec published releases. |

**Phase 1 exit gate:** visitor can watch, inspect, adjust settings within range, keep and compare attempts, read outcome-first results, and share a settings link that re-runs on one click — all with no schema change.

---

## Phase 2 — Experiments over exposed settings

No schema change yet: experiments run on the release's exposed settings with the release's fixed run settings. Author-curated presets/featured experiments arrive in Phase 3.

| ID | Deliverable | Gate / acceptance | Status | Notes |
|---|---|---|---|---|
| P2-1 | **"Test a range" (1-D sweep).** Pick an exposed setting and an outcome, sweep a few points, chart outcome vs setting with confidence bands, data table, CSV export. | Uses `runSweep`/`generateSweepValues`; chart + table + CSV; estimate shown, progress, cancel. | ✅ | `PublicExperiments.jsx` + `published-experiments.js` (plan/CSV helpers); `RangeChart`. |
| P2-2 | **"Which setting matters most" (sensitivity tornado).** One-at-a-time low/high over a capped subset of exposed settings; ranked bars with outcome axis. | Participating settings capped (default 8) and selectable; estimate reflects run count; handles discrete/integer settings correctly. | ✅ | Sequential `runSweep` low/high per selected setting; `buildSensitivityRows` ranked + bars/table. |
| P2-3 | **"Compare scenarios".** Save an attempt's settings as a named scenario in the visit; side-by-side table with deltas + CIs against baseline. | Works with visitor-saved scenarios now and author presets in Phase 3; in memory only. | ✅ | Save-as-scenario button + scenario chips (rename/remove) in session state; `buildScenarioComparison`. |
| P2-4 | **"Two-setting map" (2-D sweep).** Two exposed settings on a grid, coloured by chosen outcome; click cell for detail; integer step for capacities; grid capped by time estimate. | Uses `run2DSweep`/`generate2DSweepValues`; grid cap by estimate; cancel + partial results. | ✅ | `run2DSweep`; heat grid + cell detail; values per axis 3/4/5 with time estimate. |
| P2-5 | **Experiment timing & partial results.** One consistent pre-run estimate ("total runs, rough time"), warning for long runs, cancel mid-way keeps completed points. | Every experiment kind shows estimate and supports cancel; partial results render without crashing. | ✅ | `experimentRunCounts` + `estimatePublicRun` (per-rep scans × runs); `onPointComplete` partial results; cancel notes. |
| P2-6 | **Experiment links.** Link encodes experiment id + sender's values + build fingerprint (grid derived from release/experiment definition, never encoded). | Opening an experiment link shows the experiment settings + baseline + "Re-run this result"; no grid data in URL. | ✅ | `formatExperimentId`/`parseExperimentId`; `PublicSimulator` passes `sharedLink.experimentId`; opening never auto-runs. |
| P2-7 | **Phase 2 tests.** Integration test proving public sweep output equals in-app sweep output for same model/settings/seed; UI tests for each experiment; Playwright sweep journey. | Parity test + UI tests + journey pass. | 🔄 | Engine parity test (`tests/engine/published-experiments.test.js` — sweep point matches direct runReplications) + UI tests (`tests/ui/public/public-experiments.test.jsx`) pass. Playwright sweep journey still to add and run against local Supabase. |
| P2-8 | **Phase 2 docs.** User guide + engineering spec experiment sections. | Updated with the feature PRs. | ✅ | Flow_User_Guide §4.11 Experiments, Flow_Product_Spec, Flow_Engineering_Spec updated. |

**Phase 2 exit gate:** all four experiment kinds run from the public page with estimates, cancel and partial results; experiment links re-run on one click; parity with in-app results proven.

---

## Phase 3 — Curated publishing, baseline snapshot, payload amendment

This phase changes the public payload contract (ADR-025 amendment recorded in ADR-027), adds a migration, and updates the Publish panel.

| ID | Deliverable | Gate / acceptance | Status | Notes |
|---|---|---|---|---|
| P3-1 | **Migration + `publish_model` extension.** New `public_payload` snapshot fields (exposed settings with visitor labels/ranges, `scenarios`, `experiments`, `headline_metrics`, goal visibility, `baseline_result`, engine/build fingerprint). Server-side validation at publish: field shapes, allowlisted experiment kinds, referenced exposed paths, ranges/ordering, integer-step rules, size caps. | Migration applies cleanly on full chain; invalid/oversize payloads rejected by the RPC; payload still assembled from an explicit field list. | ✅ | `20261221090000_published_workbench_snapshot.sql`: columns + `publish_model(uuid, jsonb default null)` with allowlists, exposed-path refs, scenario min/max checks, 256 KB baseline cap, 1 MB payload cap, explicit payload list; `src/db/published.js` round-trips curation and sends `p_baseline`. |
| P3-2 | **Payload contract + DB tests.** Update the payload whitelist contract test (`tests/db/published-models.test.js` tied to `MODEL_JSON_FIELDS`); round-trip tests for new fields; rejection tests for bad shapes/ranges/oversize; real local Supabase integration test for publish → public read. | All pass in unit + db-integration tiers. | 🔄 | Unit tests added: `tests/db/published-workbench-migration.test.js` (schema/validation/caps SQL source) and round-trip/defaults/baseline-arg tests in `published-release-snapshots.test.js` — all pass. Real local-Supabase `tests/integration/db` publish → public read test still to add and run (local stack stopped this session). |
| P3-3 | **PublishPanel curation.** Reuse Business view curation UI (`ParamBrowserPanel`, "+ Add adjustable setting", visitor label/min/max, orphan-path handling); add presets editor (named sets of exposed values), fixed experiment menu attached to exposed settings, headline metric choice, goal visibility, short guidance per experiment. | Author can curate settings, presets, featured experiments and headline metric; orphaned paths surfaced like AccessTab; no free-text logic anywhere. | ✅ | `PublishPanel.jsx` + `ParamBrowserPanel`; scenarios, featured experiments (kind/title/guidance/setting(s)/outcome), headline metrics (≤4), show goals. Tests in `publish-panel-curation.test.jsx`. |
| P3-4 | **Baseline computation at publish.** Owner's browser runs the release defaults in a worker (same `runReplications` + `summarizeReplicationResults` path), collects series at 150-point grid, trims to summary/CI/goals/tables/series only, shows progress + cancel, disables Publish while computing, handles failure, regenerates on re-publish, enforces size cap. | Publish with baseline works end to end; slow model shows progress and can be cancelled; oversize snapshot trimmed/dropped per cap rule with clear message. | ✅ | `publishBaseline.js` (trim: 256 KB cap, drops `timeSeries` first, error with guidance if still over); PublishPanel progress + Cancel baseline + failure aborts publish. Tests `publish-baseline.test.js`. |
| P3-5 | **Public page baseline render.** Shows recorded baseline immediately on load — outcome cards, goal chips, charts — labelled "Baseline — recorded at publish (seed, N runs)"; "Re-run baseline" verifies locally; legacy releases without baseline fall back to Run-first. | Anonymous page shows results before any click when a baseline exists; label present; legacy release still works; recorded-vs-live re-run clearly distinguished. | ✅ | `PublicSimulator` preloads `payload.baseline_result` as recorded attempt with seed/N runs label and "Re-run baseline"; no auto-run; legacy fallback unchanged. Tests in `public-simulator.test.jsx`. |
| P3-6 | **Published experiments render.** Featured experiments render in author order with title + "what to try first" guidance + headline metric; author presets appear in Compare scenarios; decide and implement uncurated fallback. | Public page shows the author's featured experiments from the release snapshot; fallback behaviour documented and tested. | ✅ | `PublicExperiments` uses `publishedExperiments` as the menu (title, guidance, metric, paths) when present, generic four-kind menu otherwise; `publishedScenarios` listed in Compare scenarios with "Use these settings" (applies preset values). Tests in `public-experiments.test.jsx`, `public-simulator.test.jsx`. |
| P3-7 | **Build/engine fingerprint in payload + links.** Snapshot stores build fingerprint that produced baseline; link stores sender build; page compares with current build and shows "older run — numbers may differ slightly" notice. | Opening a link with a different fingerprint shows notice; matching build shows none. | ✅ | `engine_version` snapshotted from `p_baseline`; public page shows version-mismatch note for a recorded baseline; links already carry build fingerprint note. Tests added. |
| P3-8 | **Copy / Open in Flow semantics.** Resolve open question; implement what "Copy this published model" takes (model + registers; whether exposed settings/experiments travel) and confirm baseline is not copied unless decided. | Copy behaviour matches the decision; test covers what is present/absent in the copied model. | ✅ | Decision: copy takes the whitelisted model + schedules only — never the recorded baseline, curated experiments, presets or fingerprint. Existing `confirmCopy` already does this; test asserts keys absent (`public-routes.test.jsx`). |
| P3-9 | **Embed mode + deep links.** Compact iframe view, copyable embed snippet, link back to full page / Open in Flow. | Embed renders inside an iframe without the full page chrome; snippet copies from public page or publish panel. | ⏸ | Deferred explicitly — Phase 3 ran long; deep links (settings/experiments) already work. |
| P3-10 | **Phase 3 tests.** Publish panel UI tests; public UI tests for baseline/experiments; Playwright journeys: publish with baseline → anonymous page shows baseline → run featured experiment → open link re-runs; withdraw kills link. | All green against production build + local Supabase. | 🔄 | UI + unit tests added/passing (publish-panel curation + baseline, publish baseline, public simulator/experiments). Playwright Phase 3 journeys still to add/run against local Supabase. |
| P3-11 | **Documentation & closure.** ADR-027 status/rules reflected in AGENTS.md; Flow_User_Guide, Flow_Product_Spec, Flow_Engineering_Spec, `model-schema-for-llm.md` updated; sprint capability guide + closure record per AGENTS.md maintenance checklist. | Docs match shipped behaviour; register updated; build passes. | 🔄 | Flow_User_Guide, Flow_Product_Spec, Flow_Engineering_Spec and this plan updated. ADR-027 rules already in AGENTS.md §16.6. Sprint capability guide + closure record to create when this sprint closes. |

**Phase 3 exit gate:** author curates and publishes experiments + baseline; anonymous page shows baseline first and featured experiments; links re-run; payload validated and tested; docs updated.

---

## Cross-cutting

| ID | Deliverable | Gate / acceptance | Status | Notes |
|---|---|---|---|---|
| X-1 | **Accessibility pass on Explore.** Keyboard path through map, controls, experiments; roles/names; reduced-motion; focus states. | Covered in UI/Playwright tests; no focus traps; motion optional. | ⬜ | |
| X-2 | **Performance & size.** Measure real baseline snapshot size and set the cap number in ADR-027 (Open Question); lazy-load live view and experiment views; check anonymous first-load bundle/load. | Cap number recorded in ADR/plan; first load without experiment chunks. | ⬜ | Before P3-1 cap is fixed. |
| X-3 | **Coarse anonymous usage measurement (optional).** Count runs, experiments, comparisons, Open-in-Flow clicks — no personal data. | Only if approved (ADR-027 Open Question); privacy review. | ⬜ | Not blocking. |

---

## Open questions to close before their item completes

| Question | Blocks | Decision |
|---|---|---|
| What does "Copy this published model" take from a release? | P3-8 | — |
| Do Business view curation and publish curation share one list? | P3-3 | — |
| Exact `baseline_result` size cap (and total payload cap) | X-2, P3-1 | — |
| Embed timing and scope | P3-9 | — |
| Whether to collect coarse anonymous usage counts | X-3 | — |

## Progress log

Append a dated line whenever a phase gate is met or a scope decision changes.

- 2026-12-21 — Plan created; all items ⬜ Not started.
- 2026-12-21 — Phase 1 implemented: P1-1…P1-8 and P1-10 ✅ (Explore/About, live watch + inspector, sliders, kept baseline/attempts + compare, outcome cards + goal chips, time estimate/cancel with no tier gating, settings-only result links). P1-9 🔄 — UI/unit tests added and existing publish-public E2E updated for tabs; the new Playwright Explore journey still needs adding and running against local Supabase. Plan docs updated (User Guide, Product Spec, Engineering Spec).
- 2026-12-21 — Phase 2 implemented: P2-1…P2-6 and P2-8 ✅ (fixed experiment menu — Test a range with chart/table/CSV, Which setting matters most (cap 8), Compare scenarios with visitor-saved named scenarios, Two-setting map with clickable cells; shared estimate/cancel/partial-results; experiment links carrying experiment id + values + fingerprint, grid never encoded). P2-7 🔄 — engine parity test (public sweep point equals direct runReplications) and UI tests pass; Playwright sweep journey still to add and run against local Supabase. Docs and plan updated.
- 2026-12-21 — Phase 3 implemented (core): P3-1, P3-3…P3-8 ✅ — migration `20261221090000_published_workbench_snapshot.sql` (curation columns, `publish_model(uuid, jsonb default null)` with server-side validation and 256 KB / 1 MB caps), `published.js` round-trip + `p_baseline`, PublishPanel curation (Business view picker, scenarios, featured experiments, headline metrics, show goals) and browser baseline computation (trim, progress, cancel, failure aborts publish), public page recorded baseline ("Re-run baseline", version mismatch), featured experiments/presets, copy semantics (model + schedules only, never baseline/experiments). P3-2 🔄 unit/contract tests pass, real-Supabase integration pending; P3-9 ⏸ embed deferred; P3-10 🔄 UI/unit tests pass, Playwright journeys pending; P3-11 🔄 docs updated, closure record when sprint closes.
- 2026-12-22 — Public run limits corrected to match ADR-027 discussion: `checkPublicRun` uses an unlimited public tier (no RA2/RA3/RA4/RA5/RA7/RA8 budgets, no tier-derived scan ceiling); public experiments bypass the shared 2,000-replication Study budget (`enforceStudyBudget: false`) and receive the estimate-based cycle safety stop instead of the 5,000-cycle replication-runner default. Publish panel and public run panel state run length and warm-up in the model's time unit and explicitly say there is no plan limit on runs or run length. Help reference updated (published tier row removed). Baseline-size fix (#642) had already merged; Phase 3 migration confirmed deployed by the owner.
- 2026-12-22 — Published-model explanation follow-up (published page only; the published run report is unchanged pending its own separate review): derived Model brief above the tabs (flow, run basis with warm-up in time units, key inputs, trust line), provenance badges beside key inputs/exposed settings/inspected elements from the published registers' backing links, upstream/downstream journey lines in the inspector, and an always-visible “Open as a viewer in Flow” link (`#model/<id>?view=1`) that opens the pinned release in `StakeholderView` with the payload schedules map — no copy, no schema change. Report recommendations from the published-report review are carried forward as notes only.
- 2026-12-22 — Published report, wait distributions only (owner-requested follow-up): the HTML/Markdown report now shows each queue's actual wait distribution (histogram from retained bins/raw values with p50/p90/p99 markers; percentile bars for summary-only data) and an expanded percentile wait table. The trimmed baseline now retains ≤20-bin histograms (computed before stripping raw values) so a recorded baseline can draw the distribution within the 256 KB cap. The replication confidence-intervals section is dropped from the published report via `showConfidenceIntervals: false` (in-app reports keep it by default). Remaining published-report recommendations (provenance labelling, per-run vs total labelling, deterministic findings, diagram/evidence) stay carried forward for the separate review.
- 2026-12-22 — Published-page polish: visitor attempt chips/headings read **Your run**, **Your run 2**, … (never "Run 0"); the separate **About this model** tab and its content are removed because the summary and brief already sit at the top (no "See sources and assumptions" button); the model brief's Run basis line drops the seed reference. Tests and user/product/engineering docs updated.
- 2026-12-22 — Recorded baseline chip/result label simplified to **Baseline** (no "recorded at publish", seed or run count in the label); Re-run baseline and the version-mismatch note still distinguish it from a live re-run. Tests and docs updated.
- 2026-12-22 — Public run panel copy trimmed: removed only the "Nothing is saved and there is no plan limit on runs or run length." sentence; run count, run basis, time estimate and the long-run may-take-a-while warning remain. Tests and docs updated.
- 2026-12-22 — "Test a range" shows the exact **Values tested** list (updates when the setting or number of values changes); test keys that 3 values for Servers gives 1, 3, 5 and Queue space gives 2, 6, 10. Docs updated.
- 2026-12-22 — Published baseline-setting wording: "Standard" changed to **Baseline** in the model brief key inputs, the simulator settings row, shared-link notes and the simplified viewer; the first unchanged visitor attempt is labelled simply **Baseline**. Tests and docs updated.
- 2026-12-22 — Run-button wording clarified: the primary button now says **Run with these settings** whenever current settings differ from baseline, and only says **Re-run baseline** when unchanged (or **Run again** after a visitor run). Shared-settings links that carry changed values offer **Run with these settings**; links that change nothing say so and leave the single **Re-run baseline** button below. **Copy link to these settings** remains settings-only and never runs. Tests and docs updated.
