// Test models whose answers can be worked out by hand or from queueing theory.
//
// Each entry is a complete, importable model plus the run settings and the
// numbers the app should REPORT for it. tests/engine/known-answer-models.test.js
// runs every one through the same path as the Run button (runReplications →
// summarizeReplicationResults → makeBatchResult), so a mistake anywhere between
// an event firing and a figure on screen fails here.
//
//   exact:  fixed times only; the arithmetic is in `working`.
//   theory: random; the reported mean must agree with the formula to within
//           its own confidence interval (see the test for the rule).
//
// Every engine macro must appear in at least one `exact` model (the test checks).

const exp = mean => ({ dist: 'Exponential', distParams: { mean: String(mean) } });
const fixed = value => ({ dist: 'Fixed', distParams: { value: String(value) } });
const server = (name, count = 1, extra = {}) => ({ id: name, name, role: 'server', count, attrDefs: [], ...extra });
const customer = (name, attrDefs = []) => ({ id: name, name, role: 'customer', attrDefs });
const attr = (name, value) => ({ id: name, name, valueType: 'number', dist: 'Fixed', distParams: { value: String(value) }, mutable: true });
const queue = (name, extra = {}) => ({ id: name, name, customerType: 'Job', discipline: 'FIFO', ...extra });
/** Something that happens once at time t. */
const at = (id, t, effect) => ({ id, name: id, scheduledTime: String(t), effect: [].concat(effect), schedules: [] });
/** Something that repeats, first at time 0. */
const every = (id, effect, delay) => ({ id, name: id, scheduledTime: '0', effect: [].concat(effect), schedules: [{ eventId: id, ...delay }] });
/** Something only a schedule triggers. */
const later = (id, effect, extra = {}) => ({ id, name: id, scheduledTime: '9999', effect: [].concat(effect), schedules: [], ...extra });
let priority = 0;
const when = (id, condition, effect, schedules = []) => ({
  id, name: id, priority: ++priority, condition, effect: [].concat(effect),
  cSchedules: schedules.map(([eventId, delay], i) => ({ id: `${id}-s${i}`, eventId, useEntityCtx: true, ...delay })),
});
const model = parts => ({
  entityTypes: [customer('Job')], stateVariables: [], queues: [queue('Line')],
  bEvents: [], cEvents: [], containerTypes: [], ...parts,
});
const stateVar = (name, initialValue) => ({ id: name, name, initialValue: String(initialValue) });
const SERVE = 'queue(Line).length > 0 AND idle(Clerk).count > 0';
const n4 = x => +x.toFixed(4);

