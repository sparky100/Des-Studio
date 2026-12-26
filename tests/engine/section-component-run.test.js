// A saved section added to a DIFFERENT model, wired up by hand, then run.
// Proves the added section behaves like the same elements typed in by hand (identical
// results for the same seed: ids and names do not reach the engine's random draws), and
// that the numbers agree with queueing theory for the load put on it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildEngine, validateModel } from '../../src/engine/public-api.js';
import { addSectionComponent, extractSectionComponent } from '../../src/model/sectionComponent.js';

const ae = JSON.parse(readFileSync(new URL('../../examples/glasgow-qeuh-ae.json', import.meta.url), 'utf8'));
const source = ae.model_json || ae;
const patientDef = source.entityTypes.find(e => e.name === 'Patient');

// A walk-in centre: its own front desk, which sends everyone on to "Majors Queue"
// (the section's queue) once the section is added.
const centre = () => ({
  name: 'Walk-in centre', timeUnit: 'minutes',
  experimentDefaults: { maxSimTime: 20000, warmupPeriod: 1000, replications: 1 },
  entityTypes: [structuredClone(patientDef), { id: 'et_desk', name: 'Receptionist', role: 'server', count: '2', attrDefs: [] }],
  queues: [{ id: 'q_desk', name: 'Desk Queue', customerType: 'Patient', capacity: '', discipline: 'FIFO' }],
  bEvents: [
    { id: 'b_in', name: 'Walk-in Arrival', scheduledTime: '0', effect: ['ARRIVE(Patient, Desk Queue)'], schedules: [{ dist: 'Exponential', distParams: { mean: '8' } }] },
    { id: 'b_desk_done', name: 'Desk Complete', scheduledTime: '9999', effect: ['RELEASE(Receptionist)'], schedules: [], probabilisticRouting: [] },
  ],
  cEvents: [
    { id: 'c_desk', name: 'Begin Desk', priority: 1, condition: 'queue(Desk Queue).length > 0 AND idle(Receptionist).count > 0', effect: ['ASSIGN(Desk Queue, Receptionist)'],
      cSchedules: [{ eventId: 'b_desk_done', dist: 'Fixed', distParams: { value: '2' }, useEntityCtx: true }] },
  ],
  sections: [], stateVariables: [], containerTypes: [], skills: [], goals: [],
});

// Wiring after the section is in: the desk hands everyone to the section's queue.
const wire = (m, queueName) => ({
  ...m,
  bEvents: m.bEvents.map(b => (b.id === 'b_desk_done' ? { ...b, probabilisticRouting: [{ queueName, probability: 1 }] } : b)),
});

// maxCycles raised: the default 5,000 stops a 20,000-minute run early (cycleLimitReached).
const run = (model, seed) => {
  const r = buildEngine(model, seed, model.experimentDefaults.warmupPeriod, model.experimentDefaults.maxSimTime, null, 1_000_000, 1_000_000).runAll();
  expect(r.cycleLimitReached).toBeFalsy();
  expect(r.finalTime).toBeGreaterThanOrEqual(model.experimentDefaults.maxSimTime - 1);
  return r;
};
const strip = (r) => JSON.stringify({ served: r.summary.served, avgWait: r.summary.avgWait, avgSojourn: r.summary.avgSojourn, util: r.summary.perResource.MajorsDoctor.utilisation });

describe('a saved section run inside another model', () => {
  const comp = extractSectionComponent(source, 'sec_majors');

  it('added, wired and valid', () => {
    const { patch, report } = addSectionComponent(centre(), comp);
    expect(report.blockers).toEqual([]);
    expect(report.renamed).toEqual([]);              // nothing clashed, so names are untouched
    const m = wire({ ...centre(), ...patch }, 'Majors Queue');
    expect(validateModel(m).errors.filter(e => /Majors|Desk|Walk/.test(e.message) && !/count must be an integer/.test(e.message))).toEqual([]);
  });

  it('gives exactly the results of the same elements typed in by hand, for the same seeds', () => {
    const added = wire({ ...centre(), ...addSectionComponent(centre(), comp).patch }, 'Majors Queue');
    const hand = centre();
    for (const f of ['queues', 'bEvents', 'cEvents']) hand[f] = [...hand[f], ...structuredClone(source[f].filter(e => /majors/i.test(e.id)))];
    hand.entityTypes.push(structuredClone(source.entityTypes.find(e => e.id === 'et_majors_doctor')));
    const handWired = wire(hand, 'Majors Queue');
    for (const seed of [1, 2, 3]) expect(strip(run(added, seed))).toBe(strip(run(handWired, seed)));
  });

  it('behaves as queueing theory says for the load put on it', () => {
    // Arrivals every 8 min; Majors treatment Triangular(15,25,50) = 30 min mean; 6 doctors.
    // Offered load 30/8 = 3.75 doctors, so about 62.5% busy, and almost nobody waits long.
    const m = wire({ ...centre(), ...addSectionComponent(centre(), comp).patch }, 'Majors Queue');
    const r = run(m, 7);
    const expectedArrivals = (20000 - 1000) / 8;
    expect(r.summary.served).toBeGreaterThan(expectedArrivals * 0.93);
    expect(r.summary.served).toBeLessThan(expectedArrivals * 1.07);
    const u = r.summary.perResource.MajorsDoctor.utilisation;
    expect(u).toBeGreaterThan(0.55);
    expect(u).toBeLessThan(0.70);
    expect(r.summary.avgSojourn).toBeGreaterThan(28);       // at least the treatment time
    expect(r.summary.avgSojourn).toBeLessThan(45);          // but queueing adds little at 62% load
  });

  it('adding it a second time, to the same model, runs and the two copies do not interfere', () => {
    const once = { ...centre(), ...addSectionComponent(centre(), comp).patch };
    const twice = { ...once, ...addSectionComponent(once, comp).patch };
    expect(twice.queues.map(q => q.name)).toEqual(['Desk Queue', 'Majors Queue', 'Majors Queue 2']);
    const m = wire(twice, 'Majors Queue 2');                  // everything goes to the second copy
    const r = run(m, 7);
    expect(r.summary.served).toBeGreaterThan(2000);
    // The first copy never sees a patient; the second does all the work.
    expect(r.summary.perResource['MajorsDoctor'].utilisation).toBe(0);
    expect(r.summary.perResource['MajorsDoctor 2'].utilisation).toBeGreaterThan(0.55);
  });
});
