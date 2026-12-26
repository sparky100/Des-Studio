// Faults found in the December 2026 recheck of the engine through to reported
// results, one test each. The whole-model checks are in known-answer-models.test.js.
import { describe, expect, test } from 'vitest';
import { buildEngine } from '../../src/engine/index.js';
import { safeArithmetic } from '../../src/engine/macros.js';
import { resolveGoalValueForReplication } from '../../src/engine/statistics.js';
import { runAdaptiveBatch } from '../../src/engine/adaptive-batch.js';
import { compactReplicationPayload } from '../../src/engine/replication-runner.js';
import { validateModel } from '../../src/engine/validation.js';
import { EXACT_MODELS } from '../fixtures/known-answer-models.js';

const fixed = value => ({ dist: 'Fixed', distParams: { value: String(value) } });
const at = (id, t, effect) => ({ id, name: id, scheduledTime: String(t), effect, schedules: [] });
const queue = (name, extra = {}) => ({ id: name, name, customerType: 'Job', discipline: 'FIFO', ...extra });
const clerk = (extra = {}) => ({ id: 'Clerk', name: 'Clerk', role: 'server', count: 1, attrDefs: [], ...extra });
const when = (id, condition, effect, schedules = []) => ({
  id, name: id, priority: 1, condition, effect,
  cSchedules: schedules.map(([eventId, delay], i) => ({ id: `${id}${i}`, eventId, useEntityCtx: true, ...delay })),
});
const build = ({ servers = [], ...parts }) => ({
  entityTypes: [{ id: 'Job', name: 'Job', role: 'customer', attrDefs: [] }, ...servers],
  stateVariables: [], queues: [queue('Line')], bEvents: [], cEvents: [], ...parts,
});
const run = (model, end, warmup = 0) => buildEngine(model, 1, warmup, end).runAll();
const SERVE = 'queue(Line).length > 0 AND idle(Clerk).count > 0';
const variable = (name, initialValue) => ({ id: name, name, initialValue: String(initialValue) });

describe('waits are reported against the queue where they happened', () => {
  test('giving up in the second queue does not count against the first', () => {
    const r = run(build({
      queues: [queue('Line'), queue('Second', { renegeDist: 'Fixed', renegeDistParams: { value: '5' } })],
      bEvents: [at('Arrive', 0, 'ARRIVE(Job, Line)'), { ...at('Moved', 9999, ''), probabilisticRouting: [{ probability: 1, queueName: 'Second' }] }],
      cEvents: [when('Move', 'queue(Line).length > 0', 'DELAY(Line)', [['Moved', fixed(1)]])],
    }), 20);
    expect(r.waitDist.Line).toMatchObject({ n: 1, mean: 0, reneged: 0 });
    expect(r.waitDist.Second).toMatchObject({ n: 1, mean: 5, reneged: 1, avgDepth: 0.25 });
  });

  test('the run log gives the wait in this queue, not the time since arrival', () => {
    const { model, run: settings } = EXACT_MODELS.find(m => m.id === 'fork-join');
    const rest = run(model, settings.maxSimTime).log.find(l => /"Rest".*→ delay/.test(l.message));
    expect(rest.message).toContain('waited 0.000 t');
  });
});

describe('names with spaces', () => {
  const withQueue = name => run(build({
    queues: [queue(name)], stateVariables: [variable('go', 0)],
    bEvents: [at('Arrive', 0, `ARRIVE(Job, ${name})`), at('Go', 7, 'go=1')],
    cEvents: [when('Remove', `go == 1 AND queue(${name}).length > 0`, `RENEGE_OLDEST(${name})`)],
  }), 20);
  test.each(['Line', 'Main Line'])('RENEGE_OLDEST removes the front of "%s" and keeps its wait', name => {
    const r = withQueue(name);
    expect(r.summary.reneged).toBe(1);
    expect(r.waitDist[name]).toMatchObject({ n: 1, mean: 7, reneged: 1 });
    expect(r.phaseCTruncated).toBe(false);
  });

  test('RENEGE_OLDEST takes the longest-waiting entity and does nothing when none wait', () => {
    const r = run(build({
      stateVariables: [variable('go', 0)],
      bEvents: [at('One', 0, 'ARRIVE(Job, Line)'), at('Two', 3, 'ARRIVE(Job, Line)'), at('Go', 5, 'go=1')],
      cEvents: [when('Remove', 'go == 1', 'RENEGE_OLDEST(Line); go=0')],
    }), 20);
    const jobs = r.entitySummary.filter(e => e.role === 'customer');
    expect(jobs.map(e => [e.arrivalTime, e.status])).toEqual([[0, 'reneged'], [3, 'waiting']]);
    const empty = run(build({ bEvents: [at('Tick', 1, 'RENEGE_OLDEST(Line)')] }), 5);
    expect(empty.summary.reneged).toBe(0);
  });

  test.each(['Timeout', 'Time out'])('CANCEL stops the pending "%s"', name => {
    const r = run(build({
      servers: [clerk()], stateVariables: [variable('late', 0)],
      bEvents: [at('Arrive', 0, 'ARRIVE(Job, Line)'), at('Done', 9999, `COMPLETE(); CANCEL(${name})`), { ...at('alarm', 9999, 'late=1'), name }],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(2)], ['alarm', fixed(10)]])],
    }), 20);
    expect(r.snap.scalars.late).toBe(0);
  });

  test('CANCEL leaves another entity\'s pending event alone', () => {
    const r = run(build({
      servers: [clerk({ count: 2 })], stateVariables: [variable('late', 0)],
      bEvents: [at('One', 0, 'ARRIVE(Job, Line)'), at('Two', 1, 'ARRIVE(Job, Line)'), at('Done', 9999, 'COMPLETE(); CANCEL(Alarm)'), at('Alarm', 9999, 'late += 1')],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(9)], ['Alarm', fixed(8.5)]])],
    }), 9.2);
    // Both alarms go off (8.5 and 9.5) before their own job ends; only the first is due by 9.2.
    expect(r.snap.scalars.late).toBe(1);
  });
});

