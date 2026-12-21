#!/usr/bin/env node
// scripts/check-test-inventory.mjs — every test file must belong to exactly one
// runner. Mirrors the project include/exclude globs in vite.config.js plus the
// external runners (Deno, MCP, planned Playwright) per ADR-026 / AGENTS.md §12.3.
//
// Run with: npm run test:inventory
//
// Exit 1 when a test file is unowned or claimed by more than one runner, or
// when files appear under a planned runner that is not wired yet. This closes
// the silent-omission failure mode where a test file matches no project.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".venv",
  ".claude",
  ".codex-temp",
  ".fallow",
  ".aider.tags.cache.v4",
  "coverage",
  "playwright-report",
  "test-results",
]);

const TEST_FILE_RE = /\.(test|spec|visual)\.(?:[cm]?js|[jt]sx|ts)$/;

// Keep in sync with vite.config.js's three Vitest projects + external runners.
const RUNNERS = [
  {
    id: "vitest:unit",
    description: "Vitest unit project (node)",
    patterns: [
      "tests/**/*.test.{js,ts}",
      "src/db/**/__tests__/**/*.test.js",
      "src/engine/**/__tests__/**/*.test.js",
      "src/llm/**/__tests__/**/*.test.js",
      "src/model/**/__tests__/**/*.test.js",
      "src/reports/**/__tests__/**/*.test.js",
      "src/simulation/**/*.test.js",
    ],
    excludes: [
      "tests/ui/**",
      "tests/integration/**",
      "tests/benchmarks/**",
      "tests/engine/benchmarks/**",
      "tests/engine/determinism-parity.test.js",
      "tests/engine/perf_timing.test.js",
      "tests/engine/adaptive-batch.test.js",
      "tests/engine/replication-ci.test.js",
      "tests/engine/pruning.test.js",
      "tests/engine/rename-reference-model.test.js",
    ],
  },
  {
    id: "vitest:ui",
    description: "Vitest ui project (jsdom)",
    patterns: [
      "tests/ui/**/*.test.{js,jsx}",
      "src/ui/**/__tests__/**/*.test.{js,jsx}",
    ],
    excludes: [],
  },
  {
    id: "vitest:soak",
    description: "Vitest soak project",
    patterns: [
      "tests/benchmarks/**/*.test.js",
      "tests/engine/benchmarks/**/*.test.js",
      "tests/engine/determinism-parity.test.js",
      "tests/engine/perf_timing.test.js",
      "tests/engine/adaptive-batch.test.js",
      "tests/engine/replication-ci.test.js",
      "tests/engine/pruning.test.js",
      "tests/engine/rename-reference-model.test.js",
    ],
    excludes: [],
  },
  {
    id: "vitest:db-integration",
    description: "Vitest live local-Supabase integration tier (vitest.integration.config.js; npm run test:db)",
    patterns: ["tests/integration/db/**/*.test.js"],
    excludes: [],
  },
  {
    id: "deno:edge-functions",
    description: "Deno Edge Function tests (CI workflow edge-functions.yml)",
    patterns: ["supabase/functions/**/*.test.ts"],
    excludes: [],
  },
  {
    id: "mcp:stdio-e2e",
    description: "MCP stdio E2E (mcp/package.json npm test in mcp-bundle.yml)",
    patterns: ["mcp/test/**/*.test.mjs"],
    excludes: [],
  },
  {
    id: "playwright:e2e",
    description: "Playwright browser E2E (playwright.config.js; npm run test:e2e)",
    patterns: ["e2e/**/*.spec.{js,ts}"],
    excludes: ["e2e/visual/**"],
  },
  {
    id: "playwright:visual-optional",
    description: "Playwright optional thresholded visual snapshots (playwright.visual.config.js; npm run test:e2e:visual)",
    patterns: ["e2e/visual/**/*.visual.js"],
    excludes: [],
  },
];

// Files explicitly allowed to sit outside the runners. Keep empty unless truly
// justified; each entry needs a reason.
const EXPLICIT_EXCLUSIONS = [];

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Convert a repo-relative glob to an anchored RegExp. Supports **, *, ?, {a,b}. */
function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          source += "(?:.*/)?";
          i += 2;
        } else {
          source += ".*";
          i += 1;
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "{") {
      const end = glob.indexOf("}", i);
      if (end === -1) {
        source += "\\{";
      } else {
        const alternatives = glob.slice(i + 1, end).split(",").map(escapeRegex);
        source += `(?:${alternatives.join("|")})`;
        i = end;
      }
    } else {
      source += escapeRegex(char);
    }
  }
  return new RegExp(`^${source}$`);
}

function globListToRegexes(globs) {
  return (globs || []).map(globToRegExp);
}

function listTestFiles(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      listTestFiles(path.join(dir, entry.name), out);
    } else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) {
      out.push(path.relative(ROOT, path.join(dir, entry.name)).split(path.sep).join("/"));
    }
  }
  return out;
}

function matchesAny(relativePath, regexes) {
  return regexes.some(regex => regex.test(relativePath));
}

const files = listTestFiles(ROOT, []).sort();
const compiledRunners = RUNNERS.map(runner => ({
  ...runner,
  includeRegexes: globListToRegexes(runner.patterns),
  excludeRegexes: globListToRegexes(runner.excludes),
}));
const exclusionRegexes = EXPLICIT_EXCLUSIONS.map(entry => ({ ...entry, regex: globToRegExp(entry.pattern) }));

const unowned = [];
const ambiguous = [];
const plannedWithFiles = [];
const excludedMatches = [];
const counts = new Map(RUNNERS.map(runner => [runner.id, 0]));

for (const file of files) {
  const excluded = exclusionRegexes.find(entry => entry.regex.test(file));
  if (excluded) {
    excludedMatches.push({ file, reason: excluded.reason });
    continue;
  }
  const owners = compiledRunners.filter(runner =>
    matchesAny(file, runner.includeRegexes) && !matchesAny(file, runner.excludeRegexes));
  if (owners.length === 0) {
    unowned.push(file);
  } else if (owners.length > 1) {
    ambiguous.push({ file, owners: owners.map(runner => runner.id) });
  } else {
    const owner = owners[0];
    counts.set(owner.id, counts.get(owner.id) + 1);
    if (owner.planned) plannedWithFiles.push({ file, runner: owner.id });
  }
}

console.log(`Test inventory: ${files.length} test files scanned`);
for (const runner of compiledRunners) {
  const suffix = runner.planned ? " (planned, not active)" : "";
  console.log(`  ${String(counts.get(runner.id)).padStart(3)}  ${runner.id}${suffix} — ${runner.description}`);
}
if (excludedMatches.length) {
  console.log(`  ${String(excludedMatches.length).padStart(3)}  explicit exclusions`);
}

let failed = false;
if (unowned.length) {
  failed = true;
  console.error(`\nUnowned test files (${unowned.length}) — add a runner or a justified explicit exclusion in scripts/check-test-inventory.mjs:`);
  for (const file of unowned) console.error(`  - ${file}`);
}
if (ambiguous.length) {
  failed = true;
  console.error(`\nTest files claimed by more than one runner (${ambiguous.length}):`);
  for (const { file, owners } of ambiguous) console.error(`  - ${file}: ${owners.join(", ")}`);
}
if (plannedWithFiles.length) {
  failed = true;
  console.error(`\nFiles matched a planned runner that is not wired yet (${plannedWithFiles.length}) — finish that runner or move the files:`);
  for (const { file, runner } of plannedWithFiles) console.error(`  - ${file} (${runner})`);
}

if (failed) process.exit(1);
console.log("\nPASS: every test file belongs to exactly one active runner.");