export const EXACT_MODELS = [
  {
    id: 'single-server', name: 'KA 01 One clerk, fixed times',
    working: 'One job every 10 from t=0, each served for 4 and costing 5. By t=99, ten jobs are done: busy 40 of 99, cost 50.',
    run: { maxSimTime: 99 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk')],
      bEvents: [every('Arrive', 'ARRIVE(Job, Line)', fixed(10)), later('Done', ['COMPLETE()', 'COST(5)'])],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(4)]])],
    }),
    expected: {
      'summary.served': 10, 'summary.avgWait': 0, 'summary.avgSvc': 4, 'summary.avgSojourn': 4, 'summary.maxSojourn': 4,
      'summary.totalCost': 50, 'summary.costPerServed': 5, 'summary.avgWIP': n4(40 / 99),
      'summary.perResource.Clerk.utilisation': n4(40 / 99), 'sojournDist.mean': 4, 'sojournDist.n': 10,
    },
  },
  {
    id: 'warm-up', name: 'KA 02 Warm-up is left out',
    working: 'Three jobs arrive together every 10; one is served (3), one waits, one is turned away (room for 1). '
      + 'With warm-up 50 the steady pattern is: one in service from t to t+3, the waiting one from t+3 to t+6. '
      + 'After t=50 only the arrivals at 50, 60, 70, 80 and 90 count: 10 served, 5 turned away, cost 10 x 5.',
    run: { maxSimTime: 99, warmupPeriod: 49 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk')],
      queues: [queue('Line', { capacity: '1' })],
      bEvents: [
        { ...every('First', 'ARRIVE(Job, Line)', fixed(10)) },
        { ...every('Others', ['ARRIVE(Job, Line)', 'ARRIVE(Job, Line)'], fixed(10)), scheduledTime: '0.5', schedules: [{ eventId: 'Others', ...fixed(10) }] },
        later('Done', ['COMPLETE()', 'COST(5)']),
      ],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(3)]])],
    }),
    // Second job arrives at +0.5 and starts at +3: waits 2.5. Mean wait (0 + 2.5) / 2.
    expected: {
      'summary.served': 10, 'summary.balked': 5, 'summary.totalCost': 50, 'summary.costPerServed': 5,
      'summary.avgSvc': 3, 'summary.perResource.Clerk.utilisation': n4(30 / 50),
      'summary.activityCounts.Serve.count': 10, 'perQueue.Line.blockingCount': 5,
      'waitDist.Line.n': 10, 'waitDist.Line.mean': 1.25,
    },
  },
  {
    id: 'two-stages', name: 'KA 03 Two stages in a row',
    working: 'Two jobs at t=0. Stage one takes 2 each, stage two 5 each. First: 0-2, 2-7. Second waits 2, 2-4, waits 3, 7-12.',
    run: { maxSimTime: 20 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk'), server('Checker')],
      queues: [queue('Line'), queue('Check Line')],
      bEvents: [at('Arrive', 0, ['ARRIVE(Job, Line)', 'ARRIVE(Job, Line)']), later('Stage one done', 'RELEASE(Clerk, Check Line)'), later('Done', 'COMPLETE()')],
      cEvents: [
        when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Stage one done', fixed(2)]]),
        when('Check', 'queue(Check Line).length > 0 AND idle(Checker).count > 0', 'ASSIGN(Check Line, Checker)', [['Done', fixed(5)]]),
      ],
    }),
    expected: {
      'summary.served': 2, 'summary.avgWait': 2.5, 'summary.avgSvc': 7, 'summary.avgSojourn': 9.5,
      'waitDist.Line.mean': 1, 'waitDist.Check Line.mean': 1.5,
      'summary.perResource.Clerk.utilisation': 0.2, 'summary.perResource.Checker.utilisation': 0.5, 'summary.avgWIP': n4(19 / 20),
    },
  },
  {
    id: 'delay', name: 'KA 04 A wait that needs no resource',
    working: 'Three jobs at t=0 all rest for 6 at once and leave together.',
    run: { maxSimTime: 12 },
    model: model({
      bEvents: [at('Arrive', 0, ['ARRIVE(Job, Line)', 'ARRIVE(Job, Line)', 'ARRIVE(Job, Line)']), later('Rested', 'COMPLETE()')],
      cEvents: [when('Rest', 'queue(Line).length > 0', 'DELAY(Line)', [['Rested', fixed(6)]])],
    }),
    expected: { 'summary.served': 3, 'summary.avgSojourn': 6, 'summary.avgWIP': 1.5, 'summary.avgWait': 0 },
  },
  {
    id: 'impatience', name: 'KA 05 Giving up',
    working: 'One clerk is busy 0-20 with the first job. The second and third arrive at 1 and 2. '
      + 'The second gives up after 6 (at 7); at t=12 the oldest left, the third, is removed after waiting 10.',
    run: { maxSimTime: 40 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk')],
      stateVariables: [stateVar('clear', 0)],
      bEvents: [
        at('First', 0, 'ARRIVE(Job, Line)'),
        { ...at('Second', 1, 'ARRIVE(Job, Line)'), schedules: [{ eventId: 'Give up', ...fixed(6), isRenege: true }] },
        at('Third', 2, 'ARRIVE(Job, Line)'), at('Clear', 12, 'SET(clear, 1)'),
        later('Give up', 'RENEGE(ctx)'), later('Done', 'COMPLETE()'),
      ],
      cEvents: [
        when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(20)]]),
        when('Clear out', 'clear == 1 AND queue(Line).length > 0', 'RENEGE_OLDEST(Line)'),
      ],
    }),
    expected: { 'summary.served': 1, 'summary.reneged': 2, 'summary.avgWait': n4(16 / 3), 'waitDist.Line.n': 3, 'waitDist.Line.p99': 10, 'waitDist.Line.reneged': 2, 'waitDist.Line.avgDepth': n4(16 / 40) },
  },
  {
    id: 'batching', name: 'KA 06 Batch, serve together, split up again',
    working: 'Jobs arrive at 0 and 4 and are batched at 4 (waits 4 and 0). The batch is served 4-9, then both jobs continue separately and rest for 1.',
    run: { maxSimTime: 20 },
    model: model({
      entityTypes: [customer('Job'), customer('Batch'), server('Clerk')],
      queues: [queue('Line'), queue('Out')],
      stateVariables: [stateVar('ready', 0)],
      bEvents: [
        at('First', 0, 'ARRIVE(Job, Line)'), at('Second', 4, ['ARRIVE(Job, Line)', 'SET(ready, 1)']),
        later('Served', ['RELEASE(Clerk)', 'UNBATCH(Out)']), later('Rested', 'COMPLETE()'),
      ],
      cEvents: [
        when('Batch up', 'queue(Line).length >= 2', ['BATCH(Line, 2)']),
        when('Serve', 'ready == 1 AND queue(Line).length > 0 AND idle(Clerk).count > 0', 'ASSIGN(Line, Clerk)', [['Served', fixed(5)]]),
        when('Rest', 'queue(Out).length > 0', 'DELAY(Out)', [['Rested', fixed(1)]]),
      ],
    }),
    expected: { 'waitDist.Line.p99': 4, 'waitDist.Line.mean': 1.3333, 'waitDist.Out.mean': 0, 'summary.perResource.Clerk.utilisation': 0.25 },
    jobs: { Job: { count: 2, done: 2, finishedAt: [10, 10] } },
  },
  {
    id: 'matching', name: 'KA 07 Pairing two kinds of arrival',
    working: 'An order at 0 waits 6 for its part, which arrives at 6. The pair is served 6-9.',
    run: { maxSimTime: 20 },
    model: model({
      entityTypes: [customer('Order'), customer('Part'), server('Clerk')],
      queues: [queue('Orders', { customerType: 'Order' }), queue('Parts', { customerType: 'Part' }), queue('Kits', { customerType: 'Order' })],
      bEvents: [at('Order in', 0, 'ARRIVE(Order, Orders)'), at('Part in', 6, 'ARRIVE(Part, Parts)'), later('Done', 'COMPLETE()')],
      cEvents: [
        when('Pair', 'queue(Orders).length > 0 AND queue(Parts).length > 0', 'MATCH(Order, Orders, Part, Parts, Kits)'),
        when('Serve', 'queue(Kits).length > 0 AND idle(Clerk).count > 0', 'ASSIGN(Kits, Clerk)', [['Done', fixed(3)]]),
      ],
    }),
    expected: { 'waitDist.Orders.mean': 6, 'waitDist.Parts.mean': 0, 'summary.perResource.Clerk.utilisation': 0.15 },
  },
  {
    id: 'fork-join', name: 'KA 08 Split into parallel work and rejoin',
    working: 'One job splits in two at t=0. Two testers take 5 each side by side, the halves rejoin at 5 and rest for 2.',
    run: { maxSimTime: 14 },
    model: model({
      entityTypes: [customer('Job'), server('Tester', 2)],
      queues: [queue('Line'), queue('Tests'), queue('Rejoin'), queue('Out')],
      bEvents: [
        at('Arrive', 0, 'ARRIVE(Job, Line)'), later('Booked in', ['SPLIT(Job, 2, Tests)'], { probabilisticRouting: [{ probability: 1, queueName: 'Tests' }] }),
        later('Tested', 'RELEASE(Tester, Rejoin)'), later('Rested', 'COMPLETE()'),
      ],
      cEvents: [
        when('Book in', 'queue(Line).length > 0', 'DELAY(Line)', [['Booked in', fixed(0)]]),
        when('Test', 'queue(Tests).length > 0 AND idle(Tester).count > 0', 'ASSIGN(Tests, Tester)', [['Tested', fixed(5)]]),
        when('Join up', 'queue(Rejoin).length > 0', 'JOIN(Rejoin, Out)'),
        when('Rest', 'queue(Out).length > 0', 'DELAY(Out)', [['Rested', fixed(2)]]),
      ],
    }),
    expected: { 'summary.perResource.Tester.utilisation': n4(10 / 28), 'summary.maxSojourn': 7, 'waitDist.Rejoin.p99': 0, 'waitDist.Out.mean': 0 },
  },
  {
    id: 'co-seize', name: 'KA 09 Several resources at once',
    working: 'Each operation needs one doctor and two of three nurses for 6. Two jobs at t=0 run one after the other, 0-6 and 6-12, and each then rests for 1.',
    run: { maxSimTime: 24 },
    model: model({
      entityTypes: [customer('Job'), server('Doctor'), server('Nurse', 3)],
      queues: [queue('Line'), queue('Recovery')],
      bEvents: [at('Arrive', 0, ['ARRIVE(Job, Line)', 'ARRIVE(Job, Line)']), later('Operated', 'RELEASE_COSEIZED([Doctor, Nurse], Recovery)'), later('Rested', 'COMPLETE()')],
      cEvents: [
        when('Rest', 'queue(Recovery).length > 0', 'DELAY(Recovery)', [['Rested', fixed(1)]]),
        when('Operate', 'queue(Line).length > 0 AND idle(Doctor).count > 0 AND idle(Nurse).count >= 2', 'COSEIZE(Line, Doctor, Nurse:2)', [['Operated', fixed(6)]]),
      ],
    }),
    expected: {
      'summary.served': 2, 'summary.avgWait': 3, 'summary.avgSojourn': 10, 'summary.avgWIP': n4(20 / 24), 'summary.perResource.Doctor.utilisation': 0.5, 'summary.perResource.Nurse.utilisation': n4(24 / 72),
    },
  },
  {
    id: 'containers', name: 'KA 10 Stock levels',
    working: 'Tank starts at 10. At t=2 fill 6 (16). At t=4 take 10 (6). At t=8 ask for 9: only 6 is there, so 0 is left and 3 is recorded as unmet. '
      + 'Average level over 20: (10x2 + 16x2 + 6x4 + 0x12) / 20 = 3.8.',
    run: { maxSimTime: 20 },
    model: model({
      containerTypes: [{ id: 'Tank', capacity: 20, initialLevel: 10 }, { id: 'Unmet', initialLevel: 0 }],
      stateVariables: [stateVar('take', 0)],
      bEvents: [at('Deliver', 2, 'FILL(Tank, 6)'), at('Order', 4, 'SET(take, 1)'), at('Big order', 8, 'DRAIN_PARTIAL(Tank, 9, Unmet)'), at('Arrive', 0, 'ARRIVE(Job, Line)'), later('Done', 'COMPLETE()')],
      cEvents: [when('Rest', 'queue(Line).length > 0', 'DELAY(Line)', [['Done', fixed(1)]]), when('Take', 'take == 1 AND container(Tank).level >= 10', ['DRAIN(Tank, 10)', 'SET(take, 0)'])],
    }),
    expected: { 'summary.containerLevels.Tank.avg': 3.8, 'summary.containerLevels.Tank.max': 16, 'summary.containerLevels.Tank.min': 0, 'summary.containerLevels.Tank.final': 0, 'summary.containerLevels.Unmet.final': 3 },
  },
  {
    id: 'preempt-assign', name: 'KA 11 An urgent job interrupts',
    working: 'A routine job (rank 5) starts at 0 and needs 10. An urgent one (rank 1) arrives at 4, takes the clerk 4-14, '
      + 'then the routine job finishes its last 6: 14-20. Clerk busy 0-20 of 40.',
    run: { maxSimTime: 40 },
    model: model({
      entityTypes: [customer('Job', [attr('priority', 5)]), server('Clerk')],
      queues: [queue('Line', { discipline: 'PRIORITY' })],
      bEvents: [at('Routine', 0, 'ARRIVE(Job, Line)'), at('Urgent', 4, ['ARRIVE(Job, Line)', 'SET_ATTR(priority, 1)']), later('Done', 'COMPLETE()')],
      cEvents: [when('Serve', 'queue(Line).length > 0', 'ASSIGN(Line, Clerk, PREEMPT)', [['Done', fixed(10)]])],
    }),
    expected: { 'summary.served': 2, 'summary.perResource.Clerk.utilisation': 0.5, 'summary.avgSojourn': 15, 'summary.maxSojourn': 20, 'summary.preemptCounts.Job.total': 1 },
  },
  {
    id: 'preempt', name: 'KA 12 Interrupt and carry on',
    working: 'A job needing 10 starts at 0 and is interrupted at 4. The clerk is free again at once, so it carries on with its last 6 and still ends at 10.',
    run: { maxSimTime: 20 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk')],
      bEvents: [at('Arrive', 0, 'ARRIVE(Job, Line)'), at('Interrupt', 4, 'PREEMPT(Clerk)'), later('Done', 'COMPLETE()')],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(10)]])],
    }),
    expected: { 'summary.served': 1, 'summary.avgSojourn': 10, 'summary.perResource.Clerk.utilisation': 0.5, 'summary.preemptCounts.Job.total': 1 },
  },
  {
    id: 'breakdown', name: 'KA 13 A breakdown',
    working: 'A job needing 10 starts at 0. The clerk is out from 4 to 9, so the last 6 run 9-15. Busy 10 of 20, available 15 of 20.',
    run: { maxSimTime: 20 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk')],
      bEvents: [at('Arrive', 0, 'ARRIVE(Job, Line)'), at('Break', 4, 'FAIL(Clerk)'), at('Mend', 9, 'REPAIR(Clerk)'), at('End', 20, 'COST(0)'), later('Done', 'COMPLETE()')],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(10)]])],
    }),
    expected: { 'summary.served': 1, 'summary.maxSojourn': 15, 'summary.perResource.Clerk.availability': 0.75, 'summary.perResource.Clerk.totalDowntime': 5, 'summary.perResource.Clerk.failureCount': 1, 'summary.perResource.Clerk.utilisation': 0.5 },
  },
  {
    id: 'finish-early', name: 'KA 14 Finish now',
    working: 'A job would take 10 but is told to finish at 3. Its planned finish at 10 must not count it again.',
    run: { maxSimTime: 20 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk')],
      stateVariables: [stateVar('stop', 0)],
      bEvents: [at('Arrive', 0, 'ARRIVE(Job, Line)'), at('Stop', 3, 'SET(stop, 1)'), later('Done', 'COMPLETE()')],
      cEvents: [
        when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(10)]]),
        when('Finish now', 'stop == 1 AND busy(Clerk).count > 0', 'FINISH(Clerk)'),
      ],
    }),
    expected: { 'summary.served': 1, 'summary.avgSojourn': 3, 'summary.perResource.Clerk.utilisation': 0.15 },
  },
  {
    id: 'cancel', name: 'KA 15 Cancel a timer',
    working: 'Each job sets a 10-unit alarm that would cost 100. Service takes 4 and cancels it, so the only cost is 1 a job.',
    run: { maxSimTime: 49 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk')],
      bEvents: [every('Arrive', 'ARRIVE(Job, Line)', fixed(10)), later('Late alarm', 'COST(100)'), later('Done', ['CANCEL(Late alarm)', 'COMPLETE()', 'COST(1)'])],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(4)], ['Late alarm', fixed(10)]])],
    }),
    expected: { 'summary.served': 5, 'summary.totalCost': 5, 'summary.costPerServed': 1 },
  },
  {
    id: 'round-robin', name: 'KA 16 Take turns',
    working: 'Seven jobs, one every 10, go to desks A, B, C in turn: A gets 3, B and C get 2. Each desk takes 3.',
    run: { maxSimTime: 69 },
    model: model({
      entityTypes: [customer('Job'), server('DeskA'), server('DeskB'), server('DeskC')],
      queues: [queue('Line'), queue('QA'), queue('QB'), queue('QC')],
      stateVariables: [stateVar('turn', -1)],
      bEvents: [
        every('Arrive', 'ARRIVE(Job, Line)', fixed(10)),
        later('Sort', 'ROUND_ROBIN(turn, 3)', { routing: [0, 1, 2].map(i => ({ condition: { variable: 'turn', operator: '==', value: i }, queueName: ['QA', 'QB', 'QC'][i] })) }),
        later('Done', 'COMPLETE()'),
      ],
      cEvents: [
        when('Sort job', 'queue(Line).length > 0', 'DELAY(Line)', [['Sort', fixed(0)]]),
        ...['A', 'B', 'C'].map(d => when(`Serve ${d}`, `queue(Q${d}).length > 0 AND idle(Desk${d}).count > 0`, `ASSIGN(Q${d}, Desk${d})`, [['Done', fixed(3)]])),
      ],
    }),
    expected: { 'summary.served': 7, 'summary.perResource.DeskA.utilisation': n4(9 / 69), 'summary.perResource.DeskB.utilisation': n4(6 / 69), 'summary.perResource.DeskC.utilisation': n4(6 / 69) },
  },
  {
    id: 'shift-turnaround', name: 'KA 17 Shifts and turnaround',
    working: 'One clerk for 0-50, two for 50-100: 150 clerk-units on shift. Ten jobs take 3 each plus 2 of turnaround: (30 + 20) / 150.',
    run: { maxSimTime: 99.999999 },
    model: model({
      entityTypes: [customer('Job'), server('Clerk', 1, { shiftSchedule: [{ time: 0, capacity: 1 }, { time: 50, capacity: 2 }], turnaroundDist: 'Fixed', turnaroundDistParams: { value: '2' } })],
      bEvents: [every('Arrive', 'ARRIVE(Job, Line)', fixed(10)), later('Done', 'COMPLETE()')],
      cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', fixed(3)]])],
    }),
    expected: { 'summary.served': 10, 'summary.perResource.Clerk.utilisation': n4(50 / 150), 'summary.perResource.Clerk.busyUtilisation': 0.2, 'summary.perResource.Clerk.turnaroundFraction': n4(20 / 150) },
  },
];

