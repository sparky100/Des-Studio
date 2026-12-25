// Every engine macro can be added from the real event editors, and the text they
// write is what the engine runs. A new macro fails here until the editors offer it.
import { useState } from 'react';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { BEventEditor } from '../../../src/ui/editors/BEventEditor.jsx';
import { CEventEditor } from '../../../src/ui/editors/CEventEditor.jsx';
import { MACROS } from '../../../src/engine/macros.js';
import { buildEngine } from '../../../src/engine/index.js';

const entityTypes = [
  { id: 'job', name: 'Job', role: 'customer', attrDefs: [{ id: 'size', name: 'size', valueType: 'number', defaultValue: '1', mutable: true }] },
  { id: 'clerk', name: 'Clerk', role: 'server', count: 1, attrDefs: [] },
  { id: 'nurse', name: 'Nurse', role: 'server', count: 2, attrDefs: [] },
];
const queues = [{ id: 'q1', name: 'Line', customerType: 'Job', discipline: 'FIFO' }, { id: 'q2', name: 'Out', customerType: 'Job', discipline: 'FIFO' }];
const stateVariables = [{ id: 'turn', name: 'turn', initialValue: '0' }];
const containerTypes = [{ id: 'Tank', capacity: 10, initialLevel: 5 }];
const shared = { entityTypes, queues, stateVariables, containerTypes, skills: [] };
let latest;

