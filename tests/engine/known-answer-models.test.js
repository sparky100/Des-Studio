// Runs every known-answer model through the same path as the Run button and
// compares what the app would report with the hand calculation or the formula.
import { describe, expect, test } from 'vitest';
import { runReplications } from '../../src/engine/replication-runner.js';
import { handleWorkerMessage } from '../../src/engine/worker.js';
import { confidenceInterval95, summarizeReplicationResults } from '../../src/engine/statistics.js';
import { MACROS } from '../../src/engine/macros.js';
import { validateModel } from '../../src/engine/validation.js';
import { CI_METRICS, makeBatchResult } from '../../src/ui/execute/executeHelpers.js';
import { EXACT_MODELS, THEORY_MODELS } from '../fixtures/known-answer-models.js';

/** A worker that runs the real worker code in this process, with the same copy-by-value messaging. */
function inProcessWorker() {
  let shared = null;
  const worker = {
    onmessage: null, onerror: null, terminate() {},
    postMessage(message) {
      const copy = structuredClone(message);
      if (copy.type === 'INIT_RUN') { shared = copy.payload; return; }
      queueMicrotask(() => worker.onmessage?.({ data: structuredClone(handleWorkerMessage(copy, shared)) }));
    },
  };
  return worker;
}

/** What the Run screen shows for this model. */
function reported({ model, run }) {
  const { maxSimTime, warmupPeriod = 0, replications = 2 } = run;
  return new Promise((resolve, reject) => {
    runReplications({
      model, maxSimTime, warmupPeriod, replications, baseSeed: 1000, maxCycles: 1e7, workerCount: 1, createWorker: inProcessWorker,
      onError: reject,
      onComplete: payloads => {
        const aggregateStats = summarizeReplicationResults(payloads, CI_METRICS);
        resolve({ payloads, aggregateStats, batch: makeBatchResult(payloads, aggregateStats, maxSimTime, warmupPeriod) });
      },
    });
  });
}

/** Walks a dotted path; queue and resource names never contain a dot here. */
const read = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);

// A batch reports these as totals over all replications, not per replication.
const SUMMED = /^summary\.(total|served|balked|reneged)$|activityCounts|perQueue|preemptCounts|\.n$/;

describe('test models with hand-worked answers', () => {
  for (const entry of EXACT_MODELS) {
    test(entry.name, async () => {
      const { batch, payloads } = await reported(entry);
      const actual = {}, wanted = {};
      for (const [path, value] of Object.entries(entry.expected)) {
        const got = read(batch, path);
        actual[path] = typeof got === 'number' ? +(SUMMED.test(path) ? got / payloads.length : got).toFixed(3) : got;
        wanted[path] = +value.toFixed(3);
      }
      expect(actual).toEqual(wanted);
      expect(batch.phaseCTruncated).toBe(false);
      for (const [type, want] of Object.entries(entry.jobs || {})) {
        const jobs = payloads[0].result.entitySummary.filter(e => e.type === type && !e.batch);
        expect(jobs).toHaveLength(want.count);
        expect(jobs.filter(e => e.status === 'done').map(e => e.completionTime)).toEqual(want.finishedAt);
      }
    });
  }

  test('between them the models use every macro in the engine', () => {
    const used = new Set();
    for (const { model } of EXACT_MODELS) {
      for (const effect of [...model.bEvents, ...model.cEvents].flatMap(e => e.effect)) {
        const macro = MACROS.find(m => m.pattern.test(effect));
        expect(macro, `no macro matches ${effect}`).toBeDefined();
        used.add(macro.name);
      }
    }
    expect(MACROS.map(m => m.name).filter(name => !used.has(name))).toEqual([]);
  });

  test('every model passes the app\'s own checks, so it can be imported and run', () => {
    for (const { name, model } of [...EXACT_MODELS, ...THEORY_MODELS]) {
      expect({ name, errors: validateModel(model).errors }).toEqual({ name, errors: [] });
    }
  });
});

describe('test models with textbook answers', () => {
  // A true answer falls outside three times the reported 95% half-width about
  // once in many thousand checks; the relative limit stops a wide interval
  // from hiding a real error.
  const check = (label, values, want) => {
    const ci = confidenceInterval95(values);
    const halfWidth = (ci.upper - ci.lower) / 2;
    expect(Math.abs(ci.mean - want), `${label}: got ${ci.mean}, theory ${want}`).toBeLessThan(Math.max(3 * halfWidth, 1e-3));
    expect(Math.abs(ci.mean - want) / want, `${label}: got ${ci.mean}, theory ${want}`).toBeLessThan(0.08);
  };
  for (const entry of THEORY_MODELS) {
    test(entry.name, async () => {
      const { batch, payloads } = await reported(entry);
      for (const [path, want] of Object.entries(entry.expected)) {
        const perRun = payloads.map(p => read(p.result, path));
        check(path, perRun, want);
        // The reported batch figure must be that same mean (queue waits are pooled over jobs instead).
        const mean = perRun.reduce((a, b) => a + b, 0) / perRun.length;
        expect(Math.abs(read(batch, path) - mean) / mean, `${path} as reported`).toBeLessThan(path.startsWith('waitDist') ? 0.03 : 1e-3);
      }
      if (entry.share) {
        const { of, per, value } = entry.share;
        check(`${of} / ${per}`, payloads.map(p => read(p.result, of) / read(p.result, per)), value);
        expect(Math.abs(read(batch, of) / read(batch, per) - value) / value).toBeLessThan(0.08);
      }
    }, 60_000);
  }
});
