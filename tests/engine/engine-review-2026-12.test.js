// Regressions found in the December 2026 engine review. Each test is a small
// deterministic model whose right answer can be worked out by hand.
import { describe, test, expect } from 'vitest';
import { buildEngine } from '../../src/engine/index.js';

const server = (name, extra = {}) => ({ id: name, name, role: 'server', count: '1', attrDefs: [], ...extra });
const queue = (name, extra = {}) => ({ id: name, name, customerType: 'Job', discipline: 'FIFO', ...extra });
const bound = (id, effect, extra = {}) => ({ id, name: id, scheduledTime: '9999', effect, schedules: [], ...extra });
const arrivals = (effect, every) => ({
  id: 'arrive', name: 'arrive', scheduledTime: '0', effect,
  schedules: every ? [{ eventId: 'arrive', dist: 'Fixed', distParams: { value: String(every) } }] : [],
});
const start = (id, from, by, done, duration, extra = {}) => ({
  id, name: id, priority: 1,
  condition: `queue(${from}).length > 0 AND idle(${by}).count > 0`,
  effect: `ASSIGN(${from}, ${by})`,
  cSchedules: [{ id: `${id}_s`, eventId: done, dist: 'Fixed', distParams: { value: String(duration) }, useEntityCtx: true }],
  ...extra,
});
const model = ({ servers, queues, bEvents, cEvents, stateVariables = [] }) => ({
  entityTypes: [{ id: 'Job', name: 'Job', role: 'customer', attrDefs: [] }, ...servers],
  queues, stateVariables, bEvents, cEvents,
});
const run = (m, until, options = {}) => buildEngine(m, 1, 0, until, null, 5000, 5000, false, undefined, options).runAll();
const countStatus = (result, status) => result.entitySummary.filter(e => e.role !== 'server' && e.status === status).length;
const starts = (result) => result.log.filter(l => /serving by/.test(l.message || '')).map(l => l.time);

describe('average WIP', () => {
  test('is the time-average of the count that held between events', () => {
    // One job every 10, each served for 3: in the system 30% of the time.
    const r = run(model({
      servers: [server('S')], queues: [queue('Q')],
      bEvents: [arrivals('ARRIVE(Job, Q)', 10), bound('done', 'COMPLETE()')],
      cEvents: [start('a', 'Q', 'S', 'done', 3)],
    }), 1000);
    expect(r.summary.avgWIP).toBeCloseTo(0.3, 3);
  });

  test('includes the stretch after the last event', () => {
    // A single job arrives at 0 and is never served.
    const r = run(model({
      servers: [server('S')], queues: [queue('Q')],
      bEvents: [arrivals('ARRIVE(Job, Q)', 0), { id: 'late', name: 'late', scheduledTime: '500', effect: '', schedules: [] }],
      cEvents: [],
    }), 100);
    expect(r.summary.avgWIP).toBeCloseTo(1, 4);
  });
});

