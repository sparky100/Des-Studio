// The shipped A&E section library: every entry reads, carries a source and assumptions, and the
// eight sections put back together in a blank model rebuild the original department — in any order —
// and run with exactly the original's results for the same seeds.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SECTION_LIBRARY } from '../../src/library/sectionComponents.js';
import { addSectionComponent, readSectionComponent } from '../../src/model/sectionComponent.js';
import { buildEngine } from '../../src/engine/public-api.js';

const original = JSON.parse(readFileSync('tests/fixtures/ae-qeuh-revised.json', 'utf8')).model_json;

const blankLike = () => ({
  name: 'Assembled A&E', timeUnit: original.timeUnit, epoch: original.epoch,
  experimentDefaults: { ...original.experimentDefaults, maxSimTime: 4320, warmupPeriod: 1440, replications: 1 },
  entityTypes: [], queues: [], bEvents: [], cEvents: [], sections: [], stateVariables: [], containerTypes: [], skills: [], goals: [], distances: [],
});
const assemble = (order) => {
  let m = blankLike();
  for (const id of order) {
    const entry = SECTION_LIBRARY.find(e => e.id === id);
    const { patch, report } = addSectionComponent(m, readSectionComponent(structuredClone(entry.component)).component);
    expect(report.blockers).toEqual([]);
    expect(report.renamed).toEqual([]);      // sharing, not duplicating, so nothing is renamed
    m = { ...m, ...patch };
  }
  return m;
};
const run = (model, seed) => buildEngine(model, seed, model.experimentDefaults.warmupPeriod, model.experimentDefaults.maxSimTime, null, 1_000_000, 1_000_000).runAll();
const key = (r) => JSON.stringify({ served: r.summary.served, avgWait: r.summary.avgWait, avgSojourn: r.summary.avgSojourn, out: r.summary.outcomes && Object.fromEntries(Object.entries(r.summary.outcomes).map(([k, v]) => [v.routeLabel, v.count])) });

const ids = SECTION_LIBRARY.map(e => e.id);

describe('A&E section library', () => {
  it('has the eight sections, each readable, with a source and what is assumed', () => {
    expect(ids).toHaveLength(8);
    for (const e of SECTION_LIBRARY) {
      expect(readSectionComponent(e.component).error).toBeUndefined();
      expect(e.component.source).toBeTruthy();
      expect(e.component.assumptions).toMatch(/not validated/);
      expect(e.component.description || e.component.name).toBeTruthy();
    }
  });

  it('rebuilds the same elements as the original, whatever order they are added in', () => {
    const orders = [ids, [...ids].reverse(), [ids[3], ids[7], ids[0], ids[5], ids[1], ids[6], ids[2], ids[4]]];
    for (const order of orders) {
      const m = assemble(order);
      for (const f of ['entityTypes', 'queues', 'bEvents', 'cEvents']) {
        expect(m[f].map(e => e.name).sort()).toEqual(original[f].map(e => e.name).sort());
      }
      expect(m.containerTypes.map(c => c.name)).toEqual(['WardBeds']);
      expect(m.sections).toHaveLength(8);
      // every element sits in exactly one section
      const members = m.sections.flatMap(s => s.memberIds);
      expect(new Set(members).size).toBe(members.length);
      // and nothing is left outside every section except what the original leaves out too: the shared
      // customer type (handoff queue copies are adopted by the section that owns them)
      const left = ['entityTypes', 'queues', 'bEvents', 'cEvents'].flatMap(f => m[f]).filter(e => !members.includes(e.id)).map(e => e.name);
      expect(left).toEqual(['Patient']);
    }
  });

  it('runs with exactly the original department\'s results for the same seeds', () => {
    const o = { ...original, experimentDefaults: { ...original.experimentDefaults, maxSimTime: 4320, warmupPeriod: 1440 } };
    const assembled = assemble(ids);
    for (const seed of [11, 12]) {
      const a = run(o, seed);
      const b = run(assembled, seed);
      expect(a.summary.served).toBeGreaterThan(500);
      expect(key(b)).toBe(key(a));
    }
  });
});
