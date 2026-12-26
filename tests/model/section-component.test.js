import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addSectionComponent, componentFileName, memberClashes, defaultLinkChoices, extractSectionComponent, linkKey, readSectionComponent } from '../../src/model/sectionComponent.js';
import { validateModel } from '../../src/engine/validation.js';

const raw = JSON.parse(readFileSync(new URL('../../examples/glasgow-qeuh-ae.json', import.meta.url), 'utf8'));
const ae = () => structuredClone(raw.model_json || raw);

const blank = () => ({ name: 'Other', entityTypes: [], queues: [], bEvents: [], cEvents: [], sections: [], stateVariables: [], containerTypes: [], skills: [], experimentDefaults: { maxSimTime: 100 } });

describe('extractSectionComponent', () => {
  it('copies the section and names what it relies on outside itself', () => {
    const c = extractSectionComponent(ae(), 'sec_majors');
    expect(c.elements.queues.map(q => q.name)).toEqual(['Majors Queue']);
    expect(c.elements.cEvents).toHaveLength(1);
    const names = c.links.map(l => `${l.kind}:${l.name}`);
    expect(names).toContain('entityType:Patient');
    expect(c.links.find(l => l.name === 'Patient').definition.role).toBe('customer');
    expect(c.links.some(l => l.name === 'Majors Queue')).toBe(false);
  });

  it('says what outside feeds the section', () => {
    const c = extractSectionComponent(ae(), 'sec_majors');
    expect(c.feeds).toEqual([{ queue: 'Majors Queue', from: expect.arrayContaining(['Triage Complete']) }]);
  });

  it('does not change the model it reads', () => {
    const m = ae(); const before = JSON.stringify(m);
    extractSectionComponent(m, 'sec_majors');
    expect(JSON.stringify(m)).toBe(before);
  });

  it('refuses a section that is gone, in plain words', () => {
    expect(() => extractSectionComponent(ae(), 'nope')).toThrow(/no longer exists/);
  });

  it('names the file after the section', () => {
    expect(componentFileName({ name: 'Majors & Resus!' })).toBe('majors-resus.section.json');
  });
});

describe('readSectionComponent', () => {
  it('accepts a saved section and rejects anything else with a reason', () => {
    const c = extractSectionComponent(ae(), 'sec_majors');
    expect(readSectionComponent(JSON.parse(JSON.stringify(c))).component).toBeTruthy();
    expect(readSectionComponent({ hello: 1 }).error).toMatch(/not a saved section/);
    expect(readSectionComponent({ ...c, version: 99 }).error).toMatch(/different version/);
    expect(readSectionComponent({ ...c, elements: { queues: [{ id: 'x' }] } }).error).toMatch(/no name/);
    expect(readSectionComponent({ ...c, elements: { queues: [] } }).error).toMatch(/empty/);
    expect(readSectionComponent(null).error).toBeTruthy();
  });
});

