# ADR-026: Four-Tier End-to-End Testing Strategy

**Date:** 2026-12-21
**Status:** Accepted
**Sprint:** 100

## Context

Flow has a strong unit layer: on 2026-12-20 the fast Vitest tier (`unit` + `ui`) ran 321 files and 4,777 passed tests (3 skipped) in roughly 11 minutes locally and 3.5 minutes per shard in CI, and CI also blocks on `soak`, lint, typecheck and a production build. What it does not have is automated coverage above the mocked boundary.

The last week of fixes shows the pattern:

| Fix | Defect class | Why the suite missed it |
|---|---|---|
| #620 profiles email exposure | Security / RLS | Supabase is mocked in every test (`tests/setup-node.js`); migration tests assert SQL source text, not database behaviour. `supabase/migrations/README.md` itself says static migration tests do not replace the manual role checks |
| #624 H11 zombie-asset false positive | Heuristic on real results | Synthetic fixtures did not include a realistic "spare capacity" result |
| #625 saved Study/Experiment round-trip | Persisted UI state rehydration | Panels mock `src/db/models.js`; save payload and load hydration were never exercised together |
| #627 weighted Categorical for numeric attributes | Editor capability matrix | Editor tests covered string attributes only; engine support for numeric Categorical was tested separately |
| #628 AI narrative streaming | Network framing / provider variants | Mocked fetch returned well-formed chunks; `supabase/functions/llm-proxy/index.test.ts` exists but is never run in CI |
| #629 Explore responsive two-pane | Layout | jsdom has no layout engine: `tests/setup-jsdom.js` stubs `ResizeObserver` and fakes `offsetParent`. `docs/DES_Studio_Product_Spec.md` records "Automated end-to-end tests — Not started" |
| #630 Draw canvas card info | UI ↔ engine contract drift | `tests/model/distribution-format.test.js` asserted the formatter's stale parameter names (`rate`, `stdDev`) rather than the engine registry's (`mean`, `stddev`) |
| #626 source schedule wording | Copy drift between surfaces | Each surface tested in isolation |

`vite.config.js` excludes `supabase/functions/**` from Vitest, no workflow runs `deno test`, no local Postgres/Supabase runs in CI, and there is no browser runner. Even the round-trip tests added in #625 mock `db/models.js` and the sweep runner.

CI reliability is also part of the gap. On 2026-12-20/21:

- run `50691255888` (#630): shard 1 failed with exit code 1 after **2734 tests passed** — one unhandled promise rejection from `jszip` after teardown in `tests/ui/shared/export-popover.test.jsx`; the build job was skipped because it waits on tests and soak.
- run `50745744819` (#631): soak failed a wall-clock ratio in `tests/engine/benchmarks/scaling.test.js` (tanker-fleet batch path 300d/100d µs/event = 1.403, threshold < 1.3) with 110 tests passed.

## Decision

Adopt four explicit testing tiers. Each tier has an owner runner; a defect is closed at the highest tier that failed to catch it, not only at the unit where the fix landed.

### Tier 1 — Unit (existing, unchanged)

Vitest `unit`, `ui` and `soak` projects. Pure engine, model helpers, reports, LLM client, mocked-Supabase DB wrappers and jsdom component tests remain as they are. `npm test` stays fast; `soak` stays separate.

### Tier 2 — In-process integration

Tests whose purpose is a seam run real modules across that seam and mock only the true external boundary (never the seam under test):

- Existing example: `tests/ui/execute/run-flow-integration.test.jsx` (real engine through `ExecutePanel` into `ResultsWorkspace`), `tests/ui/editors/composer-to-engine.test.jsx`, `tests/model/santa-workshop-example.test.js`.
- Expanding pattern: editor → validation → real engine; registry → formatter contracts; example JSON → import → validate → derive graph → short run → health flags.
- New directories/configs are registered as they land. Real engine-through-UI in-process tests live outside `tests/ui/**` (or are explicitly named here) and state the seam they cover in their header.

### Tier 3 — Browser E2E (Playwright, Chromium only)

Add `@playwright/test` as the only new test dependency and create a thin browser suite under `e2e/**` that runs user journeys against the production build served by `vite preview`, backed by a local Supabase instance. Playwright was selected over Cypress/Selenium/Puppeteer for Chromium-only scope, built-in tracing/videos, zero vendor lock-in for component tests, and first-class TypeScript support.

Rules:

- Golden journeys only (~8 specs), no mirroring of component tests.
- Assert user-visible outcomes: accessible roles/names, bounding boxes / overflow invariants, persisted state after a full page reload. Broad pixel snapshots are not part of the initial suite.
- Deterministic: fixed seeds, `reducedMotion`, `retries: 1` in CI, traces/screenshots/videos uploaded on failure.
- Becomes a required PR check once stable for two consecutive weeks.

### Tier 4 — Live-service contracts

- **Local Supabase/Postgres integration job**: `supabase start`, `supabase db reset` on the complete migration chain, seed test users and the out-of-band trigger settings the migrations README warns about, then run RLS matrix, publish RPCs and real `src/db/models.js` CRUD round-trips. The Supabase CLI is already a devDependency (`supabase ^2.98.1`).
- **Edge Functions in CI**: `deno test --allow-env` for `supabase/functions/**/*.test.ts` via `denoland/setup-deno`. Pure stream normalisation stays unit-tested in Vitest as well, so the normaliser and the proxy handler are exercised from both sides with shared recorded fixtures.
- **Reference models**: run a fast subset on PRs touching engine/results aggregation; keep the full set weekly/manual.
- **Nightly staging smoke** (non-blocking): deployed `llm-proxy` tiny prompt per provider and `results-api` auth rejections.

### Test-file / runner ownership

Every `*.test.*` file must belong to exactly one runner. `scripts/check-test-inventory.mjs` (Phase 1) enforces this in CI so a file cannot silently stop running (the same failure mode as the `src/simulation` include-glob incident in AGENTS.md §22.1c).

| Path | Runner |
|---|---|
| `tests/{engine,db,llm,model,contracts,mcp}/**/*.test.{js,ts}`, `src/{db,engine,llm,reports,simulation}/**/__tests__/**/*.test.js`, `src/simulation/**/*.test.js` | Vitest `unit` |
| `tests/ui/**/*.test.{js,jsx}`, `src/ui/**/__tests__/**/*.test.{js,jsx}` | Vitest `ui` |
| explicit list in `vite.config.js` soak project | Vitest `soak` |
| `tests/integration/db/**/*.test.js` (Phase 2) | Vitest `db-integration` (separate config, real local Supabase; no global Supabase mock) |
| `e2e/**/*.spec.{js,ts}` (Phase 3) | Playwright |
| `supabase/functions/**/*.test.ts` | Deno `deno test` in CI |
| `mcp/test/*.test.mjs` | `mcp/` package `npm test` (existing MCP stdio workflow) |

### Dependency and mocking rules

- `@playwright/test` (Chromium only) is permitted for `e2e/**` and installed in Phase 3 of Sprint 100. Deno is installed by the CI action, not `package.json`. No other browser/E2E framework enters without a new ADR.
- Unit and UI tests keep Supabase mocked (`tests/setup-node.js`). Only `tests/integration/db/**` and browser E2E use the local Supabase instance; neither may assert response timing.
- Integration/E2E tests mock only true external boundaries (LLM provider, hosted Supabase unavailable in PRs). Do not mock the module whose seam is being tested.
- Expected values for formatters, validators and selectors come from the domain registry/schema (e.g. `DISTRIBUTIONS`), not from hand-written copies of what the implementation happens to do.
- CI enforces zero unhandled errors/rejections: fix teardown races (e.g. async workbook/zip work in `ExportPopover`) instead of ignoring them. Wall-clock performance assertions must be robust (ratio over medians/best-of or dedicated runner) or quarantined; a noisy timing gate must not fail unrelated PRs.

## Alternatives Considered

- **Only expand jsdom tests.** Rejected: jsdom cannot see layout, responsive breakpoints, real canvas geometry or flicker, and it never touches the DOM ↔ network ↔ Postgres path where #620/#625/#628 lived.
- **Only add more unit/contract tests.** Adopted as Phase 1, but insufficient: it still mocks the database, edge functions and browser.
- **Browser tests for every existing UI test.** Rejected: hundreds of slow, flaky browser tests. The browser tier stays thin and journey-focused.
- **Cypress.** Rejected: no capability needed here beyond Playwright; Playwright's multi-tab/context model, tracing and single npm devDependency are a better fit for the existing Vitest stack.
- **Keep Edge Function tests as local-only Deno tests.** Rejected: two already exist and have never run in CI, which is how #628's proxy wiring escaped.

## Consequences

### Positive

- Regressions in RLS/security, persistence round-trips, editor capability, streaming and layout are caught automatically before manual testing.
- Test-file runner ownership becomes auditable; silent exclusions stop.
- Contract drift is reduced by deriving expectations from engine/schema registries.
- CI signal becomes trustworthy: no failure with all tests green, and no unrelated timing/unhandled-rejection failures.

### Negative

- CI will run additional jobs (est. edge functions <1 min, local Supabase ~3–5 min, Playwright ~5–8 min in Chromium). Keep them parallel and path-aware where safe.
- Local Supabase startup and an out-of-band seed step add environment maintenance (migrations README notes Vault/DB settings not in the schema).
- Browser E2E adds one devDependency and browser binaries; requires periodic flake review.
- More real-asset tests mean local development needs Docker/Supabase CLI for Phase 2+ suites; the everyday `npm test` loop remains unchanged.

### Rules added to AGENTS.md

- §2 Tech Stack: `@playwright/test` (Chromium) for browser E2E; Deno `deno test` for Edge Function tests.
- §12.3: runner ownership map; `@playwright/test` permitted (no other browser framework without ADR); separate integration/E2E configs.
- §12.9: unit/UI offline and mock-Supabase rules remain; tier 2/3/4 tests run against the built app/local services as defined here.
- §17.5 ADR Register: ADR-026 row.

## Open Questions

- Exact date browser E2E becomes a required branch-protection check (after two clean weeks).
- Dedicated non-production credentials/budget for the nightly staging smoke.
- Whether to fix the known editor-role RLS write failure (`docs/DES_Studio_Product_Spec.md` §7) within Phase 2 or a follow-up product change.
- Whether the scaling benchmark ratio belongs in `soak` under CPU contention or should move to a dedicated benchmark runner / trend archive.
