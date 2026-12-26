# simmodlr — Engineering Specification

## AI collaborator notes contract

The shared schema generation protocol, prompt-pack starter prompt and MCP
workflow instruct AI authors to maintain the existing `model_json.notes` string.
Bare model responses use `notes`, model-builder responses use `proposedModel.notes`,
and schema response envelopes use `model.notes`. Envelope-level `notes` is reply
guidance and does not populate persisted Notes. MCP edits include a `set` change
at path `notes` alongside meaningful model changes; saves include notes inside
the model. Existing persistence, import/export and Notes UI are reused without
new schema fields. Guidance requires preserving collaborator text, documenting
only checks actually performed, and treating structured data as authoritative.
The server does not fabricate notes or require edits during read-only analysis.

## Published releases

The publication boundary is `src/db/published.js`. Owner settings remain under
model-owner RLS. `publish_model(uuid)` checks the authenticated model owner and
pins a version belonging to that model, then writes the public model, metadata,
curated parameters and timetable rows into `published_models.public_payload`
in one transaction. `get_published_model(uuid)` and the public gallery read only
that snapshot while the row is published. They do not fall back to live data.
Both migrations and deployment checks are documented in `supabase/migrations/README.md`.

The anonymous simulator reuses parameter resolution, sweep-value application,
the replication worker, batch summaries and report generation. It runs on
`checkPublicRun()` (ADR-027): no plan/tier budget gates a public run or a
public experiment — only model errors and an impossible run length block it.
There is no limit on the number of runs or the run length, and no tier-derived
scan ceiling; the only stops are the estimate-based engine cycle safety stop
and the visitor cancelling. Public experiments pass `enforceStudyBudget:
false` so the shared in-app Study budget cannot gate them either. The page
states the run count and run basis, and shows a time estimate from
`estimatePublicRun()` (with a may-take-a-while warning for long runs). Complexity
estimation uses the visitor's actual patched model. Closing the simulator
cancels its worker. Public report generation sets `includeAi: false`; other
report callers retain the existing default. `published_models.public_payload` is still assembled only from the
explicit field list (ADR-025); Phase 1 needs no payload change.

Results links (`src/ui/public/resultLinks.js`) carry settings only: exposed
parameter values keyed by parameter path, an experiment id when present, and the
build fingerprint (`VITE_APP_VERSION`). They never carry results, a grid, the
seed or UI state. On open, values are clamped to the release's bounds and
unknown paths are dropped and reported; opening never auto-runs. `App.jsx`
accepts a query on the `#/published/<id>` route for this. The public page is a
single working surface (no About tab), with the model brief above the
simulator; visitor attempts are labelled **Your run**, **Your run 2**, …;
"Watch it run" (`PublicLiveRun.jsx`) drives the
existing engine with `collectTrace: false`, one illustrative replication, and
respects reduced-motion by starting paused. Element inspection lives in
`PublicElementInspector.jsx`; outcome cards, baseline-vs-attempt comparison
and goal chips in `publicOutcomes.js`; kept attempts are in-memory only.

Phase 2 adds the fixed experiment menu. `src/engine/published-experiments.js`
(pure) derives a sweep range/bounds from an exposed parameter (author min/max,
or derived around the current value; integer settings are rounded and capacity
floors respected), ranks one-at-a-time sensitivity rows, counts experiment runs,
formats experiment-link ids (`range:<path>`, `map:<pathA>|<pathB>`,
`sensitivity`, `scenarios`) and builds the range CSV. `PublicExperiments.jsx`
drives the existing `runSweep` / `run2DSweep` runners with the release's locked
run settings and `collectTimeSeries: false`; each experiment shows a time
estimate (`estimatePublicRun`, per-replication scans × runs), supports cancel
and keeps partial results (`onPointComplete`). Scenarios are visitor-saved
references to recorded attempts in session state — nothing persisted. Links
carry the experiment id only; the grid is re-derived from the release on open,
and opening never auto-runs. `buildScenarioComparison()` in `publicOutcomes.js`
builds the multi-column scenario table.

Phase 3 adds the authored release snapshot
(`supabase/migrations/20261221090000_published_workbench_snapshot.sql`):
`published_models` gains owner-editable `published_scenarios`,
`published_experiments`, `headline_metrics` and `show_goals` columns, and
`publish_model(uuid, jsonb default null)` takes the browser-computed baseline
as `p_baseline`. The function validates every curated field server-side —
allowlisted experiment kinds and outcome metrics, paths restricted to the
exposed settings, scenario values inside exposed min/max, count and text-length
caps, baseline shape, 256 KB baseline cap and 1 MB payload cap — strips
`engine_version` out of `baseline_result`, and adds these fields to the
explicit payload list. `src/db/published.js` round-trips the curation settings
and passes `p_baseline` only when a baseline is supplied. The baseline itself
is computed in the owner's browser by `src/ui/public/publishBaseline.js`
(`runReplications` with the release defaults, trimmed to summary aggregates,
CIs, goals, tables and 150-grid series; chart series dropped first; error above
the cap), driven from `PublishPanel` with progress/cancel before
`savePublishedSettings`/`publishModel`. The public page (`PublicSimulator`,
`PublicExperiments`) reads `baseline_result` as a recorded baseline attempt
("Re-run baseline"), notes an `engine_version` mismatch, orders outcome cards
by `headline_metrics`, hides goals when `show_goals` is false, renders
`published_experiments` as the featured experiment tabs in author order with
guidance and chosen settings, and lists `published_scenarios` as presets in
Compare scenarios whose "Use these settings" fills the visitor's settings
(`applyAuthorPreset`). Copying a published model (`App.jsx` `confirmCopy`)
takes the whitelisted model and schedules only — never the baseline,
experiments or presets.

The published page also carries a derived **model brief**
(`src/ui/public/PublicModelBrief.jsx`, no payload change): flow summary,
key inputs (exposed settings, arrivals, services, server capacities and
queue capacities with plain-English distribution descriptions via
`formatDistributionDescription`), the run basis in time units
(`formatRunBasis`, including warm-up), and a trust line from the existing
coverage summary. Provenance badges (`ProvenanceBadge`) show Evidenced /
Assumption only / Contested assumption beside key inputs, exposed settings
and inspected elements, resolved from the published registers' backing links
with `buildBackableUnits` + `backingStatus` (parameter-level where the link
names a parameter, element-wide otherwise); they render only when a register
was published. The element inspector prepends upstream/downstream labels
attached by `PublicDiagram` from graph edges. An always-visible
**Open as a viewer in Flow** link (`#model/<id>?view=1`) opens the pinned
release in the simplified `StakeholderView` without a copy: `App.jsx`
detects the view flag (persisted across sign-in via session storage), fetches
the published payload, constructs the viewer model from it, and passes the
payload's schedules map (`buildPublishedSchedulesMap`) into `StakeholderView`
via its optional `schedulesMap` prop so the viewer never reads the owner's
`model_schedules` rows.

**Version:** 7.6.0  
**Date:** 2026-10-29  
**Note:** package.json version is 0.9.0-Beta; this document uses an internal engineering version number.  
**Sprint baseline:** Sprint 99  
**Status:** Living document — updated at end of each sprint  
**Audience:** Engineering team, technical contributors, platform integrators

---

## Contents

