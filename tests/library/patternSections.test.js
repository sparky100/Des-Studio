// Each draw-mode pattern is a section; this runs every one through the same path as the Run
// button and compares with the queueing result named in its `assumptions`.
import fs from 'node:fs';
import { describe, expect, test } from 'vitest';
import { runReplications } from '../../src/engine/replication-runner.js';
import { handleWorkerMessage } from '../../src/engine/worker.js';
import { summarizeReplicationResults } from '../../src/engine/statistics.js';
import { validateModel } from '../../src/engine/validation.js';
import { CI_METRICS, makeBatchResult } from '../../src/ui/execute/executeHelpers.js';
import { addVisualPattern, VISUAL_PATTERNS } from '../../src/ui/visual-designer/graph-operations.js';
import { PATTERN_COMPONENTS, PATTERN_SECTION_LIBRARY } from '../../src/library/patternSections.js';
import { deriveGraphFromModel, NODE_HEIGHT, VISUAL_NODE_TYPES } from '../../src/ui/visual-designer/graph.js';
import { validateVisualGraph } from '../../src/ui/visual-designer/graph-operations.js';
import { readSectionComponent } from '../../src/model/sectionComponent.js';

const empty = () => ({ entityTypes: [], stateVariables: [], queues: [], bEvents: [], cEvents: [] });
const add = (model, id) => addVisualPattern(model, id).model;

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
function run(model, { maxSimTime = 30000, warmupPeriod = 1000, replications = 4 } = {}) {
  return new Promise((resolve, reject) => runReplications({
    model, maxSimTime, warmupPeriod, replications, baseSeed: 4242, maxCycles: 1e8, workerCount: 1, createWorker: inProcessWorker,
    onError: reject,
    onComplete: payloads => resolve({ payloads, batch: makeBatchResult(payloads, summarizeReplicationResults(payloads, CI_METRICS), maxSimTime, warmupPeriod) }),
  }));
}
const near = (actual, want, tolerance) => expect(Math.abs(actual - want) / want).toBeLessThan(tolerance);
const util = (batch, name) => batch.summary.perResource[name].utilisation;

/** Mean time in system for two exponential stages in a row where stage 1 starts a job only while fewer than
 *  `space` are waiting for stage 2, solved exactly from the Markov chain. The state is (jobs at stage 1,
 *  stage 1 working or not, jobs at stage 2); stage 1 starts the moment it is allowed to. */
function tandemWithLimitedSpace({ lambda, s1, s2, space, maxFront = 80 }) {
  const mu1 = 1 / s1, mu2 = 1 / s2;
  const settle = (q, b, m) => (b === 0 && q > 0 && Math.max(m - 1, 0) < space ? [q, 1, m] : [q, b, m]);
  const states = [];
  const index = new Map();
  const name = (q, b, m) => `${q},${b},${m}`;
  for (let q = 0; q <= maxFront; q++) for (let b = 0; b <= 1; b++) for (let m = 0; m <= space + 1; m++) {
    if (b > q || (b === 1 && m > space)) continue;                   // cannot happen
    if (settle(q, b, m).join() !== [q, b, m].join()) continue;       // stage 1 would already have started
    index.set(name(q, b, m), states.length);
    states.push([q, b, m]);
  }
  const n = states.length;
  const a = Array.from({ length: n }, () => new Float64Array(n + 1));   // balance equations, last column = right-hand side
  states.forEach(([q, b, m], i) => {
    const moves = [];
    if (q < maxFront) moves.push([lambda, settle(q + 1, b, m)]);
    if (b === 1) moves.push([mu1, settle(q - 1, 0, m + 1)]);
    if (m > 0) moves.push([mu2, settle(q, b, m - 1)]);
    for (const [rate, to] of moves) { a[index.get(name(...to))][i] += rate; a[i][i] -= rate; }
  });
  a[n - 1].fill(1); a[n - 1][n] = 1;                                   // probabilities add up to 1
  for (let c = 0; c < n; c++) {                                        // Gaussian elimination
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r;
    [a[c], a[pivot]] = [a[pivot], a[c]];
    for (let r = c + 1; r < n; r++) {
      const f = a[r][c] / a[c][c];
      if (f) for (let k = c; k <= n; k++) a[r][k] -= f * a[c][k];
    }
  }
  const pi = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sum = a[r][n];
    for (let k = r + 1; k < n; k++) sum -= a[r][k] * pi[k];
    pi[r] = sum / a[r][r];
  }
  return states.reduce((jobs, [q, , m], i) => jobs + pi[i] * (q + m), 0) / lambda;
}