describe('RELEASE with no target queue, then routing', () => {
  const routed = (source) => model({
    servers: [server('S'), server('T')], queues: [queue('Q', source), queue('Q2')],
    bEvents: [
      { id: 'arrive', name: 'arrive', scheduledTime: '0', effect: 'ARRIVE(Job, Q); ARRIVE(Job, Q); ARRIVE(Job, Q)', schedules: [] },
      bound('released', 'RELEASE(S)', { probabilisticRouting: [{ queueName: 'Q2', probability: 1 }] }),
      bound('done', 'COMPLETE()'),
    ],
    cEvents: [start('a', 'Q', 'S', 'released', 5), start('b', 'Q2', 'T', 'done', 1)],
  });

  test('a full source queue does not throw away served entities', () => {
    // Capacity 2, three arrivals together: one is blocked on arrival, and the
    // two that got in must both finish.
    const m = routed({ capacity: '2' });
    m.bEvents.push({ id: 'refill', name: 'refill', scheduledTime: '4', effect: 'ARRIVE(Job, Q)', schedules: [] });
    const r = run(m, 100);
    expect(countStatus(r, 'balked')).toBe(1);
    expect(countStatus(r, 'done')).toBe(3);
  });

  test('the source queue does not balk entities on their way out', () => {
    // Everyone joins at t=0; from t=1 the queue balks all newcomers.
    const m = routed({ balkCondition: { variable: 'closed', operator: '==', value: 1 } });
    m.stateVariables = [{ id: 'c', name: 'closed', initialValue: '0' }];
    m.bEvents.push({ id: 'close', name: 'close', scheduledTime: '1', effect: 'SET(closed, 1)', schedules: [] });
    const r = run(m, 100);
    expect(countStatus(r, 'done')).toBe(3);
  });

  test('an entity routed to a full queue leaves its old queue', () => {
    const m = model({
      servers: [server('S')], queues: [queue('Q'), queue('Q2', { capacity: '1' })],
      bEvents: [arrivals('ARRIVE(Job, Q)', 10), bound('released', 'RELEASE(S)', { probabilisticRouting: [{ queueName: 'Q2', probability: 1 }] })],
      cEvents: [start('a', 'Q', 'S', 'released', 3)],
    });
    const r = run(m, 95);
    // Q2 is never emptied: the first job stays there, later ones are blocked,
    // and S keeps serving. A blocked job left in Q used to stop S for good.
    expect(starts(r)).toHaveLength(10);
    expect(r.phaseCTruncated).toBe(false);
  });
});

describe('patience timers', () => {
  test('a timer from an earlier queue does not expire a later wait', () => {
    const r = run(model({
      servers: [server('S')],
      queues: [queue('Q', { renegeDist: 'Fixed', renegeDistParams: { value: '30' } }), queue('Q2')],
      bEvents: [arrivals('ARRIVE(Job, Q)', 0), bound('released', 'RELEASE(S, Q2)')],
      cEvents: [start('a', 'Q', 'S', 'released', 3)],
    }), 100);
    expect(countStatus(r, 'reneged')).toBe(0);
    expect(countStatus(r, 'waiting')).toBe(1);
  });

  test('still expires the wait it was set for', () => {
    const r = run(model({
      servers: [server('S')],
      queues: [queue('Q', { renegeDist: 'Fixed', renegeDistParams: { value: '30' } })],
      bEvents: [arrivals('ARRIVE(Job, Q)', 0)], cEvents: [],
    }), 100);
    expect(r.entitySummary.find(e => e.status === 'reneged')?.renegeTime).toBe(30);
  });
});

describe('an activity that cannot start does not block the others', () => {
  test.each([
    ['COSEIZE without the skill', 'COSEIZE(Q, N[Surgery], S)'],
    ['BATCH without enough waiting', 'BATCH(Q, 50)'],
    ['MATCH with no compatible pair', 'MATCH(Job, Q, Job, P2, Z, "Entity.kind == Other.size")'],
  ])('%s', (_name, effect) => {
    const m = model({
      servers: [server('S'), server('N')], queues: [queue('Q'), queue('P'), queue('P2'), queue('Z')],
      bEvents: [arrivals('ARRIVE(Job, Q); ARRIVE(Job, P)', 10), bound('done', 'COMPLETE()')],
      cEvents: [
        { id: 'stuck', name: 'stuck', priority: 1, condition: 'queue(Q).length > 0 AND idle(N).count > 0', effect, cSchedules: [] },
        start('a', 'P', 'S', 'done', 3, { priority: 2 }),
      ],
    });
    const r = run(m, 45);
    expect(r.phaseCTruncated).toBe(false);
    expect(countStatus(r, 'done')).toBe(5);
  });
});