1. [System Architecture](#1-system-architecture)
2. [Data Models and Schema](#2-data-models-and-schema)
3. [API and Interface Design](#3-api-and-interface-design)
4. [Security and Performance](#4-security-and-performance)
5. [Development Workflow](#5-development-workflow)
6. [Architectural Decision Records](#6-architectural-decision-records)
7. [Non-Negotiable Invariants](#7-non-negotiable-invariants)

---

## 1. System Architecture

### 1.1 Overview

simmodlr is a single-page application with a pure-JavaScript simulation engine, a React frontend, and a Supabase (PostgreSQL) backend. The engine has zero runtime dependencies on React or the DOM: it can execute in the browser main thread, a Web Worker, or Node.js without modification.

```
┌─────────────────────────────────────────────────────────────┐
│                        Browser                              │
│                                                             │
│  ┌───────────────────────────────────────────────────────┐  │
│  │                   React UI (Vite/ESM)                 │  │
│  │  ModelLibrary → ModelDetail (Describe/Design/Run/     │  │
│  │  Results) → Visual Designer → Execute Canvas          │  │
│  │  → Results Workspace → Reports → Sharing              │  │
│  └───────────────────────────┬───────────────────────────┘  │
│                              │ buildEngine()                │
│  ┌───────────────────────────▼───────────────────────────┐  │
│  │              src/engine/ (pure JS)                    │  │
│  │  index.js → phases.js → macros.js → entities.js      │  │
│  │  conditions.js → distributions.js → validation.js    │  │
│  └───────────────────────────────────────────────────────┘  │
│                                                             │
│  ┌───────────────────────────────────────────────────────┐  │
│  │    Web Workers (persistent replication pool)          │  │
│  │  INIT_RUN: model sent once per worker                │  │
│  │  RUN_REPLICATION: {seed, replicationIndex} only      │  │
│  │  buildEngine() → runAll() → compact result           │  │
│  └───────────────────────────────────────────────────────┘  │
└───────────────┬─────────────────────────────────────────────┘
                │ HTTPS / Supabase JS client
┌───────────────▼─────────────────────────────────────────────┐
│                    Supabase (PostgreSQL)                     │
│  des_models  simulation_runs  model_schedules               │
│  model_versions  user_settings  platform_config             │
│  feedback  profiles  share_links  sweeps  experiments       │
│                                                             │
│  Auth: Supabase Auth (JWT, magic link, email+password)      │
│  RLS: row_level_security on all tables (owner_id filter)    │
│  Edge Functions: llm-proxy  notify-new-signup               │
└─────────────────────────────────────────────────────────────┘
```

### 1.2 Technology stack

| Layer | Technology | Version | Notes |
|-------|-----------|---------|-------|
| Build tool | Vite | 5.4.0 | ESM throughout |
| Frontend framework | React | 18.3.1 | Functional components only |
| Language | JavaScript/JSX + incremental TypeScript | — | ADR-009: TypeScript at schema/domain boundaries only |
| Styling | Inline style objects | — | Tokens in `src/ui/shared/tokens.js`; no CSS framework |
| Visual canvas | @xyflow/react | 12.10.2 | Visual Designer and Execute canvas |
| DAG layout | @dagrejs/dagre | 3.0.0 | Sugiyama/network-simplex |
| Database / auth | Supabase JS | 2.45.0 | PostgreSQL backend |
| Test runner | Vitest | 1.6.0 | Node environment (engine) + jsdom (UI) |
| Report generation | html2canvas, xlsx | — | HTML/Markdown dual-format output |

**Dependency constraint.** The dependency list is intentional and minimal. No new packages may be added without an ADR. Four moderate CVEs in Vite/Vitest are tracked but deferred pending Vite 8 readiness.

### 1.3 Three-layer separation

All code lives in one of three layers. Cross-layer calls must follow the rules below.

```
src/engine/   ← Pure JavaScript. No React import. No DOM access. No Supabase.
src/ui/       ← React components. Calls engine via buildEngine() only.
              ← Calls database via src/db/ only. No direct Supabase queries.
src/db/       ← Supabase CRUD wrappers. User-scoped queries. RLS enforced.
```

**src/engine/ modules:**

| File | Responsibility |
|------|---------------|
| `index.js` | `buildEngine()` factory, FEL management, run orchestration; module-level WeakMap caches resolved `runtimeModel` across reps |
| `phases.js` | Phase A (clock advance), Phase B (B-Event fire), Phase C (C-scan with restart rule) |
| `macros.js` | 24 effect macros: ARRIVE, ASSIGN, BATCH, CANCEL, COMPLETE, COSEIZE, COST, DELAY, DRAIN, FAIL, FILL, FINISH, MATCH, PREEMPT, RELEASE, RELEASE_COSEIZED, RENEGE, RENEGE_OLDEST, REPAIR, ROUND_ROBIN, SET, SET_ATTR, SPLIT, UNBATCH |
| `entities.js` | Entity lifecycle, queue discipline sort functions, server pool management, `_busyStart`/`_busyTime` utilisation tracking. `attemptQueueJoin(entity, queueName, clock, ctx, opts)` is the single centralized join function — called from every queue-join site (ARRIVE, RELEASE, BATCH/UNBATCH/SPLIT, conditional/probabilistic routing, loop-guard exit, preemption re-queue) and enforces balking (F11.2), capacity/overflow (F11.1/F11.3, recursing through `overflowDestination` chains with a `visitedQueues` cycle guard), and queue-level auto-reneging (`renegeDist`) uniformly regardless of how the entity reaches the queue. |
| `preemptAssign.js` | `ASSIGN(Queue, ServerType, PREEMPT[, Criterion][, Policy][, MAX:n][, MINSERVICE:t])` preempt-and-assign (Sprint 99): option parser (`parsePreemptOptions`, shared with V81), rank/victim selection, interrupt + hand-over in one firing. See §3.1.0b |
| `distributions.js` | Sampler registry, seeded RNG (mulberry32), all 14 distribution types |
| `conditions.js` | Safe predicate evaluator — no `eval`, no `new Function` |
| `validation.js` | V1–V70 (V7 unused); 79 distinct rules including named V-SKILL-*/V-CAL-*/V-SLOT-* rules, pre-run gate |
| `schedule-pattern.js` | `expandWeeklyPatternToEvents()`, `getPatternInitialCapacity()`, `parseHHMM()`, `timeToSimMin()`, `periodLabel()` weekly schedule pattern engine (Sprint 86) |
| `statistics.js` | CI, batch means, ANOVA, Tukey HSD, Welch test; exports `summarizeEntitySummary` used by engine and persistence |
| `replication-runner.js` | Persistent worker pool (`createReplicationPool`), INIT_RUN protocol, compact per-rep payload |
| `worker.js` | Web Worker entry point — receives INIT_RUN once, then RUN_REPLICATION per rep |
| `run-admission.js` | Tier-based run limits (Free/Standard/Pro) enforced before any run |
| `adaptive-batch.js` | Adaptive replication logic for Simulation Assistant Optimise panel |
| `sweep-runner.js` | Parametric sweep execution |
| `sweep-params.js` | Sweep parameter space |
| `complexity-estimator.js` | Pre-run complexity estimate |
| `public-api.js` | Public engine API |
| `clockUtils.js` | Clock utilities |
| `queue-refs.js` | Queue reference helpers |
| `progress-contract.js` | Progress reporting contract |
| `distribution-fitting.js` | Distribution fitting utilities |
| `templates.js` | Model templates |
| `adapters/` | Real-time data sources: RestAdapter, ScheduleFeedAdapter, ActualsStreamAdapter |
| `adapters/OpenSkyAdapter.js` | OpenSky real-time flight data adapter |
| `adapters/mockAdapter.js` | Mock adapter for testing |
| `simpy-export.js` | Pure-function SimPy Python export (Sprint 80). No React, no DOM, no Supabase. Generates `RUN_MODE`-aware scripts with enriched `Stats` class (Sprint 85). See §3.7 for API and design. |
| `simpy-runner-worker.js` | Pyodide Web Worker entry point (Sprint 85). Loads CPython-in-WASM from CDN, installs SimPy via `micropip`, captures JSONL stdout, streams `{type:"rep"}` / `{type:"summary"}` messages back via `postMessage`. Module worker (`type:"module"`). |
| `ui/results/healthFlags.js` | `evaluateResultsHealth()` — deterministic post-run flag evaluation across 13 codes (H1–H13); `evaluateLiveHealth()` — lightweight per-step live flag evaluation for 7 codes (L1–L7) |

### 1.4 Three-Phase execution loop

```javascript
// Pseudocode — see src/engine/phases.js for authoritative implementation
while (fel.length > 0 && !terminationMet(state)) {

  // Phase A: advance clock
  T_now = fel[0].scheduledTime;
  state.clock = T_now;

  // Phase B: fire all B-Events due at T_now (deterministic, ordered)
  const due = fel.filter(e => Math.abs(e.scheduledTime - T_now) < EPSILON);
  for (const ev of due) {
    fireBEvent(ev, state);          // applies macro sequence, re-schedules
    collectTimeSeries(state, T_now);
  }

  // Phase C: iterative conditional scan with restart rule
  let anyFired = true;
  while (anyFired) {
    anyFired = false;
    for (const ce of sortByPriority(model.cEvents)) {   // ascending priority
      if (evaluateCondition(ce.predicate, state)) {
        fireCEvent(ce, state);
        anyFired = true;
        break;                      // ← RESTART from Priority 1 — non-negotiable
      }
    }
    if (++cPasses > MAX_C_PASSES) { warnTruncation(); break; }
  }
}
```

**Critical invariants enforced in code:**

| Invariant | Location |
|-----------|---------|
| C-scan restarts from highest priority after any C-Event fires | `phases.js:firePhaseC()` |
| Phase B completes fully before Phase C begins | `phases.js:runCycle()` |
| All sampling uses `state.rng` (mulberry32), never `Math.random()` | `distributions.js` sampler registry |
| Predicates are evaluated by a safe parser, not `eval` | `conditions.js:evaluateCondition()` |
| V38: RELEASE before COMPLETE in same B-Event → warning | `validation.js:checkV38()` |
| A completion scheduled for service that was later interrupted never fires (service epoch, Sprint 99) | `entities.js:noteServiceInterrupted()`, `phases.js:fireBEvent()` |

---

## 2. Data Models and Schema

### 2.1 model_json (canonical model representation)

All three authoring modes write to the same `model_json` object. It is stored as JSONB in the `models` table and passed directly to `buildEngine()`.

```typescript
interface ModelJson {
  model_json_version: "4";
  timeUnit: "minutes" | "hours" | "seconds" | "days";
  epoch?: string;                       // ISO 8601 real-world anchor for schedule-based models

  entityTypes: EntityType[];
  queues: Queue[];
  bEvents: BEvent[];
  cEvents: CEvent[];
  stateVariables: StateVariable[];
  containerTypes: ContainerType[];
  distances?: DistanceType[];           // undirected queue-pair distances, consumed by the Distance distribution type
  dataSources: DataSource[];
  sections?: Section[];                 // named groupings for authoring/visualisation (engine-agnostic)

  experimentDefaults: {
    replications: number;
    warmupPeriod: number;
    maxSimTime: number;
    terminationCondition?: string;      // predicate expression string
    purgePeriod?: { enabled: boolean }; // let entities in progress finish after maxSimTime
  };

  graph?: GraphMetadata;                // @xyflow/react layout (ADR-010)
  performanceGoals?: PerformanceGoal[];
}

interface Section {
  id: string;
  name: string;
  color: string;                        // CSS hex colour
  memberIds: string[];                  // queue/entityType/bEvent/cEvent IDs
  entryQueues: string[];                // subset of memberIds — queues where entities arrive from other sections
  exitQueues: string[];                 // subset of memberIds — queues where entities leave to other sections
}

interface DistanceType {
  id: string;                           // registry/CRUD identity only — not a distribution argument
  fromQueue: string;                    // queue name (V69)
  toQueue: string;                      // queue name (V69); must differ from fromQueue
  distance: number;                     // > 0 (V69); undirected — one entry covers both directions
}
```

#### EntityType

```typescript
interface EntityType {
  id: string;                           // UUID
  name: string;                         // must be unique (V1)
  role: "customer" | "resource" | "document" | string;
  count?: number;                       // server only; static capacity (V19), overridden by shiftSchedule
  arrivalSource?: string;               // B-Event id that creates this entity
  attributes: Attribute[];
  shiftSchedule?: ShiftPeriod[];        // time-varying capacity (V14–V15)
  shiftBehavior?: "delay" | "preempt" | "suspend";  // shift-change handling (Sprint 84)
  schedulePattern?: SchedulePattern;    // weekly repeating capacity pattern (Sprint 86)
  mtbfDist?: string;                    // failure distribution name (V36–V37)
  mtbfDistParams?: Record<string, string>;
  mttrDist?: string;
  mttrDistParams?: Record<string, string>;
  failureScope?: "unit" | "pool";
}

interface Attribute {
  name: string;
  valueType: "number" | "string" | "boolean";
  defaultValue: number | string | boolean;  // must match valueType (V3)
  mutable: boolean;
}

interface ShiftPeriod {
  time?: string | number;               // clock time for time-based shifts
  capacity: number | string;
  when?: PredicateNode;                 // condition-triggered shift (alternative to time)
}

interface SchedulePattern {
  type: "weekly";
  defaultCapacity: number;              // off-shift capacity
  periods: WeeklyPeriod[];              // repeating weekly periods
  exceptions?: DateException[];         // date-specific overrides
}

interface WeeklyPeriod {
  dayOfWeek: number;                    // 1=Mon … 7=Sun
  start: string;                        // "HH:mm" (24h)
  end: string;                          // "HH:mm" (24h)
  capacity: number;
}

interface DateException {
  date: string;                         // ISO date "YYYY-MM-DD"
  label?: string;                       // optional human-readable label
  periods: WeeklyPeriod[];              // same shape as WeeklyPeriod
}
```

#### Queue

```typescript
interface Queue {
  id: string;
  name: string;
  discipline: "FIFO" | "LIFO" | "PRIORITY" | "SPT" | "EDD" | `PRIORITY(${string})`;
  capacity?: number;                    // undefined = infinite
  overflowDestination?: string;         // queue name to reroute to when full/balked; recursively re-checked (V46 guards cycles)
  balkProbability?: number;             // ∈ [0, 1] (V21); checked on every join (ARRIVE, RELEASE, routing, batch/split, preemption)
  balkCondition?: PredicateNode;        // checked on every join, same scope as balkProbability
  renegeDist?: string;                  // distribution name; auto-schedules a patience timer on join, no RENEGE(ctx) B-event needed
  renegeDistParams?: Record<string, string>;
}
```

#### BEvent

```typescript
interface BEvent {
  id: string;
  name: string;
  effects: Effect[];                    // ordered macro sequence
  schedules: ScheduleRef[];             // references to model_schedules rows (ADR-016)
}

interface ScheduleRef {
  scheduleRef: string;                  // UUID → model_schedules.id
  entityType?: string;
  distribution?: DistributionSpec;
}
```

#### CEvent

```typescript
interface CEvent {
  id: string;
  name: string;
  priority: number;                     // lower = higher priority; scan order
  predicate: PredicateNode;             // evaluated by conditions.js safe evaluator
  effects: Effect[];
  cSchedules?: ConditionalSchedule[];   // attribute-conditional service times (ADR-007)
}
```

#### Distribution types

| Type | Parameters | Notes |
|------|-----------|-------|
| `Exponential` | `mean` | Memoryless inter-arrival |
| `Uniform` | `min`, `max` | |
| `Normal` | `mean`, `std` | Clamped to ≥ 0 |
| `Triangular` | `min`, `mode`, `max` | |
| `Fixed` | `value` | Deterministic |
| `Lognormal` | `logMean`, `logStdDev` | Always positive, no clamping; recommended for right-skewed durations (repair times, long-tail tasks). Mean = exp(logMean + logStdDev²/2) |
| `Erlang` | `k`, `mean` | k-stage exponential |
| `Empirical` | `values[]` | Inline or CSV-imported |
| `Piecewise` | `periods[]` | Time-varying; clock-aware selection |
| `ServerAttr` | `attributeName` | Reads attribute from the serving resource |
| `EntityAttr` | `attributeName` | Reads attribute from the arriving entity |
| `Categorical` | `options[]` | Weighted random selection from option values (string, number, boolean or null) — for entity attributes only, never durations |
| `Schedule` | `scheduleRef` | Planned absolute times from `model_schedules` |
| `Distance` | `from, to, speedAttr, speedSource` | Duration = declared `distances[]` entry ÷ a speed attribute read from the matched server or arriving entity. Resolved in `phases.js`'s cSchedules loop (not `sample()`), same as `ServerAttr`/`EntityAttr`. Meaningful only on a C-event's `cSchedules`. |

All distributions sample via `state.rng` (mulberry32 seeded PRNG). No distribution calls `Math.random()`.

#### perResource summary (health flags)

The `summary.perResource[name]` object, returned by `getSummary()`, includes these fields consumed by the health flag evaluators in `src/ui/results/healthFlags.js`:

| Field | Type | Description |
|-------|------|-------------|
| `utilisation` | `number` | Fraction of elapsed time the resource was busy (0–1) |
| `starvationTime` | `number` | Average idle-while-queued time per server of this type |
| `starvationPct` | `number` | Fraction of elapsed time the resource was idle with work queued (0–1) |
| `maxStarvationDuration` | `number \| null` | Longest continuous idle period for any server of this type (Sprint 88) |
| `maxSustainedHighUtil` | `number \| null` | Longest continuous period where utilisation ≥ 90% (Sprint 88) |
| `maxSustainedZeroUtil` | `number \| null` | Longest continuous period where utilisation was 0% while system was active (Sprint 88) |

For server types with a `schedulePattern`, `getSummary()` additionally emits:

| Field | Type | Description |
|-------|------|-------------|
| `perShiftUtil` | `PerShiftUtil[]` | Per-shift utilisation breakdown for each distinct (label, capacity) segment active after warm-up: busy server-time in the period ÷ (period length × planned capacity). A service that spans a shift change is split between the periods; `completions` counts services that finished in the period |
| `calendarUtilisation` | `number` | Busy time as a fraction of open-hours-only capacity-time (`Σ busyTime / Σ period.elapsed × period.capacity`, aggregated from `perShiftUtil`), rather than `utilisation`'s wall-clock-elapsed × current-headcount denominator. `resolveScopedGoalValue`/reports/health-flag consumers prefer this over `utilisation` when present (`?? utilisation` fallback) so a resource that opens/closes daily isn't scored against 24/7 availability. |
| `scheduleAdherence` | `number \| null` | Fraction of shift-change events that fired within tolerance of their scheduled time (0–1); null when no weekly pattern is configured |

Where `PerShiftUtil` has shape `{ label, capacity, elapsed, completions, busyTime, utilisation }`.

These fields are used by H1 (utilisation thresholds), H5 (starvation), and H9 (continuous starvation exceeding 2× mean service time) health flag codes, as well as L1/L2/L5 live flags.

### 2.2 Supabase schema

The authoritative source of truth for schema details is the migration files under `supabase/migrations/`.

```sql
-- User models (actual table name: des_models)
CREATE TABLE des_models (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT NOT NULL,
  description     TEXT,
  owner_id        UUID REFERENCES auth.users NOT NULL,
  visibility      TEXT DEFAULT 'private',   -- 'private' | 'public' (replaces is_public BOOLEAN)
  access          JSONB DEFAULT '{}',        -- per-user access grants: { "<userId>": "viewer"|"editor" }
  entity_types    JSONB NOT NULL DEFAULT '[]',
  state_variables JSONB NOT NULL DEFAULT '[]',
  b_events        JSONB NOT NULL DEFAULT '[]',
  c_events        JSONB NOT NULL DEFAULT '[]',
  queues          JSONB NOT NULL DEFAULT '[]',
  goals           JSONB NOT NULL DEFAULT '[]',
  tags            TEXT[],                    -- user-defined tags; surfaced as filterable chips in the Model Library
  model_json      JSONB,                     -- supplementary fields: graph, experimentDefaults, dataSources
  latest_version  INTEGER DEFAULT 0,
  parent_model_id UUID REFERENCES des_models(id),
  created_at      TIMESTAMPTZ DEFAULT now(),
  updated_at      TIMESTAMPTZ DEFAULT now()
);

-- Simulation run results (actual table name: simulation_runs, uses flat denormalised columns)
CREATE TABLE simulation_runs (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id             UUID REFERENCES des_models NOT NULL,
  run_by               UUID REFERENCES auth.users NOT NULL,
  ran_at               TIMESTAMPTZ DEFAULT now(),
  replications         INTEGER,
  max_simulation_time  REAL,
  warmup_period        REAL,
  seed                 BIGINT,
  total_arrived        INTEGER DEFAULT 0,
  total_served         INTEGER DEFAULT 0,
  total_reneged        INTEGER DEFAULT 0,
  avg_wait_time        REAL,
  avg_service_time     REAL,
  renege_rate          REAL DEFAULT 0,
  duration_ms          INTEGER,
  run_label            TEXT,
  tags                 TEXT[] NOT NULL DEFAULT '{}',
  archived             BOOLEAN NOT NULL DEFAULT false,
  results_json         JSONB,               -- aggregated KPIs, CI, replication summaries
  ai_insights          JSONB,
  version_id           UUID REFERENCES model_versions(id),
  -- Provenance columns (immutable after insert — enforced by trigger)
  model_snapshot       JSONB,
  engine_version       TEXT,
  prng_algorithm       TEXT DEFAULT 'mulberry32',
  base_seed            BIGINT,
  narrative_text       TEXT,
  model_description_text TEXT
);

-- Timetable data (ADR-016 — separated from model_json)
CREATE TABLE model_schedules (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id      UUID REFERENCES des_models NOT NULL,
  name          TEXT NOT NULL,
  description   TEXT,
  schedule_json JSONB NOT NULL,  -- entries: [{ eventId, rows: [{time, entityType, attributes}] }]
  is_default    BOOLEAN DEFAULT FALSE,
  created_by    UUID REFERENCES auth.users,
  created_at    TIMESTAMPTZ DEFAULT now(),
  updated_at    TIMESTAMPTZ DEFAULT now()
);

-- Explicit model version milestones (ADR-015)
CREATE TABLE model_versions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id      UUID REFERENCES des_models NOT NULL,
  version       INTEGER NOT NULL,            -- sequential integer (not version_label)
  name          TEXT,
  notes         TEXT,
  model_json    JSONB NOT NULL,              -- snapshot (not model_snapshot)
  is_structural BOOLEAN DEFAULT true,
  created_at    TIMESTAMPTZ DEFAULT now(),
  created_by    UUID REFERENCES auth.users,
  UNIQUE(model_id, version)
);

-- User feedback
CREATE TABLE feedback (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID REFERENCES auth.users,  -- nullable (anonymous)
  category      TEXT NOT NULL,
  message       TEXT NOT NULL,
  app_version   TEXT,
  page_context  TEXT,
  user_agent    TEXT,
  account_email TEXT,
  reply_email   TEXT,
  status        TEXT DEFAULT 'new',
  created_at    TIMESTAMPTZ DEFAULT now()
);

-- Additional tables: share_links, sweeps, experiments, user_settings,
--   platform_config, profiles, admin_audit_log (see supabase/migrations/).
```

Row-Level Security is enabled on all tables. Models filter by `owner_id = auth.uid()`. Access-controlled models use the `access` JSONB column. Public models are exposed via a read-only view.

### 2.3 State variables (runtime)

During a simulation run, the engine maintains an in-memory state object (not persisted). Key state paths:

| Path | Type | Description |
|------|------|-------------|
| `state.clock` | number | Current simulation time |
| `state.rng` | function | Seeded PRNG (mulberry32) |
| `state.entities` | Map | All active entity instances |
| `state.queues[id].items` | Entity[] | Ordered queue contents (discipline-sorted) |
| `state.resources[id].status` | "IDLE" \| "BUSY" \| "FAILED" | Resource status |
| `state.resources[id].busyCount` | number | Count of entities being served |
| `state.resources[id]._busyTime` | number | Cumulative busy time (for utilisation) |
| `state.resources[id].starvationTime` | number | Cumulative post-warmup time the server was idle with entities waiting upstream |
| `state.variables[name]` | number | User-defined state variable counters |
| `state.containers[id]` | number | Container resource level |
| `state.timeSeries` | object | Sampled time-series data per queue/resource |

---

## 3. API and Interface Design

### 3.1 buildEngine() — core engine factory

```typescript
function buildEngine(
  model: ModelJson,
  seed: number,
  warmupPeriod: number,
  maxSimTime: number,
  terminationCondition: string | null,
  maxCycles: number,
  maxCPasses: number,
  collectTimeSeries: boolean,
  options?: {
    schedulesMap?: Record<string, ScheduleRow[]>;  // ADR-016
    dataSourceValues?: Record<string, number>;     // real-time adapter bindings
    collectTrace?: boolean;     // default true; false skips trace construction in batch paths
    entityDetail?: boolean;     // default true; false returns entitySummaryCompact (aggregate only)
  }
): Engine
```

The returned `Engine` object exposes:

| Method | Returns | Description |
|--------|---------|-------------|
| `runAll()` | `RunResult` | Execute to completion. Returns full result object. |
| `step()` | `TraceEntry[]` | Advance one A→B→C cycle. Returns trace messages for step log. |
| `getSnap()` | `Snapshot` | Real-time snapshot: entity counts, queue depths, FEL size, event fires. |
| `getFelSize()` | `number` | Current Future Event List size. |

**`buildEngine()` is the only engine import allowed in UI code.** No UI component may import from `src/engine/macros.js`, `src/engine/phases.js`, or any other engine sub-module directly.

#### 3.1.0a MTBF/MTTR auto-scheduling

`makeFailureEvents(model, rng, streamRegistry)` (`index.js:326-387`) is a genuine engine-automatic feature, not a model-authoring pattern built from B-events. For every server entityType with `mtbfDist`/`mtbfDistParams` (alias: `failureDist`/`failureDistParams`) and `mttrDist`/`mttrDistParams` (alias: `repairDist`/`repairDistParams`) set, the engine internally generates FAILURE/REPAIR pseudo-events with zero B-event/C-event authoring required by the model author. `failureScope` selects the blast radius: `"unit"` (default) fails one server instance per failure event; `"pool"` fails every server of that type simultaneously. The manual `FAIL`/`REPAIR` macros remain available for explicit, scenario-triggered outages (e.g. conditional on something the auto-schedule can't express) but are a separate mechanism layered on top, not a prerequisite for MTBF/MTTR behaviour.

In both scopes MTBF is operating time: the next failure is sampled from the end of the repair, never from the previous failure. A server still failed at the end of the run contributes its open downtime and one failure to `perResource`.

#### 3.1.0a-i Queue joins, timers and placeholder events (December 2026 review)

- **Provisional joins.** `RELEASE(Server)` with no target queue, on a B-event with `routing`/`probabilisticRouting`, re-files the entity in its old queue only until the same event routes it. That join skips the old queue's balking, capacity and patience timer; the routed queue applies its own.
- **Patience timers belong to one wait.** Each join bumps `entity._waitSeq`; an auto-renege event whose stamp no longer matches is skipped.
- **Placeholder templates.** A B-event left at `scheduledTime` 9999 that another event schedules does not fire on its own at t=9999. Any other time still fires.
- **Phase C dirty filter (8+ C-events).** Besides the effect templates, the queue index records every queue, server type and terminal count that actually changed (`index.touched`), so overflow reroutes, breakdowns and repairs are seen. The filter must never change results.
- **No-op firings.** ASSIGN, COSEIZE, BATCH, MATCH, DELAY and DRAIN report a no-op when they change nothing, so lower-priority C-events still run.
- **avgWIP** integrates the count that held between events, up to the end of the run.

#### 3.1.0a-ii Time-varying arrivals, suspend and purge (December 2026 review)

- **Time-varying arrivals.** A B-event that schedules itself is an arrival process (`context.arrivalProcess`). For Exponential Piecewise and SchedulePattern periods, `sampleTimeVaryingArrival()` (`distributions.js`) draws one gap and rescales the part beyond each boundary to the next period's mean (inversion of the cumulative rate). A gap that ends inside its own period is unchanged. A closed period passes with no arrivals. Service times still use the period in force at the start.
- **Suspend.** `suspendServer()` / `resumeServer()` (`entities.js`). Idle servers go first. A busy one keeps its claim; the entity's pending completions leave the FEL with their remaining time (`_servicePaused`) and return on resume. Suspended servers are outside the headcount, so a capacity rise brings them back before creating new ones. A co-seized job resumes when all its servers are back. PREEMPT, FAIL and FINISH macros skip suspended servers; an automatic breakdown releases the entity with its remaining time.
- **Purge period.** Handled in the engine's step, so stepping, Auto Run and batches agree. Past `maxSimTime`, events whose effect has `ARRIVE` are skipped unless bound to an entity's own completion. The run ends when the in-system count is 0 or at `maxSimTime + maxPurgeTime`. Weekly shift patterns are expanded over that longer horizon.

#### 3.1.0b Interrupted service and preempt-and-assign (Sprint 99)

Every interruption of service — `PREEMPT`, `FAIL`, an automatic MTBF/MTTR breakdown, shift-close capacity retirement — goes through `noteServiceInterrupted()` (`entities.js`):

- **Service epoch.** The entity's `_serviceEpoch` is bumped. Bound completions carry the epoch they were scheduled under; `fireBEvent()` skips an event whose epoch no longer matches. The skipped event's other effects don't run and it is not counted as a firing.
- **Stage records.** Service delivered before the interruption is kept as a segment. `buildStageRecord()` emits `serviceSegments` and `interruptions` and counts segment time as service, not wait. Warm-up truncation applies per interval.
- **Remaining time.** On resume the entity is served for its remaining time, for every service distribution (including EntityAttr, ServerAttr and Distance).

`ASSIGN(Queue, ServerType, PREEMPT, …)` (`preemptAssign.js`): an idle server → exactly a plain ASSIGN. Otherwise, among busy servers whose job ranks strictly below the head of Queue, a victim is interrupted and that server is handed to the head in the same firing, so no other C-event can take it. Rank is the queue discipline key (`PRIORITY(attr)`, `PRIORITY`, `SPT`, `EDD`; lower = more urgent) or a `PRIORITY(attr)` criterion; equal rank never interrupts. Default victim: lowest-ranked, ties to least service so far; `LONGEST`/`SHORTEST` pick by service so far. Policy `RESUME` (default) / `RESTART` / `RESAMPLE` / `DROP:<Queue>`; `MAX:n` caps interruptions per job, `MINSERVICE:t` protects jobs with less than t of service. Not combined with skill, `ANY` or container clauses; a carried claim is never taken. Validated by V81. Analytic check: `tests/benchmarks/preemptive-priority.test.js` (two-class M/M/1 preemptive-resume, ±5%).

#### 3.1.1 Wait time computation (Sprint 83)

The engine's `getSummary()` computes `avgWait` as a plain average across three entity pools:

| Pool | Entities | Description |
|------|----------|-------------|
| `served` | `status === "done"` (merged entities included) | Full wait from all completed stages |
| `reneged` | `status === "reneged"` | Wait until renege (Sprint 83: now captured via `buildStageRecord()` in RENEGE macro) |
| `inProgress` | `status === "waiting"` at termination | Partial wait from `lastStageStart ?? arrivalTime` to termination clock, counted in full. |

`avgWait = (sumServed + sumRenege + sumInProgress) / (nServed + nRenege + nInProgress)`

Unfinished waits were half-weighted until 2026-12. A wait still in progress is a lower bound on the real one, so weighting it down (or leaving it out) understates the average when a queue is falling behind or a low-priority class is passed over. In a steady queue the three choices agree. `avgTimeInSystem` follows the same rule.

**Counts take each piece of work once.** `MATCH` sides, merged `JOIN` members and batches opened by `UNBATCH` end with `outcome.status: "merged"` (`isMerged()` in `entities.js`). `total`, `served`, `servedRatio`, `costPerServed` and `servedQuantity` leave them out, because what they became is counted. They stay in the time averages, `waitDist`, `outcomes` and the Little's Law rate: their waiting did happen. A `MATCH` pair and a batch carry the sum of their members' quantities; if the model sets the quantity attribute on the batch itself, that value is used.

The summary also includes:
- `avgTimeInSystemByLittle`: Little's Law estimate of time in system (`avgWIP / throughput`, post-warm-up). Replaced `avgWaitByLittle` (2026-10): avgWIP counts entities in service as well as waiting, so L/λ is time in system and was wrongly compared with queue wait
- `waitDiscrepancy`: percentage difference between `avgSojourn` and `avgTimeInSystemByLittle`; >5% suggests the run is too short or not at steady state (health flag H8)
- `waitSamplesBreakdown`: `{ served, reneged, inProgress }` counts for UI transparency

The `RENEGE` macro now calls `buildStageRecord(entity, null, clock)` before clearing the entity's waiting state, so reneged entities contribute wait samples to both `avgWait` and `waitDist`.

#### 3.1.2 Starvation tracking (Sprint 88)

Server starvation (idle time while work is queued) is tracked via `_starvationStart` and `_starvationTime` fields per server entity:

- **`_starvationStart`** — clock value when the server last became idle. Set at creation time (`entities.js:296`, `index.js:524`). Reset to `clock` by `releaseServerClaim()` (`entities.js:226`).
- **`_starvationTime`** — accumulated idle time. Flushed by `claimServerForEntity()` (`entities.js:200–204`) when the server transitions idle→busy, and in `getSummary()` (`index.js:1375–1385`) for final aggregation.

**Gaps closed in Sprint 88:**
- `repairServers()` (`entities.js:249`): after repair, sets `_starvationStart = clock`
- COSEIZE auxiliary servers (`macros.js:990`): flushes `_starvationStart` before setting status to `"busy"`

The `getSummary()` loop aggregates per-type: `starvationTimeSum`, `maxContStarvDur`, `starvationTime` (average per server), `starvationPct` (fraction of total server-time).

**Bug fix — pre-failure starvation flush in `repairServers()`:** the FAILURE event handler (`index.js`, `FAILURE` case) sets a server's `status = "failed"` and `_failedAt = clock` but never touches `_starvationStart` — so a server that fails while idle still has `_starvationStart` pointing at whenever it last went idle, *before* the failure. `repairServers()` originally overwrote `_starvationStart = clock` (the repair time) unconditionally, silently discarding the `[oldStarvationStart, failedAt)` interval from `_starvationTime`/`starvationPct`/`maxStarvationDuration`. Fixed by flushing that interval into `_starvationTime` before resetting `_starvationStart`, mirroring the flush `claimServerForEntity()` already does on the idle→busy transition. This is purely a starvation-*data* fix — it does not change H9 (continuous starvation) or H12 (failure/downtime) flag logic, which are independently computed and were already correct; only the underlying `starvationTime` input to H9 was undercounted for servers that had failed at least once while idle.

#### 3.1.3 Utilisation streak tracking (Sprint 88)

A lightweight `_utilStreaks` object tracks per-resource utilisation patterns across timeSeries snapshots (zero overhead when `collectTimeSeries` is disabled):

```javascript
// Per-resource streak state — maintained inside buildEngine() closure
const _utilStreaks = {};
for (const srv of entities) {
  if (srv.role === "server" && !_utilStreaks[srv.type]) {
    _utilStreaks[srv.type] = {
      highStart: null, highEnd: null, maxHigh: 0,   // ≥90% utilisation streak
      zeroStart: null, zeroEnd: null, maxZero: 0,   // 0% utilisation streak
    };
  }
}
```

Updated at each timeSeries snapshot (`index.js:1039–1059`). Streaks are flushed in `getSummary()` and exposed as `perResource[name].maxSustainedHighUtil` and `perResource[name].maxSustainedZeroUtil` (`index.js:1400–1412`).

#### 3.1.4 Weekly schedule pattern expansion (Sprint 86)

`expandWeeklyPatternToEvents(pattern, epoch, maxTime, timeUnit)` (`src/engine/schedule-pattern.js`) is a pure function that converts a `SchedulePattern` (weekly repeating periods with date exceptions) into a flat array of `{ time, capacity }` shift-change events aligned to the model's `epoch`.

**Algorithm:**
1. Compute `dayOfWeek` for `epoch` to anchor the weekly cycle.
2. For each week up to the run horizon, emit `SHIFT_CHANGE` events at pattern boundaries (period start/end times converted to simulation time).
3. Apply date exceptions: if a date falls within the run horizon, override that day's shifts with the exception's periods.
4. `getPatternInitialCapacity()` returns the capacity in effect at time 0 by checking which weekly period (or exception) covers the epoch's time-of-day.

**Per-shift tracking (`applyShiftChange()` in `phases.js`):**
- Maintains `state.__shiftTimeline` — array of `{ startTime, endTime, capacity, elapsed }` segments.
- Tags each server instance with `_shiftLabel` at seizure time (`claimServerForEntity()` in `entities.js`) for per-shift attribution.
- `getSummary()` aggregates per-shift utilisation (`perShiftUtil[]`) and schedule adherence (fraction of shift changes that fired on schedule).

#### 3.1.5 Multiplier mode resolution (Sprint 87)

`resolveSchedulePattern(pattern)` (`src/engine/schedule-pattern.js`) is a pure function that converts a multiplier-mode schedule pattern to absolute capacities before expansion.

**Algorithm:**
1. If `mode === "multiplier"`: validate `baseCapacity` is a positive number, multiply each `period.capacity` and `defaultCapacity` by `baseCapacity`, round to nearest integer.
2. Return a new pattern object with `mode: "absolute"` and resolved capacities (immutable — never mutates the input).
3. If `mode` is absent or `"absolute"`: return pattern unchanged (identity function).

**Integration:** Called in `modelWithShiftInitialCapacity()` before `getPatternInitialCapacity()`, and the resolved pattern is stored in `runtimeModel.entityTypes[].schedulePattern` for downstream use by `expandWeeklyPatternToEvents()`.

**Sweep variable support:** `baseCapacity` accepts `{{var}}` syntax that is substituted by the sweep runner before engine initialisation. After substitution, `baseCapacity` is always a number before `resolveSchedulePattern` sees it.

### 3.2 Visual Designer interaction contract

The Visual Designer is an authoring surface over the canonical `model_json`; it does not maintain a separate graph model. `deriveGraphFromModel(model)` derives nodes and edges from queues, B-Events, C-Events, and `model_json.graph` layout metadata.

`projectCollapsedSections(graph, collapsedIds, { compact })` creates a disposable Draw display projection from that derived graph. Section ownership comes from the existing `sections[].memberIds` resolution. Collapsed members become virtual cards; internal links disappear and redirected links aggregate by ordered endpoint pair with counts. Ungrouped nodes and unchanged links survive. The Sections view (`compact`) first finds return links (`findReturnEdges`, a depth-first walk from source stages; an edge back to a stage still on the walk is `returning`, drawn dashed on the loop lane and excluded from layout) and then reuses the existing Dagre layout helper; the chosen view is stored per model in localStorage `des.sections.view.<modelId>`. It runs on fresh display objects. Expansion reuses the canonical detailed graph, preserving saved coordinates exactly. View state is component-local. `sections[].description` is the only model-data addition (optional, max 500 chars, round-tripped via `model_json.sections`); validation rule V82 warns when an element is in more than one section. Card text comes from `summarizeSectionContents`. The Run canvas reuses the projection and shows live cards (`SectionCardNode`) fed by `computeSectionLiveStats` (src/ui/execute/sectionLiveStats.js): in-now, entered, left and mean time are derived from the snapshot's customers and finished stage records; the busiest resource comes from `deriveActivityLiveData`. Arrows in Run's Sections view are static (`N links`); live per-arrow counts are not yet shown. Virtual cards and aggregate links cannot be selected, connected, deleted or measured for persistence. Canvas dragging, layout reset and viewport persistence are suppressed while projected; `updateGraphLayout` also refuses graphs marked `displayProjection`. Search focus expands the relevant section, and summary cards reflect hidden members' search matches and validation warnings.

| Interaction | Implementation contract |
|-------------|-------------------------|
| Single selection | `selectedNodeIds` contains one node id; the inspector edits that canonical element. |
| Multi-selection | `selectedNodeIds` contains multiple node ids; the toolbar shows count and bulk actions while the inspector remains single-node only. |
| Mouse selection | Shift/Ctrl/Meta click toggles node selection. React Flow box selection feeds `onNodeSelectionChange(ids)`. |
| Touch selection | The `Pan / Select` segmented control switches from canvas panning to tap-to-toggle selection without requiring keyboard modifiers. |
| Group move | React Flow drag stop emits all moved nodes; `updateGraphLayout(model, graph, { nodes })` persists only non-normative layout coordinates. |
| Bulk delete | `deleteVisualNodes(model, nodes)` repeatedly resolves current derived nodes and delegates to `deleteVisualNode()`, preserving canonical cascade behavior for queues, B-Events, C-Events, and routing references. |
| Duplicate / copy-paste | `Ctrl+D` duplicates the current selection in place via `duplicateVisualNodes(model, nodes, offset)`; `Ctrl+C`/`Ctrl+V` copy to an in-memory clipboard and paste at a cursor-relative offset. Connections are never copied — duplicates land disconnected, same as a freshly added node. Cloned Source/Activity nodes get independent bEvent/cEvent clones (own schedule, own completion event) rather than sharing the original's. |
| Probabilistic-branch probability edit | Selecting an edge derived from a `probabilisticRouting` branch (edge carries `bEventId`/`branchIndex`/`probability`, set in `deriveGraphFromModel`) swaps the read-only `%` label for an inline number input. `updateProbabilisticBranchProbability(model, edge, probability)` clamps to `[0, 1]` and writes back to `bEvents[].probabilisticRouting[branchIndex].probability` only — other branches and the routing target are untouched. The canvas does not enforce branch probabilities summing to 1, matching `BEventEditor`'s own non-blocking total. |

The only persisted data produced by selection or movement is `model_json.graph.nodes[]` layout metadata. Selection state is UI-only and must never be written to `model_json`, Supabase, or run records.

**Shared macro parsing (`src/model/macroParser.js`):** `clean`/`effectText`/`macroCalls` were extracted out of `graph.js` into this module so other features can parse a B-Event/C-Event `effect` string into structured `{macro, args}` calls without duplicating the regex. `graph.js` imports `clean`/`macroCalls` from here; it is otherwise unchanged.

**Plain-language effect summary (`src/model/effectSummary.js`):** `summarizeBEventEffect(bEvent)` turns a B-Event's macro calls into a short phrase (RELEASE + routing, COMPLETE, RENEGE), falling back to the raw macro call for anything it doesn't have a phrase for — it never hides a macro, only adds a friendlier label on top. Used by `CEventEditor.jsx` to preview, inline, what a scheduled follow-on B-Event actually does.

**Bidirectional B-Event/C-Event navigation:** `ModelDetail.jsx` holds `focusCEventId`/`setFocusCEventId` alongside the pre-existing `focusBEventId`/`focusScheduleId`. `CEventEditor` gained a `focusCEventId`/`onFocusHandled` prop pair and a `cardRefs`-based scroll-into-view effect, mirroring the mechanism `BEventEditor` already used for `focusBEventId`. `ModelDetail` wires `onGoToBEvent` into the `cevents` tab (sets `focusBEventId` + switches tab) and `onGoToCEvent` into the `bevents` tab (sets `focusCEventId` + switches tab) — the same shape as the existing `onGoToSchedule` wiring. `BEventEditor` derives the scheduling C-Event(s) for a given event via `cEvents.filter(c => (c.cSchedules||[]).some(s => s.eventId === ev.id))` and renders them as "Scheduled by" links. This is presentation/navigation only; no `model_json` field or schema changed.

### 3.3 src/db/ — database layer

The `src/db/` layer consists of four modules. Direct Supabase client calls from UI components are forbidden.

| Module | Responsibility |
|--------|---------------|
| `models.js` | All model, run history, schedule, version, and admin CRUD operations |
| `supabase.js` | Supabase client singleton; `submitFeedback()`; `touchLastActive()` |
| `results-persistence.js` | Payload trimming and size-guard before `simulation_runs` insert |
| `runRecord.js` | Run record construction (`buildRunRecord()`); narrative update (`updateRunNarrative()`) |

Key exported functions from `models.js`:

```typescript
// Model CRUD
fetchModels(userId): Promise<Model[]>
fetchModel(modelId): Promise<Model>
saveModel(model): Promise<Model>
deleteModel(modelId): Promise<void>
duplicateModel(modelId): Promise<Model>

// Run history
saveSimulationRun(modelId, runData, options): Promise<RunResult>
fetchRunResults(modelId): Promise<RunResult[]>
fetchRunResult(runId): Promise<RunResult>

// Schedule management (ADR-016)
fetchModelSchedules(modelId): Promise<Schedule[]>
fetchModelSchedule(scheduleId): Promise<Schedule>
saveModelSchedule(modelId, schedule): Promise<Schedule>
deleteModelSchedule(scheduleId): Promise<void>
setDefaultSchedule(modelId, scheduleId): Promise<void>
buildSchedulesMap(modelId): Promise<Record<string, ScheduleRow[]>>
extractInlineSchedule(bEvent): ScheduleRow[]

// Model versions (ADR-015)
fetchModelVersions(modelId): Promise<ModelVersion[]>
createModelVersion(modelId, label, notes): Promise<ModelVersion>
restoreModelVersion(versionId): Promise<Model>

// Feedback
submitFeedback(category, message, context): Promise<void>
```

#### 3.3.1 Hash-based deep links (`App.jsx`)

`App.jsx` parses `window.location.hash` on mount and on `hashchange`, no router library. Three route prefixes are handled, each with a different trust boundary:

| Prefix | Auth required | Mechanism |
|--------|---------------|-----------|
| `#import` | Yes (post-auth) | Decodes a model from the URL (`src/utils/importLink.js`), shows `ImportPreview`, then saves into the signed-in user's library on confirm. |
| `#model/<modelId>` | Yes (post-auth) | Resolves `modelId` against the already-fetched `models` array (the same `fetchModels(userId)` union the Model Library uses) and calls the existing `handleOpenModel(model)`. No new query, table, or RLS policy — it is a routing shortcut into access the recipient already has (owner, public, or per-user `viewer`/`editor` grant in `access`). Unresolvable IDs (deleted, private with no grant) silently no-op back to the Model Library. |
| `#share/<token>` | **No** (intentionally bypasses auth) | Renders `DashboardView` directly against the `share_links` table (anonymous `SELECT` permitted by RLS while `revoked_at IS NULL` and not expired). Unrelated mechanism — do not conflate with `#model/<id>`. |

For `#import` and `#model/<id>`, the target is also written to `sessionStorage` (`des.pendingImport`, `des.pendingModelId`) so it survives any in-page UI transition to the login form (dismissing the import preview, or following the link while signed out) and is resumed on the `SIGNED_IN`/`SIGNED_UP` auth event. Since `AuthShell.jsx`'s normal sign-in/sign-up never navigates the page, the hash itself usually survives anyway — `sessionStorage` exists as a backup, not the primary mechanism.

### 3.4 Supabase Edge Functions

| Function | Trigger | Description |
|----------|---------|-------------|
| `llm-proxy` | HTTP POST from `src/llm/` | Provider-neutral LLM routing. Accepts a prompt payload, routes to the configured provider (OpenAI, Anthropic, or other), returns a structured response. Credentials never exposed to the browser. |
| `notify-new-signup` | `auth.users` INSERT trigger | Sends email and Slack notification to the platform admin on new user registration. |
| `results-api` | HTTP GET from external clients | Read-only programmatic access to saved run and sweep results. JWT Bearer auth or `?shareToken=` for publicly shared runs. Three routes: `GET /runs/:runId`, `GET /runs?modelId=`, `GET /sweeps/:sweepId`. See §4.6 for full spec. |

### 3.5 LLM prompt builders (src/llm/)

All LLM calls go through `src/llm/prompts.js`. Prompts are built as structured objects; the raw model JSON and run results are injected as context. No UI component constructs LLM prompts directly.

| Builder function | Purpose |
|-----------------|---------|
| `buildNarrativePrompt(model, experimentConfig, results)` | Generates narrative for Results → Explain (replaces `buildModelGenerationPrompt`) |
| `buildExplainResultsPrompt(model, experimentConfig, results, ciResults)` | Generates narrative for Results → Explain tab |
| `buildComparisonPrompt(modelName, runA, runB, modelA, modelB)` | Structured comparison of two run results (actual name; not `buildCompareRunsPrompt`) |
| `buildPlanRefinementPrompt(model, experimentConfig, results)` | Patches `model_json` based on user feedback |
| `buildResultsQueryPrompt(question, model, results, conversationHistory)` | Context-aware results Q&A for Simulation Assistant sidebar |
| `buildModelDescriptionPrompt(model, results)` | Plain-English description for Senior Management report |
| `buildCiResults(aggregateStats)` | Formats CI data for report narrative |
| `buildSuggestionPrompt(model, experimentConfig, results)` | Generates improvement suggestions |
| `buildSensitivityPrompt(modelName, experimentConfig, ciResults)` | Sensitivity analysis narrative |
| `buildModelQueryPrompt(question, model, history, context)` | Design- and run-mode model Q&A. Receives structured model digest (entity attributes, queue configs, C-event summaries, sections, goals) plus current tab context. |
| `buildBatchAnalysisPrompt(model, combinedResult, aggregateStats, ciSummary, tier)` | Simulation Assistant Optimise/Adaptive Batch analysis narrative |
| `buildReportRecommendationsPrompt(model, results)` | Report recommendations section |

#### LLM streaming reliability (src/llm/apiClient.js + llm-proxy)

`streamNarrative` and `streamModelBuilder` share a stateful incremental SSE reader. Decoded text is buffered across `ReadableStream` chunks (events may split at any byte boundary, including inside a multi-byte character or between `\r` and `\n`), events are dispatched only on blank-line boundaries (`\r?\n\r?\n`), and any trailing buffered event plus the `TextDecoder` state is flushed at end of stream. Token extraction understands Anthropic (`delta.text` / `content_block.text`), OpenAI chat (`choices[].delta.content`), OpenAI Responses (`delta` / `output_text`), Google (`candidates[].content.parts[].text`), legacy `completion` / `text`, and the canonical proxy stream. SSE error events, provider error payloads, HTTP-200 JSON errors, empty responses, `max_tokens` / `length` stop reasons and timeouts are surfaced through `onError` or completion metadata (`{ text, truncated, stopReason }`) rather than silently producing blank or truncated output. `callLLMOnce` uses the same provider-neutral text extraction.

`llm-proxy` normalises every streaming upstream (`supabase/functions/llm-proxy/streamNormalizer.ts`) into canonical SSE — `data: {"text":"..."}\n\n`, `data: {"error":"..."}\n\n`, `data: {"truncated":true}\n\n`, and `data: [DONE]\n\n` — and every non-streaming JSON response into an Anthropic-shaped `content: [{ type: "text", text }]` envelope. The browser client also still parses raw provider streams directly, so it remains compatible with an earlier deployed proxy.

`parseSuggestionResponse` accepts closed or unclosed fences/tags, recovers earlier suggestions from a truncated array, salvages the `analysis` string from damaged JSON, and never returns the raw JSON envelope as displayed analysis. `AiAssistantPanel` cancels a pending automatic retry when cleared/unmounted; `AdaptiveBatchPanel` shows an explicit failure with a **Retry analysis** control (re-running only the analysis, not the adaptive batch) instead of ending with an empty Analysis tab.

### 3.6 Report generation (src/reports/)

```typescript
function generateReport(
  model: ModelJson,
  results: RunResult,
  experimentConfig: ExperimentConfig,
  runMeta: RunMeta,
  options: {
    type: "senior" | "technical";
    format: "html" | "markdown";
    modelImage?: string;             // base64 canvas screenshot
  }
): Promise<string>
```

The report pipeline:
1. Computes derived metrics (`formatN`, `formatInt`, `formatCurrency`, `resolveValue`).
2. Detects arrival mode (`detectArrivalMode`): exponential, schedule-based, or piecewise.
3. Builds Scope & Methodology section (`buildMethodology`).
4. Calls `llm-proxy` for AI-written narrative sections (executive summary, interpretation, recommendations).
5. Assembles final HTML or Markdown string.

### 3.7 SimPy Python export (src/engine/simpy-export.js)

Added in Sprint 80. Enriched in Sprint 85 (RUN_MODE, Stats.resource_busy, wait percentiles, per-resource utilisation). Pure JavaScript function — no React, no DOM, no Supabase dependency. May be called from the engine layer, a Web Worker, or a UI component.

#### Public API

```typescript
function exportToSimPy(model: ModelJson): {
  script: string;        // complete Python source
  category: 1 | 2;      // 1 = fully runnable; 2 = contains TODO stubs
  todoMacros: string[];  // sorted list of macros requiring manual completion
}
```

#### Category rules

| Category | Condition | Action |
|----------|-----------|--------|
| 1 | No macro in `TODO_MACRO_SET` detected in any effect field | Script is complete and runs as-is after `pip install simpy` |
| 2 | One or more macros from `TODO_MACRO_SET` found | Each unsupported macro is replaced with an annotated `# TODO` stub; the rest of the script is complete |

`TODO_MACRO_SET = { RENEGE, BATCH, RENEGE_OLDEST, MATCH, FAIL, REPAIR, PREEMPT, FINISH, RELEASE_COSEIZED, JOIN }`

`ASSIGN(Queue, ServerType, PREEMPT, …)` is translated (Sprint 99 Phase 3): the server type becomes `simpy.PreemptiveResource`, every request on it carries the job's rank (`_rank`), only the preempting activity requests with `preempt=True`, and each service on it catches `simpy.Interrupt` and continues per policy (RESUME/RESTART/RESAMPLE/DROP). MAX/MINSERVICE and LONGEST/SHORTEST are not translated (warned).

Note: all macros in `TODO_MACRO_SET` are fully implemented in the JS Three-Phase engine. They appear as stubs only because their Python translation is non-trivial to auto-generate.

Every model produces a script — there is no "cannot export" path.

#### Generated script structure

```
docstring           (model name, date, category, TODO list)
imports             (simpy, random, math, statistics, json, dataclasses, Dict)
configuration       (MAX_SIM_TIME, WARMUP_PERIOD, REPLICATIONS, BASE_SEED, RUN_MODE)
distribution fns    (_exp, _uniform, _normal, _triangular, _fixed, _erlang, _lognormal)
state variables     (module-level Python vars from model.stateVariables)
entity @dataclasses (one per customer entity type; fields: arrival_time, sojourn_time,
                     service_start_time, wait_time)
Stats class         (served[], reneged[], total_cost, resource_busy: Dict[str,float])
arrival generators  (one per B-event containing ARRIVE)
service pairs       (monitor fn + serve fn per C-event with ASSIGN or COSEIZE;
                     both track entity.service_start_time and stats.resource_busy)
shift managers      (one per server entity type with shiftSchedule)
TODO stubs          (category 2 only — pattern comments for each unsupported macro)
run_replication()   (wires env, stores, resources, containers, processes;
                     returns 10-field dict — see below)
__main__ block      (branches on RUN_MODE: "text" → human-readable table,
                     "json" → one JSON object per line / JSONL)
```

#### RUN_MODE output control

The generated script contains `RUN_MODE = "text"` in the configuration block. Setting it to `"json"` switches the `__main__` block to JSONL output (one JSON object per line): one `{"type":"rep",...}` record per replication followed by a `{"type":"summary",...}` record. `simpy-runner-worker.js` switches to `"json"` by string-replacing this constant before execution.

#### run_replication() return dict

```python
{
  "total":      int,           # post-warmup arrival count
  "served":     int,
  "reneged":    int,
  "avg_sojourn": float,
  "total_cost": float,
  "wait_mean":  float,
  "wait_p50":   float,
  "wait_p90":   float,
  "wait_p99":   float,
  "svc_mean":   float,
  "util":       dict[str, float]   # {server_name: utilisation_fraction}
}
```

#### Distribution support

The standard 7 distributions (Exponential, Uniform, Normal, Triangular, Fixed, Erlang, Lognormal) map directly to Python equivalents. Three additional distributions are fully Category 1:

- **Piecewise** — generates a `_piecewise_NAME(t)` time-varying helper function; the arrival process calls the helper to obtain the next gap, which carries over period boundaries as the engine does.
- **Schedule** — generates a `for`-loop over `rows[]` with per-row attribute injection; used by the Appointment Clinic template.
- **Empirical** — generates `random.choice([values])`.

`ServerAttr`, `EntityAttr`, `Categorical`, and `Distance` are **not** auto-translated — `distToExpr()` falls back to a fixed value of `1.0` for each and emits a `# NOTE: distribution "X" not auto-translated` comment in the generated script. This does not affect Category 1/2 classification (that's determined solely by macro usage — see `TODO_MACRO_SET`), so a template using these distributions still exports and runs standalone, just with reduced fidelity on that duration. The "Courier Ground Transport" template's two `Distance`-typed legs export this way.

All 26 built-in templates produce valid Category 1 Python.

#### C-event → B-event routing resolution

Service routing is resolved by reading `cEvent.cSchedules[0].eventId` to find the completion B-event by ID. If that lookup fails, a heuristic fallback finds the single B-event with `COMPLETE()` in its effect and no `schedules`. The completion B-event's `routing`, `probabilisticRouting`, and `defaultQueueName` fields generate the post-service routing block.

#### COSEIZE translation

`COSEIZE(queue, resA, resB, ...)` translates to `simpy.AllOf(env, [reqA, reqB, ...])` — simultaneous multi-resource seize. Resources are released in a `finally` block.

#### DRAIN semantic note

Flow `DRAIN` fails immediately if container level < amount (guard). SimPy `Container.get()` blocks until sufficient level is available. The generated script includes an inline comment noting this divergence. `DRAIN` is not in `TODO_MACRO_SET` because the script remains runnable; the comment directs users to add an explicit level check if fail-fast behaviour is required.

#### UI integration

- `src/ui/editors/SimPyExportModal.jsx` — calls `exportToSimPy(model)` on mount; shows category badge, TODO macro list, filename, Download button, and **Run in Browser** button (Category 1 only). Progress bar streams per-replication updates; on completion calls `onResultsReady(results)` to push into ResultsWorkspace and `saveSimulationRun` to persist the run to history with label `SimPy  DD/MM/YYYY HH:mm`.
- `src/ui/hooks/useSimPyRunner.js` — React hook managing `simpy-runner-worker.js` lifecycle. Exposes `{ run, cancel, reset, status, progress, total, results, error }`. Normalises JSONL results to ResultsWorkspace shape (`{ replications, summary, _source: "simpy" }`).
- `src/ui/ModelDetailHeader.jsx` — `onExportSimPy` prop; renders ⬇ SimPy button (no `canEdit` guard — export is read-only).
- `src/ui/ModelDetail.jsx` — `showSimPyExport` state; Export SimPy row in Access tab → Export section.

#### Test coverage

`tests/engine/simpy-export.test.js` — 53 Vitest assertions covering: category classification, TODO macro detection, header docstring, configuration constants, arrival/service/COSEIZE generation, entity dataclasses, resources, stores, containers, state variables, run_replication, main block, TODO stubs, multi-stage routing, empty model edge case.

---

## 4. Security and Performance

### 4.1 Security model

| Risk | Mitigation |
|------|-----------|
| **Dynamic code execution** | No `eval()`, no `new Function()`, no `Function()` constructor anywhere in the engine or condition evaluator. Predicates are parsed JSON trees evaluated by `conditions.js:evaluateCondition()`. |
| **Injection via model fields** | All model fields are consumed as data, never concatenated into code strings. Distribution parameters are numbers; predicate nodes are typed JSON objects. |
| **Database access control** | Supabase RLS enforces `owner_id = auth.uid()` on `des_models` and `run_by = auth.uid()` on `simulation_runs`. No shared-state tables. Public models are exposed via a read-only view. |
| **Model deep links** | `#model/<id>` (§3.3.1) is a client-side routing shortcut, not a new permission grant — it resolves against the same RLS-filtered `fetchModels()` result every signed-in user already gets, so a link can never expose a model the recipient's account couldn't already see in the Model Library. |
| **LLM prompt injection** | LLM responses are parsed and validated against the model JSON schema before `Apply` is offered. Malformed or schema-violating responses are rejected with a user-visible error. |
| **Credential exposure** | LLM API keys are held exclusively in Supabase Edge Function environment variables. The `llm-proxy` function proxies all LLM calls server-side. No AI provider key is ever sent to or stored in the browser. |
| **WCAG 2.1 AA** | All interactive elements have ARIA labels. Colour contrast meets AA minimums. Keyboard navigation supported throughout. |

### 4.2 Performance envelope

| Scenario | Target | Notes |
|---------|--------|-------|
| Single replication, 10,000 events | < 2 seconds | Main thread or Web Worker |
| 30 replications, 100,000 events each | < 60 seconds | Persistent worker pool, `hardwareConcurrency − 1` workers, capped at 8 (4 on phones/tablets) |
| M/M/1 analytical accuracy | Within 5% of formula | Benchmark gate in CI (`mm1_benchmark.js`) |
| M/M/c analytical accuracy | Within 5% of formula | Benchmark gate in CI (`mmc_benchmark.js`) |
| model_json parse + validate | < 100 ms | V1–V70 (V7 unused); 79 distinct rules |
| Visual Designer canvas: 50 nodes | 60 fps | @xyflow/react default render loop |

Worker pool size defaults to `navigator.hardwareConcurrency - 1`, minimum 1, capped by device (`defaultWorkerCount`, `replication-runner.js`): 8 on desktops (`MAX_DESKTOP_WORKERS`), 4 on phones and tablets (`MAX_MOBILE_WORKERS`; `navigator.userAgentData.mobile`, else the user agent, with iPadOS detected as a Mac with touch), and 2 when `navigator.deviceMemory` reports ≤ 4 GB. Phones report every core — often 8, mostly slow efficiency cores — and throttle under sustained load: 7 workers there ran slower than 4. Workers are **persistent** — spawned once per batch run via `createReplicationPool()` and reused across all rounds (adaptive batch, sweep points). The model and run configuration are sent to each worker exactly once via an `INIT_RUN` message; subsequent `RUN_REPLICATION` messages carry only `{ replicationIndex, seed, entityDetail }`, avoiding a `structuredClone` of the full model per job.

Utilisation streak tracking (§3.1.3) has zero overhead when `collectTimeSeries` is disabled (batch runs, sweeps, experiments). When enabled, overhead is O(resourceTypes) per timeSeries sample — negligible compared to the entity-level operations in the main loop.

**Scaling: cost per event is independent of run length and (nearly) of server count.** Gated by `tests/engine/benchmarks/scaling.test.js` (soak tier): µs/event at 300 days within 1.3× of 100 days for a fixed-seed M/M/c and the 903-server tanker-fleet model (`tests/engine/benchmarks/fixtures/oil-network-fleet.json`), both with chart data on; 1,000 servers of one type within 2.5× of 10 at the same event volume. What keeps it that way:
- **Swept entities are folded into running tallies.** Terminal entities moved to `_completed` by the periodic prune add their fixed contribution to `_completedAgg` (totals by type/queue, reneged/balked by queue), so the per-cycle chart sample (`sampleLive`) and `snap()` scan only live entities. `sampleLive` computes the byType/byQueue counts, work in progress, quantity and recent stage waits in one pass; stage history is walked back from the newest and stops at the sample window.
- **Work in progress is an exact counter** (`queueIndex.inSystem`), kept by `indexTrackEntity`/`indexUntrackEntity` and `markTerminal` — the only ways an entity enters or leaves the in-system set.
- **Servers are bucketed by type** (`serversOfType`, rebuilt only when the roster changes) with exact per-type idle/busy counts kept by `setServerStatus`/`setServerSuspended`: `idle(T).count`/`busy(T).count` are O(1); `idleOf(T)` scans one type's servers and skips the sort when the bucket is already in resource order. Co-seized-partner scans run only for entities that have claimed more than one server.
- **The FEL stays sorted**: entries are inserted by binary search (the position a stable re-sort gives), and the due events are taken as a prefix — no full sort or filter per event. (This also fixed MTBF FAILURE/REPAIR entries that were pushed unsorted and could be processed out of time order.)
- **Condition tokens and queue definitions are parsed/looked up once** (`parseToken`, `queueDefFor` in `conditions.js`), and ASSIGN/PREEMPT build their trace-only arbitration records only when the trace is on.
- **Batch charts are sampled on their own grid.** A batch resamples every replication's series onto `TIME_SERIES_GRID_POINTS = 150` equal points (`makeTimeSeriesAccumulator`). Batch runs pass the same number to the engine as `timeSeriesGridPoints`, and the engine keeps only the samples that resampling reads: the last cycle at or before each grid point (taken lazily at the start of the next step, when the next event time is known), carrying the completions and stage waits accumulated since the previous kept sample. Per cycle it only folds new stage records (reported by `buildStageRecord` through `setStageRecordSink`) and updates the utilisation-streak/adherence/max-queue statistics from the per-type server counters and the waiting-queue index. The batch chart and every other result are unchanged (`tests/engine/time-series-grid.test.js`); a replication carries ~150 points instead of one per cycle (≈0.4 MB instead of ~60 MB for the 300-day tanker-fleet model), which removed the worker → main-thread copy cost and most of the memory. Single runs keep one sample per cycle; runs without a fixed duration ignore the option.
- Chart samples include the waits of a queue the last entity has just left (it has no `byQueue` entry of its own at that moment); those waits were previously dropped.
- `runtimeMetrics.wall_clock_ms` is the time spent in `step()`, recorded by the engine for every replication (single, batch worker or step-driven). The `_verifyInSystemCounter` engine option (tests only) cross-checks the in-system and per-type server counters against full scans every cycle.

### 4.3 Results persistence limits

`src/db/results-persistence.js` enforces payload size limits before saving to Supabase:

- **Detailed results** (entity-level trace, full time-series): stored at full fidelity when `resultDetailLevel = "full"`.
- **Summary results** (KPI cards, CI tables): always stored (`resultDetailLevel = "minimal"`).
- **Compact time-series**: downsampled to `COMPACT_TIME_SERIES_MAX_POINTS = 200` points per series when `resultDetailLevel = "compact"`.
- **Payload guard**: if the JSON payload exceeds `PAYLOAD_SAFE_BYTES = 800,000` bytes after detail-level trimming, the same stripping applied by `"minimal"` is forced automatically to prevent INSERT timeouts.

### 4.4 MAX_C_PASSES guard

The Phase C loop has a hard limit of `MAX_C_PASSES = 500` iterations per clock tick. Exceeding this limit triggers:
1. A warning banner in the Execute panel.
2. A `TRUNCATION` trace entry in the Step Log.
3. Continuation of the simulation (the run is not aborted).

Models consistently triggering this guard should be reviewed: the most common cause is a circular C-Event dependency or a condition that becomes true immediately after its effects fire.

### 4.4a Cycle limit guard

Distinct from §4.4's tick-local `MAX_C_PASSES`, the engine also enforces a **total cycle count** safety valve across the whole run, to bound runaway/pathological models without truncating large-but-legitimate ones.

- `estimateMaxCycles(complexityEstimate, options)` (`src/engine/complexity-estimator.js`) derives the cap from the model's own complexity estimate rather than a flat constant: `Math.ceil(estimatedBEventFirings * safetyFactor)`, clamped to `[floor, ceiling]` (defaults: `safetyFactor = 2`, `floor = 5000`, `ceiling = 5_000_000`). `estimatedBEventFirings` is a direct proxy for cycle count (one cycle ≈ one distinct event time); the 2x safety factor absorbs estimation error from using distribution means rather than sampled trajectories.
- `buildEngine(...)` and `runReplications({ maxCycles, ... })` accept this derived value instead of a hardcoded `5000`, so Auto Run, Batch Run, Studies, and Optimise all size the cap to the model being run.
- `step()` itself checks `_cycleCount >= maxCycles` and returns `done: true` with `cycleLimitReached: true` the moment the cap is hit — this is checked in the same code path used by both Auto Run (`doStep()`) and Batch Run (`runAll()`), so the two can no longer diverge by one running past the cap while the other stops.
- The flag is threaded through `compactReplicationPayload()` (`replication-runner.js`), `buildPersistedResultsJson()` (`results-persistence.js`), and surfaced as health flag **H13** (`src/ui/results/healthFlags.js`) plus an inline Execute-panel banner — see §4.5 Run Admission for the related pre-flight tier checks that, in the common case, prevent a model from ever reaching this cap in the first place.

### 4.5 Additional subsystems

#### Run Admission (`src/engine/run-admission.js`)

Tier-based run limits enforced before any run starts. `getRunAdmission(model, options)` returns an admission decision based on the user's plan tier (Free/Standard/Pro), model complexity (via `estimateRunComplexity()`, `src/engine/complexity-estimator.js`), and estimated event count. Prevents oversized runs from reaching the engine.

Tiers (`RUN_ADMISSION_TIERS`): **Free** (500 reps / 50,000 scans / 2,000 planned rows / 10,000 sim-time units), **Standard** (500 / 250,000 / 10,000 / 50,000), **Pro** (500 / 1,000,000 / 50,000 / 200,000). DB-level overrides (`tierPolicies`) can adjust any field per tier without a code change.

`getRunAdmission()` returns `{ hardErrors, warnings, confirmations, effectiveSettings: { allowRun, collectTimeSeries, collectTrace }, tier, tierPolicy, validation, modelCheckIssues, complexityEstimate }`. Decision codes:

| Code | Meaning |
|---|---|
| RA1 | Run duration missing/invalid (time-based termination) — hard error |
| RA2 | Run duration exceeds tier's `maxSimTime` — hard error |
| RA3 | Replication count exceeds tier's `maxReplications` — hard error |
| RA4 / RA5+RA6 | Planned schedule rows over / near (≥80%) tier's `maxPlannedRows` — hard error / warning+confirmation |
| RA7 / RA8+RA9 | Estimated C-event scans **per replication** over 2× tier's `maxScans` — hard error; between 1× and 2× — warning+confirmation (the run is allowed and the engine caps each replication at 2× `maxScans`); near (≥80%) — warning+confirmation. Messages state the estimate's basis (B-events × scans per B-event, default or measured) |
| RA10+RA11 | Stop-on-condition termination — warning+confirmation (run size is inherently less predictable) |
| RA12 | Bottleneck queue flagged by the complexity estimator — warning |
| RA13+RA14 | Chart/time-series collection will be auto-disabled — warning+confirmation |
| RA15+RA16 | Live event trace will be auto-disabled — warning+confirmation |

**Scan estimate** (`estimateRunComplexity`, per replication): `estimatedBEventFirings` = arrival firings + stage visits along each arrival queue's traced route (queue → ASSIGN/COSEIZE/DELAY C-event → scheduled B-event → routing/probabilistic routing/`RELEASE` target; falls back to every entity × every stage C-event for loops, SPLIT/JOIN and MATCH/BATCH/UNBATCH) + firings of other self-recurring B-events. `estimatedCEventScans = estimatedBEventFirings × scansPerBEvent`, where `scansPerBEvent` is measured from the model's last run (`calibration`, via `scansPerBEventFromMetrics`, used only while the C-event count is unchanged) or defaults to N C-events (filtered Phase C, N ≥ 8) or 1.5·N. `effectiveSettings.maxCEventScans` (2× `maxScans`) is passed to `buildEngine` as `options.maxCEventScans`; a replication reaching it stops with `scanLimitReached: true` (Key Finding H16).

**Auto-disable gates**, both independent of the tier-driven `riskLevel` (which is dominated by scan count) and instead keyed to the actual cost driver for each feature:
- `collectTimeSeries` is disabled when `estimatedSnapLiteCost = expectedEntities * estimatedBEventFirings / cEventCount` exceeds `100,000,000` — this tracks the chart sampler's O(live entities) per-cycle cost, which a high-scan/low-entity model can avoid even at "large" risk.
- `collectTrace` is disabled when `estimatedCEventScans > TRACE_SCAN_THRESHOLD (150,000)` — each C-event scan can push a trace entry, so this reuses the same metric as RA7/RA8.

Either auto-disable can be overridden by the caller (e.g. "force trace on for debugging") via `options.collectTrace`/`options.collectTimeSeries`; the override is then reflected in `effectiveSettings` instead of being silently re-applied.

**UI surfacing**: the Execute panel's "Workload Estimate" panel (`src/ui/execute/index.jsx`) renders `complexityEstimate`'s raw numbers (planned arrivals, expected entities, stage moves, C-event scans, confidence) plus `runAdmission.warnings`/`.confirmations`. The panel auto-expands (`effectiveShowEstimate = showEstimate ?? (warnings.length > 0 || confirmations.length > 0)`) whenever there's something actionable, while still respecting a later manual collapse — the `warnings`/`confirmations` block itself (the trigger/impact signal) is always rendered regardless of the panel's collapsed state.

**Estimator calibration telemetry**: `computeEstimateAccuracy(complexityEstimate, runtimeMetrics)` (`src/engine/complexity-estimator.js`) compares the pre-run estimate (`estimatedCEventScans`, `expectedEntities`) against the real post-run counters from `engine.getRuntimeMetrics()` (`c_event_scans`, `entities_created`), producing `scansRatio`/`entitiesRatio` (actual ÷ estimated; `null` when the estimate was zero). It is computed at all three run-completion paths in `index.jsx` (single-run/Auto Run, Batch Run, verify-mode single run) and persisted as `resultsJson.estimateAccuracy` via `buildPersistedResultsJson()` (`results-persistence.js`) whenever `config.complexityEstimate` and `result.runtimeMetrics` are both present. The Workload Estimate panel shows the latest ratio ("Last run: …× scans, …× entities vs. estimate") so estimator drift is visible without digging into a saved run's JSON. This is the first step toward eventually recalibrating `estimateRunComplexity()`'s constants against real run data instead of static assumptions (flagged as anticipated future work before this telemetry existed).

#### Simulation Assistant Optimise / Adaptive Batch (`src/engine/adaptive-batch.js`)

AI-driven adaptive replication orchestration used by the Simulation Assistant Optimise panel. `runAdaptiveBatch(options)` runs successive batches of replications, stopping when the confidence interval half-width meets the target precision threshold or a maximum replication count is reached.

#### Confidence Interval method

The primary CI method is **between-replication t-CI**: `confidenceInterval95()` in `src/engine/statistics.js` computes a 95% t-CI across replication-level means. `batchMeansCI()` is also available for single-replication within-run analysis but is not the default CI reported in the Results panel.

#### Batch performance architecture

Four layers work together to reduce per-replication cost in any multi-rep path (adaptive batch, sweep, plain replication batch):

| Mechanism | Where | Effect |
|---|---|---|
| **Persistent worker pool** (`createReplicationPool`) | `replication-runner.js` | Workers spawned once, reused across rounds. No worker start-up cost after the first round. |
| **INIT_RUN protocol** | `worker.js` + `replication-runner.js` | Model + config sent once per worker via `INIT_RUN`; each job carries only `{replicationIndex, seed, entityDetail}`. Eliminates `structuredClone` of model per job. |
| **`collectTrace: false`** | `buildEngine` option | Skips all per-cycle trace-entry construction and the final `buildTraceFromLog` call. Batch consumers never read `log` or `trace`. ~7–26% per-replication speedup on C-heavy models. |
| **`entityDetail: false`** | `buildEngine` option | Reps ≥ 1 return `entitySummaryCompact` (pre-aggregated counts built inside the worker) instead of cloning every entity object. Rep 0 keeps the full `entitySummary` for the AI-explore verify flow, report generation, and `EntitySummaryTable`. |
| **`runtimeModel` WeakMap cache** | `index.js` (module-level) | `resolveInlineSchedules` + `modelWithShiftInitialCapacity` computed once per model object; all reps in a persistent worker hit the cache from rep 2 onwards. The engine must never mutate its model argument — enforced by `tests/engine/model-immutability.test.js`. |

The determinism contract is maintained across all these optimisations: the same `model_json` + `seed` always produces byte-identical summary fields. This is enforced by fixed-seed inline snapshots in `tests/engine/determinism-parity.test.js`.

#### Voice Input

Web Speech API voice input is available in three components: `HelpAssistant.jsx`, `AiGeneratedModelPanel.jsx`, and `DiagnosticsTab.jsx`. Each uses `webkitSpeechRecognition`/`SpeechRecognition` to transcribe spoken input into the relevant text field.

#### src/simulation/ — Model Checker and Trace Collector

`src/simulation/modelChecker.js` — static model analysis run before execution to detect structural issues beyond the validation rule set.  
`src/simulation/traceCollector.js` — collects per-entity trace events during step-mode execution for the Step Log panel.

### 4.6 Results API and LLM Export Bundle

#### Results API (`supabase/functions/results-api/index.ts`)

A Deno-based Supabase Edge Function providing read-only programmatic access to saved simulation results. Auth pattern mirrors `import-model/index.ts` (JWT Bearer via `authClient.auth.getUser()`).

**Routes:**

| Route | Auth | Response |
|-------|------|---------|
| `GET /runs/:runId` | JWT Bearer **or** `?shareToken=<token>` | DB metadata + full `results_json` |
| `GET /runs?modelId=:modelId` | JWT Bearer | Array of run summaries (denormalised columns only) |
| `GET /sweeps/:sweepId` | JWT Bearer | `{id, modelId, createdAt, config, results}` |

**Share token path** (`GET /runs/:runId?shareToken=`): The function looks up the token in `share_links`, validates `revoked_at` and `expires_at`, then fetches the run via `serviceClient` (bypassing RLS). Mirrors the logic of `run_has_active_share()` without a DB function call.

**Error codes:** `401` (missing/invalid JWT or expired share token), `403` (share link revoked or expired), `404` (run/sweep not found or not owned by caller).

**CORS:** `Access-Control-Allow-Origin: *` for read-only GET routes; OPTIONS preflight handled inline.

**Known limitation:** At the default `"minimal"` persistence level, `result.log` is not retained. The response surfaces `logSummary` (4 fields) and records the omission in `_trimmed_fields`. There is currently no UI control to select `"full"` detail level.

**Test file:** `supabase/functions/results-api/index.test.ts` — 8 auth-path tests (valid JWT, missing JWT, expired share token, revoked share token, not-found run, wrong owner, sweep route, modelId list route).

**Deferred:** `?format=flat` CSV-compatible output, API-key pattern, in-function rate limiting, pagination beyond 100 runs.

**Reference:** `docs/architecture/results-api-design.md`

#### LLM Export Bundle (`src/llm/bundleExport.js`)

A pure-JS serialiser that builds a self-contained, uncapped Markdown document combining model definition and run results. Intended for paste-into-LLM analysis.

**Key function:**

```javascript
export function buildLLMBundle(model = {}, results = {}, config = {}) {
  // config: { runLabel, ranAt, engineVersion, prngAlgorithm, baseSeed,
  //           replications, maxSimTime, warmupPeriod, seed }
  // Returns: UTF-8 Markdown string. No truncation applied.
}
```

**Dependencies on `src/llm/prompts.js`:** `buildKpis()`, `goalsToPrompt()`, and `buildGoalGaps()` are the canonical field-selection layer. `buildLLMBundle` imports these three functions to avoid diverging from the in-product AI context. These three functions must be exported from `prompts.js` (Sprint 82 task F82.1 adds the `export` keyword to each).

**`truncateWords()` must not be called** inside `buildLLMBundle`. The word cap in `prompts.js` (`MAX_PROMPT_WORDS`, 20,000 as of the batch-model-data-accuracy fix — see below) is a hosted-API cost/latency optimisation and is inappropriate for file export.

**Bundle sections:**

| Section | Source |
|---------|--------|
| Preamble (~150 words) | Hardcoded DES + Three-Phase context |
| Model definition | `model.entityTypes`, `model.queues`, `model.bEvents`, `model.cEvents`, `model.performanceGoals` |
| Model definition (schedule-aware) | `extractResources()` includes `schedulePattern` summary for server types with weekly patterns |
| Experiment configuration | `config` parameter |
| Headline KPIs | `buildKpis(results.summary)` |
| Per-queue wait table | `results.summary.waitDist` (percentile summary) |
| Per-resource utilisation | `results.summary.perResource` |
| Schedule adherence | `results.summary.perResource[name].scheduleAdherence` for weekly-pattern servers |
| Confidence intervals | `results.aggregateStats` (omitted when absent — single-replication runs) |
| Goals pass/fail | `goalsToPrompt()` + `buildGoalGaps()` |
| Replication summary | `results.replications` (omitted when `replications.length === 1`) |

**UI placement:** New `"LLM Bundle (.md)"` option in the Export… popover (`src/ui/execute/index.jsx`). Disabled when no run result is held in component state.

**Test file:** `tests/llm/bundle-export.test.js` — 6 unit tests (basic structure, CI section omitted for single rep, goals table present, no truncation artefacts, preamble present, well-formed Markdown tables).

---

## 5. Development Workflow

### 5.1 Local setup

```bash
git clone git@github.com:sparky100/simmodlr.git
cd simmodlr
npm install
cp .env.example .env.local        # fill in VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
npm run dev                        # Vite dev server → http://localhost:5173
```

### 5.2 Testing

```bash
npm test                           # Vitest watch mode
npm test -- --run                 # Single pass (CI mode)
npm test -- engine                # Engine layer only
npm test -- ui                    # UI layer only
npm test -- db                    # Database layer only
node tests/engine/mm1_benchmark.js   # M/M/1 analytical gate (must exit 0)
node tests/engine/mmc_benchmark.js   # M/M/c analytical gate (must exit 0)
npm run build                     # Production build verification
```

**Test environment configuration:**

| Layer | Environment | Framework |
|-------|------------|-----------|
| `tests/engine/` | Node | Vitest |
| `tests/ui/` | jsdom | Vitest + React Testing Library |
| `tests/db/` | Node (mocked Supabase) | Vitest |

**Test patterns:**
- Engine tests: pass a fixed seed, assert deterministic output values.
- UI tests: query by ARIA role/label/text, never by CSS class. Test user workflows, not implementation details.
- DB tests: mock the Supabase client at module boundary; assert that `user_id` is always in the query filter.

**Schema contract (CLAUDE.md):** Any change that adds a field to `model_json`, `db/models.js` serialisation, or the Supabase schema *must* include a corresponding Vitest round-trip assertion in `tests/db/`. PRs without this are incomplete.

### 5.3 Branch and review strategy

| Branch | Purpose |
|--------|---------|
| `main` | Stable, deployed. All tests must pass before merge. |
| `sprint-XX` | Sprint feature branch. Merged to main at sprint close. |
| `claude/...` | AI-assisted development branch (automated tooling). |

**PR requirements:**
1. `npm test -- --run` exits 0.
2. Both benchmark scripts exit 0.
3. `npm run build` exits 0.
4. Any new `model_json` field has a round-trip test in `tests/db/`.
5. Any new engine feature has a corresponding UI exposure (no engine-only features — UI-Capability Parity rule).

### 5.4 CI/CD pipeline

GitHub Actions runs on every push to `main` and every PR:

```yaml
jobs:
  test:
    - npm ci
    - npm test -- --run
    - node tests/engine/mm1_benchmark.js
    - node tests/engine/mmc_benchmark.js
  build:
    - npm run build
```

Production deployment is a static Vite build (`dist/`) deployed to the hosting provider configured in the repository. Supabase Edge Functions are deployed separately via the Supabase CLI.

### 5.5 Coding conventions

| Convention | Rule |
|-----------|------|
| Component naming | PascalCase (`ModelDetail`, `BEventEditor`) |
| File naming | kebab-case folders, `index.jsx` entry points |
| Function naming | camelCase (`buildEngine`, `fireBEvent`) |
| Constants | UPPER_SNAKE_CASE (`MAX_C_PASSES`) |
| Styling | Inline style objects using `tokens.js`; no hardcoded hex or pixel values |
| Comments | Only when the WHY is non-obvious. No what-comments. No task references. |
| TypeScript | Allowed at schema/domain boundaries (ADR-009). No broad conversion. |
| React | Functional components only. No class components. |
| State management | Local `useState`/`useReducer`. No Redux or Zustand. |

---

## 6. Architectural Decision Records

Full records in `docs/decisions/`. Key decisions affecting day-to-day development:

| ADR | Decision | Impact |
|-----|---------|--------|
| ADR-003 | Safe evaluator strategy — no `eval` or `new Function` for condition evaluation | `conditions.js` owns all predicate evaluation. No dynamic JS in model logic. |
| ADR-004 | mulberry32 PRNG — seeded deterministic PRNG for all engine sampling | `distributions.js` never calls `Math.random()`. Seeds are stored with run records. |
| ADR-007 | Three authoring modes — all write to same `model_json` | Switching mode never loses data. All modes must stay in sync. |
| ADR-009 | TypeScript at boundaries only — no broad codebase conversion | TypeScript for schema types and public interfaces. Engine and UI remain JS/JSX. |
| ADR-010 | @xyflow/react for Visual Designer and Execute canvas | Graph metadata stored in `model_json.graph`. Layout is non-normative. |
| ADR-011 | Conditional routing schema — routing table with predicate nodes | Routing logic expressed as data, not code. Safe evaluator handles routing decisions. |
| ADR-015 | Explicit version milestones — user-initiated snapshots, not auto-versioning | `model_versions` table. Structural change detection flags when a version is stale. |
| ADR-016 | Schedule data separation — timetable rows extracted to `model_schedules` | `model_json` holds `scheduleRef` UUIDs. `resolveInlineSchedules()` merges before engine call. |
| ADR-017 | Health flag architecture and live warning system | Deterministic post-run evaluation (11 codes: H1–H11) + lightweight per-step live evaluation (8 codes: L1–L6). Both use engine summary data already available — no new engine state required for post-run. Live evaluation piggybacks on existing timeSeries snapshots with zero overhead when disabled. Accepted Sprint 88. Since extended to 13 post-run codes (H1–H13, adding resource-failure and cycle-limit flags) and 7 live codes (L1–L7); see §1.3 and §4.4a. |
| ADR-018 | Calendar-aware resource scheduling — weekly repeating capacity patterns on server entity types | `schedulePattern` field on EntityType. `expandWeeklyPatternToEvents()` pure engine function. `WeeklyPatternEditor.jsx` 24x7 grid UI. Per-shift utilisation and schedule adherence in results. V50–V56 validation rules. See `docs/decisions/ADR-018-calendar-scheduling.md`. |

---

## 7. Non-Negotiable Invariants

These rules are enforced in code and must not be violated by any PR. They are repeated here because violation typically produces subtle, hard-to-diagnose simulation errors.

1. **Engine purity.** `src/engine/` contains no React import, no DOM API call, no Supabase client call. Any file in `src/engine/` that imports from `react`, `@supabase`, or any browser-only API is a build error.

2. **Single engine entry point.** UI code calls `buildEngine()` from `src/engine/index.js` only. No UI component imports from `src/engine/phases.js`, `src/engine/macros.js`, or other engine internals.

3. **Centralised DB access.** No UI component queries Supabase directly. All DB calls go through `src/db/models.js`, `src/db/supabase.js`, `src/db/results-persistence.js`, or `src/db/runRecord.js`.

4. **Seeded RNG everywhere.** No `Math.random()` call exists in `src/engine/`. All random sampling uses `state.rng` (the run's mulberry32 instance). This ensures reproducibility.

5. **No dynamic code execution.** No `eval()`, `new Function()`, or `Function()` constructor exists anywhere in the codebase. Conditions and routing predicates are JSON trees evaluated by `conditions.js`.

6. **Type safety via Predicate Builder.** Operator sets are constrained by `valueType`. The Predicate Builder prevents operators that do not apply to the attribute type. No free-text logic field is ever added to the model editors.

7. **C-scan restart rule.** When any C-Event fires, the Phase C loop breaks and restarts from the highest-priority C-Event. This is not "reset to the top of the sorted list" — it restarts the *entire* while loop. Any optimisation that skips this restart changes simulation semantics.

8. **UI-Capability Parity.** Every engine feature is exposed in the UI editors. No engine capability may be exercised only by `model_json` hand-editing or by direct API calls. The UI is the authoritative interface.

9. **One canonical model_json.** All three authoring modes (Define editors, Describe / AI Generator, Draw / Visual Designer) write to the same `model_json` object. A change made in one mode is immediately visible in the others. No per-mode model shadow state.

10. **Schema contract.** Any field added to `model_json`, to the DB serialisation in `models.js`, or to the Supabase schema requires a Vitest round-trip test in `tests/db/`. This is a PR gate, not a suggestion.

11. **Engine never mutates its model argument.** `buildEngine()` must not modify the `model` object it receives. This invariant is required for the module-level `WeakMap` runtimeModel cache to be safe (multiple reps share the same object reference). Enforced by `tests/engine/model-immutability.test.js`, which deep-freezes the model before calling `buildEngine()`.

12. **Determinism contract.** The same `model_json` + `seed` must produce byte-identical summary fields (`served`, `reneged`, `avgWait`, `avgSojourn`, `avgWIP`, `finalTime`, `events_processed`) across any two runs, regardless of batch optimisation flags (`collectTrace`, `entityDetail`). Fixed-seed inline snapshots in `tests/engine/determinism-parity.test.js` are the enforcement gate.