const single = ({ arrivalMean, service, servers = 1, line = {}, clerk = {} }) => model({
  entityTypes: [customer('Job'), server('Clerk', servers, clerk)],
  queues: [queue('Line', line)],
  bEvents: [every('Arrive', 'ARRIVE(Job, Line)', exp(arrivalMean)), later('Done', 'COMPLETE()')],
  cEvents: [when('Serve', SERVE, 'ASSIGN(Line, Clerk)', [['Done', service]])],
});
const factorial = n => (n < 2 ? 1 : n * factorial(n - 1));
/** Erlang C: M/M/c steady state. */
function mmc(lambda, mu, c) {
  const a = lambda / mu, rho = a / c;
  const below = [...Array(c)].reduce((sum, _, k) => sum + a ** k / factorial(k), 0);
  const top = a ** c / factorial(c) / (1 - rho);
  const wq = top / (below + top) / (c * mu - lambda);
  return { 'summary.avgWait': wq, 'waitDist.Line.mean': wq, 'summary.avgSvc': 1 / mu, 'summary.avgSojourn': wq + 1 / mu, 'summary.avgWIP': lambda * (wq + 1 / mu), 'summary.perResource.Clerk.utilisation': rho, 'waitDist.Line.avgDepth': lambda * wq };
}
/** Steady state of a birth-death queue: returns the probability of n in the system. */
function birthDeath(up, down, size) {
  const p = [1];
  for (let n = 1; n < size; n++) p.push(p[n - 1] * up(n - 1) / down(n));
  const total = p.reduce((a, b) => a + b, 0);
  return p.map(x => x / total);
}
const expect_ = (p, f) => p.reduce((sum, x, n) => sum + x * f(n), 0);