describe('models with 8 or more C-events give the same results as smaller ones', () => {
  // The Phase C filter switches on at 8 C-events; padding must change nothing.
  const pad = (n) => Array.from({ length: n }, (_, i) => ({
    id: `pad${i}`, name: `pad${i}`, priority: 50 + i, condition: 'queue(Unused).length > 0', effect: 'SET(x, 1)', cSchedules: [],
  }));
  const same = (build, until) => {
    const [plain, padded] = [0, 10].map(n => run(build(n), until));
    expect(starts(padded)).toEqual(starts(plain));
    return plain;
  };
  const stateVariables = [{ id: 'x', name: 'x', initialValue: '0' }];

  test('entities rerouted from a full queue', () => {
    const plain = same((n) => model({
      stateVariables, servers: [server('S'), server('T')],
      queues: [queue('Q', { capacity: '1', overflowDestination: 'Q2' }), queue('Q2'), queue('Unused')],
      bEvents: [arrivals('ARRIVE(Job, Q)', 2), bound('done', 'COMPLETE()'), bound('done2', 'COMPLETE()')],
      cEvents: [start('a', 'Q', 'S', 'done', 9), start('b', 'Q2', 'T', 'done2', 1, { priority: 2 }), ...pad(n)],
    }), 200);
    expect(countStatus(plain, 'done')).toBeGreaterThan(90);
  });

  test('a repaired server picks up waiting work at once', () => {
    const plain = same((n) => model({
      stateVariables,
      servers: [server('S', { mtbfDist: 'Fixed', mtbfDistParams: { value: '5' }, mttrDist: 'Fixed', mttrDistParams: { value: '5' } }), server('T')],
      queues: [queue('Q'), queue('Q2'), queue('Unused')],
      bEvents: [
        { ...arrivals('ARRIVE(Job, Q)', 0), scheduledTime: '6' },
        { id: 'arrive2', name: 'arrive2', scheduledTime: '10', effect: 'ARRIVE(Job, Q2)', schedules: [] },
        bound('done', 'COMPLETE()'), bound('done2', 'COMPLETE()'),
      ],
      cEvents: [start('b', 'Q2', 'T', 'done2', 20), start('a', 'Q', 'S', 'done', 2, { priority: 2 }), ...pad(n)],
    }), 100);
    expect(starts(plain)).toEqual([10, 10]);
  });
});

describe('placeholder event times', () => {
  const m = (time) => model({
    servers: [server('S')], queues: [queue('Q'), queue('Q2')],
    bEvents: [{ ...arrivals('ARRIVE(Job, Q)', 0), scheduledTime: '9990' }, bound('released', 'RELEASE(S, Q2)', { scheduledTime: time })],
    cEvents: [start('a', 'Q', 'S', 'released', 50)],
  });

  test('a completion template left at 9999 does not interrupt service at t=9999', () => {
    const r = run(m('9999'), 12000);
    const stage = r.entitySummary.find(e => e.role !== 'server').stages[0];
    expect(stage.serviceEndedAt).toBe(10040);
  });
});

describe('capacity and downtime', () => {
  test('a server returning from turnaround after a cut in capacity is retired', () => {
    const r = run(model({
      servers: [server('S', {
        count: '2', turnaroundDist: 'Fixed', turnaroundDistParams: { value: '10' },
        shiftSchedule: [{ time: 0, capacity: 2 }, { time: 5, capacity: 1 }],
      })],
      queues: [queue('Q')],
      bEvents: [arrivals('ARRIVE(Job, Q); ARRIVE(Job, Q)', 0), bound('done', 'COMPLETE()')],
      cEvents: [start('a', 'Q', 'S', 'done', 3)],
    }), 50);
    expect(r.entitySummary.filter(e => e.role === 'server')).toHaveLength(1);
  });

  test('a server still down at the end counts as downtime', () => {
    const r = run(model({
      servers: [server('S', { mtbfDist: 'Fixed', mtbfDistParams: { value: '10' }, mttrDist: 'Fixed', mttrDistParams: { value: '500' } })],
      queues: [queue('Q')], bEvents: [arrivals('ARRIVE(Job, Q)', 10)], cEvents: [],
    }), 100);
    expect(r.summary.perResource.S).toMatchObject({ failureCount: 1, totalDowntime: 90, availability: 0.1 });
  });
});

test('VAR += another variable adds its value', () => {
  const r = run(model({
    stateVariables: [{ id: 'a', name: 'total', initialValue: '0' }, { id: 'b', name: 'lot', initialValue: '4' }],
    servers: [server('S')], queues: [queue('Q')],
    bEvents: [arrivals('ARRIVE(Job, Q); total += lot', 5)], cEvents: [],
  }), 11);
  expect(r.snap.scalars.total).toBe(12);
});
