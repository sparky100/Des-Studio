import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const download = vi.fn();
vi.mock('../../../src/ui/shared/utils.js', async (orig) => ({ ...(await orig()), downloadJsonFile: (...a) => download(...a) }));

import { SectionEditor } from '../../../src/ui/editors/SectionEditor.jsx';
import { extractSectionComponent } from '../../../src/model/sectionComponent.js';

const raw = JSON.parse(readFileSync('examples/glasgow-qeuh-ae.json', 'utf8'));
const ae = () => structuredClone(raw.model_json || raw);

const mount = (model, onInsertComponent = vi.fn()) => {
  render(<SectionEditor sections={model.sections} queues={model.queues} entityTypes={model.entityTypes} bEvents={model.bEvents} cEvents={model.cEvents}
    onChange={vi.fn()} model={model} onInsertComponent={onInsertComponent} />);
  return onInsertComponent;
};
const fileOf = (obj) => ({ text: async () => (typeof obj === 'string' ? obj : JSON.stringify(obj)) });
const upload = (file) => fireEvent.change(screen.getByLabelText('Add from a saved section'), { target: { files: [file] } });

beforeEach(() => download.mockClear());

describe('saving a section as a component', () => {
  it('downloads the section as a file and says so', () => {
    mount(ae());
    fireEvent.click(screen.getByLabelText('Save section Majors as a file'));
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0][0].name).toBe('Majors');
    expect(download.mock.calls[0][1]).toBe('majors.section.json');
    expect(screen.getByRole('status')).toHaveTextContent(/Saved "Majors" as a file/);
  });
});

describe('adding a saved section', () => {
  it('reviews it first, changing nothing, then adds it with renames', async () => {
    const model = ae();
    const onInsert = mount(model);
    upload(fileOf(extractSectionComponent(model, 'sec_majors')));
    await screen.findByRole('dialog', { name: 'Add a saved section' });
    expect(screen.getByText(/Majors Queue → Majors Queue 2/)).toBeInTheDocument();
    expect(onInsert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Add section'));
    expect(onInsert).toHaveBeenCalledTimes(1);
    const patch = onInsert.mock.calls[0][0];
    expect(patch.sections.at(-1).name).toBe('Majors 2');
    expect(patch.queues.map(q => q.name)).toContain('Majors Queue 2');
  });

  it('cancel leaves everything alone', async () => {
    const model = ae();
    const onInsert = mount(model);
    upload(fileOf(extractSectionComponent(model, 'sec_majors')));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onInsert).not.toHaveBeenCalled();
  });

  it('tells the person when a file is not a saved section, or not readable', async () => {
    mount(ae());
    upload(fileOf({ hello: 'world' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('This file is not a saved section.'));
    upload(fileOf('not json {'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/could not be read/));
  });

  it('lets the person point a connection at their own element, and blocks an unchosen continuation', async () => {
    const model = { name: 'Other', entityTypes: [{ id: 'e1', name: 'Casualty', role: 'customer', count: 0, attrDefs: [] }], queues: [], bEvents: [], cEvents: [], sections: [] };
    const onInsert = mount(model);
    const comp = extractSectionComponent(ae(), 'sec_majors');
    upload(fileOf({ ...comp, links: [...comp.links, { kind: 'event', name: 'Elsewhere', id: 'b_x' }] }));
    await screen.findByRole('dialog');
    expect(screen.getByText('Add section')).toBeDisabled();
    expect(screen.getByText(/Choose where this section continues/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('How to handle Patient'), { target: { value: 'existing:Casualty' } });
    expect(screen.getByText('Add section')).toBeDisabled();   // the event is still unchosen
    expect(onInsert).not.toHaveBeenCalled();
  });

  it('offers neither control when the model cannot be edited', () => {
    const model = ae();
    render(<SectionEditor sections={model.sections} queues={model.queues} entityTypes={model.entityTypes} bEvents={model.bEvents} cEvents={model.cEvents} onChange={vi.fn()} model={model} />);
    expect(screen.queryByLabelText('Add from a saved section')).toBeNull();
  });
});

describe('ready-made sections', () => {
  it('lists the A&E sections, shows source and assumptions, and adds one to an empty model', async () => {
    const model = { name: 'New', entityTypes: [], queues: [], bEvents: [], cEvents: [], sections: [], stateVariables: [], containerTypes: [] };
    const onInsert = mount(model);
    const picker = await screen.findByLabelText('Ready-made sections');
    expect(screen.getByRole('option', { name: 'Majors' })).toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'ae-qeuh-majors' } });
    const dialog = await screen.findByRole('dialog', { name: 'Add a saved section' });
    expect(dialog).toHaveTextContent(/Healthcare Improvement Scotland review/);
    expect(dialog).toHaveTextContent(/Assumed, not validated/);
    fireEvent.click(screen.getByText('Add section'));
    expect(onInsert.mock.calls[0][0].sections[0].name).toBe('Majors');
  });

  it('offers to share a queue the model already has, instead of duplicating it', async () => {
    const { SECTION_LIBRARY } = await import('../../../src/library/sectionComponents.js');
    const model = { name: 'New', entityTypes: [], queues: [], bEvents: [], cEvents: [], sections: [], stateVariables: [], containerTypes: [] };
    const front = SECTION_LIBRARY.find(e => e.id === 'ae-qeuh-front-door').component;
    // the front door brings a copy of "Majors Queue" as a handoff; adding the Majors section next should share it
    const { addSectionComponent } = await import('../../../src/model/sectionComponent.js');
    const first = { ...model, ...addSectionComponent(model, front).patch };
    const onInsert = mount(first);
    fireEvent.change(await screen.findByLabelText('Ready-made sections'), { target: { value: 'ae-qeuh-majors' } });
    await screen.findByText('Already in this model');
    expect(screen.getByLabelText('How to handle Majors Queue already in the model')).toHaveValue('existing');
    fireEvent.click(screen.getByText('Add section'));
    const patch = onInsert.mock.calls[0][0];
    expect(patch.queues.filter(q => q.name.startsWith('Majors Queue'))).toHaveLength(1);
  });
});