const THEORY_RUN = { maxSimTime: 4000, warmupPeriod: 500, replications: 24 };

const lossP = birthDeath(() => 1, () => 1.25, 5);          // M/M/1 with room for 4 in total
const lossRate = 1 - lossP[4];
const abandonP = birthDeath(() => 2.2, n => Math.min(n, 2) + 0.5 * Math.max(0, n - 2), 80); // Erlang A
const abandonLq = expect_(abandonP, n => Math.max(0, n - 2));

export const THEORY_MODELS = [
  { id: 'mm1', name: 'KA 20 M/M/1', formula: 'Erlang C, one clerk 70% busy: mean wait 2.333', run: THEORY_RUN, model: single({ arrivalMean: 1 / 0.7, service: exp(1) }), expected: mmc(0.7, 1, 1) },
  { id: 'mm3', name: 'KA 21 M/M/3', formula: 'Erlang C, three clerks 75% busy', run: THEORY_RUN, model: single({ arrivalMean: 1 / 2.25, service: exp(1), servers: 3 }), expected: mmc(2.25, 1, 3) },
  {
    id: 'md1', name: 'KA 22 M/D/1', formula: 'Pollaczek-Khinchine: wait = 0.7 / (2 x 0.3)', run: THEORY_RUN,
    model: single({ arrivalMean: 1 / 0.7, service: fixed(1) }),
    expected: { 'summary.avgWait': 0.7 / 0.6, 'summary.avgWIP': 0.7 * (0.7 / 0.6 + 1), 'summary.perResource.Clerk.utilisation': 0.7 },
  },
  {
    id: 'mm1-loss', name: 'KA 23 M/M/1 with limited room', formula: 'Birth-death chain with at most 4 in the system', run: THEORY_RUN,
    model: single({ arrivalMean: 1, service: exp(0.8), line: { capacity: '3' } }),
    expected: { 'summary.avgWIP': expect_(lossP, n => n), 'summary.avgSojourn': expect_(lossP, n => n) / lossRate, 'summary.perResource.Clerk.utilisation': lossRate / 1.25 },
    share: { of: 'summary.balked', per: 'summary.total', value: lossP[4] },
  },
  {
    id: 'erlang-a', name: 'KA 24 Impatient customers (Erlang A)', formula: 'Two clerks, 2.2 arrivals a unit, mean patience 2', run: THEORY_RUN,
    model: single({ arrivalMean: 1 / 2.2, service: exp(1), servers: 2, line: { renegeDist: 'Exponential', renegeDistParams: { mean: '2' } } }),
    expected: { 'summary.avgWait': abandonLq / 2.2, 'waitDist.Line.avgDepth': abandonLq, 'summary.perResource.Clerk.utilisation': expect_(abandonP, n => Math.min(n, 2)) / 2 },
    share: { of: 'summary.reneged', per: 'summary.total', value: 0.5 * abandonLq / 2.2 },
  },
  {
    id: 'turnaround', name: 'KA 25 Turnaround after each job', formula: 'M/G/1 with service + turnaround: E[S]=1.5, E[S²]=3.5', run: THEORY_RUN,
    model: single({ arrivalMean: 2.5, service: exp(1), clerk: { turnaroundDist: 'Exponential', turnaroundDistParams: { mean: '0.5' } } }),
    expected: { 'summary.avgWait': 0.4 * 3.5 / (2 * 0.4), 'summary.perResource.Clerk.utilisation': 0.6, 'summary.avgSvc': 1 },
  },
];
