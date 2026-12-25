// Time-varying arrival rates, shift behaviour "suspend" and the purge period.
// Small models whose right answer can be worked out by hand.
import { describe, test, expect } from 'vitest';
import { buildEngine } from '../../src/engine/index.js';
import { runReplicationPayload } from '../../src/engine/worker.js';
import { sample, mulberry32 } from '../../src/engine/distributions.js';
import { exportToSimPy } from '../../src/engine/simpy-export.js';

const server = (name, extra = {}) => ({ id: name, name, role: 'server', count: '1', attrDefs: [], ...extra });
const queue = (name) => ({ id: name, name, customerType: 'Job', discipline: 'FIFO' });
const bound = (id, effect) => ({ id, name: id, scheduledTime: '9999', effect, schedules: [] });
const arrive = (at = 0, schedules = []) => ({ id: 'arrive', name: 'arrive', scheduledTime: String(at), effect: 'ARRIVE(Job, Q)', schedules });
const every = (gap) => [{ eventId: 'arrive', dist: 'Fixed', distParams: { value: String(gap) } }];
const start = (from, effect, condition, done, duration) => ({
  id: `start_${from}`, name: `start_${from}`, priority: 1,
  condition: `queue(${from}).length > 0 AND ${condition}`, effect,
  cSchedules: [{ id: `s_${from}`, eventId: done, dist: 'Fixed', distParams: { value: String(duration) }, useEntityCtx: true }],
});
const oneStage = ({ servers = [server('S')], arrival = arrive(), duration = 8, done = 'COMPLETE()', extra = {} } = {}) => ({
  entityTypes: [{ id: 'Job', name: 'Job', role: 'customer', attrDefs: [] }, ...servers],
  queues: [queue('Q'), queue('Out')], stateVariables: [],
  bEvents: [arrival, bound('done', done)],
  cEvents: [start('Q', 'ASSIGN(Q, S)', 'idle(S).count > 0', 'done', duration)],
  ...extra,
});
const engine = (m, until, options = {}, seed = 1) => buildEngine(m, seed, 0, until, null, 200000, 5000, false, undefined, options);
const run = (...args) => engine(...args).runAll();
const jobs = (r) => r.entitySummary.filter(e => e.role !== 'server');

