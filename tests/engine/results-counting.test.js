// What the results count, and how much each entity weighs (agreed December 2026).
import { describe, expect, test } from 'vitest';
import { buildEngine } from '../../src/engine/index.js';
import { runAdaptiveBatch } from '../../src/engine/adaptive-batch.js';
import { EXACT_MODELS } from '../fixtures/known-answer-models.js';

const fixed = value => ({ dist: 'Fixed', distParams: { value: String(value) } });
const at = (id, t, effect) => ({ id, name: id, scheduledTime: String(t), effect: [].concat(effect), schedules: [] });
const queue = (name, customerType, extra = {}) => ({ id: name, name, customerType, discipline: 'FIFO', ...extra });
const customer = (name, extra = {}) => ({ id: name, name, role: 'customer', attrDefs: [], ...extra });
const clerk = { id: 'Clerk', name: 'Clerk', role: 'server', count: 1, attrDefs: [] };
const when = (id, condition, effect, schedules = []) => ({
  id, name: id, priority: 1, condition, effect: [].concat(effect),
  cSchedules: schedules.map(([eventId, delay], i) => ({ id: `${id}${i}`, eventId, useEntityCtx: true, ...delay })),
});
const known = id => EXACT_MODELS.find(m => m.id === id);
const run = (model, end, warmup = 0, stop = null, options = undefined) =>
  buildEngine(model, 1, warmup, end, stop, 5000, 5000, false, undefined, options).runAll();

// Orders and parts pair up; pairs wait in Kits for one clerk who takes 10.
const pairs = ({ kits = {}, count = 3, quantity = false } = {}) => {
  const attrs = name => (quantity
    ? { quantityAttr: 'units', attrDefs: [{ id: `${name}u`, name: 'units', valueType: 'number', defaultValue: name === 'Order' ? '2' : '3' }] }
    : {});
  const arrivals = Array.from({ length: count }, (_, i) => at(`In${i}`, i, ['ARRIVE(Order, Orders)', 'ARRIVE(Part, Parts)']));
  return {
    entityTypes: [customer('Order', attrs('Order')), customer('Part', attrs('Part')), clerk],
    stateVariables: [],
    queues: [queue('Orders', 'Order'), queue('Parts', 'Part'), queue('Kits', '', kits), queue('Spare', '')],
    bEvents: [...arrivals, { ...at('Done', 9999, 'COMPLETE()') }],
    cEvents: [
      when('Pair', 'queue(Orders).length > 0 AND queue(Parts).length > 0', 'MATCH(Order, Orders, Part, Parts, Kits)'),
      when('Serve', 'queue(Kits).length > 0 AND idle(Clerk).count > 0', 'ASSIGN(Kits, Clerk)', [['Done', fixed(10)]]),
    ],
  };
};

describe('work that merges is counted once', () => {
  test('a matched pair is one arrival and one served', () => {
    const r = run(pairs(), 50);
    expect(r.summary).toMatchObject({ total: 3, served: 3, servedRatio: 1 });
    // Each side still appears in the breakdown, marked as merged.
    expect(r.summary.outcomes['macro:MATCH']).toMatchObject({ count: 6, status: 'merged' });
    // The same figure a stop condition or the live screen reads.
    expect(r.snap.served).toBe(3);
  });

  test('a pair still being served is not counted as served', () => {
    expect(run(pairs({ count: 1 }), 5).summary).toMatchObject({ total: 1, served: 0, servedRatio: 0 });
  });

  test('an opened batch gives way to its members, a rejoined family to its survivor', () => {
    const batch = known('batching');
    expect(run(batch.model, batch.run.maxSimTime).summary).toMatchObject({ total: 2, served: 2 });
    const fork = known('fork-join');
    expect(run(fork.model, fork.run.maxSimTime).summary).toMatchObject({ total: 1, served: 1 });
  });

  test('a pair carries the quantity of both sides, counted once', () => {
    const r = run(pairs({ quantity: true }), 25);
    expect(r.summary.served).toBe(2);
    expect(r.summary.servedQuantity).toBe(10);
    expect(r.summary.quantityInSystem).toBe(5);
  });

  // Loads of 2, 3 and 5 are batched in Line and served together for 10.
  const loads = (effect = [], done = 'COMPLETE()') => ({
    entityTypes: [customer('Load', { quantityAttr: 'units', attrDefs: [{ id: 'u', name: 'units', valueType: 'number', defaultValue: '0' }] }), clerk],
    stateVariables: [{ id: 'ready', name: 'ready', initialValue: '0' }], queues: [queue('Line', 'Load'), queue('Out', 'Load')],
    bEvents: [
      ...[2, 3, 5].map((units, i) => at(`In${i}`, i, ['ARRIVE(Load, Line)', `SET_ATTR(units, ${units})`])),
      at('Done', 9999, done), at('Rested', 9999, 'COMPLETE()'),
    ],
    cEvents: [
      when('Group', 'ready == 0 AND queue(Line).length >= 3', ['BATCH(Line, 3)', 'SET(ready, 1)', ...effect]),
      when('Serve', 'ready == 1 AND queue(Line).length > 0 AND idle(Clerk).count > 0', 'ASSIGN(Line, Clerk)', [['Done', fixed(10)]]),
      when('Rest', 'queue(Out).length > 0', 'DELAY(Out)', [['Rested', fixed(1)]]),
    ],
  });

  test('a batch served whole carries the quantity of every member', () => {
    expect(run(loads(), 8).summary).toMatchObject({ served: 0, quantityInSystem: 10 });
    const { summary } = run(loads(), 30);
    expect(summary).toMatchObject({ total: 1, served: 1, servedQuantity: 10, quantityInSystem: 0 });
    expect(summary.quantityThroughByQueue.Line).toBe(10);
    expect(summary.perResource.Clerk.quantityProcessed).toBe(10);
  });

  test('an opened batch does not add its quantity twice', () => {
    const { summary } = run(loads([], ['RELEASE(Clerk)', 'UNBATCH(Out)']), 30);
    expect(summary).toMatchObject({ served: 3, servedQuantity: 10 });
    expect(summary.quantityThroughByQueue).toMatchObject({ Line: 10, Out: 10 });
  });

  test('a quantity the model sets on the batch itself is used', () => {
    expect(run(loads(['SET_ATTR(units, 7)']), 30).summary.servedQuantity).toBe(7);
  });

  test("Little's Law still holds when entities merge", () => {
    expect(run(pairs(), 50).summary.waitDiscrepancy).toBe(0);
  });
});

