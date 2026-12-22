# simmodlr — AGENTS.md
*Architectural contract for all Codex sessions. Read this file in full before writing any code.*
*Last updated: 2026-12-21 | Reflects: ADR-026 four-tier end-to-end testing strategy (unit · in-process integration · Playwright browser E2E · live-service contracts) and Sprint 100 completion (Phases 0–4). Sprint 99 complete — preemption correctness and preempt-and-assign `ASSIGN(Queue, ServerType, PREEMPT, …)` (PR #571). Sprint 89 (inline probabilistic-branch editing) and Sprint 86 (calendar scheduling — ADR-018) also shipped.*

**Agent routing:** See `opencode.json` for agent profiles (build, plan, explore, code-reviewer, test-runner, ui-polish, db-migrate, security-audit, docs) and `.opencode/skills/` for reusable workflows. Use `@<agent-name>` to invoke a subagent.

**Current sprint tracking:**
- Latest completed sprint: Sprint 100 — End-to-End Confidence: four-tier testing strategy, live DB/RLS integration, Playwright browser E2E, streaming contracts and staging smoke (ADR-026; Phases 0–4 complete)
- Previous sprint: Sprint 99 — Preemption correctness and preempt-and-assign `ASSIGN(Queue, ServerType, PREEMPT, …)` (shipped; PR #571)
- Older sprint: Sprint 89 — Visual Designer inline probabilistic-branch editing (shipped)
- Sprint plans, closure reports, expert reviews and the build plan are maintained privately outside this public repository.

---

## 1. Project Purpose

simmodlr is a browser-based discrete-event simulation (DES) modelling tool implementing **Pidd's Three-Phase Method (A/B/C)**. Modellers define entity types, queues, B-Events, and C-Events using structured editors, run single or parallel replications, and view results in real time.

The tool is backed by Supabase for authentication, model storage, and run history.

**Target user:** A simulation modeller who understands DES concepts. The UI must never require them to write code or logic strings — all model logic is built through structured pickers and the Predicate Builder.

---

## 2. Tech Stack

| Layer | Technology | Version | Notes |
|---|---|---|---|
| Frontend framework | React | 18.3.1 | Functional components only. No class components. |
| Build tool | Vite | 5.4.0 | ESM throughout |
| Language | JavaScript (JSX) + incremental TypeScript | — | Existing JS/JSX remains valid. TypeScript is allowed for domain/schema boundaries under ADR-009. No linter currently installed. |
| Styling | Inline style objects | — | No CSS classes. No CSS framework. Tokens in `ui/shared/tokens.js` |
| Database / auth | Supabase JS client | 2.45.0 | PostgreSQL backend. Auth via Supabase Auth. |
| Test runner | Vitest | 1.6.0 | All layers — engine/DB/LLM in Node, UI in jsdom (see §12). |
| Edge Function tests | Deno `deno test` | — | `supabase/functions/**/*.test.ts`; run in CI per ADR-026 / Sprint 100 (Deno installed by CI action, not a package dependency). |
| Browser E2E tests | `@playwright/test` | — | ADR-026. Chromium only; `e2e/**` on the production build + local Supabase. Introduced in Sprint 100 Phase 3. No Cypress/Selenium/Puppeteer. |
| Canvas / DAG | `@xyflow/react` | — | ADR-010. Visual Designer authoring canvas and Execute live flow view, both lazy-loaded. `model_json.graph` drives layout. |
| Animation | SVG `<animateMotion>` | — | Entity token animation on execute canvas edges. Toggle in `user_settings`. |

**Do not introduce new dependencies without flagging them first.** The dependency list is intentionally minimal.

---

## 3. Repository Structure

```
project root
├── AGENTS.md                        ← this file
├── docs/
│   ├── addition1_entity_model.md   ← READ for Sprints 1–3 (entity schema, macros, distributions)
│   └── decisions/                  ← Architectural Decision Records (ADRs)
│       └── ADR-001-auth-model.md   ← Multi-user auth and public model rules
├── src/
│   ├── engine/                      ← Pure JS Three-Phase DES engine. No React. No DOM.
│   │   ├── index.js                 ← Main loop: Phase A, B, C; buildEngine(); runtimeModel WeakMap cache
│   │   ├── worker.js                ← Web Worker entry + INIT_RUN persistent-pool protocol
│   │   ├── replication-runner.js    ← runReplications(), createReplicationPool(); compactReplicationPayload()
│   │   ├── phases.js                ← fireBEvent(), fireCEvent()
│   │   ├── entities.js              ← Entity pool, queue discipline, waitingOf()
│   │   ├── distributions.js         ← Sampler functions
│   │   ├── conditions.js            ← Structured predicate evaluator (safe — ADR-003; no eval / new Function)
│   │   ├── statistics.js            ← CI helpers, summarizeEntitySummary, histogram builders
│   │   ├── macros.js                ← 24 effect macros (MACROS array is authoritative) — see §5.1
│   │   └── adapters/                ← Real-time data adapter layer (Sprint 57+)
│   │       ├── index.js             ← AdapterRegistry + nullRegistry (default, zero-cost pass-through)
│   │       ├── RestAdapter.js       ← Poll-based REST with TTL cache and 3× retry
│   │       ├── mockAdapter.js       ← Deterministic test stub (ships with production code, zero overhead)
│   │       └── types.js             ← JSDoc: DataSource, ParamSource, SystemSnapshot
│   ├── ui/
│   │   ├── editors/                 ← EntityTypeEditor, BEventEditor, CEventEditor, QueueEditor
│   │   │   ├── index.jsx
│   │   │   └── ScheduleManager.jsx  ← ADR-016 schedule list, detail view, new-schedule form
│   │   ├── execute/                 ← Run panel, VisualView, StepLog, EntityTable
│   │   │   └── index.jsx
│   │   └── shared/
│   │       ├── tokens.js            ← Style tokens (colours, spacing, typography)
│   │       ├── components.jsx       ← Shared UI components (DistPicker with family groups + sparkline)
│   │       ├── hooks.js             ← useViewport() hook (ResizeObserver); BP breakpoint constants
│   │       ├── ToastContext.jsx     ← Toast notification system (portal, variants, auto-dismiss)
│   │       ├── SkeletonPanel.jsx    ← Skeleton loading placeholder with CSS pulse animation
│   │       ├── KeyboardShortcutsModal.jsx ← Global ? shortcut modal
│   │       ├── DistHelp.js          ← Distribution family groups, help metadata, validateDistParams()
│   │       └── DistSparkline.jsx    ← 120×40 SVG sparkline previews for distributions
│   │   ├── AuthShell.jsx            ← Self-contained auth forms (sign-in, sign-up, password recovery)
│   │   └── ModelHistoryTab.jsx      ← Run history tab extracted from ModelDetail
│   ├── reports/
│   │   ├── reportGenerator.js       ← Dual-type (Senior Management / Technical) × dual-format (HTML / Markdown) report generator; exports generateReport(model, results, experimentConfig, runMeta, options) and sanitizeFilename
│   │   └── index.js                 ← Barrel: re-exports generateReport, sanitizeFilename
│   ├── llm/
│   │   ├── prompts.js               ← All LLM prompt builders; exports buildKpis, goalsToPrompt, buildGoalGaps (Sprint 82+)
│   │   ├── bundleExport.js          ← buildLLMBundle(model, results, config) → uncapped Markdown string (Sprint 82, new)
│   │   └── apiClient.js             ← streamNarrative, streamCompletion wrappers
│   ├── db/
│   │   ├── models.js                ← Supabase CRUD wrappers (incl. ADR-016 model_schedules functions)
│   │   ├── results-persistence.js   ← buildPersistedResultsJson, withResultsPayloadSize, resolveResultDetailLevel
│   │   └── supabase.js              ← Client singleton
│   └── App.jsx                      ← Auth listener + model library shell only. No sim logic.
├── tests/                           ← All tests. Mirrors src/ structure.
│   ├── engine/                      ← Engine unit tests (~76 files; see §12.1)
│   │   ├── three-phase.test.js      ← Phase A/B/C, restart rule (node env)
│   │   ├── distributions.test.js    ← Samplers, seeded RNG reproducibility
│   │   ├── macros.test.js           ← ARRIVE, SEIZE, COMPLETE, ASSIGN, RENEGE
│   │   ├── conditions.test.js       ← Safe evaluator, all operator types
│   │   └── entities.test.js         ← Queue disciplines: FIFO, LIFO, PRIORITY
│   ├── ui/                          ← UI tests (jsdom env — Sprint 2 onwards)
│   │   ├── editors/                 ← One file per editor component
│   │   ├── execute/                 ← Execute panel tests
│   │   └── shared/                  ← Predicate Builder, DistPicker tests
│   ├── db/                          ← DB wrapper tests (mocked Supabase — Sprint 3)
│   │   └── models.test.js
│   │   ├── determinism-parity.test.js ← Fixed-seed snapshots; must stay unchanged across engine changes
│   │   ├── quiet-mode.test.js       ← collectTrace=false suppresses trace without changing summaries
│   │   └── model-immutability.test.js ← Frozen-model safety gate for runtimeModel cache
│   ├── mcp/                         ← Tool logic of the local MCP server (mcp/src), via the unit project
│   └── setup.js                     ← Global setup: jsdom config, Supabase mock
├── mcp/                             ← Local MCP server for AI assistants (own package.json — see below)
└── .env.local                       ← Not committed. See §7 for required vars.
```

**`mcp/` — local MCP server.** Lets an AI assistant on the user's own computer (Claude Desktop, Claude Code, Cursor, …) read the model schema (`docs/model-schema-for-llm.md`, a section at a time), validate, run (replications, 95% CIs, bottleneck/overload checks, goals met per replication, how entities finished), compare two versions (same random numbers, paired CIs with Flow's Bonferroni correction), show results period by period, sweep one parameter over a range (Flow's own `enumerateSweepableParams`/`applySweepValue`, same seeds per value), trace one run (rules that fired or never did, who was left where, the event log), edit saved files by path, and save models as Flow export files that **+ New Model → Import a file** accepts. It imports Flow's own engine, validator, `buildKpis` and CI code straight from `src/`, so its results match the app; nothing in `src/` depends on it. It has its own `package.json` (MCP SDK, zod, esbuild, mcpb), so the app's dependency list is unchanged. `npm run pack` in `mcp/` bundles everything, schema included, into `flow-mcp.mjs` and the one-click Claude Desktop extension `flow.mcpb`, and publishes both, with `flow-mcp-version.json`, to `public/downloads/`. The app serves them from there through the **Connect AI app** dialog in the Model Library header (`src/ui/AiAppConnectModal.jsx`), which shows the version on offer, so users never need GitHub. **These files are build output and are not committed:** the root `npm run build` runs `build:mcp` first (`prebuild`), so every deploy ships a bundle built from the same commit as the app; the hosting provider must build with `npm run build` (not `vite build` directly). `mcp/package.json` is the only place the MCP version is set; builds are stamped with the git commit. Installed servers check `flow-mcp-version.json` at startup and, when a newer version is deployed, tell the user to download it again (`mcp/src/update-check.js`; opt-out `--no-update-check` / `FLOW_MCP_UPDATE_CHECK=off`). The `mcp-bundle.yml` workflow runs the end-to-end tests and packs the extension when anything the bundle contains changes. Tool logic is tested in `tests/mcp/`; the server end-to-end over MCP stdio in `mcp/test/` (`npm test` there). Setup for users: `mcp/README.md`.

**Architecture rules that must never be violated:**
- `src/engine/` has zero React imports and zero DOM access. It is pure JavaScript.
- `src/ui/` components never import engine internals directly, except `buildEngine()` which is called only from `execute/index.jsx`.
- All Supabase access goes through `src/db/models.js` or `src/db/supabase.js`. Never query Supabase directly from a UI component.
- `tokens.js` is the single source of truth for all colours, spacing, and font sizes. Never hardcode style values.
- TypeScript is permitted incrementally for shared contracts and low-risk modules. Do not start a broad conversion without an explicit migration task.

---

## 3b. UI-Capability Parity Rule

**Every engine or AI capability added must be exposed in the UI across all relevant workspaces.** This rule exists because multiple sprints built engine features (COST macro, PREEMPT, FAIL, REPAIR, SET_ATTR) that were not accessible from the UI until a catch-up sprint.

Before closing a sprint that adds an engine macro, AI prompt capability, or new model field:
1. Confirm the capability is accessible from the relevant editor (BEventEditor, CEventEditor, QueueEditor, EntityTypeEditor)
2. Confirm the execution panel surfaces any corresponding output (KPI, chart, table, log entry)
3. Confirm the AI prompts receive any new data needed to reason about the capability
4. If any of these three points is not satisfied, add a follow-on item to the next sprint plan before closing

This rule applies symmetrically: if an AI capability is added (new prompt field, new analysis), the UI must reflect it (new chart, new card, new view, new tooltip).

---

## 3a. Build-On Rule — Read Before Changing

This project has an **existing working application**. the agent must never rewrite a working component from scratch. The correct approach for every task is:

1. **READ** the target file and show the relevant current code
2. **IDENTIFY** what already works and must be preserved
3. **EXTEND or FIX** only what the audit says is wrong
4. **CONFIRM** the change is minimal — not a rewrite

If Codex finds itself rewriting a file that the audit marked as working (✓), stop and flag it. The correct action is always extension or targeted fix.

**Working components that must not be replaced — only extended:**

| File | What works | What is wrong |
|---|---|---|
| `src/engine/index.js` | Three-Phase A/B/C loop structure; collectTrace/entityDetail batch options; runtimeModel WeakMap cache | Nothing known broken — preserve entirely |
| `src/engine/macros.js` | All 24 macros correct (the `MACROS` array is the authoritative list — see §5.1) | Nothing — preserve entirely |
| `src/engine/entities.js` | All six queue disciplines (FIFO, LIFO, PRIORITY, PRIORITY(attr), SPT, EDD) dispatched via `selectWaiting()` / `queueDisciplineComparator()` | Nothing known broken — preserve entirely |
| `src/engine/conditions.js` | Structured predicate evaluator (ADR-003) — no `eval` / `new Function` anywhere in the engine | Nothing known broken — preserve entirely |
| `src/engine/distributions.js` | All sampler functions; seeded `mulberry32` + `deriveSubSeed` stream registry (no-`Math.random` rule enforced in CI by `benchmark-gate.yml`) | Nothing known broken — preserve entirely |
| `src/ui/editors/index.jsx` | All editors work; operator filtering, explicit C-Event priority field, and token refresh (C8) are in place | Nothing known broken — extend in place |
| `src/ui/execute/index.jsx` | ExecuteCanvas, BottomPanel, StepLog, EntityTable, run history, replication runner | VisualView retained as fallback for empty models |
| `src/db/models.js` | Multi-user CRUD wrappers | User-scoped model/run queries, run stats, result persistence, owner-guarded delete |
| `src/App.jsx` | Auth listener, model library shell | Back button discards silently (Sprint 2) |
| `src/ui/ModelLibrary.jsx` | Model library browser with search, sort, tag-chip filter (My Models / Public / Community tabs); Templates tab unchanged | Filter state is tab-scoped `useState` inside `ModelLibrary`; no new props on the component |
| `tests/` | Strong coverage across engine, UI, DB, and LLM layers (see `tests/` and §12.1); full suite green and enforced in CI (`.github/workflows/ci.yml`) | Nothing — keep the suite green |

---

## 4. Three-Phase Method — Mandatory Implementation Rules

This is the most critical section. Every engine change must be validated against these rules.

### 4.1 The Required Loop Structure

```javascript
// CORRECT Three-Phase loop — this is the law
while (fel.length > 0 && !terminationConditionMet()) {

  // PHASE A — Clock advance
  const T_now = fel[0].scheduledTime;

  // PHASE B — Fire all B-Events at T_now (deterministic)
  const bEventsNow = fel.filter(e => Math.abs(e.scheduledTime - T_now) < 1e-9);
  for (const bEvent of bEventsNow) {
    removeFEL(bEvent);
    fireBEvent(bEvent, state);
  }

  // PHASE C — Iterative conditional scan with restart rule
  let cFired = true;
  let passCount = 0;
  while (cFired) {
    cFired = false;
    passCount++;
    if (passCount > MAX_C_PASSES) {
      logWarning('Phase C truncated after ' + MAX_C_PASSES + ' passes');
      break;  // ← must surface warning to UI, not silently discard
    }
    for (const cEvent of sortedByPriority(cEvents)) {
      if (conditionIsTrue(cEvent, state)) {
        fireCEvent(cEvent, state);
        cFired = true;
        break;  // ← RESTART from top of for-loop — THIS IS THE RESTART RULE
      }
    }
  }
}
```

### 4.2 Rules That Must Never Be Violated

- **The restart rule is non-negotiable.** When a C-Event fires, the scan must `break` and restart from Priority 1. Completing the full C-Event list before restarting is incorrect and produces priority inversion.
- **Phase C truncation must be visible.** When `MAX_C_PASSES` is hit, a warning banner must appear in the UI and a log entry must be written. Silent truncation is a correctness bug. The cap is currently 100 — raise to 500 and make it configurable.
- **Phase B fires all events at `T_now`.** Use floating-point tolerance `< 1e-9` when comparing scheduled times. Do not advance the clock mid-Phase-B.
- **The FEL is sorted at all times.** New B-Events are inserted in scheduled-time order. Never append to the end.
- **The engine is stateless between calls.** `buildEngine(model, seed, maxCycles)` constructs a fresh state object. The one exception is a module-level `WeakMap` that caches the resolved `runtimeModel` keyed by the raw model object — this is safe because the engine must never mutate its model argument (enforced by `tests/engine/model-immutability.test.js`).

### 4.3 C-Event Priority

- Priority is an explicit integer field on each C-Event, set by the modeller in the editor.
- Lower integer = higher priority. Priority 1 fires before Priority 2.
- Priority must be displayed and editable in the UI — the current implicit array-order approach is not acceptable.
- Drag-to-reorder is the target UX for priority assignment.

---

## 5. Entity & Action Vocabulary

**Full specification:** `docs/addition1_entity_model.md` — read this before any Sprint 1–3 work.

### 5.1 Effect Macros

| Macro | Phase | Syntax | Purpose |
|---|---|---|---|
| `ARRIVE` | B-Event | `ARRIVE(EntityType[, QueueName])` | Creates entity, places in queue (defaults to `TypeName+"Queue"`), schedules next arrival |
| `ASSIGN` | C-Event | `ASSIGN(QueueName, ServerType)` | Removes entity from named queue, binds to a free server, schedules cSchedule B-events |
| `ASSIGN … PREEMPT` | C-Event | `ASSIGN(QueueName, ServerType, PREEMPT[, Criterion][, Policy][, MAX:n][, MINSERVICE:t])` | Preempt-and-assign (Sprint 99, `src/engine/preemptAssign.js`): idle server → plain ASSIGN; otherwise interrupts a busy server whose job ranks strictly below the queue head (queue discipline key or `PRIORITY(attr)`; equal rank never interrupts) and hands it to the head in the same firing. Policy `RESUME` (default) / `RESTART` / `RESAMPLE` / `DROP:Queue`. Validated by V81 |
| `COMPLETE` | B-Event | `COMPLETE()` | Marks entity as served, records stats, removes from active service |
| `RELEASE` | B-Event | `RELEASE(ServerType[, TargetQueue])` | Frees server, optionally routes entity to a target queue |
| `RENEGE` | B-Event | `RENEGE(ctx)` | Removes entity from queue after patience timeout; always use `ctx` |
| `RENEGE_OLDEST` | C-Event | `RENEGE_OLDEST(EntityType)` | Removes the oldest entity of the given type from its queue |
| `BATCH` | C-Event | `BATCH(QueueName, N\|Entity.attrName)` | Accumulates N entities from named queue into a parent batch entity |
| `UNBATCH` | B-Event | `UNBATCH(QueueName)` | Restores batch children to the named queue |
| `FILL` | B or C | `FILL(ContainerName, amount)` | Adds amount to a named container (clamped to capacity) |
| `DRAIN` | C-Event | `DRAIN(ContainerName, amount)` | Removes amount from container; no-op if level < amount |
| `PREEMPT` | B or C | `PREEMPT(ServerType[, Criterion])` | Interrupts in-progress service; displaced entity re-queues with remaining service time (any distribution); its original completion B-event never fires (service epoch). V81 warns if a C-event fires it without checking `idle(ServerType)` — prefer `ASSIGN … PREEMPT` |
| `FAIL` | B-Event | `FAIL(ServerType)` | Places server into failed state; interrupts in-progress service |
| `REPAIR` | B-Event | `REPAIR(ServerType)` | Restores failed server to idle |
| `SPLIT` | B or C | `SPLIT(EntityType, N, TargetQueue)` | Creates N−1 clones of the current entity, places them in TargetQueue |
| `COSEIZE` | C-Event | `COSEIZE(QueueName, Srv1, Srv2[, ...])` | Atomically seizes one entity and multiple server types; fails cleanly if any server unavailable |
| `MATCH` | C-Event | `MATCH(TypeA, QueueA, TypeB, QueueB, TargetQueue)` | Pairs one entity from each queue into a combined batch in TargetQueue |
| `SET` | B or C | `SET(varName, expr)` | Sets a model-level state variable to an arithmetic expression |
| `SET_ATTR` | B or C | `SET_ATTR(attrName, expr)` | Sets a named attribute on the current entity instance |
| `COST` | B or C | `COST(expr)` | Accumulates expression value to `summary.totalCost` and entity `__cost` |
| `DELAY` | C-Event | `DELAY(QueueName[, N])` | Resource-free activity: moves waiting entities from the queue into a timed delay without seizing any server; duration comes from the C-Event's cSchedules. Optional N drains at most N entities per firing (slot-capacity pattern) |
| `FINISH` | C-Event | `FINISH(ServerType)` | Ends the in-progress service on a busy server of the given type immediately — condition-driven completion for activities of unknown duration |
| `RELEASE_COSEIZED` | B-Event | `RELEASE_COSEIZED([Srv1, Srv2, ...][, TargetQueue])` | Atomically releases all listed co-seized servers held by the context entity and returns it to a queue — the multi-resource counterpart to RELEASE (releases all or none) |
| `CANCEL` | B or C | `CANCEL(EventName)` | Removes pending FEL entries named EventName that were scheduled for the context entity (e.g. a competing timeout); no-op with a log message if none pending |
| `ROUND_ROBIN` | B or C | `ROUND_ROBIN(StateVar, N)` | Advances StateVar through a 0..N−1 rotation (wrapping after N−1); pair with routing rows comparing StateVar to each index to cycle entities across N destinations |

**All 24 macros above are implemented in `src/engine/macros.js` — the `MACROS` array in that file is the authoritative list.** All 24 are exposed in the editors via `src/ui/editors/helpers.jsx` (and, for DELAY, the C-Event editor's delay mode). New macros require updating `docs/addition1_entity_model.md` and adding tests before use.

### 5.2 Prohibited Action Patterns

```javascript
// PROHIBITED — any of these in conditions.js, macros.js, or any editor
new Function(effectString)()   // XSS risk — audit finding C1
eval(effectString)             // XSS risk
Function(effectString)()       // XSS risk — any variant

// The 'Custom...' option in DropField feeds new Function() — REMOVE IT ENTIRELY
// Do not recreate a free-text escape hatch under any name
```

### 5.3 Condition Evaluation

All conditions are evaluated by a **safe expression evaluator** — never by `new Function()` or `eval()`. The evaluator receives a parsed predicate JSON object (as defined in `docs/addition1_entity_model.md` Section 4) and resolves variable references against the live simulation state object.

```javascript
// CORRECT — safe evaluator pattern
function evaluateCondition(predicate, state) {
  const value = resolveVariable(predicate.variable, state); // dot-notation lookup
  return applyOperator(value, predicate.operator, predicate.value);
}

// NEVER pass strings to execution
function evaluateCondition(conditionString, state) {
  return new Function('state', conditionString)(state); // PROHIBITED
}
```

---

## 6. Queue Discipline Rules

Queue discipline is enforced **in the engine** via `queueDisciplineComparator()` in `src/engine/entities.js`. It is not a UI-only configuration.

| Discipline | Entity Selection Rule | Tiebreaker |
|---|---|---|
| `FIFO` | Smallest `arrivalTime` among candidates | — |
| `LIFO` | Largest `arrivalTime` among candidates | — |
| `PRIORITY` | Smallest `Entity.priority` attribute value | FIFO on equal priority |
| `PRIORITY(attrName)` | Smallest value of the named entity attribute | FIFO on equal value |
| `SPT` | Smallest `attrs.serviceTime` or `attrs.processingTime` | FIFO on equal value |
| `EDD` | Smallest `attrs.dueDate` | FIFO on equal value |

All six disciplines are fully implemented in `src/engine/entities.js`. The `QueueEditor` dropdown may expose all implemented disciplines.

**Rule:** Never show a UI discipline option that the engine does not honour. If a new discipline is added to the UI it must be simultaneously implemented in `queueDisciplineComparator()`.

---

## 7. Model Definition UI

The model editor is the primary surface through which modellers interact with simmodlr. It is a **tab-based, form-driven interface** — not a visual DAG canvas (that is a future sprint). Every element of a simulation model is defined through dedicated editor components, each with its own create / update / delete workflow.

This section documents what exists, the rules for working on each editor, and the target state for editors that are incomplete.

### 7.1 Editor Architecture

All editors live in `src/ui/editors/index.jsx`. They are tab-based panels within the `ModelDetail` view. Each editor is responsible for one model element type and follows the same structural pattern:

```
ModelDetail (parent)
├── Tab: Entity Types    → EntityTypeEditor + AttrEditor
├── Tab: State Variables → StateVarEditor
├── Tab: B-Events        → BEventEditor
├── Tab: C-Events        → CEventEditor + ConditionBuilder
├── Tab: Queues          → QueueEditor
└── Tab: Execute         → execute/index.jsx (run panel)
```

**Editor rules that apply to all tabs:**

- Every editor reads from and writes to `model_json` in Supabase via `src/db/models.js`. No editor stores local-only state that is not persisted.
- Save is manual — the modeller clicks Save. Save feedback is delivered via the `ToastContext` toast system (success/error toasts). The old `saveStatus` state banner was removed in Sprint 50 and replaced with toasts.
- The Back button currently discards unsaved changes silently. This is a known defect — it must warn the user before navigating away. Do not add new navigation without this guard.
- Editors must validate before persisting — `validateModel()` in `src/engine/validation.js` is the authoritative rule set (see Section 8).
- No editor may introduce a free-text field for simulation logic. All logic entry uses structured pickers and the Predicate Builder only.

### 7.2 Entity Type Editor (`EntityTypeEditor` + `AttrEditor`)

**What exists:** Working. Modellers can define entity classes with typed attributes. The `AttrEditor` sub-component handles individual attribute rows.

**What it must do:**
- Allow the modeller to create, rename, and delete Entity Classes.
- For each Entity Class, allow the modeller to add, edit, and remove attributes.
- Each attribute must have: name (string, unique within class), valueType (number | string | boolean), defaultValue (must match valueType), optional allowedValues list (string only), mutable flag (boolean).
- Deleting an Entity Class that is referenced by a C-Event condition or entity filter must warn the modeller that dependent conditions will become invalid, and must trigger re-validation.

**Known gaps:**
- `valueType` metadata is defined on tokens but never read by the UI (audit finding). Operator filtering in the Predicate Builder depends on this — fix in Sprint 2.
- No warning on deletion of a referenced entity class.

**Data written to `model_json`:** Conforms to the Entity Class schema in `docs/addition1_entity_model.md` Section 2.

### 7.3 State Variable Editor (`StateVarEditor`)

**What exists:** Working. Modellers can define user-level numeric state variables.

**What it must do:**
- Allow the modeller to create, rename, and delete user-defined state variables.
- Each variable must have: name (unique, no collision with `Resource` or `Queue` namespace), valueType (number only for user-defined vars), initialValue (number), resetOnWarmup flag (boolean, defaults true), showInSwitches flag (boolean, defaults true — hides the variable from the Switches readout on the Execute canvas when false).
- Deleting a state variable referenced in a C-Event condition must warn and invalidate the affected conditions.

**Known gaps:**
- No deletion reference check.
- No namespace collision validation against `Resource.*` and `Queue.*` (V10).

### 7.4 B-Event Editor (`BEventEditor`)

**What exists:** Working. Modellers define B-Events with schedule rows.

**What it must do:**
- Allow the modeller to create, rename, and delete B-Events.
- Each B-Event has an ordered list of schedule rows. Each schedule row specifies: a macro action (from the permitted vocabulary — ARRIVE, COMPLETE, ASSIGN, RENEGE), the target resource/queue/variable depending on the macro, and a delay distribution (selected via `DistPicker`).
- B-Event names must be unique within the model.
- Deleting a B-Event must detect and warn about any C-Event schedules that reference it by ID (audit finding C6 — stale references currently become silent no-ops).

**ADR-016 Schedule Rules (Sprint 73):**
- A B-Event's timetable schedule rows are stored in `model_schedules` and referenced by `bEvent.schedules[].scheduleRef` (UUID). Inline `rows[]` in `model_json` are migration artefacts only.
- The `ScheduleManager` tab in ModelDetail allows the modeller to view, create, edit, and delete schedules for a model. `ScheduleDetail` shows paginated rows with CSV export.
- The Execute panel shows a "Timetable:" dropdown when `modelSchedules.length > 1`, letting the modeller choose which schedule to apply for the next run.

**Known gaps:**
- None open. The Sprint 1 audit findings previously listed here (C6 stale-reference detection, C10 numeric inputs, C11 DistPicker import) are all resolved — see §10.1.

### 7.5 C-Event Editor (`CEventEditor` + `ConditionBuilder`)

**What exists:** Working structure. `CEventEditor` manages C-Events with condition rows and action schedules. `ConditionBuilder` provides a token + operator + value row UI.

**What it must do:**
- Allow the modeller to create, rename, and delete C-Events.
- Each C-Event has: an explicit integer priority field (1 = highest), a condition built using the Predicate Builder, and an ordered list of action schedule rows.
- Priority must be displayed as an explicit numbered field — not inferred from array order. The modeller must be able to drag to reorder C-Events, with priority numbers updating automatically.
- The condition must use the Predicate Builder exclusively — no free-text entry permitted.
- Compound AND/OR conditions must be supported with explicit precedence display.

**Known gaps:**
- None open from the original audit. The Sprint 1–2 findings previously listed here are resolved: explicit priority field with reorder (`CEventEditor.jsx`), `valueType`-driven operator filtering (`ConditionBuilder.jsx`, covered by `tests/ui/shared/predicate-builder.test.jsx`), and the C8 stale-token issue (fixed via `useMemo` in `ConditionBuilder.jsx` — see §10.1).

### 7.6 Queue Editor (`QueueEditor`)

**What exists:** Working. Modellers can create, rename, and delete queues. FIFO / LIFO / Priority discipline options are shown.

**What it must do:**
- Allow the modeller to create, rename, and delete Queue nodes.
- Each Queue has: a name, a discipline (FIFO | LIFO | PRIORITY | PRIORITY(attr) | SPT | EDD — all six implemented in the engine, see §6).
- The discipline dropdown must only show options the engine actually implements.

**Known gaps:**
- None open. C2 (engine ignored `q.discipline`) was fixed in Sprint 1 — all six disciplines are enforced via `queueDisciplineComparator()` in `src/engine/entities.js`.

### 7.7 Distribution Picker (`DistPicker`)

**What exists:** Working. `DistPicker` in `components.jsx` renders family-grouped distribution options with sparkline previews (`DistSparkline.jsx`) and registry-driven parameter inputs. The old missing-import crash (C11) was fixed in Sprint 1.

**What it must do:**
- Render as a two-step picker: first select distribution type from a dropdown, then display parameter inputs appropriate for that type.
- Parameter inputs must use `type="number"` for all numeric parameters.
- Must include a "Import from CSV" option that triggers file selection, parses the CSV in the browser, lets the modeller select a column, and stores the extracted values array in the distribution object (see AGENTS.md Section 7.3 and `docs/addition1_entity_model.md` Section 6.3).
- The picker must be usable anywhere a Distribution is required: B-Event schedule rows, Source node inter-arrival configuration, RENEGE patience time.
- The distribution registry in `distributions.js` drives the picker — the picker reads registered types to build its dropdown. Adding a new distribution type to the registry automatically makes it available in the picker.

**Known gaps:**
- None open from the original audit (C10 and C11 resolved — see §10.1).

### 7.8 Execute Panel (`execute/index.jsx`)

**What exists:** Working. The execute panel provides: a Run button, an ExecuteCanvas (topology-derived live flow view with @xyflow/react), a StepLog (phase-tagged event log with clock timestamps), an EntityTable (entity status), a BottomPanel (collapsible tabs for log, entities, stage KPIs, charts), and a run history tab showing last 20 runs.

**What it must do:**
- Run `validateModel()` before calling `buildEngine()` — `src/engine/validation.js` is the authoritative rule set (~86 codes; see Section 8). Block Run if validation fails. Surface errors inline in the relevant editor tab, not only in the execute panel.
- Accept a seed input field — the modeller can set or randomise the seed. The seed is stored with the run record.
- Display the Phase C truncation warning if the cap is hit during a run.
- The stats panel overview tab currently always shows Runs count as 0 (`model.stats` never populated). This must be fixed so that completed runs update the stats count.
- The ExecuteCanvas, StepLog, and EntityTable are working and must not be broken by any changes.

**Known gaps:**
- All Sprint 1–5 gaps resolved.

### 7.9 Model Library (`App.jsx` + `ModelCard`)

**What exists:** Working. `App.jsx` manages the model library listing. `ModelCard` displays each model with title and owner avatar.

**Known gaps:**
- `const owner = null` hardcoded in `ModelCard` — avatar always blank (audit finding). Fix in Sprint 2.
- Version tag hardcoded as `"v6"` in `ModelDetail` — package is v7.0.0. Fix in Sprint 2.

### 7.10 UI Rules — Applies to All Editor Work

These rules apply to every change made to any component in `src/ui/`:

```
✓  All logic entry through structured pickers and Predicate Builder — no free-text fields
✓  All style values from tokens.js — no hardcoded colours, spacing, or font sizes
✓  Save status banner (saving / saved / error) preserved on all model-mutating operations
✓  Navigation away from unsaved changes must prompt the user first
✓  Validation errors surfaced inline in the editor tab where the error lives
✓  Distribution Picker used wherever a Distribution is required — no ad-hoc inputs
✓  Queue discipline dropdown shows only options implemented by the engine
✓  C-Event priority is an explicit integer field — never implicit array order
✓  User-facing labels prefer plain English first; technical terms, IDs, codes, and raw formats are secondary detail
✗  No class components
✗  No CSS classes — inline style objects only
✗  No direct Supabase queries in UI components — use src/db/models.js
✗  No engine imports in UI components except buildEngine() in execute/index.jsx
```

### 7.11 Plain-English Presentation Rule

simmodlr supports advanced modellers, but user-facing wording must not assume that every user wants engine or statistical jargon as the first layer of explanation.

**Rule:** user-facing presentation follows a two-layer pattern:

1. **Primary label in plain English** — explain the action, result, or decision in ordinary language
2. **Technical detail as support** — keep domain terms, method names, IDs, validation codes, JSON formats, and raw schema concepts in helper text, tooltips, captions, or expandable advanced sections

Examples:
- Prefer **Run** over **Execute**
- Prefer **Results** over **Analysis** when the destination is the results workspace
- Prefer **Ignore early results** with helper text noting the technical term **warm-up period**
- Prefer **Real-world start date and time** with helper text noting **epoch**
- Prefer **Arrival event to populate** over **Target B-event ID**

**Additional presentation requirements:**
- Group content by user question before technical structure: *What happened? Can I trust this? What should I do next?*
- Use progressive disclosure for advanced configuration formats such as raw JSON mappings
- State the user consequence before the internal code or validator rule
- Results and analysis surfaces should present outcome summaries before method details

---

---

## 8. Pre-Run Model Validation

All validation runs before `buildEngine()` is called via `validateModel(model)` in `src/engine/validation.js`. Returns `{errors, warnings}`. Errors block the run; warnings show a banner but allow execution. Each issue carries `{code, message, tab}`.

**`src/engine/validation.js` is the authoritative rule set — ~86 distinct codes as of Sprint 89.** The tables below are an illustrative partial reference (V1–V37 plus a few warning codes), not an exhaustive list. Beyond what is tabled here, the code implements: **V38–V70** (including sub-codes **V38b–V38e**), and the code families **V-SKILL-1..7** (skills matrix), **V-SLOT-1** (slot capacity), **V-CAL-1/2** (calendar scheduling, ADR-018), **W-CAP-01/02** (capacity warnings), and **W-FAIL-01** (failure-config warning). When in doubt, read the source — do not treat these tables as complete.

Note: V7 does not exist — the numbering jumps from V6 to V8 in both docs and code.

### Blocking Errors (run prevented)

| Code | Rule |
|---|---|
| V1 | Every entity type must have a unique, non-empty name |
| V2 | Attribute names must be unique within each entity type |
| V3 | Every `defaultValue` must match its declared `valueType` |
| V4 | A queue with `discipline: "PRIORITY"` requires the entity type to have a `priority` attribute of type `number` |
| V5 | Distribution parameters must be within valid bounds |
| V6 | Every `schedules[].eventId` and `cSchedules[].eventId` must reference an existing B-event ID |
| V8 | Model must have at least one ARRIVE source and at least one COMPLETE/RENEGE sink; both missing = error, one missing = warning |
| V9 | C-event conditions must reference only defined queue names |
| V10 | Attribute names must not start with reserved namespace prefixes `Resource` or `Queue` |
| V12 | Piecewise distribution must have at least one period, start at time 0, nested piecewise not supported |
| V13 | Piecewise periods must be sorted ascending by `startTime` |
| V14 | Shift schedule must have numeric times, start at 0, be ascending, capacity integer ≥ 1 |
| V17 | Routing table entries must reference defined queues; routing and RELEASE target are mutually exclusive |
| V18 | Probabilistic routing probabilities must sum to 1.0 ±0.001 |
| V19 | Server entity type `count` must be integer ≥ 1 |
| V20 | Queue `capacity` must be integer ≥ 1 when set; `overflowDestination` must reference a defined queue |
| V21 | `balkProbability` must be in [0, 1] |
| V22 | BATCH size must be integer ≥ 2; referenced queue must exist |
| V23 | UNBATCH target queue must exist |
| V24 | `loopConfig.maxLoopCount` must be integer ≥ 1 |
| V26 | Container `id` must be unique and non-empty; `capacity` > 0; `initialLevel` ≥ 0 and ≤ capacity |
| V27 | FILL/DRAIN must reference a declared container ID |
| V30 | B-Event with probabilisticRouting to null (exit) must have COMPLETE() or RENEGE() effect |
| V31 | B-Event routing to a null (exit) destination must end with COMPLETE() or RENEGE() in its effect list |
| V32 | B-Event or C-event effect list must not contain more than one terminal lifecycle sink (COMPLETE/RENEGE) |
| V33 | B-Event with a single 100% probabilistic null exit and COMPLETE — warning only (valid but unusual) |
| V34 | `experimentDefaults.replications` must be a positive integer |
| V35 | `experimentDefaults.warmupPeriod` must be less than `maxSimTime` |
| V36 | Server failure settings (`mtbfDist`/`mttrDist`) are only valid on server entity types |
| V37 | When either `mtbfDist` or `mttrDist` is set, both must be present and valid |

> **Note:** V7 is intentionally skipped. V25 (warning) and V28–V29 (warnings) appear in the Warnings table below.

### Warnings (run proceeds, banner shown)

| Code | Rule |
|---|---|
| V11 | Normal distribution where `mean < 2 × stddev` — negative samples likely (engine clamps to 0) |
| V15 | A shift change time is after the configured run duration (shift will never fire) |
| V16 | No `maxSimTime` or `terminationCondition` configured — run may execute until cycle limit |
| V25 | `RENEGE(TypeName)` silently fails; the correct form is `RENEGE(ctx)` |
| V28 | `epoch`, when set, must be a valid ISO 8601 datetime string |
| V29 | A C-event whose `cSchedules` all have a `when` predicate has no fallback entry — entities matching no condition receive no service |
| W-CAP-01 | Multi-class resource contention detected — multiple customer types competing for the same server type |
| W-CAP-02 | Very high arrival rate detected — arrival rate exceeds service capacity by more than 20% |

---


## 9. Probability Distributions
The distribution system is **open and extensible**. New distribution types can be added without modifying the engine core. The currently supported distributions are documented in `docs/addition1_entity_model.md` Section 6 — that list is a snapshot of what is implemented, not a closed specification.

### 9.1 Currently Supported Distributions

All 11 distributions below are registered in `src/engine/distributions.js`. All numeric parameter values in model JSON must be strings (e.g. `"5"`, not `5`).

| Type | Key Parameters | Notes |
|---|---|---|
| `Fixed` | `value` | Deterministic. Used for M/D/1 benchmarks. |
| `Uniform` | `min`, `max` | `max > min` enforced at validation |
| `Exponential` | `mean` | mean > 0. Primary inter-arrival distribution. |
| `Normal` | `mean`, `stddev` (lowercase) | Negative samples clamped to 0 for durations; V11 warns if mean < 2×stddev |
| `Triangular` | `min`, `mode`, `max` | `min ≤ mode ≤ max` enforced |
| `Erlang` | `k`, `mean` | k must be positive integer; mean > 0 |
| `Empirical` | `values[]` | Samples uniformly from inline list; also supports CSV import |
| `Piecewise` | `periods[]` each with `startTime`, `dist`, `distParams` | First period at time 0; sorted ascending |
| `ServerAttr` | `attr` (attribute name) | Reads named attribute from the matched server entity; returns max(0, value) or 1 if not found |
| `EntityAttr` | `attr` (attribute name) | Reads named attribute from the arriving customer entity; returns value or 0 if not found |
| `Schedule` | `times[]` or `rows[]` with optional `jitter` (Normal or Uniform) | Planned absolute arrival times; exhausts and stops |

**`lognormal` is not implemented** — do not reference it in model JSON or documentation.

### 9.2 Distribution Architecture — Extensibility Rules

The sampler in `distributions.js` must use a **registry pattern**, not a switch statement or if-else chain. Every distribution is registered as a named handler. Adding a new distribution type requires only adding a new entry to the registry — no changes to the engine, the macro layer, or the validation framework.

```javascript
// CORRECT — registry pattern
const distributionRegistry = {};

function registerDistribution(type, { validate, sample, describe }) {
  distributionRegistry[type] = { validate, sample, describe };
}

function sampleDistribution(dist, rng) {
  const handler = distributionRegistry[dist.type];
  if (!handler) throw new ModelError(`Unknown distribution type: '${dist.type}'`);
  return handler.sample(dist, rng);
}

// Adding a new distribution requires only this — no engine changes
registerDistribution('weibull', {
  validate: (d) => { /* check shape > 0, scale > 0 */ },
  sample:   (d, rng) => d.scale * Math.pow(-Math.log(1 - rng()), 1 / d.shape),
  describe: (d) => `Weibull(shape=${d.shape}, scale=${d.scale})`
});
```

```javascript
// PROHIBITED — closed switch statement that requires engine changes to extend
function sampleDistribution(dist, rng) {
  switch (dist.type) {
    case 'exponential': return ...
    case 'uniform':     return ...
    // Adding a new type here requires touching this function — prohibited pattern
  }
}
```

### 9.3 CSV-Imported Empirical Distributions

The engine supports empirical distributions built from imported CSV data. This is a first-class distribution type, not a workaround.

**How it works:**
1. The modeller uploads a CSV file via the Distribution Picker UI.
2. The UI parses the CSV, extracts the numeric column, and stores the values array in the model JSON — identical to the inline `empirical` type.
3. The model JSON also stores the original filename as `sourceFile` for display purposes only. The engine never reads the filename.
4. At runtime, the engine samples from the stored values array using the seeded PRNG — no file access occurs at run time.

```json
{
  "type": "empirical",
  "values": [4.2, 6.1, 7.8, 8.3, 12.0, 15.4],
  "sourceFile": "service_times_jan2026.csv",
  "column": "duration_minutes"
}
```

**Validation rules for CSV-imported distributions:**
- `values` array must be non-empty after parsing.
- All values must be finite numbers. Non-numeric rows are skipped with a count reported to the user.
- If more than 10% of rows are skipped, a warning is shown before the model is saved.
- The CSV is parsed and values extracted at import time — the CSV file itself is never stored in Supabase or sent to the engine.

**UI requirements:**
- The Distribution Picker must offer a "Import from CSV" option alongside the standard distribution types.
- After import, the picker shows a summary: filename, column selected, row count, min, max, mean.
- The modeller can re-import (replacing the values array) or clear the import and choose a parametric distribution instead.

### 9.4 Adding a New Distribution Type — Checklist

When implementing a new distribution (parametric or custom), follow this sequence:

- [ ] Register it in `distributions.js` using `registerDistribution()` — no other files change in the engine
- [ ] Add its parameter schema to the Distribution JSON Schema in `docs/addition1_entity_model.md` Section 6.1
- [ ] Add its validation logic as the `validate` function in the registry entry
- [ ] Add it to the Distribution Picker UI dropdown
- [ ] Write a unit test confirming the sampler produces the correct theoretical mean over 10,000 samples (within 2%)
- [ ] If it can produce negative values for durations, confirm clamping behaviour is tested

### Seeded RNG — Non-Negotiable

```javascript
// PROHIBITED in all simulation code
Math.random()

// REQUIRED — seeded PRNG passed into buildEngine()
// Use mulberry32 or xorshift128 — simple, fast, seedable
function mulberry32(seed) {
  return function() {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
}

// buildEngine signature
function buildEngine(model, seed, maxCycles = 500) { ... }
```

**Every replication uses a unique integer seed.** The seed is stored with the run record in Supabase. A run replayed with the same seed must produce bit-identical results.

### Reproducibility Contract (Sprint 29)

The following invariants are non-negotiable and must be maintained across all engine changes:

1. **Bit-identical replay**: `buildEngine(model, seed)` followed by the same sequence of `step()` calls must produce exactly the same entity arrival times, service times, and queue wait times for any given `seed` value.

2. **Cross-replication independence**: Each replication uses seed `baseSeed + i`. Replications must not share PRNG state. No global PRNG state is permitted.

3. **No `Math.random()` in engine layer**: All random sampling in `src/engine/` must go through the `rng` function passed to `buildEngine()`. Violations are caught by `grep -r "Math.random" src/engine/`.

4. **Analytical validation gates** — `tests/benchmarks/golden.test.js` must pass after any engine change (part of `npm run test:soak`):
   - M/M/1, λ=0.9, μ=1.0, Wq analytical = 9.0, tolerance 2%
   - M/M/c (c=2), λ=1.6, μ=1.0, Erlang-C Wq ≈ 1.7778, tolerance 5%

5. **95% CI coverage** (Vitest): `tests/engine/replication-ci.test.js` asserts that 20+ replications produce a 95% confidence interval that contains the analytical mean wait for both M/M/1 and M/M/c models.

6. **Seed storage**: Every run record in Supabase must store the integer seed used. The UI must display the seed. Modellers can reproduce any past run by re-entering the seed.

---


## 10. Known Issues

### 10.1 Audit Tracker

Historical record of the original audit findings — all rows below are now resolved (✓).

| # | Severity | File | Issue | Sprint |
|---|---|---|---|---|
| C1 | **Critical** | `conditions.js:76`, `macros.js:220` | `new Function()` eval on effect strings — XSS on public models | Sprint 1 ✓ |
| C2 | **Critical** | `entities.js:84–88` | LIFO and Priority queue disciplines ignored by engine | Sprint 1 ✓ |
| C3 | **High** | `engine/index.js:121–142` | C-scan restart is pass-granularity not event-granularity | Sprint 1 ✓ |
| C4 | **High** | `engine/index.js:121` | Phase C truncation at 100 passes is silent — no warning | Sprint 1 ✓ |
| C5 | **High** | `execute/index.jsx:141–147` | No pre-run model validation — invalid models run silently | Sprint 1 ✓ |
| C6 | **Medium** | `phases.js:91,125` | Stale B-Event references after deletion become silent no-ops | Sprint 1 ✓ |
| C7 | **Medium** | `distributions.js:84` | No seeded RNG — `Math.random()` throughout | Sprint 1 ✓ |
| C8 | **Low** | `editors/ConditionBuilder.jsx` | ConditionBuilder token list stale after prop change — fixed: token list rebuilt via `useMemo` on `entityTypes`/`stateVariables`/`queues`/`containers` (see `ConditionBuilder.jsx:44`) | Sprint 2 ✓ |
| C9 | **Low** | `db/models.js:127` | Resolved in Sprint 5: `avg_service_time` now stores `summary.avgSvc`; `results_json.summary` keeps service/sojourn details | Sprint 5 ✓ |
| C10 | **Low** | `editors/index.jsx:171,241,731` | Distribution parameter inputs missing `type="number"` | Sprint 1 ✓ |
| C11 | **Low** | `components.jsx` | `DistPicker` references `DISTRIBUTIONS` which is never imported — latent `ReferenceError` | Sprint 1 ✓ |
| G1 | **Medium** | `engine/macros.js` | Queue discipline lookup used entity type name match — fixed: macros resolve the queue via `helpers.findQueueConfig()` (`entities.js:517`) and pass its `discipline` to `listWaiting`/`selectWaiting` | Sprint 2 ✓ |
| G2 | **Medium** | `conditions.js`, `macros.js` | `waitingOf()` called without discipline — fixed: `resolveQueueValue()` in `conditions.js` looks up the queue definition's discipline before counting, and the macros pass the resolved discipline (`matchedQ?.discipline`) | Sprint 2 ✓ |
| G3 | **Low** | `engine/index.js` | `firedThisPass` Set in Phase C was dead code — fixed: removed from `index.js` (no occurrences remain) | Sprint 2 ✓ |
| G4 | **Low** | `engine/distributions.js` | `mulberry32(0)` silent default when `rng` omitted — fixed: `sample()` now throws (`"sample() requires a seeded PRNG function (rng)"`, `distributions.js:305`) | Sprint 2 ✓ |

---

## 11. Coding Conventions

### JavaScript / JSX / TypeScript

```javascript
// Component names: PascalCase
export const ModelCard = ({ model }) => { ... }

// File locations: kebab-case folders, index.jsx entry points
// src/ui/editors/index.jsx  ✓
// src/ui/editors/Editors.jsx ✗

// No comments unless the WHY is non-obvious
// Code should be self-explanatory from naming

// TypeScript is allowed incrementally under ADR-009
// Prefer first TS work at domain/schema boundaries, not large UI conversions
// No ESLint currently — this will be added in Sprint 2
```

### Styling

```javascript
// CORRECT — inline style objects using tokens
import { colours, spacing, typography } from '../shared/tokens.js';
const style = { backgroundColor: colours.surface, padding: spacing.md };

// PROHIBITED — hardcoded values anywhere
const style = { backgroundColor: '#ffffff', padding: '16px' };

// PROHIBITED — CSS classes
<div className="card-container">
```

### Engine Functions

```javascript
// Engine functions are pure — same inputs always produce same outputs
// No side effects. No module-level mutable state.
function fireBEvent(event, state) {
  // Returns new state or mutates state object — never touches DOM or React
}

// UI components never reach into engine internals
// The ONLY permitted bridge is:
import { buildEngine } from '../../engine/index.js'; // in execute/index.jsx only
```

---

## 12. Testing Strategy

Testing is split into layers. Each layer has a defined scope, tooling, and a completion gate that must pass before the relevant sprint is declared done. The codebase now has strong coverage across all layers, and the full suite is enforced in CI (`.github/workflows/ci.yml`).

Default to `npm run test:quick` (`vitest run --changed`) while iterating — see §13 for when the full suite is actually needed.

### 12.1 Current Test Coverage State

Approximate counts as of 2026-08-24 (Sprint 89) — the `tests/` tree and `npm test` output are authoritative, not this table:

| Layer | Files | Tests | Environment | Status |
|---|---|---|---|---|
| Engine (Three-Phase logic, macros, validation, benchmarks) | ~76 | ~1,150 | Node | ✓ Strong coverage |
| UI components | ~72 | ~760 | jsdom | ✓ Strong coverage |
| DB / Supabase wrappers | 15 | ~215 | Node (mocked Supabase) | ✓ Covered |
| LLM prompts / bundle export | 8 | ~185 | Node | ✓ Covered |
| Other (model round-trips, root) | ~4 | ~40 | Node | ✓ Covered |

In total: ~175 test files, ~2,350 test cases, all green on this branch.

**The test runner (`vite.config.js`) is split into `unit`/`ui`/`soak` Vitest projects** — `unit` and most engine/db/llm tests run under `environment: 'node'`, `tests/ui/**` runs under `jsdom`, and full-simulation tests are isolated in `soak` (see §12.3). No further environment setup is needed to add a test to `unit` or `ui`; a new full-simulation test should be added to `soak`'s include list.

### 12.2 Test File Structure

All tests live in `tests/`. Subdirectories mirror the `src/` structure:

```
tests/
├── engine/
│   ├── three-phase.test.js       ← Phase A/B/C loop correctness, restart rule
│   ├── distributions.test.js     ← Sampler correctness, seeded RNG reproducibility
│   ├── macros.test.js            ← ARRIVE, SEIZE, COMPLETE, ASSIGN, RENEGE
│   ├── conditions.test.js        ← Safe evaluator, all operator types
│   └── entities.test.js          ← Queue disciplines: FIFO, LIFO, PRIORITY
├── ui/
│   ├── editors/                 ← EntityTypeEditor, BEventEditor, CEventEditor, QueueEditor
│   │   ├── index.jsx
│   │   ├── AiGeneratedModelPanel.jsx  ← AI model building chat interface
│   │   └── ModelDiffPreview.jsx       ← Diff view for AI proposals
│   ├── execute/                 ← Run panel, VisualView, StepLog, EntityTable
│   │   ├── index.jsx
│   │   ├── ExecuteCanvas.jsx         ← @xyflow/react live flow canvas
│   │   ├── ExecuteSourceNode.jsx     ← Live Source node
│   │   ├── ExecuteQueueNode.jsx      ← Live Queue node (depth, dots, sparkline)
│   │   ├── ExecuteActivityNode.jsx   ← Live Activity node (server pool, utilisation)
│   │   ├── ExecuteSinkNode.jsx       ← Live Sink node (served, throughput, sojourn)
│   │   ├── AnimatedEdge.jsx          ← Entity token animation along edges
│   │   ├── BottomPanel.jsx           ← Collapsible tabbed panel (log · entities · stage KPIs · charts)
│   │   └── BottomPanelHelpers.js     ← Stage KPIs computation
│   ├── visual-designer/         ← @xyflow/react authoring canvas
│   │   ├── VisualDesignerPanel.jsx   ← Lazy-loaded Visual Designer
│   │   └── graph.js                  ← Graph derivation helpers
│   ├── shared/
│       └── predicate-builder.test.jsx     ← Type safety, operator filtering, compound clauses
├── db/
│   └── models.test.js            ← CRUD wrappers, user_id filtering (mocked Supabase)
└── setup.js                      ← Global test setup: jsdom, mocks, test utilities
```

**Naming convention:** Test files use the same name as the file under test with `.test.js` or `.test.jsx` suffix. A test file for `src/ui/editors/index.jsx` lives at `tests/ui/editors/entity-type-editor.test.jsx` — split by component, not mirroring the monolithic `index.jsx`.

### 12.3 Test Environment Configuration

The suite is split into three Vitest **projects** (`vite.config.js`, `test.projects`) so the everyday fast loop never pays for full-simulation work:

| Project | Environment | Contents | `testTimeout` |
|---|---|---|---|
| `unit` | `node` | `tests/{engine,db,llm,model,contracts}/**`, co-located `src/**/__tests__/**` outside `src/ui` | 15s |
| `ui` | `jsdom` | `tests/ui/**`, `src/ui/**/__tests__/**` | 15s |
| `soak` | `node`, `maxForks: 2` | full-simulation / replication / analytical-benchmark files (see below) | 240s / 240s hooks |

`npm test` runs `unit` + `ui` only (the fast tier, real cross-file parallelism via Vitest's default `forks` pool). `npm run test:soak` runs the heavy tier. Pool-level settings (`maxForks: 2`, and a bumped `execArgv` heap ceiling — `--max-old-space-size=6144`) live on the **root** `test` block in `vite.config.js`, not inside any individual project: `poolOptions` is a pool-construction-time setting shared by all projects using the same pool, so a value set inside a project's own `test` block is silently ignored (see §22.1b for how this was discovered, and don't repeat the mistake). `maxForks: 2` bounds how many full simulations run concurrently (protects `performance.test.js`'s wall-clock assertion from CPU contention) without forcing the whole run into one process (that reintroduces the OOM described in §22.1b: `singleFork` disables Vitest's per-file worker-process recycling, so heap from earlier heavy files accumulates for the rest of the run); the heap bump covers `determinism-parity.test.js`'s worst-case single-file footprint, which exceeds Node's ~4GB default on its own. `npm run test:all` runs everything and is what CI's overall bar amounts to (`test` and `soak` are separate, parallel CI jobs, both blocking).

**What belongs in `soak`:** anything that runs a full simulation to completion for its own sake at a scale of tens of seconds or more — determinism-parity snapshots over the whole benchmark-scenario set, `perf_timing`'s scenario-timing suite, replication-CI gates (20-30 reps), the analytical-benchmark register, and `tests/benchmarks/golden.test.js` (the project's sole M/M/1/M/M/c correctness gate — do not re-add a standalone `mm1_benchmark.js`-style script or a duplicate check elsewhere; extend `golden.test.js` instead). Everything else — including tests that build+run an engine for a `maxSimTime` in the tens or low hundreds — belongs in `unit`, which is why `unit`'s default 15s timeout is intentionally tight: a new test that needs longer almost always means it's soak-tier work, not a slow unit test that needs a bigger number.

**Never re-run an identical model+seed+params for each assertion in a `describe` block** — build+run once in `beforeAll`, assert against the shared result in each `test()`. `tests/engine/trace-determinism.test.js`'s "Trace completeness" block and `tests/engine/wait-time-accuracy.test.js` are worked examples. The one exception: a test whose entire point *is* the repeated-interaction sequence (e.g. `tests/ui/execute/execute-panel.test.jsx`'s "10 sequential runs → 10 distinct saves" test) — there the repetition is the behavior under test, not redundant setup.

**Never re-declare an M/M/1 or M/M/c model inline.** Use `makeMM1Model`/`makeMMcModel`/`runUntilServed` from `tests/engine/__helpers__/benchmarkFixtures.js`.

```javascript
// vite.config.js (abridged — see the file for the full three-project definition)
export default defineConfig({
  test: {
    globals: true,
    exclude: ['**/node_modules/**', '**/dist/**', '**/.claude/**', 'supabase/functions/**'],
    // Pool-construction-time settings — MUST live here (root), not inside
    // any project below. See §22.1b.
    poolOptions: { forks: { maxForks: 2, execArgv: ['--max-old-space-size=6144'] } },
    projects: [
      { extends: true, test: { name: 'unit', environment: 'node', setupFiles: ['tests/setup-node.js'], testTimeout: 15000, include: [...] } },
      { extends: true, test: { name: 'ui', environment: 'jsdom', setupFiles: ['tests/setup-jsdom.js'], testTimeout: 15000, include: [...] } },
      { extends: true, test: { name: 'soak', environment: 'node', setupFiles: ['tests/setup-node.js'], testTimeout: 240000, hookTimeout: 240000, include: [...] } },
    ],
  },
});
```

`tests/setup-node.js` mocks Supabase (`vi.mock('../src/db/supabase.js', ...)`) and is loaded by both `unit` and `soak`. `tests/setup-jsdom.js` additionally imports it, then adds `@testing-library/jest-dom`, React Testing Library's `cleanup()`, a `ResizeObserver` polyfill, and a jsdom `offsetParent` shim (needed for focus-trap tests — jsdom hardcodes `offsetParent` to `null`). The `offsetParent` shim is guarded (`typeof HTMLElement !== 'undefined'`) because a handful of `tests/ui/**` files opt back into the `node` environment per-file (`// @vitest-environment node`) while still loading the `ui` project's setup file.

**Four-tier strategy and runner ownership (ADR-026).** Sprint 100 adds tiers beyond the Vitest unit/UI/soak projects. Every test file must belong to exactly one runner; `scripts/check-test-inventory.mjs` (`npm run test:inventory`) enforces this in CI so no test file silently stops running.

| Tier | Path | Runner |
|---|---|---|
| 1 — Unit | `tests/{engine,db,llm,model,contracts,mcp}/**/*.test.{js,ts}`, co-located `src/**/__tests__/**/*.test.js` outside `src/ui`, plus `src/simulation/**/*.test.js` | Vitest `unit` |
| 1 — Unit (UI components) | `tests/ui/**/*.test.{js,jsx}`, `src/ui/**/__tests__/**/*.test.{js,jsx}` | Vitest `ui` |
| 1 — Unit (soak) | Explicit `include` list in `vite.config.js` `soak` project | Vitest `soak` |
| 2 — In-process integration | `tests/integration/db/**/*.test.js` (real local Supabase, separate config, no global Supabase mock) and explicit seam tests such as `tests/ui/execute/run-flow-integration.test.jsx` | Vitest `db-integration` (`npm run test:db`, `vitest.integration.config.js`) / `unit` / `ui` as configured |
| 3 - Browser E2E | `e2e/**/*.spec.{js,ts}` (Phase 3 complete) | Playwright Chromium-only (`playwright.config.js`; `npm run test:e2e`), production build + local Supabase |
| 3 - Optional visual snapshots | `e2e/visual/**/*.visual.js` (thresholded, desktop-1440 only, stable surfaces) | Playwright opt-in (`playwright.visual.config.js`; `npm run test:e2e:visual`) — not part of the required suite |
| 4 - Live-service contracts | `supabase/functions/**/*.test.ts`; nightly staging smoke (`scripts/staging-smoke.mjs`, `workflow_dispatch`/schedule, never PR-blocking) | Deno `deno test` via `denoland/setup-deno` in CI; `.github/workflows/staging-smoke.yml` |
| Reference models | `reference-models/**` via `npm run test:reference` (full weekly/manual; fast subset on engine-touching PRs, Phase 1) | `scripts/reference-check.mjs` |
| MCP stdio E2E | `mcp/test/*.test.mjs` | `mcp/` package `npm test` in `mcp-bundle.yml` |

**Rules for the new tiers:**

- Tier 2/3/4 tests mock only true external boundaries (e.g. the LLM provider). Never mock the module whose seam is under test.
- Contract expectations come from the domain source of truth (e.g. the engine `DISTRIBUTIONS` registry), not hand-written copies of implementation output.
- Real engine-through-UI tests live in the sanctioned paths above / are explicitly named in ADR-026; everything else under `tests/ui/**` keeps `buildEngine()` mocked (§12.9).
- Integration and browser tests must not assert Supabase response timing or depend on a developer's running dev server.
- Unit/UI runs stay offline and keep Supabase mocked (`tests/setup-node.js`); `npm test` remains the fast tier.
- CI enforces zero unhandled errors/rejections. Fix async teardown races rather than ignoring them, and keep wall-clock performance assertions robust to runner contention.

Edge Function tests run in `.github/workflows/edge-functions.yml` (Phase 1), including the shared provider-stream fixtures in `tests/fixtures/provider-streams/fixtures.js` (also consumed by Vitest and the browser AI streaming spec). DB integration tests run in `.github/workflows/db-integration.yml` (`npm run test:db`, Phase 2). Browser E2E runs in `.github/workflows/e2e.yml`: it starts the local Supabase stack, exports `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` for `npm run e2e:build` and `TEST_SUPABASE_*` for seeding/fixtures, installs Chromium, runs `npm run test:e2e` against `vite preview`, and uploads `playwright-report/` + `test-results/` on failure. Playwright projects are `desktop-1440` and `tablet-1024`; traces/videos/screenshots are captured on failure and CI retries once. Optional thresholded visual snapshots (`e2e/visual/**/*.visual.js`) run only through `npm run test:e2e:visual` and never gate PRs. The nightly non-blocking staging smoke (`.github/workflows/staging-smoke.yml`, environment `staging`, schedule + `workflow_dispatch` only) runs `scripts/staging-smoke.mjs` against deployed `llm-proxy` (tiny prompt per configured provider target) and `results-api` (401/403 auth checks); it never runs on PRs and secrets stay scoped to that workflow environment. Local commands are in §13.

**Required packages — add to `devDependencies`:**

```bash
npm install -D @testing-library/react @testing-library/user-event @testing-library/jest-dom jsdom
# Phase 3 only (ADR-026): npm install -D @playwright/test  — Chromium browsers installed in CI
```

`@testing-library/*` and `jsdom` are the unit/UI test packages. `@playwright/test` (Chromium only) is permitted under ADR-026 for `e2e/**` and is installed in Sprint 100 Phase 3. Do not add Cypress, Selenium, Puppeteer or any other test framework without a new ADR.

### 12.4 Engine Tests — Rules and Required Coverage

Engine tests run in the `node` environment. They are pure JavaScript — no React, no DOM.

**Rules:**
- Every engine test must pass a fixed seed to `buildEngine()`. Tests using `Math.random()` are invalid and must be rewritten.
- Engine tests must be deterministic — the same test run in any order must produce the same result.
- Tests must not import from `src/ui/` or `src/db/`. Engine is pure and isolated.

**Required test cases by file:**

`three-phase.test.js` — must include:
```javascript
// The restart rule — this is the most critical engine test
test('C-scan restarts from Priority 1 when a lower-priority C-Event fires first', () => {
  // Model: two C-Events
  // C-Event Priority 2 fires first (condition true), changes state so Priority 1 becomes true
  // Correct: Priority 1 fires on restart, then Priority 2 fires again
  // Incorrect (current bug): Priority 2 fires, scan continues to end, Priority 1 missed this pass
});

test('Phase B fires all events at T_now before Phase C begins', () => { ... });
test('Phase A advances clock to next FEL event', () => { ... });
test('Engine terminates when FEL is empty', () => { ... });
test('Phase C truncation warning fires after MAX_C_PASSES', () => { ... });
```

`distributions.test.js` — must include:
```javascript
test('exponential sampler produces correct mean over 10,000 samples (within 2%)', () => { ... });
test('fixed distribution always returns its configured value', () => { ... });
test('normal distribution clamps negative samples to 0', () => { ... });
test('same seed produces identical sample sequence', () => {
  const rng1 = mulberry32(42);
  const rng2 = mulberry32(42);
  // 100 samples from each must be identical
});
test('different seeds produce different sequences', () => { ... });
test('empirical sampler only returns values from the provided array', () => { ... });
test('CSV-imported empirical distribution behaves identically to inline empirical', () => { ... });
```

`conditions.test.js` — must include:
```javascript
test('safe evaluator handles == operator for numbers', () => { ... });
test('safe evaluator handles < > <= >= for numbers', () => { ... });
test('safe evaluator handles == != for strings', () => { ... });
test('safe evaluator handles == != for booleans', () => { ... });
test('safe evaluator resolves Entity.attributeName from state', () => { ... });
test('safe evaluator resolves Resource.<id>.status from state', () => { ... });
test('safe evaluator resolves Queue.<id>.length from state', () => { ... });
test('safe evaluator handles AND compound predicate', () => { ... });
test('safe evaluator handles OR compound predicate', () => { ... });
test('safe evaluator throws on unknown variable reference', () => { ... });
// Security tests
test('evaluator does not execute strings as code', () => {
  // Pass a predicate where variable = "process.exit" — must not execute
});
```

`entities.test.js` — must include:
```javascript
test('FIFO: selects entity with smallest arrivalTime', () => { ... });
test('LIFO: selects entity with largest arrivalTime', () => { ... });
test('PRIORITY: selects entity with smallest priority attribute', () => { ... });
test('PRIORITY: uses FIFO as tiebreaker on equal priority values', () => { ... });
test('entity filter excludes non-matching entities before queue rule is applied', () => { ... });
```

### 12.5 UI Tests — Rules and Required Coverage

UI tests run in the `jsdom` environment using `@testing-library/react`. They test component behaviour — what a modeller sees and can do — not implementation details.

**Rules:**
- Test behaviour, not implementation. Query by role, label, or text — never by CSS class or component internals.
- Supabase is always mocked (see `setup.js`). UI tests never hit a real database.
- Do not test that a specific function was called (spy-based testing). Test that the UI shows the right result.
- Each test file covers one component or one user workflow.

**Pattern for all UI tests:**

```javascript
// tests/ui/editors/queue-editor.test.jsx
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueueEditor } from '../../../src/ui/editors/index.jsx';

describe('QueueEditor', () => {
  test('renders FIFO as the only discipline option when engine lacks LIFO/Priority', async () => {
    render(<QueueEditor model={mockModel} onSave={vi.fn()} />);
    const select = screen.getByRole('combobox', { name: /discipline/i });
    expect(screen.queryByRole('option', { name: /lifo/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /priority/i })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: /fifo/i })).toBeInTheDocument();
  });
});
```

**Required UI test cases by component:**

`entity-type-editor.test.jsx`:
- [ ] Renders existing entity classes from model
- [ ] Adding an entity class with a valid name calls save
- [ ] Attempting to save with an empty name shows inline error, does not save
- [ ] Adding a duplicate entity class name shows inline error
- [ ] Attribute `valueType` dropdown shows `number`, `string`, `boolean` only
- [ ] Default value input validates against selected `valueType`
- [ ] Deleting an entity class that is referenced in a C-Event shows a warning dialog

`b-event-editor.test.jsx`:
- [ ] Renders existing B-Events from model
- [ ] Deleting a B-Event that is referenced in a C-Event schedule shows warning (audit C6)
- [ ] Distribution parameter inputs are `type="number"` (audit C10)
- [ ] Empty name is rejected with inline error

`c-event-editor.test.jsx`:
- [ ] Renders C-Events in priority order
- [ ] Priority field is visible and editable as an integer
- [ ] Predicate Builder is rendered for condition entry — no free-text field present
- [ ] `Custom...` option does not appear anywhere in the condition editor (audit C1)

`predicate-builder.test.jsx` — the most important UI tests:
- [ ] Variable picker lists entity attributes, resource vars, queue vars, user vars
- [ ] Selecting a `number` variable shows `== != < > <= >=` operators only
- [ ] Selecting a `string` variable shows `== !=` operators only
- [ ] Selecting a `boolean` variable shows `== !=` operators only
- [ ] Value input renders as number input for `number` variables
- [ ] Value input renders as dropdown when `allowedValues` is set
- [ ] Value input renders as toggle for `boolean` variables
- [ ] Type-mismatched predicate cannot be constructed through the UI
- [ ] AND/OR compound clause can be added and serialises to nested JSON
- [ ] No `<textarea>` or `<input type="text">` is present for condition logic entry

`dist-picker.test.jsx`:
- [ ] All registered distribution types appear in the dropdown
- [ ] Selecting `exponential` shows a `rate` input with `type="number"`
- [ ] Selecting `normal` shows `mean` and `stdDev` inputs with `type="number"`
- [ ] Invalid parameter (rate = -1) shows inline error
- [ ] "Import from CSV" option is present
- [ ] CSV import shows summary (row count, min, max, mean) before confirming
- [ ] Picker does not contain a hardcoded type list — it reads from the registry

`execute-panel.test.jsx`:
- [ ] Run button is disabled when model has validation errors
- [ ] Validation errors are shown inline in the relevant editor tab, not only in execute panel
- [ ] Seed field is present and accepts integer input
- [ ] Phase C truncation warning is visible when cap is hit (mock engine to trigger cap)
- [ ] VisualView, StepLog, and EntityTable render without crashing on a valid completed run

### 12.6 DB Layer Tests — Rules and Required Coverage

DB tests mock the Supabase client and verify that CRUD wrappers apply the correct filters, never exposing cross-user data.

```javascript
// tests/db/models.test.js
import { getModels, saveModel } from '../../src/db/models.js';
import { supabase } from '../../src/db/supabase.js'; // mocked in setup.js

describe('getModels', () => {
  test('filters by user_id — never returns other users models', async () => {
    await getModels('user-123');
    expect(supabase.from().select().eq)
      .toHaveBeenCalledWith('user_id', 'user-123');
  });

  test('does not call eq with is_public when fetching own models', async () => { ... });
});

describe('saveModel', () => {
  test('always includes user_id in INSERT payload', async () => { ... });
  test('preserves is_public flag on PATCH — does not overwrite', async () => { ... });
});
```

**Required DB test cases:**
- [ ] `getModels()` always filters by `user_id`
- [ ] `getPublicModels()` filters by `is_public = true` only — no `user_id` filter
- [ ] `saveModel()` INSERT always includes `user_id`
- [ ] `updateModel()` PATCH preserves `is_public` — does not silently default it
- [ ] `deleteModel()` does not execute without a model `id` (guard against accidental table wipe)
- [ ] `saveRun()` INSERT always includes the owning `model_id`

### 12.7 Analytical Correctness Benchmarks

These are Vitest tests, not unit-scoped — they run full simulations and belong to the `soak` project (§12.3). They live in `tests/benchmarks/golden.test.js` and are a correctness gate on every push (`npm run test:soak`, part of CI's `soak` job).

**M/M/1 golden fixture:**
- λ=0.9, μ=1.0, ρ=0.9
- Analytical Wq = ρ / (μ·(1−ρ)) = 9.0 time units
- N_SERVED=500, N_WARMUP=200, fixed seed 42, tolerance 2% (plus a regression-lock window 8.0–10.0)

**M/M/c golden fixture** — added Sprint 29:
- λ=1.6, μ=1.0, c=2, ρ=0.8
- Erlang-C Wq ≈ 1.7778 time units
- N_SERVED=2000, N_WARMUP=500, fixed seed 42, tolerance 5% (plus a regression-lock window 1.5–2.1)

Run both in isolation with `npx vitest run --project soak tests/benchmarks/golden.test.js`.

**Sprint 1 is not complete until the M/M/1 gate passes.**
**Sprint 29 adds the M/M/c gate as a permanent one.**

(These were originally two standalone `node`-runnable scripts, `tests/engine/mm1_benchmark.js`/`mmc_benchmark.js`, run by a separate CI job; both were removed when the test suite was retiered — `golden.test.js`'s tolerances were already equal or stricter, and CI's "Analytical correctness benchmarks" job was a pure duplicate of it.)

### 12.7a Reference Models (opt-in)

`reference-models/` holds full-size models with recorded expected results (currently the World Oil Network: tanker fleet, storage, Hormuz closure). `npm run test:reference` (`scripts/reference-check.mjs`, run with `vite-node`) runs each model's scenarios headless through the app's batch path and compares every recorded value: runtime counts, served/total/balked, activity counts, queue peaks and per-replication arrays **exactly**; all other numbers within 1e-6 relative; timing is reported only. It exits non-zero on any difference and prints `metric · expected · actual · delta · rule`.

The full set is deliberately **not** part of `npm test`, `npm run test:all` or the soak tier (a run takes a few minutes). The fast PR subset `npm run test:reference:quick` (World Oil Network `baseline` scenario, `--scenario` filter) runs in the **Reference models** workflow on pull requests touching `src/engine/**`, `src/model/**`, `src/simulation/**`, `reference-models/**` or the check script. Run the full check:

- before a release;
- for engine changes touching scheduling, C-event scanning, resource/claim handling, turnaround, quantities, routing, containers or results aggregation.

The **Reference models** workflow (`.github/workflows/reference-models.yml`) runs the full set weekly and on manual dispatch. For an intentional result change, run `npm run test:reference -- --update` and commit the regenerated expected file in the same commit, saying why. Details: `reference-models/README.md`.

### 12.8 Completion Gates by Sprint

These are the minimum test requirements before a sprint can be declared done. Codex must run all gates and report pass/fail before closing a sprint.

| Sprint | Gate | Command |
|---|---|---|
| Sprint 1 | All existing engine tests pass | `npm test` |
| Sprint 1 | C-scan restart unit test passes | `npm test -- three-phase` |
| Sprint 1 | Seeded RNG reproducibility test passes | `npm test -- distributions` |
| Sprint 1 | Condition evaluator has no `new Function()` path | `npm test -- conditions` |
| Sprint 1 | Queue discipline tests pass (FIFO, LIFO, PRIORITY) | `npm test -- entities` |
| Sprint 1 | M/M/1 benchmark exits 0 | `node tests/engine/mm1_benchmark.js` |
| Sprint 29 | M/M/c benchmark exits 0 | `node tests/engine/mmc_benchmark.js` |
| Sprint 29 | Replication CI gate: 95% CI contains analytical Wq (M/M/1 + M/M/c) | `npm test -- replication-ci` |
| Sprint 2 | UI test environment configured (jsdom) | `npm test -- ui` (no failures) |
| Sprint 2 | DistPicker renders without ReferenceError | `npm test -- dist-picker` |
| Sprint 2 | Predicate Builder type-safety tests pass | `npm test -- predicate-builder` |
| Sprint 2 | No free-text field test passes (no `Custom...` option) | `npm test -- c-event-editor` |
| Sprint 3 | DB layer tests pass (user_id filtering) | `npm test -- db` |
| Sprint 3 | Execute panel validation block test passes | `npm test -- execute-panel` |
| All sprints | Full test suite passes with zero failures | `npm test` |
| All sprints | Production build succeeds | `npm run build` |

**The "full suite passes" gate is now enforced in CI, not aspirational** (commit `a4595c8`+): `.github/workflows/ci.yml` runs the fast Vitest tier (`unit`+`ui` projects) sharded 2-ways, a `soak` job (the full-simulation/analytical-benchmark tier — see §12.3), a `typecheck` job, and a production-build job on every push and PR; `.github/workflows/benchmark-gate.yml` additionally enforces the no-`Math.random`-in-engine rule.

### 12.9 What Must Never Be Tested

- Do not write tests that assert a specific internal function was called (implementation testing). Test outcomes.
- Do not write tests that depend on specific Supabase response timing. Unit/UI tests keep Supabase mocked (`tests/setup-node.js`); only `tests/integration/db/**` (Phase 2, ADR-026) and browser E2E run against real local Supabase, and they must not assert timing.
- Do not write tests for the visual appearance of components (pixel dimensions, exact colours). Test presence, absence, and user-reachable behaviour. Browser E2E layout assertions test structural geometry (visibility, stacking, overflow), not pixel styling. The opt-in visual snapshot suite (`e2e/visual/**/*.visual.js`, `npm run test:e2e:visual`) is an explicit exception: thresholded baselines for stable surfaces only (KPI cards, Draw canvas at a fixed seed/viewport), never part of the required `npm test` / `npm run test:e2e` suite.
- Do not write tests that require a running dev server. Unit and UI tests are offline. Tier 2–4 tests per ADR-026 run against the production build (`vite preview`) and/or local services started by their own test harness/CI job — never against a manually running developer server.
- Do not test the Three-Phase engine through the UI. Engine correctness is tested at the engine layer. UI tests mock `buildEngine()`.
  - **The one sanctioned `tests/ui` exception:** `tests/ui/execute/run-flow-integration.test.jsx` deliberately runs the REAL engine through the real `ExecutePanel` and renders the real result through the real `ResultsWorkspace`. It exists because with the engine mocked in every UI test and the UI absent from every engine test, the seam between them — the arguments Execute passes to `buildEngine()`, and the result-object shape the results surfaces consume — was asserted nowhere; a mis-wired argument or a reshaped result would have passed the entire suite. (The 2026-08 coverage review that added it also found the then-current sample M/M/1 fixture had served 0 customers for an unknown period without any test noticing — exactly this blind spot.) Keep that file's model tiny, its seed fixed, and its runtime in the fast tier; do not add further engine-through-UI tests under `tests/ui/**` without amending ADR-026, and do not "fix" a failure in that file by mocking the engine back out — a failure there means the seam itself broke.
  - **Sanctioned by ADR-026 (Sprint 100):** in-process integration tests whose declared purpose is a seam (e.g. editor → real engine under `tests/model`/`tests/ui/editors`, real DB wrappers under `tests/integration/db/**`) and browser E2E journeys under `e2e/**` may use the real engine, persistence and browser. They do not loosen the rule for ordinary component tests. Each such test must state the seam it covers in its header comment.
  - **Bug-to-E2E rule (Sprint 100 Phase 4):** every production fix for a bug on a user-visible browser journey must add or extend a Tier 3 Playwright regression (or a Tier 2 integration test when the defect lives at the DB/persistence seam) that would have failed before the fix. If no automated regression is feasible, say why in the PR template's "How was this verified end to end?" section. A unit test alone does not close a browser-visible regression.

---

## 13. Commands

```bash
# Development
npm run dev                          # Vite dev server (localhost:5173)

# Testing — engine layer (node environment)
npm test                             # Fast tier only: unit+ui projects (~1-2 min) — what CI's sharded "test" job runs
npm run test:soak                    # Heavy tier: full simulations, replications, analytical benchmarks (several min)
npm run test:all                     # Everything (fast + soak) — CI's overall bar; use before a final push
npm run test:watch                   # Watch mode (vitest)
npm run test:quick                   # vitest run --changed — only tests related to uncommitted changes
npm run test:db                      # Live local-Supabase integration tier (RLS, RPCs, real db wrappers) — needs TEST_SUPABASE_* env + local stack
npm run test:inventory               # Check every test file belongs to a configured runner (scripts/check-test-inventory.mjs)
# Local DB integration setup: npx supabase start --workdir . && npx supabase db reset --workdir . ; then export
# TEST_SUPABASE_URL / TEST_SUPABASE_ANON_KEY / TEST_SUPABASE_SERVICE_ROLE_KEY from `supabase status --workdir . -o env`.
# Browser E2E (ADR-026, Phase 3): build with local Supabase env, then run Playwright (Chromium only):
#   VITE_SUPABASE_URL=$API_URL VITE_SUPABASE_ANON_KEY=$ANON_KEY npm run e2e:build
#   TEST_SUPABASE_URL=$API_URL TEST_SUPABASE_ANON_KEY=$ANON_KEY TEST_SUPABASE_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY npm run test:e2e
npm run e2e:build                    # Production build only (vite build, no MCP prebuild) for E2E
npm run e2e:serve                    # Serve dist on http://localhost:4173 (vite preview --strictPort)
npm run test:e2e                     # Playwright Chromium E2E (desktop-1440 + tablet-1024) - needs local Supabase + env above
npx playwright test e2e/golden-run.spec.js --project=desktop-1440   # One E2E spec/project locally
npm run test:e2e:visual              # Opt-in thresholded visual snapshots (KPI cards + Draw canvas, desktop-1440 only)
npm run test:e2e:visual:update       # Refresh optional visual baselines on the current platform
npm run test:staging                 # Nightly staging smoke locally - needs STAGING_SUPABASE_URL/ANON_KEY/SMOKE_EMAIL/SMOKE_PASSWORD
npm run test:reference               # Opt-in: reference models vs recorded results (§12.7a) — weekly/manual full set
npm run test:reference:quick         # Fast PR subset: world-oil-network baseline scenario (PR workflow on engine/model/simulation paths)
# Edge Function Deno tests run in CI (.github/workflows/edge-functions.yml). Locally, with Deno installed:
#   cd supabase/functions
#   deno test --allow-env --allow-net=0.0.0.0:8000 --node-modules-dir=auto --no-lock llm-proxy/index.test.ts
#   deno test --allow-env --no-lock results-api/index.test.ts
npm run test:reference -- --update   # Regenerate expected results after an intentional result change
# Default to test:quick while iterating, npm test before pushing, and
# npm run test:all (or push and let CI's parallel test+soak jobs run) as the
# final check — the soak tier alone is several minutes of CPU-bound
# simulation, which is why it's a separate opt-in command and a separate CI
# job rather than folded into npm test.
npm test -- three-phase              # Run three-phase tests only
npm test -- distributions            # Run distribution tests only
npm test -- conditions               # Run condition evaluator tests only
npm test -- entities                 # Run entity/queue discipline tests only

# Testing — UI layer (jsdom environment — Sprint 2 onwards)
npm test -- ui                       # All UI tests
npm test -- predicate-builder        # Predicate Builder tests only
npm test -- dist-picker              # Distribution Picker tests only
npm test -- c-event-editor           # C-Event editor tests only
npm test -- execute-panel            # Execute panel tests only
npm test -- model-export model-import results-export
npm test -- accessibility delete-model onboarding

# Testing — DB layer (mocked Supabase — Sprint 3 onwards)
npm test -- db                       # All DB wrapper tests

# Correctness gate — the M/M/1 and M/M/c analytical checks, always run as
# part of npm run test:soak / test:all (tests/benchmarks/golden.test.js).
# The former standalone mm1_benchmark.js/mmc_benchmark.js scripts and their
# separate CI job were removed — golden.test.js's ±2%/±5% tolerance checks
# are a strict superset of what those scripts asserted.
npx vitest run --project soak tests/benchmarks/golden.test.js   # this gate in isolation

# Build
npm run build                        # Production build — must pass before sprint complete
npm run preview                      # Preview production build locally
```

**Dev tooling, not wired into any script or CI job:** `fallow` (devDependency) is a clone-detection tool, invoked ad hoc via `npx fallow dupes` or `npx fallow health` when auditing for duplicated code. It isn't part of `npm test`/`lint`/`build` — run it manually if you want a fresh duplication report.

---

## 14. Environment Variables

Required in `.env.local` (not committed — never commit secrets):

```
VITE_SUPABASE_URL=https://[project-ref].supabase.co
VITE_SUPABASE_ANON_KEY=[anon-key]
```

A `.env.example` file must exist in the project root with these keys and placeholder values. If it does not exist, create it before any other work.

---

## 15. Database Schema

Key tables in Supabase. Do not change column names without updating `src/db/models.js`.

| Table | Key Columns | Notes |
|---|---|---|
| `models` | `id`, `name`, `user_id`, `model_json`, `is_public`, `created_at` | `model_json` is JSONB — full model stored here |
| `runs` | `id`, `model_id`, `seed`, `replications`, `max_simulation_time`, `results_json`, `created_at` | Sprint 4 persists one row per replication batch. `batch_id` is stored in `results_json.batch_id` because no committed schema column exists. |
| `profiles` | `id`, `username`, `avatar_url` | Linked to Supabase Auth `auth.users` |
| `model_versions` | `id`, `model_id`, `version`, `name`, `notes`, `model_json`, `is_structural`, `created_at`, `created_by` | Owner-only write via RLS. `version` is an auto-incrementing integer per model, not global. Full model snapshot stored as JSONB. |
| `des_models.latest_version` | Integer column on `des_models`, denormalised for library display | Kept in sync by `createVersion()` and `deleteVersion()`. |
| `des_models.parent_model_id` | UUID FK to `des_models(id)` ON DELETE SET NULL | Set by "Save as scenario baseline" flow only. Copy operations do NOT set this field. |
| `model_schedules` | `id`, `model_id`, `name`, `description`, `schedule_json`, `is_default`, `created_at`, `updated_at`, `created_by` | ADR-016. Stores timetable/schedule rows separately from `model_json`. `schedule_json` is an array of `{ eventId, rows[] }` entries. One `is_default` schedule per model enforced by partial unique index. |

**Schema rules:**
- Never add columns without adding a corresponding entry to the relevant CRUD wrapper in `src/db/models.js`.
- `model_json` must always conform to the entity schema defined in `docs/addition1_entity_model.md`. Do not store ad-hoc fields.
- `avg_service_time` maps engine `summary.avgSvc`; `results_json.summary` remains the source of detailed service/sojourn metrics.
- `results_json.summary.outcomes` records journey conclusions by terminal route (`routeId`, `routeLabel`, `status`, `endedBy`, `count`). Entity snapshots may also include `entity.outcome` with the same route metadata. Reports, exports, Results, and LLM prompts should use this rather than inferring route-specific completion counts from logs.
- **ADR-016 schedule rule:** Timetable/schedule row data for B-Events lives in `model_schedules`, not in `model_json`. B-Events reference schedules by UUID via `bEvent.schedules[].scheduleRef`. Inline `rows[]` in `model_json` are only a migration transitional form or export artefact — they must not be the primary storage location for large timetables.
- **ADR-016 `resolveInlineSchedules` contract:** `buildEngine(model, seed, ...)` accepts `schedulesMap` via `options.schedulesMap`. The engine calls `resolveInlineSchedules(model, schedulesMap)` before FEL initialisation to merge external rows into `bEvent.schedules[]`. This function is pure (no mutations, no side effects) and backward-compatible (empty schedulesMap returns model unchanged).
- **ADR-016 `includeModelSnapshot` flag:** Embedding `model_snapshot` in `results_json` now requires an explicit `includeModelSnapshot: true` in the `saveSimulationRun` config. The model is small (~14 KB post-ADR-016 for large models) so this flag should default to `true` in the execute panel for all detail levels.

---

## 16. Authentication & Multi-User Rules

simmodlr is a **multi-user application**. Authentication is managed by Supabase Auth. The existing implementation is working and must be fully preserved across all sprints. No auth-related code may be simplified, removed, or bypassed without an explicit ADR (see Section 15).

### 16.1 What Exists and Must Not Be Broken

- **`src/App.jsx`** manages the Supabase auth session listener. It is the single source of truth for the current authenticated user. No other component fetches the session independently.
- **`src/db/supabase.js`** exports the single Supabase client instance. Never create a second client instance anywhere in the codebase.
- **`profiles` table** is linked to `auth.users` via `id`. It stores `username` and `avatar_url`. Do not drop, rename, or alter any column without an ADR.
- **`models` table** has a `user_id` column. Every model belongs to exactly one user. This column must be present on every INSERT and every LIST query must filter by it.
- **`is_public` boolean** on `models` controls whether other authenticated users can view (but not edit) a model. This flag must be preserved on every model update.

### 16.2 Data Isolation Rules — Never Violate These

```javascript
// CORRECT — list only the current user's models
const { data } = await supabase
  .from('models')
  .select('*')
  .eq('user_id', session.user.id);

// CORRECT — list public models from all users
const { data } = await supabase
  .from('models')
  .select('*')
  .eq('is_public', true);

// PROHIBITED — returns all models from all users, breaking data isolation
const { data } = await supabase
  .from('models')
  .select('*');
```

- Every INSERT into `models` must set `user_id` to `session.user.id`. Never omit this field.
- Every INSERT into `runs` must reference a `model_id` owned by the current user. Never insert a run against another user's model.
- `is_public` must never be overwritten silently — patch operations on other fields must explicitly preserve it.
- Frontend filtering is required for correct UX, but it is **not** the security boundary. Supabase Row Level Security (RLS) is the enforcement layer. Do not disable or work around RLS policies.

### 16.3 Auth State in Components

- **`src/ui/AuthShell.jsx`** owns all auth form state (email, password, mode, errors). It calls supabase auth methods directly for sign-in, sign-up, forgot password, and password update. App.jsx only passes `isRecoverySession` (a boolean) and `onRecoveryComplete` to it.
- Components that require authentication must read the session from `App.jsx` via context or props — never by calling `supabase.auth.getSession()` directly inside a component.
- If a component renders before auth resolves, it must show a loading state — not an empty or broken UI.
- Navigation away from an unsaved model must warn the user before discarding changes, regardless of auth state.
- If a session expires mid-session, the user must be redirected to login — not shown an unexplained error.

### 16.4 The XSS Risk on Public Models (Audit Finding C1)

The `new Function()` eval in `conditions.js` is a **security vulnerability, not just a correctness issue**, specifically because models can be marked `is_public = true` and viewed by other authenticated users. A crafted public model can execute arbitrary JavaScript in any viewer's browser.

This is why Task 1 of Sprint 1 (removing `new Function()`) is classified as a security fix and must be completed before any other work. The multi-user sharing model makes this exploitable in production.

### 16.5 Public Model Execution Rules (ADR-002: Fork Model)

**Rule:** When a non-owner user initiates a run on a public model, the UI MUST first create a private copy (fork) of that model for the user. All subsequent simulation runs will be associated with this forked model.

**Rule:** Forked models are entirely owned by the user who initiated the run.

**Rule:** Simulation run records for forked models appear exclusively in the runner's history and can be deleted by the runner.

**Rule:** The original public model's run history and metrics MUST NOT be affected by non-owner executions via the fork mechanism.

### 16.6 Published Surface — Public Simulator Rules (ADR-022, ADR-025, ADR-027)

**Rule:** Public runs and published experiments are not gated by plan/tier budgets — they run in the visitor's browser and write nothing to the database. Show a time estimate, progress and cancel; keep only non-termination safety ceilings, worded as safety stops.

**Rule:** Visitor results are never persisted. Result links encode settings only — exposed parameter values keyed by parameter path, experiment id when any, and the release/build fingerprint — never results, sweep grids, seed or tab/UI state. Values are clamped/validated against the release on open; unknown paths are dropped and flagged; opening a link shows the settings and baseline and re-runs only on an explicit click.

**Rule:** Visitor run settings (replications, seed, duration, warmup) are locked to the published release defaults.

**Rule:** The baseline result is computed in the owner's browser at publish time, trimmed (aggregates, CIs, goal outcomes, tables, coarse-grid series; no per-replication/entity detail), and stored only inside the pinned release snapshot in `published_models.public_payload`. It is labelled "recorded at publish" and distinguished from a visitor's live re-run.

**Rule:** Published scenarios, featured experiments, headline metrics and goal visibility are snapshotted with the release, validated server-side in `publish_model()`, and may only reference exposed settings and the fixed experiment menu (Test a range, Which setting matters most, Compare scenarios, Two-setting map). No free-text or scripted experiment definitions.

**Rule:** Adding a field to `public_payload` is a deliberate whitelist change (ADR-025/ADR-027) requiring server-side validation, the payload contract test update (`tests/db/published-models.test.js` / `MODEL_JSON_FIELDS`) and DB round-trip tests. The public page renders payload additions defensively.

**Rule:** The public page stays a visitor bench with a single working surface (no separate About tab), not a read-only copy of the app.

**Tracking:** Implementation plan with progress status lives at `docs/plans/published-simulator-workbench-plan.md`.

---

## 17. Architectural Decision Records (ADRs)

An ADR is a short document that records a significant architectural choice — what was decided, why, what alternatives were rejected, and what consequences follow. ADRs are the answer to the question: *"Why does the code work this way?"*

### 17.1 When to Create an ADR

Create an ADR whenever a decision meets any of these criteria:

- It affects how multiple parts of the system interact (auth, engine, DB, UI)
- It would be difficult or expensive to reverse later
- A reasonable developer could have made a different choice
- It was explicitly discussed and rejected an alternative
- It resolves a question marked as "open" or "deferred" in AGENTS.md

**You do not need an ADR for:** implementation details within a single file, choice of variable names, which utility library to use for a minor task.

### 17.2 ADR File Format

All ADRs live in `docs/decisions/`. File naming: `ADR-NNN-short-title.md` where NNN is a zero-padded sequence number.

```markdown
# ADR-NNN: [Short title]

**Date:** YYYY-MM-DD
**Status:** Proposed | Accepted | Superseded by ADR-NNN
**Sprint:** [Sprint number when decided]

## Context
[What situation or question prompted this decision?
 What constraints existed? What was unclear?]

## Decision
[What was decided, stated plainly in 1–3 sentences.]

## Alternatives Considered
[What other approaches were evaluated and why were they rejected?]

## Consequences
### Positive
- [What does this enable or improve?]

### Negative
- [What does this constrain or make harder?]

### Rules added to AGENTS.md
- [List any new rules added to AGENTS.md as a result of this decision]

## Open Questions
[Anything not yet resolved that a future ADR should address]
```

### 17.3 How ADRs Interact With AGENTS.md

AGENTS.md contains the **rules**. ADRs contain the **reasoning**. The relationship is:

- When a decision produces a new rule, the rule goes into AGENTS.md and the ADR is referenced in the relevant section.
- When a rule in AGENTS.md is questioned or needs to change, a new ADR is written first, then AGENTS.md is updated to reflect it.
- Codex must never change an architectural rule in AGENTS.md without an ADR being created in the same commit.

### 17.4 How to Trigger an ADR During a Codex Session

If Codex encounters a situation where a reasonable implementation choice conflicts with AGENTS.md, or where AGENTS.md is silent on something important, it must stop and flag it:

```
ARCHITECTURAL DECISION REQUIRED

I have reached a point where I need to make a choice that is not
covered by AGENTS.md or that conflicts with an existing rule.

Question: [state the specific question]
Option A: [describe first approach and its tradeoffs]
Option B: [describe second approach and its tradeoffs]
My recommendation: [state which option and why]

Please confirm your decision. I will then:
1. Create docs/decisions/ADR-NNN-[title].md recording the decision
2. Update AGENTS.md with any new rules it produces
3. Proceed with implementation
```

This prevents silent architectural drift — the most common way AI-assisted projects accumulate hidden technical debt.

### 17.5 ADR Register

| ADR | Title | Status | Sprint | AGENTS.md Sections Affected |
|---|---|---|---|---|
| ADR-001 | Multi-user auth model and public model rules | Accepted | Pre-Sprint 1 | §16 |
| ADR-002 | Public model run permissions | Accepted | Sprint 3 | §16.5 |
| ADR-003 | Safe expression evaluator strategy (C1 fix) | Accepted | Sprint 1 | §5.2, §18 |
| ADR-004 | mulberry32 as the seeded PRNG (C7 fix) | Accepted | Sprint 1 | §9, §18 |
| ADR-005 | Queue discipline lookup by entity type name | Accepted — interim | Sprint 1/2 | §6, §10 |
| ADR-006 | Replication runner architecture | Accepted | Sprint 4 | §21 |
| ADR-007 | Three authoring modes over one canonical model | Accepted | Sprint 6 planning | §21 |
| ADR-008 | Platform roles and user settings, with SaaS/LLM follow-ons | Accepted | Sprint 7A | §21 |
| ADR-009 | Reassess JavaScript-only implementation and TypeScript adoption | Accepted | Sprint 7A | §2, §21 |
| ADR-015 | Model versioning as explicit milestones | Accepted | Sprint 68 | §21, §23 |
| ADR-016 | Separate timetable schedule data from core model JSON | Accepted | Sprint 73 | §15, §7.4 |
| ADR-026 | Four-tier end-to-end testing strategy | Accepted | Sprint 100 | §2, §12.3, §12.9, §13 |
| ADR-027 | Published simulator as an experiment bench (payload, baseline, experiments, links) | Accepted | Sprint 101 (planned) | §15, §16.6 |

---

### 17.6 Key Decisions — Sprint 1

These decisions were made during Sprint 1 and must not be reversed without a new ADR.
Full ADR files: `docs/decisions/ADR-003`, `ADR-004`, `ADR-005`.

### ADR-003 — Safe evaluator strategy (Sprint 1)

`new Function()` was replaced with hand-written pure-JS parsers: `safeEvalExpr()` for condition strings, `safeArithmetic()` for arithmetic, `evaluatePredicate()` for JSON predicates.
- **Rationale:** zero new dependencies; closed grammar (no exponentiation or function calls needed); auditable for public model security.
- **Consequence:** extending the expression language requires modifying the parsers directly.

### ADR-004 — mulberry32 as PRNG (Sprint 1)

`mulberry32` selected over `xorshift128`. Both are seedable and fast; mulberry32 is simpler code. All call sites use the `rng` function interface so PRNG substitution is mechanical if a future sprint requires split-mix or crypto quality.
- **Consequence:** parallel reproducibility not guaranteed with this PRNG — revisit if split-stream replication is needed.

### ADR-005 — Queue discipline lookup by entity type name (Sprint 1)

SEIZE macro resolves queue discipline by matching `model.queues` against the customer entity type name. This avoids a model schema change (adding `queueId` to C-event actions).
- **Consequence:** a queue named differently from the entity type it serves silently falls back to FIFO. Sprint 2 must formalise queue-to-event binding via `queueId`. See G1/G2 in Known Issues.

### ADR-016 — Separate timetable schedule data from core model JSON (Sprint 73)

Large models (e.g. Glasgow Central) were storing hundreds of timetable rows inline in `model_json.bEvents[].schedules[].rows`, causing `model_json` to exceed 290 KB. This bloated Supabase INSERT payloads for `simulation_runs.results_json._model_snapshot`, causing save latencies > 30 s and Supabase warm-up warnings.

**Decision:** Extract timetable rows to a separate `model_schedules` table. B-Events reference schedules by UUID (`scheduleRef`). The engine resolves references at run time via `resolveInlineSchedules(model, schedulesMap)` before FEL initialisation.

**Key rules produced:**
- `model_json` bEvent schedules must use `scheduleRef` UUID (not inline `rows[]`) for timetables.
- `src/db/models.js` exports: `fetchModelSchedules`, `fetchModelSchedule`, `saveModelSchedule`, `deleteModelSchedule`, `setDefaultSchedule`, `buildSchedulesMap`, `extractInlineSchedule`.
- `src/engine/index.js` exports `resolveInlineSchedules` (pure function). `buildEngine` accepts `options.schedulesMap`.
- `src/ui/execute/index.jsx` fetches schedules on mount, exposes a dropdown when `modelSchedules.length > 1`, and passes `schedulesMap` to all run entry points (`buildEngine`, `runReplications`, `runSweep`, `run2DSweep`).
- `src/ui/editors/ScheduleManager.jsx` provides `ScheduleManager`, `ScheduleDetail` (paginated, CSV-export), and `NewScheduleForm` components; exposed as the "schedules" tab in `ModelDetail`.
- `ModelDetail.jsx` re-inlines schedules on JSON export via `inlineSchedulesForExport`.
- `includeModelSnapshot: true` must be passed explicitly to embed a snapshot in `results_json`; the guard on `detailLevel === "full"` was removed (model is now small).
- Migration script: `scripts/migrate-schedules.js` with `--dry-run` and `--model-id` flags.
- Supabase migration: `supabase/migrations/20260527100000_create_model_schedules.sql`.

---

## 18. Prohibited Patterns — Never Do These

Read this section before every coding task.

```
SECURITY
✗  new Function(str)()         — XSS on public models. Use safe evaluator.
✗  eval(str)                   — same risk, any variant
✗  innerHTML = userContent     — XSS. Use textContent or React rendering.

AUTHENTICATION & DATA ISOLATION
✗  supabase.from('models').select('*') with no user_id or is_public filter
   — exposes all users' models. Always filter by user_id or is_public.
✗  supabase.auth.getSession() inside a component
   — read session from App.jsx context only.
✗  Second Supabase client instance
   — use the singleton from src/db/supabase.js only.
✗  INSERT to models without user_id = session.user.id
   — model would be orphaned and invisible to the owner.
✗  Patch operation that overwrites is_public silently
   — preserve the flag unless the user explicitly changed it.

SIMULATION CORRECTNESS
✗  Math.random()               — non-reproducible. Use seeded PRNG.
✗  C-Event scan without break  — completing full scan before restart violates Three-Phase.
✗  Silent Phase C truncation   — must log and show UI warning.
✗  Warm-up enforced in UI only — engine must reset stats collectors at T_warmup.
✗  q.discipline not read       — queue discipline must be read by engine on every SEIZE.

ARCHITECTURE
✗  Supabase query in UI component  — all DB access through src/db/models.js only.
✗  React import in src/engine/     — engine is pure JS. Zero framework imports.
✗  engine import outside execute/  — buildEngine() called only from execute/index.jsx.
✗  Hardcoded style values          — all values from tokens.js.
✗  Free-text condition field       — all logic via Predicate Builder. No exceptions.
✗  'Custom...' escape hatch        — removed. Do not recreate under any name.
✗  Architectural rule change without ADR — create docs/decisions/ADR-NNN.md first.

UI / UX
✗  LIFO or Priority in QueueEditor dropdown if engine does not implement it.
✗  Validation errors in console.log only — must be visible in the editor UI.
✗  Back button discards changes silently — must warn user before navigation.
✗  Component renders broken UI before auth resolves — show loading state.
```

---

## 19. Reference Documents

| Document | Location | Read when |
|---|---|---|
| Entity model, action vocabulary, distributions, validation rules | `docs/addition1_entity_model.md` | **Every Sprint 1, 2, 3 session** |
| Multi-user auth and public model rules | `docs/decisions/ADR-001-auth-model.md` | When modifying any DB query, auth flow, or model sharing feature |
| Public model run permissions (open) | `docs/decisions/ADR-002-public-model-runs.md` | Sprint 3 — before building run history or replication features |
| Safe evaluator strategy | `docs/decisions/ADR-003-safe-evaluator-strategy.md` | Before any change to condition evaluation or expression parsing |
| Seeded PRNG choice | `docs/decisions/ADR-004-mulberry32-prng.md` | Before changing the RNG or adding sampling call sites |
| Queue discipline lookup (interim) | `docs/decisions/ADR-005-queue-discipline-lookup.md` | Sprint 2 Task 1 — must be read before touching SEIZE or waitingOf |
| Platform roles and user settings, with SaaS/LLM follow-ons | `docs/decisions/ADR-008-platform-roles-saas-llm-configuration.md` | Before adding admin features, user settings, tenancy/workspace logic, or LLM provider configuration |
| Incremental TypeScript adoption | `docs/decisions/ADR-009-typescript-reassessment.md` | Before adding TypeScript tooling or beginning schema-heavy/domain-boundary refactors |
| Schedule data separation | `docs/decisions/ADR-016-schedule-data-separation.md` | Before touching `model_schedules`, `resolveInlineSchedules`, or `buildEngine` schedule options |
| Results API design spec | `docs/architecture/results-api-design.md` | Before implementing `supabase/functions/results-api/` or any endpoint that reads `simulation_runs` or `sweeps` |

---

## 20. Sprint History

Latest completed sprint details below.

| Sprint | Status | Completed | Description |
|---|---|---|---|
| Sprint 1  | ✅ Complete | 2026-05-03 | Engine safety and correctness hardening |
| Sprint 2  | ✅ Complete | 2026-05-03 | UI editor completeness |
| Sprint 3  | ✅ Complete | 2026-05-04 | Experiment controls: warm-up, termination, fork model |
| Sprint 4  | ✅ Complete | 2026-05-04 | Replication & Results: workers, batches, CI dashboard |
| Sprint 5  | ✅ Complete | 2026-05-04 | Polish, Export & Production |
| Sprint 6  | ✅ Complete | 2026-05-04 | LLM Integration & Results Analysis |
| Sprint 7  | ✅ Complete | 2026-05-05 | Platform Foundation, Dynamic Distributions |
| Sprint 8  | ✅ Complete | 2026-05-05 | AI Generated Model Authoring |
| Sprint 9  | ✅ Complete | 2026-05-06 | Visual Designer & Execute Canvas |
| Sprint 10 | ✅ Complete | 2026-05-08 | Routing & Pooling |
| Sprint 11 | ✅ Complete | 2026-05-08 | Capacity & Output |
| Sprint 12 | ✅ Complete | 2026-05-08 | Assembly & Recirculation |
| Sprint 13 | ✅ Complete | 2026-05-08 | AI Model Building Enhancement |
| Post-13  | ✅ Complete | 2026-05-09 | Templates & Anonymous Mode |
| Sprint 14 | ✅ Complete | 2026-05-09 | AI Natural Language Results Queries |
| Sprint 15 | ✅ Complete | 2026-05-09 | Shareable Results Dashboard |
| Sprint 16 | ✅ Complete | 2026-05-09 | Parametric Sweep & Scenario Comparison |
| Sprint 17 | ✅ Complete | 2026-05-10 | Statistical Output Analyzer |
| Sprint 18 | ✅ Complete | 2026-05-10 | 2D Parametric Sweeps |
| Sprint 19 | ✅ Complete | 2026-05-10 | Model Import/Export & Community Gallery |
| Sprint 20 | ✅ Complete | 2026-05-10 | CSV Import Bridge |
| Sprint 21 | ✅ Complete | 2026-05-11 | SaaS Admin Platform (config, admin panel, multi-provider LLM) |
| Sprint 22 | ✅ Complete | 2026-05-11 | Results Workspace & chart data trust |
| Sprint 23 | ✅ Complete | 2026-05-11 | UI Interface Polish & Workflow Shell |
| Sprint 24 | ✅ Complete | 2026-05-12 | Simulation Correctness & SimPy-Informed Remediation |
| Sprint 25 | ✅ Complete | 2026-05-12 | Simulation Contract Consolidation |
| Sprint 26 | ✅ Complete | 2026-05-12 | Resource Semantics and Waiting Behaviour |
| Sprint 27 | ✅ Complete | 2026-05-13 | Simulation Debugging and Explainability |
| Sprint 28 | ✅ Complete | 2026-05-14 | Experiments and Statistical Workbench |
| Sprint 29 | ✅ Complete | 2026-05-14 | Test Infrastructure, Benchmarks, and Reproducibility |
| Sprint 30 | ✅ Complete | 2026-05-14 | Reusable Modelling Library and Scenario Packs |
| Sprint 31 | ✅ Complete | 2026-05-14 | Expressiveness & Observability: clock token in UI, WIP time-average metric, live queue-depth time-plot |
| Sprint 32 | ✅ Complete | 2026-05-14 | Resource Reliability: preemption, breakdowns/failures with MTBF/MTTR |
| Sprint 33 | ✅ Complete | 2026-05-14 | Advanced Scheduling & Analytics: SPLIT, COSEIZE, MATCH, dynamic BATCH, SPT/EDD/PRIORITY queues, histograms, ANOVA |
| Sprint 47 | ✅ Complete | 2026-05-16 | Toast notification system (ToastContext, portal, variants, auto-dismiss) |
| Sprint 48 | ✅ Complete | 2026-05-16 | Skeleton loading states, keyboard shortcuts modal (? key), global keydown in App.jsx |
| Sprint 49 | ✅ Complete | 2026-05-16 | Starter guide localStorage persistence, bulk run history selection |
| Sprint 50 | ✅ Complete | 2026-05-16 | Toast integration across ModelDetail, CsvImportModal, AiAssistantPanel (save, export, rate-limit) |
| Sprint 51 | ✅ Complete | 2026-05-16 | DistPicker redesign: family groups, inline validation, sparkline preview, DistHelp metadata |
| Sprint 52 | ✅ Complete | 2026-05-16 | Responsive layout: useViewport hook, ResizeObserver, "More ▾" compact tab bar, ExecutePanel stacking, AdminPanel mobile |
| Sprint 53 | ✅ Complete | 2026-05-16 | God component decomposition: AuthShell extracted from App.jsx, ModelHistoryTab extracted from ModelDetail.jsx |
| Sprint 54 | ✅ Complete | 2026-05-16 | Cost modelling visibility: totalCost/costPerServed in CI_METRICS, ANALYSIS_METRICS, ResultsWorkspace tile; per-entity cost in entity.attrs.__cost |
| Sprint 55a | ✅ Complete | 2026-05-16 | God component decomposition: ModelHealthPanel, ModelDetailHeader, SaveBanner, ModelTabBar from ModelDetail; AppNavBar, ModelLibrary from App; ExperimentControls from execute/index |
| Sprint 68 | ✅ Complete | 2026-05-20 | Model versioning as explicit milestones: `model_versions` table, version history panel, create version dialog, structural change detection, run records reference version |
| Sprint 69 | ✅ Complete | 2026-05-22 | AI debugging — structured TraceEntry schema, event provenance, arbitration trace, Phase C truncation warning, entity inspector panel, canvas node overlays, magic-link model import |
| Sprint 70 | ✅ Complete | 2026-05-23 | Help Assistant — in-app contextual help, suggested questions, `src/ui/HelpAssistant.jsx`, `buildHelpAssistantSystemPrompt` prompt builder; documentation accuracy fixes across all docs |
| Sprint 73 | ✅ Complete | 2026-05-27 | ADR-016: Separate timetable schedule data from core model JSON — `model_schedules` Supabase table, `resolveInlineSchedules` engine function, `ScheduleManager` UI, schedule selector in Execute panel, re-inline on export, save-timeout feedback, `includeModelSnapshot` explicit flag |
| Sprint 76 | ✅ Complete | 2026-05-29 | Report Amendments: entity name substitution (`getEntityName`), integer counts (`formatInt`), per-stage service breakdown (`computePerQueueServiceTimes`), angled queue chart labels, wrapped resource chart labels (`wrapSvgLabel`), Scope & Methodology section (`buildMethodology`, `detectArrivalMode`), results intro paragraph, goal status badge in executive summary, model diagram wired through `generateReport` |
| Sprint 75 | ✅ Complete | 2026-05-29 | Persistent AI Sidebar: `✦ AI` toggle in tab bar, flex-row sidebar layout, `AiAssistantPanel` sidebar mode, context-aware view (results vs design tabs), model Q&A via `buildModelQueryPrompt`, Explain button opens sidebar, overlay path retired, Esc dismiss, mobile auto-close |
| Sprint 80 | ⬜ Planned | — | Visual Designer Multi-Select, Bulk Move, and Bulk Delete |
| Sprint 81 | 🔄 In progress | — | Codebase Deduplication — 460 clone groups, 9,453 duplicated lines |
| Sprint 82 | ⬜ Planned | — | Results API (read-only Edge Function, JWT + share-token auth, 3 routes) and LLM Export Bundle (`buildLLMBundle`, "LLM Bundle (.md)" in Export… popover) |
| Sprint 83 | ✅ Complete | 2026-06-09 | Wait Time Accuracy & Transparency — RENEGE captures wait via `buildStageRecord()`, in-progress partial waits at 0.5 weight, `waitSamplesBreakdown`, Little's Law validation gate (`avgWaitByLittle` + `waitDiscrepancy`), BottomPanel live metrics align with engine formula |
| Sprint 84 | ✅ Complete | 2026-06-09 | Engine Fidelity — PRNG stream isolation per process (arrival/service/renege/mtbf/mttr), shift-change behavior toggle (delay/preempt/suspend), purge period option, starvation duration tracking per resource |
| Sprint 86 | ✅ Complete | 2026-06-29 | Calendar-Aware Resource Scheduling — weekly schedule patterns with 24×7 grid editor, per-shift utilisation chart, schedule adherence badge, V50–V56 validation rules, LLM bundle schedule columns, UI tests, documentation |
| Sprint 87 | ✅ Complete | 2026-06-30 | Parameterised Weekly Schedule Patterns — multiplier mode (0–100% of base capacity), `resolveSchedulePattern()` pure function, V57–V60 validation rules, WeeklyPatternEditor mode toggle, baseCapacity input, sweep variable support, LLM prompt updates, documentation |
| Sprint 99 | ✅ Complete (PR #571) | 2026-10 | Preemption — Phase 1 correctness for all interruptions (PREEMPT, FAIL, MTBF/MTTR, shift close): stale completion never fires, stage records gain `serviceSegments`/`interruptions`, remaining time honoured for every distribution, preemptive-priority analytic benchmark. Phase 2: `ASSIGN(Queue, ServerType, PREEMPT, …)` preempt-and-assign, V81, ASSIGN composer option, Priority ED template rewritten |
| Sprint 88 | ✅ Complete | 2026-06-30 | Export Consolidation & Data Portability — unified "Export ▾" popover replaces scattered buttons, "Download all chart data" in ResultsWorkspace, entity journey data in JSON export, schema reference modal |

---

## 21. Current Sprint — Sprint 99 Complete / October 2026 Roadmap In Progress

**Latest completed — Sprint 99 (Preemption, PR #571):** Phase 1 correctness for all interruptions (PREEMPT, FAIL, MTBF/MTTR, shift close) — stale completions never fire, stage records gain `serviceSegments`/`interruptions`, remaining time honoured for every distribution, preemptive-priority analytic benchmark. Phase 2: `ASSIGN(Queue, ServerType, PREEMPT, …)` preempt-and-assign, V81, ASSIGN composer option, Priority ED template rewritten.

**Active work — October 2026 roadmap:** Publish Models, then Collapsible Sub-models, with a separate Run-panel layout fix in parallel.

**Status:** 🔄 In progress (roadmap items) | Sprint 99 shipped.

### Recently Completed

**Sprint 30 — Reusable Modelling Library and Scenario Packs** (2026-05-14):
- Templates expanded from 10 to 14 across 6 domains (Academic, Healthcare, Service Systems, Manufacturing, Logistics, Technology)
- Root-cause fixes for two classes of engine bug affecting 9+ templates: ARRIVE one-arg queue-name mismatch and ASSIGN entity-type-vs-queue-name mismatch
- 4 new templates: Ward Bed Admission, Bank Branch, Retail Checkout, Port Berth Operations
- All templates carry `domain` and `templateMeta` (scenarioType, keyMacros, paramGuide, limitations) fields
- Template gallery redesigned: domain filter strip, full-text search, richer cards with domain badge and macro chips
- In-app Patterns Guide panel covering 6 modelling patterns
- `docs/patterns/` directory with 6 canonical Markdown pattern references
- 1000/1000 tests passing (83 template-specific tests added/updated)

**Sprint 29 — Test Infrastructure, Benchmarks, and Reproducibility** (2026-05-14):
- Fixed 18 pre-existing test failures (Vitest pool timeout; stale golden values)
- M/M/c Erlang-C analytical validation: 20-rep CI gate confirms simulated Wq within 5% of 1.7778
- Reproducibility contract (6 invariants): same seed → identical FEL sequence, deterministic distributions, no shared mutable state across replications
- Performance envelope documented (`docs/performance-envelope.md`): 3 load profiles, steps/sec baselines
- Golden tests (`tests/benchmarks/golden.test.js`): M/M/1 and M/M/c pinned to numerical windows
- CI pipeline (`.github/workflows/ci.yml`): test + benchmark + build jobs
- Vitest `poolMatchGlobs` fix: benchmarks run in isolated single fork to prevent timeout cascade

**Sprint 28 — Experiments and Statistical Workbench** (2026-05-14):
- Saved experiment configurations (named snapshots of run parameters, storable and restorable from Execute panel)
- CI precision display at a glance — half-width and sample-size indicators on all confidence interval cards
- Warm-up transient diagnostics — batch-means chart with warm-up boundary marker, Welch's graphical test visualisation
- Anomalous replication flagging — outlier detection (IQR, Tukey 1.5×IQR fences) with per-replication badges in run history
- Run organisation — archiving, tagging, and filter controls in the run history panel
- Sprint 28 introduced the "Experiments" tab (saved experiment configs) ahead of the existing "Studies" (parametric sweep) tab in ExecutePanel
- `tests/engine/replication-runner.test.js`, `tests/engine/statistics.test.js`, and all UI Execute tests updated

**Sprint 27 — Simulation Debugging and Explainability** (2026-05-13):
- First-class simulation debugging: structured `TraceEntry` schema in the engine covering Phase A/B/C entries with causal provenance
- Event provenance — every B-event and C-event fire record carries `entityIds`, `newEvents`, and `arbitration` payloads
- Arbitration trace — `ASSIGN` macro emits `{ type, candidates, winner, idleServers }` per selection
- Phase C truncation warning — `WARNING` phase entry with `{ code, message }` when C-scan cycle limit hit
- Execute panel explainability surfaces: event log filterable by phase, entity inspector panel, canvas node overlays
- `tests/engine/trace-determinism.test.js` — full trace equivalence and category coverage tests

**Sprint 26 — Resource Semantics and Waiting Behaviour** (2026-05-12):
- Active service claims made explicit and mirrored (entity↔server bidirectional ownership)
- Explicit waiting-ownership contract — entities in queue hold a waiting claim; released atomically on ASSIGN
- Stale-claim and stale-waiting protections tightened (no phantom occupancy after COMPLETE/RENEGE)
- Deferred interruption/preemption boundary documented (out of scope for the Three-Phase method)
- Focused regression tests: contention, routing, recirculation, and lifecycle cleanup

**Sprint 25 — Simulation Contract Consolidation** (2026-05-12):
- V8 validation contract made explicit: missing both source and sink is blocking; exactly one missing side is a warning; Execute mirrors that contract.
- Warm-up semantics for in-flight entities defined and implemented: active entities survive warm-up; wait/service/sojourn metrics truncated at warm-up boundary.
- Queue/entity arbitration centralised: FIFO/LIFO/PRIORITY arbitration through shared entity helpers for `ASSIGN`, `BATCH`, and `RENEGE_OLDEST`.
- Focused regression tests for validation, warm-up truncation, in-flight completion, and arbitration.

**Sprint 23 — UI Interface Polish & Workflow Shell** (2026-05-11):
- Added ModelDetail workflow modes: Visual Design, Entity Model, Event Logic, Validate, Execute, Results, and Access
- Added a shared authoring shell for Visual Design, Entity Model, and Event Logic with left mode sections, central workspace, and right workflow context
- Added persistent Model Health routing, a dedicated Validate workspace, and run-history summary cards
- Moved statistical analysis out of Execute bottom panel and into ResultsWorkspace
- Upgraded result charts with axes, accessible chart roles, peak/latest markers, endpoint legends, provenance, and raw data previews
- Added tablet-friendly wrapping layouts and a phone-width Summary/Validate/Run/Results/History workflow
- Cleaned focused UI test warnings around ExecutePanel async updates
- Verification: `npm test -- model-health accessibility run-history model-results-tab results-workspace bottom-panel execute-panel` passed (60 tests); `npm run build` passed

### Sprint 23 Closure Details

**Goal:** Rework the model-detail experience into clearer modeller workflow modes while preserving the existing working editors, Execute panel, Results workspace, and canonical `model_json` contract.

**Status:** ✅ Complete | **Started:** 2026-05-11 | **Completed:** 2026-05-11

**Implementation guardrails:**
- Build on the existing `ModelDetail`, editor, Execute, Results, and Model Health components; do not rewrite working panels from scratch.
- Preserve structured DES authoring: no free-text simulation logic, no direct Supabase queries in UI components, and no engine imports except the existing Execute `buildEngine()` boundary.
- Keep validation visible and actionable while making navigation clearer for desktop/tablet users.
- Treat mobile as a read/run/results surface unless a later sprint explicitly adds full mobile authoring.

| Feature / refinement | Status | Task clarity |
|---|---|---|
| F23.1 Results workspace and chart data trust follow-through | ✅ Complete | Results/Charts slice is complete from Sprint 22: top-level Results tab, saved-run selector, queue-specific chart data, chart provenance labels, and reusable `ResultsWorkspace`. |
| F23.2 Persistent Model Health and validation routing | ✅ Complete | Keep Model Health visible across workflow modes, show blockers/warnings, route issue actions to the relevant editor/workspace, and keep run actions guarded by validation. |
| F23.3 ModelDetail workflow modes | ✅ Complete | Replace the flat editor-tab feel with clear modes: Visual Design, Entity Model, Event Logic, Validate, Execute, Results, and owner/admin access. |
| F23.4 Shared 2/3-panel authoring shell | ✅ Complete | Shared shell added for Visual Design, Entity Model, and Event Logic with left mode sections, central editor/canvas workspace, and right workflow context/health panel. |
| F23.5 Analysis migration from Execute to Results | ✅ Complete | Statistical analysis, batch-means confidence intervals, warm-up context, and distribution diagnostics now live in `ResultsWorkspace`; Execute bottom panel is focused on live run surfaces. |
| F23.6 Chart visual upgrade | ✅ Complete | Result charts now include clearer axes, accessible chart roles, peak/latest markers, endpoint legends, provenance, and data previews. |
| F23.7 Tablet layout refinements | ✅ Complete | Workflow shell, chart grids, history summary, and Model Health use wrapping/flexible layouts for tablet widths. |
| F23.8 Mobile read/run/results view | ✅ Complete | Phone-width ModelDetail switches to Summary, Validate, Run, Results, and History instead of the full authoring workflow. |
| F23.9 UI warning cleanup | ✅ Complete | ExecutePanel async test warnings are addressed by controlling async history/settings mocks; table whitespace warnings remain clean in focused tests. |
| F23.10 Sprint documentation and regression coverage | ✅ Complete | `AGENTS.md` updated; focused UI tests and production build passed. |

**Sprint 23 exit gate:**
- Focused tests for Model Health, navigation, Results, run history, Execute, and accessibility pass.
- `npm run build` passes.
- Desktop and tablet browser smoke checks confirm navigation, validation routing, Execute, and Results remain usable.
- Mobile/full-chart items completed within Sprint 23.

**Sprint 22 — Results Workspace & Chart Data Trust** (2026-05-11):
- Added queue-specific `byQueue` counts to engine snapshots and collected time-series entries so queue-depth charts no longer rely on aggregate customer-type counts for new runs
- Added `src/ui/results/resultsViewModel.js` to normalise engine-shaped result data into chart-ready queue depth, server utilisation, wait distribution, and chart-section metadata
- Added `src/ui/results/ResultsWorkspace.jsx` as a reusable results analysis workspace with analysis-question framing and explicit `Data:` provenance labels
- Moved chart rendering out of `BottomPanel.jsx`; the Execute bottom panel now hosts `ResultsWorkspace` instead of owning chart data interpretation
- Added a top-level `Results` tab in `ModelDetail.jsx` with latest-run handoff from Execute, saved-run history loading, and a saved-run selector
- History rows with usable `results_json` include `View Results`; later follow-on work moved AI explanation into the Results workspace as the `Explain` sub-tab and moved run comparison into Results → History
- Verification: `npm test -- model-results-tab run-history results-workspace bottom-panel execute-panel` passed (44 tests); `npm run build` passed

**Sprint 21 — SaaS Admin Platform** (2026-05-11):
- `platform_config` and admin workflows for LLM provider/model settings, user roles, limits, and operational configuration
- Multi-provider edge function routing for Anthropic, OpenAI, and OpenCode Go
- Admin panel access guarded by role/profile state

**Sprint 20 — CSV Import Bridge** (2026-05-10):
- `src/engine/distribution-fitting.js` — parse CSV, infer column types (number/string/boolean), fit distributions (exponential, uniform, normal, lognormal, triangular, fixed, empirical), generate entity type with attrDefs
- `CsvImportModal.jsx` — modal with file upload, column preview table with suggested distributions, entity type name input, Add Entity Type button
- Wired into ModelDetail `entities` tab via "Import from CSV" button (owner-only)
- Distribution fitting: moment-matching + Kolmogorov-Smirnov goodness-of-fit; parametric fits preferred over empirical when KS <= 0.35
- 24 engine tests (parseCsv, fitDistribution, inferColumns, generateEntityType, csvToEntityType)
- 6 UI tests (render, entity name input, valid CSV preview, apply entity type, empty CSV error, cancel)

**Sprint 19 — Model Import/Export & Community Gallery** (2026-05-10):
- Task 1: Hardened model import in `App.jsx` — `graph` key added to `MODEL_JSON_KEYS`; `extractImportedModelPayload()` now treats `graph` as object/null (not array); import rejects files with validation errors; shows inline `[code] message` error list
- Task 2: Verified model export in `ModelDetail.jsx` — export payload already included `appVersion` (from `package.json`), `exportedAt`, and full `model_json` with `graph`; added tests confirming graph inclusion/omission
- Task 3: Community Gallery tab in `App.jsx` — new `community` tab alongside `my`, `templates`, `public`; lists all `visibility='public'` models (including user's own); reuses `handleOpenModel` flow: owned models open directly, others trigger fork dialog
- Task 4: DB migration `20260510100000_add_des_models_tags.sql` adds `tags jsonb` column to `des_models`; updated `norm()` and `toRow()` in `src/db/models.js` to read/write `tags`
- Task 5: 21 new tests: 8 import (graph preservation, validation blocking, invalid JSON, bare-object format), 7 export (metadata, graph inclusion, warning on invalid models), 6 community gallery (tab render, empty state, list, open owned, fork dialog, fork action), 2 DB norm (tags normalization)
- ER Triage template fix: `priority` attribute now has `dist: "Uniform", distParams: { min: "1", max: "5" }`
- Integer formatting (0 d.p.) applied to all result displays across execute panel, bottom panel, sink node, and dashboard view

### Recently Completed

**Sprint 18 — 2D Parametric Sweeps** (2026-05-10):
- Engine: `applySweepValues()` applies multiple param configs to a model clone independently
- Engine: `generate2DSweepValues()` cartesian product with hard 50-point grid cap
- Engine: `run2DSweep()` nested iteration runner with `gridSize` progress callbacks
- UI: Mode toggle `[1D Sweep | 2D Sweep]`, two param pickers, live point counter
- UI: `Sweep2DGrid` HTML table with conditional background colors (cool→warm = low→high KPI)
- UI: Cell-click aggregate stats sidebar with all CI metrics
- UI: 2D scenario comparison with cell dropdown selectors and difference/CI table
- 35 engine + 6 UI tests, M/M/1 1.48% error

**Sprint 14 — AI Natural Language Results Queries** (2026-05-09):
- `buildResultsQueryPrompt()` transforms free-form natural language questions + structured KPI data into LLM prompts with conversation history for follow-ups
- Query text input in AI Assistant panel with Enter-to-submit, disabled before results available
- Context-aware answer rendering with "YOU" / "AI" role headers and cited KPI values
- Follow-up question support via conversationHistory state array with Clear button
- Voice input for AI model building via browser Web Speech API (mic/stop toggle, real-time transcription, cleanup on unmount, graceful fallback)
- 58 Sprint 14 tests: 8 prompt tests, 8 UI component tests (7 query + 1 error), 7 voice input tests, 1 query-kind API client test, plus edge case tests for empty question and missing results

**Flow-first AI reasoning** (2026-05-09):
- `buildModelBuilderSystemPrompt()` now instructs AI to describe entity flow in a `flowDescription` field *before* proposing a model
- Response schema extended: `{"intent","questions","flowDescription","proposedModel","explanation"}`
- Explicit C-event→B-event pattern documented in prompt: C-events START (ASSIGN), B-events COMPLETE (COMPLETE)
- Queue-entity association strengthened: every queue's `customerType` must match an entity type name
- `flowDescription` displayed as a distinct bubble in AI conversation
- `buildSuggestionPrompt()` now includes `flowSummary` (queue→customerType links)

**Voice input for AI modelling** (2026-05-09):
- Microphone button with Mic/Stop toggle in "Use AI" panel
- Browser-native Web Speech API for speech-to-text (no dependencies)
- Real-time transcription appends to draft text field
- Cleanup on unmount via useEffect
- Graceful fallback: error message for unsupported browsers

**Post-Sprint 13 — Templates & Anonymous Mode** (2026-05-09):
- 10 pre-built template models (M/M/1, Call Center, ER Triage, Fast Food, Factory Assembly, Airport Security, etc.)
- Template gallery tab in Model Library
- Anonymous/local storage mode (localStorage CRUD backend)
- Template auto-run on open

**Sprint 15 — Shareable Results Dashboard** (2026-05-09):
- `src/ui/share/qr.js` — inline SVG QR code generator (byte mode, ECC L, versions 1–6, GF(256) Reed-Solomon, best mask selection, no deps)
- Share modal in execute panel with widget picker (summary/queues/resources/charts checkboxes), active links list, Copy/QR/Revoke per link
- Copy-to-clipboard via `navigator.clipboard.writeText()` with status feedback
- Hash route `#share/<token>` wiring in App.jsx to render DashboardView — no auth required for viewer
- `DashboardView.jsx` refactored: fixed `{textAlign: left}` React child bug in queue table header
- 22 new Sprint 15 tests: 10 QR code utility + 12 DashboardView rendering (loading, error, KPI cards, queue table, server table, charts, wait distribution, pinned widgets, revoked link)
- `getShareLink()` returns full `{ share, run, model }` from Supabase (joins `share_links` + `simulation_runs` + `des_models`)
- `createShareLink()` uses `crypto.randomUUID()` for token generation
- `revokeShareLink()` sets `revoked_at` with owner guard
- `listShareLinks()` filters by `run_id` ordered by `created_at` desc

**Sprint 16 — Parametric Sweep & Scenario Comparison** (2026-05-09):
- `src/ui/share/qr.js` — inline SVG QR code generator (byte mode, ECC L, versions 1–6, GF(256) Reed-Solomon, best mask selection, no deps)
- Share modal in execute panel with widget picker (summary/queues/resources/charts checkboxes), active links list, Copy/QR/Revoke per link
- Copy-to-clipboard via `navigator.clipboard.writeText()` with status feedback
- Hash route `#share/<token>` wiring in App.jsx to render DashboardView — no auth required for viewer
- `DashboardView.jsx` refactored: fixed `{textAlign: left}` React child bug in queue table header
- 22 new Sprint 15 tests: 10 QR code utility + 12 DashboardView rendering (loading, error, KPI cards, queue table, server table, charts, wait distribution, pinned widgets, revoked link)
- `getShareLink()` returns full `{ share, run, model }` from Supabase (joins `share_links` + `simulation_runs` + `des_models`)
- `createShareLink()` uses `crypto.randomUUID()` for token generation
- `revokeShareLink()` sets `revoked_at` with owner guard
- `listShareLinks()` filters by `run_id` ordered by `created_at` desc

---

## N. End-of-Sprint Maintenance Checklist

At the end of every sprint, the following documents MUST be reviewed and updated before the sprint is closed. If a document does not need changes, record that explicitly in the closure report.

| Document | What to update |
|----------|---------------|
| `AGENTS.md` | Sprint tracking block (current sprint/capability guide links), any new architectural rules, any new file paths |
| `docs/capability-gap-analysis.md` | Update the scoring matrix for any gaps closed, add version history entry |
| `docs/Flow_User_Guide.md` | Add any new user-facing features; update version history table |
| `docs/Flow_Specification.md` | Update functional specification sections affected by the sprint |
| `docs/Template Models Guide.md` | Add or update templates if the sprint added modelling capabilities that templates should demonstrate |
| Sprint plan (internal record) | Must exist before sprint starts |
| Sprint closure (internal record) | Must exist before sprint is marked complete |
| Sprint capability guide: `docs/sprint-NN-[topic]-guide.md` | Required for any sprint that adds user-facing features |

Failure to complete this checklist means the sprint is not closed.

---

## 22. Historical Test Issues

### 22.1 Vitest "JS Heap Out of Memory" Error

**Issue:** Historical issue: the comprehensive `npm test` command (and `npm test -- engine`) previously failed with "JS heap out of memory" errors and "Worker terminated due to reaching memory limit" messages from Vitest.

**Symptoms:**
*   All individual test files, when run in isolation or in smaller groups (e.g., `npm test -- db`, `npm test -- ui`), pass successfully with zero failures.
*   The error occurs during the aggregation or concurrent execution phase of the full test suite, specifically affecting Vitest worker threads.
*   The test runner reports "Unhandled Errors" and exits with a non-zero code.

**Debugging Attempts:**
*   Implemented `vi.clearAllMocks()` in `tests/setup.js` to prevent mock call history accumulation.
*   Modified `vite.config.js` to configure Vitest worker `poolOptions` (e.g., `execArgv` for `--max-old-space-size`, `singleThread`). These attempts resulted in new configuration errors (`ERR_WORKER_INVALID_EXEC_ARGV`, `RangeError: options.minThreads and options.maxThreads must not conflict`).
*   Attempted to disable multi-threading in Vitest (`threads: false`) in `vite.config.js`, which also resulted in Vitest failing to run any tests.
*   Attempted to apply `NODE_OPTIONS=--max-old-space-size=4096` directly to `npm test` command (using PowerShell syntax: `$env:NODE_OPTIONS="--max-old-space-size=4096"; npm test`). This also did not resolve the issue, with the error persisting.

**Status:** Resolved 2026-05-04. The root cause was not Vitest configuration: two open-ended seeded engine tests ran `buildEngine(...).runAll()` without a simulation time bound. Because the engine records full snapshots in the log and arrivals keep growing the entity pool, those tests exhausted worker memory during collection/execution. The fix bounded those test runs with `maxSimTime = 50` and moved stale top-level `runAll()` calls into `beforeAll()`.

**Impact:** Full test suite execution is reliable again. Latest verification after Sprint 5: `npm test` passes 31 test files / 334 tests with zero unhandled worker errors.

---

### 22.1b Vitest "JS Heap Out of Memory" — Recurrence, 2026-08-24 to 2026-08-27 (Different Root Cause)

**Issue:** After CI's "Vitest test suite" job was changed from `npm ci`-only to actually running the suite (commit `32dce81`, #467, R-01 remediation), every CI run — on every branch — died with a 4 GB heap OOM (`FATAL ERROR: Ineffective mark-compacts near heap limit`) partway through, in both shards. The suite was green locally the whole time.

**Root cause:** Unlike §22.1, this was pure Vitest configuration, not an unbounded test. `vite.config.js` set `poolOptions.forks.singleFork: true` globally, intending — per its own comment — to apply only to `tests/benchmarks/**` via `poolMatchGlobs`. But `poolOptions` is not scoped by `poolMatchGlobs` (that only routes which pool a file uses; `poolOptions` configures the pool itself, globally), and Vitest's default pool was already `forks` — so every one of the suite's ~226 files ran serialised in a single child process, with heap accumulating across the whole run until the default 4 GB limit was hit. Locally this was merely slow (single-fork, no parallelism); in CI, sharding masked it into "OOM sometimes, depending on shard contents" until the gate was actually enabled.

**Fix:** Replaced the global `singleFork` + `poolMatchGlobs`/`environmentMatchGlobs` combination with Vitest 3.2's `test.projects` — three named projects (`unit`, `ui`, `soak`). See §12.3 for the current structure. This also fixed the underlying slowness this section's readers are usually chasing: the fast tier now gets real cross-file parallelism instead of none.

The `soak` project's first version set `singleFork: true` (reasoning: keep heavy simulations from competing with each other for CPU) — this reintroduced the exact same class of bug at a smaller scale: `singleFork` disables Vitest's per-file worker-process recycling (its `isolate: true` default normally resets the heap between files by restarting the process), so heap from `soak`'s earlier heavy files accumulated across its whole run until a later file (the ~100s `refugee-displacement-corridor` scenario) tipped it over the ceiling — reproduced in CI, not locally, which has more headroom. The attempted fix was capping concurrency instead (`maxForks: 2`) — correct in principle, but placed in the `soak` project's own `test` block, which turned out not to work (see below).

**Two more rounds, both discovered only by pushing to CI (neither reproduced locally beforehand):**

1. `poolOptions` (`maxForks`, `execArgv`, `singleFork`, `isolate`) is a **pool-construction-time** setting, not a per-file/per-test one. `test.projects` all share ONE 'forks' pool instance, built once from Vitest's root config (confirmed by reading `createForksPool()`/`createPool()` in `vitest/dist/chunks/coverage.*.js`, and empirically: an absurd `execArgv: ['--max-old-space-size=64']` nested inside `soak`'s `test` block had zero effect, while the identical value at the root `test` block crashed the worker almost instantly at ~64MB, as expected). So `maxForks: 2` set inside the `soak` project was silently ignored — the pool kept using Vitest's CPU-count-based default, which is why files still ran in a way that superficially looked capped-but-not-quite. **Fix:** moved `poolOptions` to the root `test` block (`vite.config.js`), where it applies to all three projects (harmless for `unit`/`ui` — more heap headroom never hurts, and `maxForks: 2` still leaves real parallelism, just bounded rather than unbounded).

2. Once `maxForks: 2` genuinely took effect, `tests/benchmarks/golden.test.js`'s M/M/c `beforeAll` started silently skipping its two dependent tests (a legitimate CI-only failure mode, exit code 0-looking but actually a hook timeout, not caught by "0 failures" style checks). Root cause: Vitest's `beforeAll`/`afterAll` hooks use a **separate** default timeout (`hookTimeout`, 10s) from `testTimeout` — not obvious, since a hook that just wraps a `run()` call reads like it inherits the test's own budget. `testTimeout: 240000` on the `soak` project never applied to this hook; the fixture's `beforeAll` (added when its two tests were consolidated from separate `{ timeout: 30000 }` tests) carried an explicit `30000` — a *test*-timeout value, reused as a hook-timeout argument, still the wrong kind of budget even though the number looked reasonable for a ~19-20s run. **Fix:** `hookTimeout: 240000` added to the `soak` project, matching `testTimeout`, so this class of bug can't recur for any future `soak`-tier `beforeAll`/`afterAll`.

The general lesson for anyone touching `vite.config.js`'s `test` block: **pool-level settings (`poolOptions`, `pool`) belong on the root `test` object; everything else (`testTimeout`, `hookTimeout`, `include`/`exclude`, `environment`, `setupFiles`) belongs on the individual project**. Getting this backwards fails silently — no error, no warning, just the wrong (usually default) behavior — so verify empirically (an absurd value that should obviously crash or obviously pass) rather than trusting that a value "looks like" it's in the right place.

**Status:** Resolved 2026-08-27.

---

### 22.1c Vitest `test.projects`' `include` Globs Silently Dropped Two Test Files

**Issue:** When §22.1b replaced the suite's single implicit glob with explicit `include` lists per project (`unit`, `ui`, `soak`), `src/simulation/modelChecker.test.js` and `src/simulation/traceCollector.test.js` (42 tests, testing `modelChecker.js` — the pre-run structural checker gating `run-admission.js` and used by `ExecutePanel`) matched none of the three projects' `include` arrays and silently stopped running, in every tier, on every push, from the very first `test.projects` commit onward. Every one of those CI runs reported 0 failures — an unmatched file is not a failure, it is invisible.

**Root cause:** every other `src/` test directory co-locates tests inside a `__tests__/` subfolder (`src/engine/__tests__/`, `src/ui/shared/__tests__/`, etc.), which is the convention the hand-written `include` globs (`src/db/**/__tests__/**/*.test.js` and so on) were built around. `src/simulation/` is the one exception: its two tests sit flat, next to the modules they test, with no `__tests__/` folder — easy to miss when listing globs by directory rather than by literally auditing every test file that exists.

**Caught by:** a human reviewer asking, after the PR was already open and green, whether this specific file was covered — not by any automated check, and not by the coverage review a few turns earlier either, which counted `src/simulation` as "2/2 tested" from a static import-graph pass (does some test file import this module) without ever confirming those tests actually match a `vitest run` include pattern. Static-import coverage and "this file will actually execute under the current config" are different questions; this incident is why.

**Fix:** added `'src/simulation/**/*.test.js'` to the `unit` project's `include`. Verified with the same audit this incident should have started with: `find src -name '*.test.*' | grep -v __tests__` against every project's include list, not just the directories already named in it.

**Status:** Resolved 2026-08-28.

---

### 22.1d Vitest Worker-Heartbeat Timeout Recurred Under Real CI Contention

**Issue:** `main`'s "Simulation soak" job started intermittently failing with exit code 1 while every single test still passed (e.g. "Test Files 8 passed (8), Tests 54 passed (54), Errors 1 error"). The one error: `[vitest-worker]: Timeout calling "onTaskUpdate"` — the exact class of failure `tests/engine/__helpers__/runToCompletionYielding.js`'s own header comment already documents at length (Vitest's hard, non-configurable 60s worker↔main heartbeat, tripped by `refugee-displacement-corridor` running near-synchronously for ~70-75s).

**Root cause:** that helper already yields every `yieldEveryCycles` (default 500) engine cycles specifically to dodge this, and it usually works — but 500 cycles between yields still leaves gaps of up to ~3s even on an idle machine (profiled directly: individual `engine.step()` calls up to ~1.5s, 500-cycle buckets up to ~3s). Under real CI contention — several of §22.1b's `test.projects` commits landed as a rapid-fire tranche of five pushes in ~12 minutes, each triggering its own concurrent GitHub Actions run competing for the same shared-runner CPU — that ~3s gap scales up with load in a way the test has no control over, and periodically exceeds the 60s window. The failure is load-dependent, not deterministic: most runs on the same code passed.

**Fix:** `yieldEveryCycles` default lowered from 500 to 1 — yield after every single engine step. This bounds the worst-case gap to one step's own cost (the one thing that genuinely can't be interrupted), rather than to N steps' cumulative cost, which is the part that scales with contention. Verified the overhead is immaterial: timed the ~54k-cycle scenario at both values, several runs each, back to back on the same machine — both land in the same ~110-145s band with no consistent gap between them, i.e. whatever per-yield cost `setImmediate` scheduling adds is smaller than this machine's own run-to-run variance.

**Status:** Resolved 2026-08-29.

---

### 22.2 Vite Import Analysis Fails on UTF-8 Multi-Byte Characters (Em Dashes) in `.js` Test Files

**Issue:** A `.js` test file containing em dash characters (U+2014) inside string literals caused Vite's import analysis to fail with: `Failed to parse source for import analysis because the content contains invalid JS syntax. If you are using JSX, make sure to name the file with the .jsx or .tsx extension.`

**Root cause:** Vite's `TransformPluginContext.transform` (esbuild-based pre-bundling/analysis pass) chokes on certain multi-byte UTF-8 characters - specifically em dashes - even when they are safely inside JavaScript string literals. The file is `.js` (not `.jsx`) and contains no JSX syntax, but the parser reports a parse failure anyway.

**Workaround:** Replace em dashes (U+2014) with regular hyphens (U+002D) in test descriptions and all string literals within `.js` test files.

**Affected file:** `tests/engine/multi-stage-queue.test.js` (2026-05-10) - rewrote the file with plain hyphens; Vitest runs the file successfully after the change.

**Lesson:** Avoid non-ASCII punctuation in `.js` test files that go through Vite's esbuild transform pipeline. Stick to ASCII-only for all source/test content.

---

---

## Sprint 71 — SaaS Operator Layer (2026-05-24)

### admin_user_stats view
A PostgreSQL view in `public.admin_user_stats` provides per-user aggregate stats (model count, run count, runs last 30d, plan, signup_at, last_active_at). Because `des_models` and `simulation_runs` are RLS-protected (per-user), the view is created with the postgres owner (security-definer semantics) so it can aggregate across all users.

**When to use:** Query via the `get_admin_user_stats()` RPC function (security-definer, checks `is_platform_admin()`), NOT by querying the view directly from the client — the RPC enforces the admin permission check.

**vs. direct table queries:** Use `fetchAdminUserStats()` (calls the RPC) for the admin panel. Use direct `profiles` queries for user-facing operations (settings, profile load).

### Admin stats RPCs
Three security-definer functions live in `public` schema:

| Function | Returns | Notes |
|---|---|---|
| `get_admin_user_stats()` | Table of per-user stats | Checks `is_platform_admin()` |
| `get_platform_stats()` | JSONB with KPI counts | Checks `is_platform_admin()` |
| `get_signup_counts(p_days int)` | Table of day/count rows | Checks `is_platform_admin()` |

Client-side functions are in `src/db/models.js`: `fetchAdminUserStats`, `fetchPlatformStats`, `fetchSignupCounts`, `updateUserPlan`.

### results-api Edge Function (Sprint 82)

`supabase/functions/results-api/index.ts` — read-only REST API over saved simulation run results. **No writes to any table.**

| Route | Auth | Returns |
|---|---|---|
| `GET /runs/:runId` | JWT Bearer or `?shareToken=<token>` | Full run record + `results_json` |
| `GET /runs?modelId=:modelId` | JWT Bearer | Metadata list (up to 100, `ran_at DESC`) |
| `GET /sweeps/:sweepId` | JWT Bearer | Full sweep record |

Auth pattern: identical to `import-model` — `authClient.auth.getUser(token)` for JWT; inline share-link token lookup for `?shareToken=`. Returns 401 on invalid JWT, 403 on invalid/expired share token, 404 when run not found or owned by another user.

Full response schemas: `docs/architecture/results-api-design.md`.

### notify-new-signup Edge Function
`supabase/functions/notify-new-signup/` emails the operator when anyone signs up to any app on this shared project (Flow, Loop, Lens, Compass). The request handling lives in `handler.ts`, which has no Deno APIs, so `tests/notify-signup.test.js` runs it directly; `index.ts` only wires it to `Deno.serve`.

**Trigger (v2, `20261018090000_notify_new_signup_v2.sql`):** `notify_new_signup` runs AFTER INSERT on `auth.users`. It posts `{ user_id }` with `pg_net` to the URL in the Vault secret `project_url`. It never blocks a sign-up: errors become warnings, and with no `project_url` it does nothing. The v1 webhook trigger, which needed a hand-patched shared secret, had gone missing from the live project, so no sign-up was being announced. v2 drops it.

**No shared secret:** the function looks the user up with the service role key and only emails when the account is under 10 minutes old and not already in `public.signup_notifications`. That table is RLS on with no policies, so only the service role can write to it. A forged call can at most announce a real, brand-new sign-up once. If the email fails, the claim is released so a retry can send it.

**Test from an admin panel:** `{ test: true }` with the caller's own access token sends a test email, but only for `profiles.role = 'admin'`. Delivery errors (for example from Resend) are returned so the panel can show them. Loop's Admin → Users tab has the button.

### Environment variables
Configured in Supabase Dashboard → Edge Functions → Secrets (NOT in .env files):

| Variable | Required | Purpose |
|---|---|---|
| `RESEND_API_KEY` | Yes | Resend API key (the same one `notify-feedback` uses) |
| `ADMIN_NOTIFY_EMAIL` | No | Where sign-up emails go; default `support@simmodlr.app` |
| `SLACK_WEBHOOK_URL` | No | Slack incoming webhook URL for parallel notifications |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase. `WEBHOOK_SECRET` is no longer used.

### profiles schema additions (Sprint 71)
New nullable/defaulted columns added by migration `20260524060000_sprint71_saas_operator.sql`:

| Column | Type | Default | Notes |
|---|---|---|---|
| `email` | text | null | Synced from auth.users via trigger `on_auth_user_sync` |
| `plan` | text | 'free' | Check constraint: 'free' or 'pro'. Phase 2: per-org billing overrides |
| `signup_at` | timestamptz | null | Backfilled from auth.users.created_at |
| `last_active_at` | timestamptz | null | Updated by `trg_profiles_last_active` on any profiles UPDATE |
| `organisation_id` | uuid | null | Placeholder only. Phase 2: FK to organisations table |

### Phase 2 compatibility
- `organisation_id` is nullable with no FK constraint — Phase 2 adds the constraint cleanly.
- `plan` on `profiles` is the individual fallback. Phase 2 adds org-level plan that takes precedence.
- `admin_user_stats` is a view — Phase 2 redefines it to include org aggregation without data migration.
- No org RLS policies exist — Phase 2 adds them without untangling existing policies.

## Sprint 83 — Wait Time Accuracy & Transparency (2026-06-09)

### RENEGE wait tracking
The `RENEGE` macro (`src/engine/macros.js`) now calls `buildStageRecord(entity, null, clock)` before `clearWaitingState(entity)`, capturing the entity's queue wait time as a stage record. `buildStageRecord()` was updated to handle the case where `serviceStart` is null (renege — no service received): `stageWait = clock - waitStartedAt`, `stageService = 0`.

### In-progress partial waits
In `getSummary()` (`src/engine/index.js`), entities with `status === "waiting"` at termination contribute partial wait samples: `completed stage waits + truncateInterval(lastStageStart ?? arrivalTime, clock)`. Partial waits are half-weighted (0.5) per standard DES practice.

### Weighted average wait
`summary.avgWait` is now computed across three pools:
- `served` (full weight) — entities that completed
- `reneged` (full weight) — entities that reneged (now with stages)
- `inProgress` (0.5 weight) — entities still waiting at termination

### Little's Law validation gate
`summary` now includes:
- `avgWaitByLittle`: Little's Law estimate = `avgWIP / arrivalRate`
- `waitDiscrepancy`: percentage difference between `avgWait` and `avgWaitByLittle`; >5% warns the run may be too short
- `waitSamplesBreakdown`: `{ served: N, reneged: N, inProgress: N }` for UI transparency

### Live metrics alignment
BottomPanel live wait time now uses `waitingSince ?? lastStageStart ?? arrivalTime` rather than plain `arrivalTime`, matching the engine's multi-stage wait tracking.

### Tests
- `tests/engine/wait-time-accuracy.test.js` — 10 tests covering RENEGE wait sampling, in-progress partial waits, waitDist inclusion, Little's Law gate, and warmup truncation
- All existing engine tests and benchmarks pass

## Schema Contract

Any change that adds a field to model_json, db/models.js serialisation, or the Supabase schema must include a corresponding Vitest round-trip assertion in tests/db/. PRs without this are incomplete.

---

## Documentation & Test Completeness Rule

Standing rule. Applies to every change made to simmodlr, regardless of size or sprint context._

---

## The Rule

No change to simmodlr is complete until the following obligations have been discharged. Claude Code must treat these as exit conditions, not optional follow-up tasks.

---

### 1. Documentation must be kept current

After any change that affects behaviour, schema, UI, or API, review each of the following documents and update any section that is now inaccurate or incomplete. A document only needs updating if it is affected — but affected documents must be updated before the change is committed, not deferred.

|Document|Update trigger|
|---|---|
|`Flow_User_Guide.md`|Any change visible to the end user: new features, renamed controls, changed workflows, new error messages|
|`Flow_Product_Spec.md`|Any change to product-level capability, scope, or roadmap|
|`Flow_Engineering_Spec.md`|Any change to engine behaviour, macro signatures, schema, API contracts, or architectural decisions|
|`model-schema-for-llm.md`|Any change to `model_json` structure, validation rules, macro syntax, or LLM-facing schema|
|In-app help content|Any change to a feature that has corresponding in-app guidance or tooltip text|

---

### 2. Tests must be written alongside every change

Any change that adds, modifies, or removes engine behaviour, a macro, a validation rule, a DB operation, or a schema field must include corresponding Vitest tests before the change is considered complete.

Tests must be written in the same session as the code change — never deferred to a follow-up prompt or sprint.

The test suite must pass at zero failures before committing.

---

### 3. Modelling capability changes require a UI change

Any change that affects what a user can model — new macros, new schema fields, new routing options, new distributions, new validation rules, or changes to existing modelling behaviour — must be accompanied by a corresponding UI change in the same session.

The UI change must make the new or modified capability accessible and operable through the editor. Capability that exists in the engine or schema but cannot be reached through the UI is not complete.

Examples of what this requires in practice:

- A new macro parameter must appear as an input field in the relevant editor
- A new schema field must be editable in the Forms/Tabs editor and, where applicable, represented in the Visual Designer
- A new routing option must be selectable in the routing UI, not only expressible in raw JSON
- A new validation rule must surface a clear, actionable error message in the model health panel

---

### 4. Sprint obligations

When work is structured as a sprint, two additional documents are required.

**Sprint plan** — produced before implementation begins. Must include:

- Sprint goal
- Scope guardrails (what will not be changed)
- Feature scope table with IDs, statuses, and deliverables
- Sequential Claude Code implementation prompts

**Sprint closure document** — produced after all features are implemented and tested. Must include:

- Final test count
- Confirmation that the production build passes
- List of any features deferred, with reason and target sprint
- Build plan version bump entry
- Any new ADRs accepted during the sprint

Both documents must be created even for short sprints. The closure document is what permits the build plan's sprint status to be set to ✅ Complete.

---

### 5. Schema contract rule

Any change that adds a field to `model_json`, `db/models.js` serialisation, or the Supabase schema must include a corresponding Vitest round-trip assertion in `tests/db/`. A change without this test is incomplete regardless of whether other tests pass.

---

## When This Rule Applies

These obligations apply to:

- All sprint feature work
- Bug fixes that change observable behaviour
- Documentation-only corrections that reveal a spec gap
- Hotfixes

They do not apply to:

- Pure refactoring with no behaviour change and no public API change
- Style or formatting changes with no functional effect
- Local-only experimental branches not intended for merge

---

*End of AGENTS.md — if any section contradicts a prompt given during a session, this file takes precedence. Flag the contradiction rather than resolving it silently.*