function BHarness({ start = {} }) {
  const [events, setEvents] = useState([{ id: 'b1', name: 'Finished', scheduledTime: '9999', effect: [], schedules: [], ...start }]);
  latest = events;
  // Started by a co-seizing activity, so the release options for several resources are offered.
  const cEvents = [{ id: 'c1', name: 'Work', effect: ['COSEIZE(Line, Clerk, Nurse)'], cSchedules: [{ eventId: 'b1' }] }];
  return <BEventEditor {...shared} events={events} onChange={setEvents} cEvents={cEvents} />;
}
function CHarness() {
  const [events, setEvents] = useState([{ id: 'c1', name: 'Work', condition: '', effect: [], cSchedules: [], priority: 1 }]);
  latest = events;
  return <CEventEditor {...shared} events={events} onChange={setEvents} bEvents={[{ id: 'b1', name: 'Finished' }]} />;
}
const press = name => fireEvent.click(screen.getByRole('button', { name }));
const open = editor => {
  render(editor === 'B' ? <BHarness /> : <CHarness />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Expand' })[0]);
};
const pick = value => () => {
  press('+ Add Effect');
  const option = [...document.querySelectorAll('option')].find(o => o.value === value);
  expect(option, `the list offers ${value}`).toBeTruthy();
  fireEvent.change(option.closest('select'), { target: { value } });
};
const compose = (button, fill = () => {}) => () => { press('+ Add Effect'); press(button); fill(); press('Add'); };
const type = value => () => {
  const boxes = [...screen.getAllByRole('textbox'), ...screen.queryAllByRole('spinbutton')];
  const box = boxes.find(b => /^e\.g\.|quantity|amount|batch size|number/i.test(b.placeholder || '') || /quantity|amount|number of/i.test(b.getAttribute('aria-label') || ''));
  expect(box, 'a value box').toBeTruthy();
  fireEvent.change(box, { target: { value } });
};

// macro → [editor, how a person adds it, text it must write]
const HOW = {
  ARRIVE: ['B', pick('ARRIVE(Job, Line)')],
  ASSIGN_PREEMPT: ['C', compose('ASSIGN (any server, skill + container)', () => {
    fireEvent.click(screen.getByRole('checkbox', { name: 'May interrupt a lower-priority job (PREEMPT)' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Rank jobs by' }), { target: { value: '#LONGEST' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Most times one job can be interrupted' }), { target: { value: '2' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Least service before a job can be interrupted' }), { target: { value: '1.5' } });
  }), 'ASSIGN(Line, Clerk, PREEMPT, LONGEST, MAX:2, MINSERVICE:1.5)'],
  ASSIGN: ['C', compose('ASSIGN (any server, skill + container)'), 'ASSIGN(Line, Clerk)'],
  DELAY: ['C', () => {
    press('Delay (no resource)');
    fireEvent.change(screen.getByDisplayValue('— select queue to draw from —'), { target: { value: 'Line' } });
    fireEvent.change(screen.getByPlaceholderText('all'), { target: { value: '3' } });
  }, 'DELAY(Line, 3)'],
  COMPLETE: ['B', pick('COMPLETE()')],
  FINISH: ['C', pick('FINISH(Clerk)')],
  RELEASE: ['B', pick('RELEASE(Clerk, Out)')],
  RELEASE_COSEIZED: ['B', pick('RELEASE_COSEIZED([Clerk, Nurse], Out)')],
  RENEGE: ['B', pick('RENEGE(ctx)')],
  BATCH: ['C', compose('BATCH'), 'BATCH(Line, 2)'],
  UNBATCH: ['B', pick('UNBATCH(Out)')],
  RENEGE_OLDEST: ['C', pick('RENEGE_OLDEST(Line)')],
  FILL: ['B', compose('FILL', type('4')), 'FILL(Tank, 4)'],
  DRAIN: ['C', compose('DRAIN', type('4')), 'DRAIN(Tank, 4)'],
  DRAIN_PARTIAL: ['C', compose('DRAIN_PARTIAL', type('4')), 'DRAIN_PARTIAL(Tank, 4)'],
  PREEMPT: ['B', pick('PREEMPT(Clerk)')],
  FAIL: ['B', compose('FAIL (N servers)'), 'FAIL(Clerk, 1)'],
  REPAIR: ['B', compose('REPAIR (N servers)'), 'REPAIR(Clerk, 1)'],
  SPLIT: ['B', compose('SPLIT'), 'SPLIT(Job, 2, Line)'],
  JOIN: ['C', compose('JOIN (fork/join)'), 'JOIN(Line, Out)'],
  COSEIZE: ['C', compose('COSEIZE (N server types)'), 'COSEIZE(Line, Clerk, Nurse)'],
  MATCH: ['C', compose('MATCH (compatible pair)'), 'MATCH(Job, Line, Job, Out, Line)'],
  SET: ['B', compose('SET', type('turn * 2')), 'SET(turn, turn * 2)'],
  CANCEL: ['C', compose('CANCEL'), 'CANCEL(Finished)'],
  ROUND_ROBIN: ['B', compose('ROUND_ROBIN', type('3')), 'ROUND_ROBIN(turn, 3)'],
  SET_ATTR: ['B', compose('SET_ATTR', type('Entity.size + 1')), 'SET_ATTR(size, Entity.size + 1)'],
  COST: ['B', compose('COST', type('Entity.size * 2')), 'COST(Entity.size * 2)'],
};

afterEach(cleanup);

describe('every engine macro can be set in the event editors', () => {
  test('the list below covers every macro', () => {
    expect(Object.keys(HOW).sort()).toEqual(MACROS.map(m => m.name).sort());
  });
  test.each(MACROS.map(m => m.name))('%s', name => {
    const [editor, add, wanted] = HOW[name];
    open(editor);
    add();
    const effect = latest[0].effect.at(-1);
    if (wanted) expect(effect).toBe(wanted);
    expect(MACROS.find(m => m.pattern.test(effect))?.name).toBe(name);
  });
});

test('conditional routing can follow a state variable, so ROUND_ROBIN can be used without leaving the form', () => {
  render(<BHarness start={{ effect: ['ROUND_ROBIN(turn, 2)'], routing: [{ condition: { variable: '', operator: '==', value: 0 }, queueName: 'Out' }], defaultQueueName: 'Line' }} />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Expand' })[0]);
  const row = screen.getByText('IF').parentElement;
  expect(within(row).getByPlaceholderText('value')).toHaveValue('0');
  fireEvent.change(within(row).getAllByRole('combobox')[0], { target: { value: 'turn' } });
  fireEvent.change(within(row).getByPlaceholderText('value'), { target: { value: '1' } });

  // Three jobs: the turn goes 1, 0, 1, so the first and third go to Out.
  const r = buildEngine({
    ...shared,
    bEvents: [{ id: 'in', name: 'In', scheduledTime: '0', effect: 'ARRIVE(Job, Line)', schedules: [{ eventId: 'in', dist: 'Fixed', distParams: { value: '10' } }] }, latest[0]],
    queues: [...queues, { id: 'q3', name: 'Side', customerType: 'Job', discipline: 'FIFO' }],
    cEvents: [{ id: 'c', name: 'Sort', priority: 1, condition: 'queue(Line).length > 0', effect: 'DELAY(Line)', cSchedules: [{ eventId: 'b1', dist: 'Fixed', distParams: { value: '1' }, useEntityCtx: true }] }],
  }, 1, 0, 1.5).runAll();
  expect(r.entitySummary.find(e => e.role === 'customer').queue).toBe('Out');
});
