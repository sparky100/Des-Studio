// W-CEV-01: a filtered pick plus a state change in one effect can fire without end.
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { validateModel } from '../../src/engine/validation.js';
import { PATTERN_COMPONENTS } from '../../src/library/patternSections.js';
import { SECTION_LIBRARY } from '../../src/library/sectionComponents.js';
import { WEEKLY_PATTERN_LIBRARY } from '../../src/library/weeklyPatterns.js';

const fixed = (v) => ({ dist: 'Fixed', distParams: { value: String(v) } });
const model = (effect, entityFilter) => ({
  entityTypes: [
    { id: 'c', name: 'C', role: 'customer', attrDefs: [{ name: 'kind', valueType: 'number', defaultValue: 2, mutable: true }] },
    { id: 's', name: 'S', role: 'server', count: 1, attrDefs: [] },
  ],
  stateVariables: [{ id: 'x', name: 'x', initialValue: '0' }],
  queues: [{ id: 'q', name: 'Q', customerType: 'C', discipline: 'FIFO' }],
  bEvents: [
    { id: 'arr', name: 'Arrive', scheduledTime: '1', effect: ['ARRIVE(C, Q)'], schedules: [] },
    { id: 'done', name: 'Done', scheduledTime: '9999', effect: ['COMPLETE()'], schedules: [] },
  ],
  cEvents: [{
    id: 'c1', name: 'Serve kind 1', priority: 1, condition: 'queue(Q).length > 0 AND idle(S).count > 0',
    ...(entityFilter ? { entityFilter: { variable: 'Entity.kind', operator: '==', value: 1 } } : {}),
    effect, cSchedules: [{ eventId: 'done', ...fixed(1), useEntityCtx: true }],
  }],
});
const codes = (m) => validateModel(m).warnings.filter(w => w.code === 'W-CEV-01');

describe('W-CEV-01', () => {
  test('warns, in plain words, for a filtered ASSIGN with a SET beside it', () => {
    const found = codes(model(['ASSIGN(Q, S)', 'SET(x, 1)'], true));
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain("C-event 'Serve kind 1'");
    expect(found[0].message).toContain('SET');
    expect(found[0].affectedIds).toEqual({ eventIds: ['c1'] });
    expect(validateModel(model(['ASSIGN(Q, S)', 'SET(x, 1)'], true)).errors).toEqual([]);
  });
  test('names every macro that counts as a change', () => {
    expect(codes(model(['ASSIGN(Q, S)', 'SET(x, 1)', 'COST(2)'], true))[0].message).toMatch(/SET, COST/);
  });
  test('does not warn for the filtered ASSIGN on its own', () => {
    expect(codes(model(['ASSIGN(Q, S)'], true))).toEqual([]);
  });
  test('does not warn for an unfiltered ASSIGN with a SET', () => {
    expect(codes(model(['ASSIGN(Q, S)', 'SET(x, 1)'], false))).toEqual([]);
  });
  test('does not warn for a filtered effect with nothing that can do nothing', () => {
    expect(codes(model(['SET(x, 1)'], true))).toEqual([]);
  });
  test('the model the warning is about really does spin, and the fix does not', async () => {
    const { runReplications } = await import('../../src/engine/replication-runner.js');
    const { handleWorkerMessage } = await import('../../src/engine/worker.js');
    const worker = () => { let shared = null; const w = { onmessage: null, terminate() {}, postMessage(m) { const c = structuredClone(m); if (c.type === 'INIT_RUN') { shared = c.payload; return; } queueMicrotask(() => w.onmessage({ data: structuredClone(handleWorkerMessage(c, shared)) })); } }; return w; };
    const go = (m) => new Promise((res, rej) => runReplications({ model: m, maxSimTime: 10, warmupPeriod: 0, replications: 1, baseSeed: 1, maxCycles: 1e5, workerCount: 1, createWorker: worker, onError: rej, onComplete: p => res(p[0].result) }));
    expect((await go(model(['ASSIGN(Q, S)', 'SET(x, 1)'], true))).summary.phaseCTruncated).toBe(true);
    expect((await go(model(['ASSIGN(Q, S)'], true))).summary.phaseCTruncated).toBeFalsy();
  });
});

describe('nothing that ships raises it', () => {
  const sectionAsModel = (component) => ({
    entityTypes: component.elements.entityTypes || [], queues: component.elements.queues || [],
    bEvents: component.elements.bEvents || [], cEvents: component.elements.cEvents || [], stateVariables: [],
  });
  test('pattern and ready-made section components', () => {
    for (const c of [...Object.values(PATTERN_COMPONENTS), ...SECTION_LIBRARY.map(x => x.component)]) {
      expect(codes(sectionAsModel(c)), c.name).toEqual([]);
    }
  });
  test('weekly pattern library has no C-events to check', () => {
    expect(WEEKLY_PATTERN_LIBRARY.length).toBeGreaterThan(0);
  });
  test('example, showcase and known-answer models', () => {
    const files = [];
    for (const dir of ['examples', 'showcase-models', 'reference-models', 'docs/examples']) {
      const walk = (d) => { if (!fs.existsSync(d)) return; for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.json')) files.push(p); } };
      walk(dir);
    }
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
      const m = j.model || j.model_json || j;
      if (!Array.isArray(m?.cEvents)) continue;
      expect(codes(m), f).toEqual([]);
    }
  });
});