describe('time-varying arrivals', () => {
  const arrivalsOnly = (dist, distParams, extra = {}) => ({
    ...oneStage({ arrival: arrive(0, [{ eventId: 'arrive', dist, distParams }]) }), cEvents: [], ...extra,
  });
  const exp = (startTime, mean) => ({ startTime: String(startTime), distribution: { dist: 'Exponential', distParams: { mean: String(mean) } } });
  const meanArrivals = (m, until, from = 0, reps = 60) => {
    let n = 0;
    for (let seed = 1; seed <= reps; seed++) n += jobs(run(m, until, { collectTrace: false }, seed)).filter(j => j.arrivalTime > from).length;
    return n / reps;
  };

  test('a busy period gets its full demand after a quiet one', () => {
    // 100 at one per 200, then 100 at one per 2: 50 expected in the busy half.
    const m = arrivalsOnly('Piecewise', { periods: [exp(0, 200), exp(100, 2)] });
    const busy = meanArrivals(m, 200, 100);
    expect(busy).toBeGreaterThan(47);
    expect(busy).toBeLessThan(53);
  });

  test('also across the wrap of a repeating cycle', () => {
    // Cycle of 20: ten busy (one per 1), ten quiet (one per 100). Per cycle 10.1.
    const m = arrivalsOnly('Piecewise', { cycleLength: '20', periods: [exp(0, 1), exp(10, 100)] });
    const n = meanArrivals(m, 200);
    expect(n).toBeGreaterThan(97);
    expect(n).toBeLessThan(105);
  });

  test('a gap that ends inside its own period is unchanged, and one draw is used', () => {
    const periods = [exp(0, 5), exp(1000, 1)];
    const a = mulberry32(7), b = mulberry32(7);
    expect(sample('Piecewise', { periods }, a, null, { clock: 0, arrivalProcess: true }))
      .toBe(sample('Exponential', { mean: '5' }, b));
    const crossing = [exp(0, 1000), exp(0.001, 3), exp(0.002, 1)];
    sample('Piecewise', { periods: crossing }, a, null, { clock: 0, arrivalProcess: true });
    b();
    expect(a()).toBe(b());
  });

  test('a service time keeps the period it started in', () => {
    const periods = [exp(0, 1000), exp(1, 1)];
    expect(sample('Piecewise', { periods }, mulberry32(3), null, { clock: 0 }))
      .toBe(sample('Exponential', { mean: '1000' }, mulberry32(3)));
  });

  test('a weekly pattern has no arrivals while closed, nor a bunch at reopening', () => {
    // Monday to Friday 09:00-17:00 at 6 an hour; the model starts on a Monday.
    const periods = [1, 2, 3, 4, 5].map(dayOfWeek => ({ dayOfWeek, start: '09:00', end: '17:00', capacity: '6' }));
    const m = arrivalsOnly('SchedulePattern', { schedulePattern: { type: 'weekly', mode: 'absolute', periods, defaultCapacity: '0' } },
      { epoch: '2026-01-05T00:00:00', timeUnit: 'hours' });
    const times = [];
    for (let seed = 1; seed <= 10; seed++) times.push(...jobs(run(m, 168, { collectTrace: false }, seed)).map(j => j.arrivalTime).filter(t => t > 0));
    const hour = (t) => t % 24;
    expect(times.filter(t => t > 120 || hour(t) <= 9 || hour(t) > 17)).toEqual([]);
    expect(times.length / 10).toBeGreaterThan(225); // 5 days x 8 h x 6 = 240
    expect(times.length / 10).toBeLessThan(255);
  });

  test('a pattern that never opens again ends the arrivals', () => {
    expect(sample('SchedulePattern', { _compiled: { cycleLength: 168, periods: [{ startTime: '0', _closed: true }] } },
      mulberry32(1), null, { clock: 5, arrivalProcess: true })).toBe(1e9);
  });

  test('the SimPy export reads editor-shaped periods and carries the gap over', () => {
    const py = exportToSimPy(arrivalsOnly('Piecewise', { cycleLength: '20', periods: [exp(0, 1), exp(10, 100)] }));
    const code = typeof py === 'string' ? py : py.code ?? py.script;
    expect(code).toContain('(0, 1, lambda: _exp(1))');
    expect(code).toContain('(10, 100, lambda: _exp(100))');
    expect(code).toContain('_cycle = 20');
  });
});

describe('shift behaviour "suspend"', () => {
  const shift = (...steps) => ({ shiftBehavior: 'suspend', shiftSchedule: steps.map(([time, capacity]) => ({ time: String(time), capacity: String(capacity) })) });

  // Off shift from the given hour until 20:00 on the first Monday, else one server.
  const away = (from) => ({ shiftBehavior: 'suspend', schedulePattern: {
    type: 'weekly', mode: 'absolute', defaultCapacity: '1', periods: [{ dayOfWeek: 1, start: from, end: '20:00', capacity: '0' }],
  } });
  const clock = { extra: { epoch: '2026-01-05T00:00:00', timeUnit: 'hours' } };

  test.each(['COMPLETE()', 'RELEASE(S, Out)'])('%s: the job stops, then finishes its remaining time', (done) => {
    // 5 of 8 done when the shift ends; back at 20, so finished at 23.
    const r = run(oneStage({ servers: [server('S', away('05:00'))], ...clock, done }), 100);
    const [job] = jobs(r);
    expect(job.stages).toHaveLength(1);
    expect(job.stages[0]).toMatchObject({ serviceEndedAt: 23, stageService: 8, stageWait: 15 });
    expect(job.status).toBe(done === 'COMPLETE()' ? 'done' : 'waiting');
    const s = r.entitySummary.find(e => e.role === 'server');
    expect(s._busyTime).toBeCloseTo(8, 6);
    expect(s.status).toBe('idle');
  });

  test('the job is still in hand while the server is away', () => {
    const r = run(oneStage({ servers: [server('S', away('05:00'))], ...clock }), 10);
    const [job] = jobs(r);
    expect(job.status).toBe('serving');
    const s = r.entitySummary.find(e => e.role === 'server');
    expect(s._suspended).toBe(true);
    expect(s._busyTime).toBeCloseTo(5, 6);
  });

  test('idle servers leave before busy ones are suspended', () => {
    const r = run(oneStage({ servers: [server('S', shift([0, 2], [5, 1]))] }), 100);
    expect(jobs(r)[0].completionTime).toBe(8);
    expect(r.entitySummary.filter(e => e.role === 'server')).toHaveLength(1);
  });

  test('a job due exactly at the shift end finishes', () => {
    const r = run(oneStage({ servers: [server('S', away('08:00'))], ...clock }), 100);
    expect(jobs(r)[0].completionTime).toBe(8);
  });

  test('the returning server is counted once and takes no new job first', () => {
    // Two jobs: the first is paused 5-20 and done at 23, the second runs 23-31.
    const m = oneStage({ servers: [server('S', away('05:00'))], ...clock });
    m.bEvents[0].effect = 'ARRIVE(Job, Q); ARRIVE(Job, Q)';
    const r = run(m, 100);
    expect(jobs(r).map(j => j.completionTime)).toEqual([23, 31]);
    expect(r.entitySummary.filter(e => e.role === 'server')).toHaveLength(1);
  });

  test('a co-seized job waits for the suspended server and holds the other', () => {
    const m = oneStage({ servers: [server('S', away('05:00')), server('T')], ...clock });
    m.cEvents = [start('Q', 'COSEIZE(Q, S, T)', 'idle(S).count > 0 AND idle(T).count > 0', 'done', 8)];
    const r = run(m, 100);
    expect(jobs(r)[0].completionTime).toBe(23);
    const busy = (name) => r.entitySummary.find(e => e.type === name)._busyTime;
    expect(busy('S')).toBeCloseTo(8, 6);
    expect(busy('T')).toBeCloseTo(23, 6);
  });

  test('a breakdown while suspended sends the job back with its remaining time', () => {
    const m = oneStage({ servers: [server('S', {
      ...away('05:00'),
      mtbfDist: 'Fixed', mtbfDistParams: { value: '10' }, mttrDist: 'Fixed', mttrDistParams: { value: '500' }, failureScope: 'unit',
    })], ...clock });
    const r = run(m, 15);
    const [job] = jobs(r);
    expect(job.status).toBe('waiting');
    expect(job._remainingService).toBeCloseTo(3, 6);
  });
});