describe('every pattern is a valid section', () => {
  test('the list in Draw and the components agree', () => {
    expect(VISUAL_PATTERNS.map(p => p.id).sort()).toEqual(Object.keys(PATTERN_COMPONENTS).sort());
    expect(PATTERN_SECTION_LIBRARY).toHaveLength(VISUAL_PATTERNS.length);
  });
  for (const { id } of VISUAL_PATTERNS) {
    test(`${id}: readable, valid, and in its own section`, () => {
      expect(readSectionComponent(PATTERN_COMPONENTS[id]).error).toBeUndefined();
      const model = add(empty(), id);
      expect(validateModel(model).errors).toEqual([]);
      expect(model.sections).toHaveLength(1);
      expect(model.sections[0].memberIds.length).toBeGreaterThan(3);
    });
  }
});

describe('the diagram checks', () => {
  for (const { id } of VISUAL_PATTERNS) {
    test(`${id}: no node is left unconnected or without a route`, () => {
      const model = add(empty(), id);
      expect(validateVisualGraph(deriveGraphFromModel(model), model).filter(issue => issue.nodeId)).toEqual([]);
    });
  }
});

describe('known answers', () => {
  test('single queue: M/M/1, busy 80%, wait 16', async () => {
    const { batch } = await run(add(empty(), 'single-queue'), { maxSimTime: 200000 });
    near(util(batch, 'Server'), 0.8, 0.03);
    near(batch.summary.avgWait, 16, 0.15);
  }, 60000);

  test('two stages: busy 60% each, 4.5 waiting at each, 15 in all', async () => {
    const { batch } = await run(add(empty(), 'two-stage'), { maxSimTime: 200000 });
    near(util(batch, 'Stage 1 Server'), 0.6, 0.03);
    near(util(batch, 'Stage 2 Server'), 0.6, 0.03);
    near(batch.summary.avgSojourn, 15, 0.08);
  }, 60000);

  test('reneging: about 26% leave, and everyone is counted once', async () => {
    const { batch } = await run(add(empty(), 'reneging'), { maxSimTime: 100000 });
    const { served, reneged, total } = batch.summary;
    near(reneged / (served + reneged), 0.256, 0.05);
    expect(served + reneged).toBeLessThanOrEqual(total);
    expect(served + reneged).toBeGreaterThan(total * 0.99);
  }, 60000);

  test('finite capacity: about 6.6% turned away', async () => {
    const { batch } = await run(add(empty(), 'finite-capacity'), { maxSimTime: 200000 });
    const { balked, total } = batch.summary;
    near(balked / total, 0.0663, 0.12);
  }, 60000);

  test('priority queue: urgent wait 3.8, routine 19', async () => {
    const { payloads } = await run(add(empty(), 'priority-queue'), { maxSimTime: 600000, warmupPeriod: 5000, replications: 1 });
    const waits = { 1: [], 2: [] };
    // The first replication keeps every entity; the others keep a compact form.
    for (const p of payloads.slice(0, 1)) {
      for (const e of p.result.entitySummary) {
        if (e.role !== 'customer' || e.status !== 'done' || e.arrivalTime < 5000) continue;
        waits[e.attrs?.priority]?.push(e.stages.reduce((sum, stage) => sum + stage.stageWait, 0));
      }
    }
    const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
    expect(waits[1].length).toBeGreaterThan(1000);
    near(mean(waits[1]), 3.8, 0.2);
    near(mean(waits[2]), 19, 0.2);
  }, 90000);

  test('batching: machine busy 60%, five items served per batch', async () => {
    const { batch, payloads } = await run(add(empty(), 'batching'), { maxSimTime: 100000 });
    near(util(batch, 'Machine'), 0.6, 0.05);
    const served = batch.summary.activityCounts;
    const process = Object.values(served).find(a => a.name === 'Process Batch').count;
    const form = Object.values(served).find(a => a.name === 'Form Batch').count;
    near(process / form, 1, 0.01);
    near(form / payloads.length, 100000 / 10, 0.05);
  }, 60000);

  test('server failure: available 85.7%, queue stays stable', async () => {
    const { batch } = await run(add(empty(), 'server-failure'), { maxSimTime: 200000 });
    near(batch.summary.perResource.Machine.availability, 0.857, 0.03);
    expect(batch.summary.avgWait).toBeLessThan(30);
  }, 60000);

  test('cost tracking: 5 for every service', async () => {
    const { batch } = await run(add(empty(), 'cost-tracking'), { maxSimTime: 50000 });
    near(batch.summary.costPerServed, 5, 0.001);
  }, 60000);

  test('rework loop: each item done 1.33 times, busy 53%, 11.4 minutes in all', async () => {
    const { batch } = await run(add(empty(), 'rework-loop'), { maxSimTime: 200000 });
    near(util(batch, 'Server'), 0.5333, 0.03);
    near(batch.summary.avgSojourn, 11.43, 0.06);
  }, 60000);

  test('booked arrivals: 15% no-shows, busy 68%', async () => {
    const { batch } = await run(add(empty(), 'booked-arrivals'), { maxSimTime: 200000 });
    near(batch.summary.balked / batch.summary.total, 0.15, 0.05);
    near(util(batch, 'Server'), 0.68, 0.03);
  }, 60000);

  test('urgent interrupts routine: urgent 4.4 minutes, routine 8.9', async () => {
    const { payloads } = await run(add(empty(), 'urgent-interrupts'), { maxSimTime: 600000, warmupPeriod: 5000, replications: 1 });
    const times = { 1: [], 2: [] };
    for (const e of payloads[0].result.entitySummary) {
      if (e.role === 'customer' && e.status === 'done' && e.arrivalTime >= 5000) times[e.attrs?.priority]?.push(e.sojournTime);
    }
    const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
    near(mean(times[1]), 4.444, 0.06);
    near(mean(times[2]), 8.889, 0.06);
    expect(payloads[0].result.summary.preemptCounts['Mixed Work'].total).toBeGreaterThan(1000);
  }, 90000);

  test('split and rejoin: with parts never waiting, a job takes the longer of two parts, 6 minutes', async () => {
    const model = add(empty(), 'split-rejoin');
    model.entityTypes.find(e => e.name === 'Part Server').count = 50;
    const { batch } = await run(model, { maxSimTime: 200000 });
    near(batch.summary.avgSojourn, 6, 0.03);
  }, 60000);

  test('limited space between stages: matches the Markov-chain answer', async () => {
    const { batch } = await run(add(empty(), 'limited-space'), { maxSimTime: 400000, warmupPeriod: 5000 });
    const expected = tandemWithLimitedSpace({ lambda: 0.2, s1: 3, s2: 4, space: 3 });
    near(expected, 40.0, 0.01);
    near(batch.summary.avgSojourn, expected, 0.08);
  }, 120000);

  test('delay: everyone spends 5, about 1 in the hold', async () => {
    const { batch } = await run(add(empty(), 'delay-activity'), { maxSimTime: 50000 });
    near(batch.summary.avgSojourn, 5, 0.01);
    near(batch.summary.avgWIP, 1, 0.1);
  }, 60000);
});