describe('arithmetic in SET, SET_ATTR, COST and amounts', () => {
  test.each([
    ['1e-7 * 3', 3e-7], ['2 * 1e+21', 2e21], ['-(3)', -3], ['--5', 5], ['2 + -3', -1], ['-max(1, 4)', -4], ['10 - -5', 15], ['3 - 2', 1],
  ])('%s', (text, want) => expect(safeArithmetic(text)).toBeCloseTo(want, 12));

  test('very small and negative state variables stay numbers', () => {
    const scalars = run(build({
      stateVariables: [variable('x', 0), variable('z', 0), variable('tiny', 1e-7), variable('minus', -5)],
      bEvents: [at('Set', 0, 'SET(x, tiny * 3); SET(z, -minus)')],
    }), 5).snap.scalars;
    expect(scalars.x).toBeCloseTo(3e-7, 12);
    expect(scalars.z).toBe(5);
  });
});

describe('resource figures on a changing roster', () => {
  test('availability and skill utilisation use the servers that were on shift', () => {
    const r = run(build({
      servers: [clerk({ skills: ['k'], shiftSchedule: [{ time: 0, capacity: 1 }, { time: 50, capacity: 4 }] })],
      bEvents: [
        { ...at('Arrive', 0, 'ARRIVE(Job, Line)'), schedules: [{ eventId: 'Arrive', ...fixed(10) }] },
        at('Done', 9999, 'COMPLETE()'), at('Break', 10.5, 'FAIL(Clerk)'), at('Mend', 35.5, 'REPAIR(Clerk)'),
      ],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk, "k")', [['Done', fixed(3)]])],
    }), 99.999999);
    // 1 x 50 + 4 x 50 = 250 clerk-units on shift; 25 lost to the breakdown.
    expect(r.summary.perResource.Clerk.availability).toBeCloseTo(0.9, 3);
    expect(r.summary.perResource.Clerk.skillUtil.k).toBeCloseTo(r.summary.perResource.Clerk.utilisation, 3);
  });
});

describe('goals', () => {
  const { model, run: settings } = EXACT_MODELS.find(m => m.id === 'impatience');
  test.each([['summary.served', 1], ['summary.reneged', 2], ['summary.avgWIP', 0.4], ['summary.maxWIP', 2], ['summary.avgWait', 5.3333]])(
    'a goal on one queue reads %s for that queue', (metric, want) => {
      const goal = { metric, operator: '<', target: 1, scope: { type: 'queue', id: 'Line', name: 'Line' } };
      expect(resolveGoalValueForReplication(goal, run(model, settings.maxSimTime))).toBeCloseTo(want, 3);
    });

  test.each([
    [{ metric: 'summary.served' }, 'summary.served'], [{ metric: 'served' }, 'summary.served'],
    [{ metric: 'summary.served', scope: { type: 'queue', name: 'Line' } }, 'summary.avgWait'], [undefined, 'summary.avgWait'],
  ])('Explore judges precision on the first goal: %o', async (goal, path) => {
    const result = await runAdaptiveBatch({
      model: { ...model, goals: goal ? [{ operator: '>', target: 1, ...goal }] : [] },
      tier: 'free', maxSimTime: settings.maxSimTime,
    });
    expect(result.kpiPath).toBe(path);
  });
});

test('a batch keeps each replication\'s time-in-system distribution', () => {
  const sojournDist = { n: 1, values: [4] };
  expect(compactReplicationPayload({ result: { summary: {}, sojournDist } }).result.sojournDist).toBe(sojournDist);
});

describe('checks before a run', () => {
  const codes = m => { const v = validateModel(m); return [...v.errors, ...(v.warnings || [])].map(e => e.code); };
  test('a queue filled only by UNBATCH is not reported as unused', () => {
    expect(codes(EXACT_MODELS.find(m => m.id === 'batching').model)).not.toContain('V45');
  });
  test('a queue filled only by interrupted jobs (DROP) is not reported as unused', () => {
    const { model } = EXACT_MODELS.find(m => m.id === 'preempt-assign');
    const m = structuredClone(model);
    m.queues.push(queue('Rework'));
    expect(codes(m)).toContain('V45');
    m.cEvents[0].effect = ['ASSIGN(Line, Clerk, PREEMPT, DROP:Rework)'];
    expect(codes(m)).not.toContain('V45');
  });
  test('RELEASE_COSEIZED followed by COMPLETE is flagged, because the job would never leave', () => {
    const m = structuredClone(EXACT_MODELS.find(e => e.id === 'co-seize').model);
    expect(codes(m)).not.toContain('V38');
    m.bEvents[1].effect = ['RELEASE_COSEIZED([Doctor, Nurse])', 'COMPLETE()'];
    expect(codes(m)).toContain('V38');
  });
});