describe('purge period', () => {
  // Arrivals every 2 up to and including t=10 (6 jobs), 3 each: last out at 18.
  const m = oneStage({ arrival: arrive(0, every(2)), duration: 3 });
  const purge = (maxPurgeTime) => ({ purgePeriod: { enabled: true, ...(maxPurgeTime ? { maxPurgeTime } : {}) } });

  test('arrivals stop and everyone already in the system finishes', () => {
    const r = run(m, 10, purge(100));
    expect(r.finalTime).toBe(18);
    expect(jobs(r)).toHaveLength(6);
    expect(r.summary).toMatchObject({ served: 6, purgePeriodUsed: true, purgeStartTime: 10 });
  });

  test('stops at the time limit when work is left', () => {
    const r = run(m, 10, purge(4));
    expect(r.finalTime).toBe(14);
    expect(r.summary.served).toBe(4);
  });

  test('works the same when stepped, and in a batch', () => {
    const e = engine(m, 10, purge(100));
    let last;
    do { last = e.step(); } while (!last.done);
    expect(last.snap.clock).toBe(18);
    const batch = runReplicationPayload({ replicationIndex: 0, model: m, seed: 1, maxSimTime: 10, ...purge(100) });
    expect(batch.result.summary.served).toBe(6);
  });

  test('without it the run still ends at the run length', () => {
    const r = run(m, 10);
    expect(r.finalTime).toBe(10);
    expect(r.summary).toMatchObject({ served: 3, purgePeriodUsed: false });
  });

  test('weekly shifts carry on, so work left overnight is finished next day', () => {
    const periods = [1, 2].map(dayOfWeek => ({ dayOfWeek, start: '09:00', end: '17:00', capacity: '1' }));
    const overnight = oneStage({
      servers: [server('S', { schedulePattern: { type: 'weekly', mode: 'absolute', periods, defaultCapacity: '0' } })],
      arrival: arrive(17.5), duration: 2, extra: { epoch: '2026-01-05T00:00:00', timeUnit: 'hours' },
    });
    overnight.bEvents.push({ id: 'tick', name: 'tick', scheduledTime: '18.5', effect: '', schedules: [] });
    expect(jobs(run(overnight, 18, purge(48)))[0].completionTime).toBe(35); // Tuesday 09:00 + 2 h
  });
});