const dups = (list) => list.filter((x, i) => list.indexOf(x) !== i);
const everyName = (m) => [...m.queues, ...m.entityTypes, ...m.bEvents, ...m.cEvents, ...(m.stateVariables || [])].map(e => e.name);
const everyId = (m) => [...m.queues, ...m.entityTypes, ...m.bEvents, ...m.cEvents, ...(m.stateVariables || [])].map(e => e.id);
const example = (file) => { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j.model || j.model_json || j; };

describe('adding a pattern to a model that already has things in it', () => {
  for (const { id } of VISUAL_PATTERNS) {
    test(`${id}: twice in a row, nothing clashes and each copy has its own section`, () => {
      const once = add(empty(), id);
      const twice = add(once, id);
      expect(dups(everyName(twice))).toEqual([]);
      expect(dups(everyId(twice))).toEqual([]);
      expect(validateModel(twice).errors).toEqual([]);
      expect(twice.sections).toHaveLength(2);
      expect(new Set(twice.sections.map(s => s.name)).size).toBe(2);
      // the second copy never takes over a server or counter of the first
      const [a, b] = twice.sections.map(s => new Set(s.memberIds));
      for (const x of a) expect(b.has(x)).toBe(false);
      for (const key of ['bEvents', 'cEvents']) for (const e of once[key]) expect(twice[key]).toContainEqual(e);
    });
  }

  test('the second reneging copy puts its timer on its own arrivals', () => {
    const twice = add(add(empty(), 'reneging'), 'reneging');
    const arrivals = twice.bEvents.filter(e => e.schedules?.some(s => s.isRenege));
    expect(arrivals).toHaveLength(2);
    for (const arrival of arrivals) {
      const timers = arrival.schedules.filter(s => s.isRenege);
      expect(timers).toHaveLength(1);
      expect(twice.bEvents.find(e => e.id === timers[0].eventId)?.effect).toEqual(['RENEGE(ctx)']);
    }
  });

  for (const file of ['examples/bike-shop.json', 'examples/glasgow-qeuh-ae.json', 'examples/heat-pump-rase.json']) {
    test(`${file}: every pattern leaves the existing model and diagram exactly as they were`, () => {
      const model = example(file);
      const before = JSON.stringify(model);
      const problemsBefore = validateModel(model).errors.length;
      const startAt = deriveGraphFromModel(model);
      for (const { id } of VISUAL_PATTERNS) {
        const next = add(model, id);
        expect(JSON.stringify(model)).toBe(before);   // the input is never changed
        for (const key of ['queues', 'entityTypes', 'bEvents', 'cEvents']) for (const e of model[key]) expect(next[key]).toContainEqual(e);
        expect(next.sections.slice(0, (model.sections || []).length)).toEqual(model.sections || []);
        expect(validateModel(next).errors.length).toBe(problemsBefore);
        expect(dups(everyName(next))).toEqual([]);
        // positions of what was already drawn do not move
        const now = new Map(deriveGraphFromModel(next).nodes.map(n => [n.id, n]));
        for (const node of startAt.nodes) expect([now.get(node.id)?.x, now.get(node.id)?.y]).toEqual([node.x, node.y]);
        // and the new nodes sit clear below them
        const bottom = Math.max(...startAt.nodes.map(n => n.y + NODE_HEIGHT));
        const oldIds = new Set(startAt.nodes.map(n => n.id));
        for (const [nodeId, node] of now) if (!oldIds.has(nodeId)) expect(node.y).toBeGreaterThanOrEqual(bottom);
      }
    });
  }

  test('a model with its own Customer type uses it instead of adding another', () => {
    const model = { ...empty(), entityTypes: [{ id: 'p', name: 'Customer', role: 'customer', attrDefs: [{ name: 'age', valueType: 'number' }] }] };
    const next = add(model, 'single-queue');
    expect(next.entityTypes.filter(e => e.role === 'customer')).toHaveLength(1);
    expect(next.entityTypes[0].attrDefs).toEqual(model.entityTypes[0].attrDefs);
  });

  test('with a queue selected, a pattern that suits it changes that queue instead of adding a section', () => {
    const base = add(empty(), 'single-queue');
    const queueNode = deriveGraphFromModel(base).nodes.find(n => n.type === VISUAL_NODE_TYPES.QUEUE);
    const result = addVisualPattern(base, 'finite-capacity', { anchorNode: queueNode });
    expect(result.appliedToSelection).toBe(true);
    expect(result.model.sections).toHaveLength(1);
    expect(result.model.queues[0].capacity).toBe('20');
  });
});
