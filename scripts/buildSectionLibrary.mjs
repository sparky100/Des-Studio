// Regenerates src/library/sectionComponents.js from the revised QEUH A&E model.
// Run from the repo root: npx vite-node scripts/buildSectionLibrary.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { extractSectionComponent } from '../src/model/sectionComponent.js';
const d = JSON.parse(readFileSync('tests/fixtures/ae-qeuh-revised.json', 'utf8'));
const m = d.model_json;
const SOURCES = {
  sec_front_door: ['Arrivals by hour and weekday from Public Health Scotland, Monthly A&E Activity and Waiting Times, "When" file, site G405H (104,192 attendances, Nov 2025 to Oct 2026), rounded to whole patients an hour.',
    'Triage mix (5, 20, 40, 30 and 5% for categories 1 to 5), triage nurse numbers and shift times, and triage times. The model needs a real-world start date for the weekly arrivals.'],
  sec_resus: ['Seven resuscitation spaces: Healthcare Improvement Scotland review of NHS Greater Glasgow and Clyde emergency departments, March 2025, page 50.', 'Nurse assessment and treatment times.'],
  sec_hd: ['Sixteen high dependency spaces: Healthcare Improvement Scotland review, March 2025, page 50.', 'Nurse assessment and treatment times.'],
  sec_majors: ['Twenty-five majors spaces: Healthcare Improvement Scotland review, March 2025, page 50.', 'Nurse assessment and treatment times.'],
  sec_minors: ['Five minor injuries cubicles: Healthcare Improvement Scotland review, March 2025, page 50.', 'Ten spaces in all (the 5 cubicles plus 5 seats in the waiting area), and treatment times.'],
  sec_doctor: ['None published.', 'Doctor numbers and shift times (6 overnight, 8 from 08:00, 11 from 10:00, 10 at weekends, 13 from 14:00, 9 from 22:00), and assessment and decision times.'],
  sec_diag: ['X-ray and bloods times are from the original benchmark A&E model.', 'Staff numbers and shift times for the X-ray machine and the bloods lab.'],
  sec_out: ['About 30% of attendances are admitted: Public Health Scotland, same dataset, "Discharge" file.', 'Chance of admission by triage category (80, 60, 32 and 5%), about 81 ward beds freed a day (mostly 13:00 to 21:00), and the point at which wards take a patient early (more than 17 waiting).'],
};
const out = [];
for (const s of m.sections) {
  const c = extractSectionComponent(m, s.id);
  c.sourceModel = 'Queen Elizabeth University Hospital A&E, Glasgow (revised model)';
  c.source = SOURCES[s.id][0];
  c.assumptions = SOURCES[s.id][1] + ' The model as a whole matches published waits only after tuning doctor numbers, bed supply and the escalation point, so it is not validated.';
  out.push({ id: 'ae-qeuh-' + s.id.replace('sec_', '').replace(/_/g, '-'), group: 'A&E department, QEUH Glasgow', component: c });
}
const js = `// Ready-made sections: the QEUH Glasgow A&E model, one entry per section (reusable components, step 4).
// Generated from the revised A&E model with extractSectionComponent, then given a source and the
// assumptions behind it. Adding one is a copy and goes through the same review as a saved file.
// Staffing, treatment times and the triage mix are assumptions, not validated data.
export const SECTION_LIBRARY = Object.freeze(${JSON.stringify(out, null, 1)});
`;
writeFileSync('src/library/sectionComponents.js', js);
console.log(out.map(o => [o.id, o.component.links.map(l => l.kind + ':' + l.name).join(',')]).map(x => x.join(' -> ')).join('\n'), js.length);