describe('addSectionComponent', () => {
  const comp = () => extractSectionComponent(ae(), 'sec_majors');

  it('adds the section to a blank model, bringing a copy of what it relies on', () => {
    const m = blank();
    const { patch, report } = addSectionComponent(m, comp());
    expect(report.blockers).toEqual([]);
    expect(patch.queues.map(q => q.name)).toEqual(['Majors Queue']);
    expect(patch.entityTypes.map(e => e.name).sort()).toEqual(['MajorsDoctor', 'Patient']);
    expect(patch.sections).toHaveLength(1);
    expect(patch.sections[0].memberIds).toHaveLength(4);
    expect(report.added.copiedConnections).toBe(1);
    expect(m.queues).toEqual([]); // the input is untouched
  });

  it('uses what the model already has by default, and adds no second Patient', () => {
    const m = ae();
    const { patch } = addSectionComponent(m, comp());
    expect(patch.entityTypes.filter(e => e.name === 'Patient')).toHaveLength(1);
  });

  it('renames on a clash, rewrites every reference, and keeps ids unique', () => {
    const m = ae();
    const { patch, report } = addSectionComponent(m, comp());
    expect(report.renamed.map(r => r.to)).toEqual(expect.arrayContaining(['Majors Queue 2', 'MajorsDoctor 2', 'Section 2'].filter(x => x !== 'Section 2').concat(['Majors 2'])));
    const q2 = patch.queues.find(q => q.name === 'Majors Queue 2');
    const c2 = patch.cEvents.find(c => c.name === 'Begin Majors Assessment & Treatment 2');
    expect(c2.condition).toContain('Majors Queue 2');
    expect(c2.condition).toContain('idle(MajorsDoctor 2)');
    expect(c2.condition).not.toMatch(/Majors Queue(?! 2)/);
    expect(c2.effect[0]).toBe('ASSIGN(Majors Queue 2, MajorsDoctor 2)');
    // the event link follows the new B-event id, not the old one
    const newB = patch.bEvents.find(b => b.name.endsWith(' 2'));
    expect(c2.cSchedules[0].eventId).toBe(newB.id);
    expect(newB.id).not.toBe('b_majors_complete');
    const ids = [...patch.queues, ...patch.entityTypes, ...patch.bEvents, ...patch.cEvents].map(e => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(q2.id).not.toBe('q_majors');
    // old elements are exactly as they were
    expect(patch.queues.slice(0, 3)).toEqual(m.queues);
  });

  it('is repeatable: adding twice gives 2, then 3, with nothing colliding', () => {
    let m = blank();
    for (let i = 0; i < 3; i++) { const { patch } = addSectionComponent(m, comp()); m = { ...m, ...patch }; }
    expect(m.sections.map(s => s.name)).toEqual(['Majors', 'Majors 2', 'Majors 3']);
    expect(m.queues.map(q => q.name)).toEqual(['Majors Queue', 'Majors Queue 2', 'Majors Queue 3']);
    expect(new Set(m.sections.flatMap(s => s.memberIds)).size).toBe(12);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(addSectionComponent(ae(), comp()))).toBe(JSON.stringify(addSectionComponent(ae(), comp())));
  });

  it('does not let a short renamed name rewrite inside a longer one', () => {
    const m = blank();
    m.entityTypes = [{ id: 'x', name: 'Patient', role: 'customer', count: 5, attrDefs: [] }];   // a different Patient, so both are kept
    const c = { format: 'flow-section-component', version: 1, name: 'S', elements: {
      entityTypes: [{ id: 'et_p', name: 'Patient', role: 'customer', count: 0, attrDefs: [] }],
      bEvents: [{ id: 'b_a', name: 'Patient Arrival', scheduledTime: '0', effect: ['ARRIVE(Patient, Q)'], schedules: [] }],
      queues: [{ id: 'q', name: 'Q', customerType: 'Patient' }],
    }, links: [] };
    const { patch } = addSectionComponent(m, c);
    const arrival = patch.bEvents[0];
    expect(arrival.name).toBe('Patient Arrival');
    expect(arrival.effect[0]).toBe('ARRIVE(Patient 2, Q)');
  });

  it('shares a loose identical queue (a neighbour\'s handoff copy) but keeps both when a section owns it', () => {
    const m = blank();
    const first = { ...m, ...addSectionComponent(m, extractSectionComponent(ae(), 'sec_triage')).patch };   // brings a loose "Majors Queue" copy
    const loose = addSectionComponent(first, comp());
    expect(loose.report.added.sharedWithModel).toBeGreaterThanOrEqual(1);
    const second = { ...first, ...loose.patch };
    expect(second.queues.filter(q => q.name.startsWith('Majors Queue'))).toHaveLength(1);
    // the shared queue now belongs to the new section, so it is not left outside every section
    expect(second.sections.at(-1).memberIds).toContain(second.queues.find(q => q.name === 'Majors Queue').id);
    const again = addSectionComponent(second, comp());            // now a section owns it: a real second unit
    expect({ ...second, ...again.patch }.queues.filter(q => q.name.startsWith('Majors Queue'))).toHaveLength(2);
    expect(memberClashes(second, comp()).find(c => c.name === 'Majors Queue').owned).toBe(true);
  });

  it('can point an outside connection at a differently named element', () => {
    const m = blank();
    m.entityTypes = [{ id: 'e1', name: 'Casualty', role: 'customer', count: 0, attrDefs: [] }];
    const c = comp();
    const choices = defaultLinkChoices(m, c);
    choices[linkKey({ kind: 'entityType', name: 'Patient' })] = { use: 'existing', name: 'Casualty' };
    const { patch } = addSectionComponent(m, c, choices);
    expect(patch.queues[0].customerType).toBe('Casualty');
    expect(patch.entityTypes.some(e => e.name === 'Patient')).toBe(false);
  });

  it('warns when the entity type it is pointed at lacks an attribute the section uses', () => {
    const m = blank();
    m.entityTypes = [{ id: 'e1', name: 'Casualty', role: 'customer', count: 0, attrDefs: [] }];
    const c = comp();
    expect(c.links.find(l => l.name === 'Patient').attrsUsed).toEqual(['severity']);   // Majors Queue is PRIORITY(severity)
    const choices = defaultLinkChoices(m, c);
    choices[linkKey({ kind: 'entityType', name: 'Patient' })] = { use: 'existing', name: 'Casualty' };
    const { report } = addSectionComponent(m, c, choices);
    expect(report.problems).toContain('The section uses "severity", which Casualty does not have. Add it to Casualty.');
    // and says nothing when the attribute is there, or when a copy brings it
    m.entityTypes[0].attrDefs = [{ name: 'severity', valueType: 'number' }];
    expect(addSectionComponent(m, c, choices).report.problems.join(' ')).not.toMatch(/severity/);
    expect(addSectionComponent(blank(), c).report.problems.join(' ')).not.toMatch(/severity/);
  });

  it('blocks, with a reason, when an event it continues into is not chosen', () => {
    const c = extractSectionComponent(ae(), 'sec_triage');
    expect(c.links.some(l => l.kind === 'event')).toBe(false); // triage routes by queue name, not event id
    const withEvent = { ...c, links: [...c.links, { kind: 'event', name: 'Elsewhere', id: 'b_elsewhere' }] };
    const out = addSectionComponent(blank(), withEvent);
    expect(out.patch).toBeNull();
    expect(out.report.blockers[0]).toMatch(/Choose where this section continues/);
  });

  it('lists what is newly wrong after adding, without blocking: the copy has no feeder yet', () => {
    const m = ae();
    const { patch, report } = addSectionComponent(m, extractSectionComponent(m, 'sec_triage'));
    expect(patch).toBeTruthy();
    expect(report.problems.some(p => /Triage Queue 2/.test(p) && /never used as a routing destination/.test(p))).toBe(true);
    // and nothing is reported about the elements that were already there
    expect(report.problems.every(p => !/"Triage Queue"/.test(p))).toBe(true);
  });
});