describe('MATCH output follows the rules of the queue it joins', () => {
  test('capacity: a pair that does not fit leaves, and is reported as blocked', () => {
    const r = run(pairs({ kits: { capacity: '1' }, count: 4 }), 50);
    // Pair 1 is served at once, pair 2 waits, pairs 3 and 4 find the queue full.
    expect(r.summary).toMatchObject({ total: 4, served: 2, balked: 2 });
    expect(r.summary.perQueue.Kits.blockingCount).toBe(2);
  });

  test('overflow: a pair that does not fit goes to the overflow queue', () => {
    const r = run(pairs({ kits: { capacity: '1', overflowDestination: 'Spare' }, count: 3 }), 50);
    expect(r.summary).toMatchObject({ total: 3, served: 2, balked: 0 });
    expect(r.summary.terminatingState.waitingAtEnd).toBe(1);
  });

  test('balking applies to the pair', () => {
    const r = run(pairs({ kits: { balkProbability: 1 } }), 50);
    expect(r.summary).toMatchObject({ total: 3, served: 0, balked: 3 });
  });

  test('patience applies to the pair', () => {
    const r = run(pairs({ kits: { renegeDist: 'Fixed', renegeDistParams: { value: '4' } } }), 50);
    // Pair 1 is served 0-10; pairs 2 and 3 give up after 4.
    expect(r.summary).toMatchObject({ total: 3, served: 1, reneged: 2 });
    expect(r.waitDist.Kits).toMatchObject({ n: 3, p99: 4, reneged: 2 });
  });
});

describe('unfinished waits count in full', () => {
  // One clerk, service 10, arrivals at 0, 1 and 2, stopped at 14.
  const line = {
    entityTypes: [customer('Job'), clerk], stateVariables: [], queues: [queue('Line', 'Job')],
    bEvents: [at('A', 0, 'ARRIVE(Job, Line)'), at('B', 1, 'ARRIVE(Job, Line)'), at('C', 2, 'ARRIVE(Job, Line)'), at('Done', 9999, 'COMPLETE()')],
    cEvents: [when('Serve', 'queue(Line).length > 0 AND idle(Clerk).count > 0', 'ASSIGN(Line, Clerk)', [['Done', fixed(10)]])],
  };

  test('averages take the wait and the stay so far at full weight', () => {
    // The last event before 14 is at 10, but the run is measured to 14.
    const r = run(line, 14);
    expect(r.finalTime).toBe(14);
    expect(r.summary.avgWait).toBe((0 + 12) / 2); // A finished, C still waiting
    expect(r.summary.avgTimeInSystem).toBe(+((10 + 13 + 12) / 3).toFixed(4));
  });

  test('a queue nobody serves shows its wait', () => {
    const r = run({ ...line, cEvents: [] }, 20);
    expect(r.summary.avgWait).toBe((20 + 19 + 18) / 3);
  });
});

describe('Explore runs the model the way the Run screen does', () => {
  const model = known('single-server').model;
  const base = { model, baseSeed: 1, checkpointAt: null, targetRelativeCI: 1000 };

  test('it stops on the stop condition', async () => {
    const stop = { variable: 'served', operator: '>=', value: 1 };
    const explored = await runAdaptiveBatch({ ...base, maxSimTime: null, terminationCondition: stop });
    const direct = run(model, null, 0, stop);
    expect(explored.results[0].result.summary.served).toBe(1);
    expect(explored.results[0].result.finalTime).toBe(direct.finalTime);
  });

  test('it lets entities in progress finish when the purge period is on', async () => {
    const cut = await runAdaptiveBatch({ ...base, model: pairs(), maxSimTime: 15 });
    const purged = await runAdaptiveBatch({ ...base, model: pairs(), maxSimTime: 15, purgePeriod: { enabled: true, maxPurgeTime: 100 } });
    expect(cut.results[0].result.summary.served).toBe(1);
    expect(purged.results[0].result.summary).toMatchObject({ served: 3, purgePeriodUsed: true });
  });
});
