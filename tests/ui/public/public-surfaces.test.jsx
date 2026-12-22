// The public surfaces (ADR-025, ADR-027) — a published model's page and the
// gallery.
//
// These are the surfaces a SIGNED-OUT visitor sees, so the tests care about
// three things above all: that a published model is reachable, that it opens
// on the working Explore surface with its provenance one click away in About,
// and that an unavailable model gives no clue whether it exists.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const published = vi.hoisted(() => ({
  fetchPublishedModel: vi.fn(),
  fetchPublishedModelList: vi.fn(),
  buildPublishedSchedulesMap: vi.fn(() => ({})),
}));

vi.mock('../../../src/db/published.js', async () => {
  const actual = await vi.importActual('../../../src/db/published.js');
  return { ...actual, ...published };
});

import { PublicModelPage, summariseSections } from '../../../src/ui/public/PublicModelPage.jsx';
import { PublicGallery } from '../../../src/ui/public/PublicGallery.jsx';

const modelJson = {
  schemaVersion: 1,
  entityTypes: [
    { id: 'et_srv', name: 'Consultant', role: 'server', count: 3, attrDefs: [] },
    { id: 'et_cust', name: 'Patient', role: 'customer', count: 0, attrDefs: [] },
  ],
  stateVariables: [],
  queues: [{ id: 'q1', name: 'Waiting Room', customerType: 'Patient', discipline: 'FIFO' }],
  bEvents: [
    { id: 'b1', name: 'Patient Arrives', scheduledTime: '0', effect: ['ARRIVE(Patient, Waiting Room)'], schedules: [{ eventId: 'b1', dist: 'Exponential', distParams: { mean: '5' } }] },
    { id: 'b2', name: 'Consultation ends', scheduledTime: '9999', effect: ['COMPLETE()'], schedules: [] },
  ],
  cEvents: [{
    id: 'c1', name: 'Start consultation', priority: 1,
    condition: 'queue(Waiting Room).length > 0 AND idle(Consultant).count > 0',
    effect: ['ASSIGN(Waiting Room, Consultant)'],
    cSchedules: [{ eventId: 'b2', dist: 'Exponential', distParams: { mean: '5' }, useEntityCtx: true }],
  }],
  containerTypes: [],
  distances: [],
  skills: [],
  goals: [],
  dataSources: [],
  sections: [],
  graph: null,
  experimentDefaults: { maxSimTime: 100, warmupPeriod: 0, replications: 3 },
  timeUnit: 'minutes',
  epoch: null,
};

const payload = {
  model_id: 'm1',
  title: 'A&E department, 24 hours',
  summary: 'Queueing model of a 24-hour A&E department.',
  description: 'Models the arrival of patients to an A&E department and their progress through triage, treatment and discharge.',
  category: 'healthcare',
  licence: 'cc-by-4.0',
  cover_image_url: null,
  author: 'A Consultant',
  released_version_id: 'v1',
  released_version: 3,
  release_notes: 'First public release.',
  show_evidence_register: true,
  exposed_params: [{ path: 'entityTypes.et_srv.count' }],
  published_at: '2026-10-01T00:00:00.000Z',
  model: modelJson,
  schedules: [],
  registers: {
    evidence: [
      { id: 'ev1', type: 'data', description: 'Observed triage-to-consultant intervals, Feb–Sep 2026', source: 'Outpatient extract', dateCaptured: '2026-09-30' },
    ],
    assumptions: [
      { id: 'as1', text: 'Weekend arrivals run at 40% of the weekday rate', contested: true, confidence: 0.4 },
    ],
    backingLinks: [
      { id: 'bl1', recordType: 'evidence', recordId: 'ev1', targetType: 'b_event', targetId: 'b1' },
    ],
  },
};

const openAbout = () => fireEvent.click(screen.getByRole('tab', { name: /about this model/i }));

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', window.location.pathname);
  published.fetchPublishedModel.mockResolvedValue(payload);
  published.fetchPublishedModelList.mockResolvedValue([]);
  published.buildPublishedSchedulesMap.mockReturnValue({});
});

describe('PublicModelPage', () => {
  it('shows the published model to a visitor with no account', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('A&E department, 24 hours')).toBeInTheDocument());
    expect(screen.getByText('Queueing model of a 24-hour A&E department.')).toBeInTheDocument();
    expect(screen.getAllByText(/by A Consultant/).length).toBeGreaterThan(0);
  });

  it('opens on Explore with the working simulator before the documentation', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    const explore = await screen.findByRole('tab', { name: /^explore$/i });
    const about = screen.getByRole('tab', { name: /about this model/i });
    expect(explore).toHaveAttribute('aria-selected', 'true');
    expect(about).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('THE MODEL')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /run the simulation/i })).toBeEnabled();
    // Documentation lives in About — not stacked below the model.
    expect(screen.queryByText(/what this model is/i)).not.toBeInTheDocument();
  });

  it('always offers to open the model as a viewer in Flow', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    const link = await screen.findByRole('link', { name: /open as a viewer in flow/i }, { timeout: 5000 });
    expect(link).toHaveAttribute('href', '#model/m1?view=1');
  });

  it('shows a model brief with run basis, key inputs and trust, linking to the register', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    const brief = await screen.findByLabelText('Model brief', {}, { timeout: 5000 });
    expect(within(brief).getByText(/run length 100 minutes/i)).toBeInTheDocument();
    expect(within(brief).getByText(/3 runs · seed 0/)).toBeInTheDocument();
    expect(within(brief).getByText("Number of Consultant:")).toBeInTheDocument();
    expect(within(brief).getByText(/Standard 3/)).toBeInTheDocument();
    fireEvent.click(within(brief).getByRole('button', { name: /see sources and assumptions/i }));
    expect(screen.getByRole('tab', { name: /about this model/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/the register/i)).toBeInTheDocument();
  });

  it('moves the documentation to the About view, one click away', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    expect(screen.getByRole('tab', { name: /about this model/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('WHAT THIS MODEL IS')).toBeInTheDocument();
    // The brief above the tabs summarises the same opening paragraph.
    expect(screen.getAllByText(/Models the arrival of patients/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /run the simulation/i })).not.toBeInTheDocument();
    const exploreAgain = screen.getByRole('tab', { name: /^explore$/i });
    fireEvent.click(exploreAgain);
    expect(screen.getByRole('button', { name: /run the simulation/i })).toBeEnabled();
  });

  it('draws the model as a diagram a visitor can read', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    const diagram = await screen.findByRole('img', { name: /diagram of the model/i });
    expect(diagram.textContent).toMatch(/Waiting Room/);
    // Counted in plain English, singular and plural.
    expect(diagram.getAttribute('aria-label')).toMatch(/1 queue\b/);
    expect(diagram.getAttribute('aria-label')).not.toMatch(/activitys|1 arrivals/);
  });

  it('lets a visitor inspect an element of the model in plain English', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    const picker = await screen.findByLabelText(/inspect a model element/i);
    fireEvent.change(picker, { target: { value: 'queue:q1' } });
    const details = screen.getByRole('region', { name: /queue details: waiting room/i });
    expect(details).toHaveTextContent(/First in, first out/i);
    expect(details).toHaveTextContent(/It serves Patient/i);
    expect(details).toHaveTextContent(/Comes from Patient Arrives/i);
    expect(details).toHaveTextContent(/Goes next to Start consultation/i);
  });

  it('says where the numbers come from in About, without making the score the headline', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    expect(screen.getByText(/where the numbers come from/i)).toBeInTheDocument();
    expect(screen.getByText(/backed by a source you can check/i)).toBeInTheDocument();
  });

  it('does not show a 0% score when no sources have been recorded', async () => {
    published.fetchPublishedModel.mockResolvedValue({ ...payload, registers: { evidence: [], assumptions: [], backingLinks: [] } });
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    expect(screen.queryByText(/backed by a source you can check/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/0%/)).not.toBeInTheDocument();
  });

  it('shows the licence by name, once', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    expect(screen.getByText(/cite this model/i)).toBeInTheDocument();
    expect(screen.queryByText(/cc-by-4\.0/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Creative Commons Attribution 4\.0/)).toHaveLength(1);
  });

  it('explains how the model is organised when it has sections', async () => {
    published.fetchPublishedModel.mockResolvedValue({
      ...payload,
      model: { ...modelJson, sections: [{ id: 's1', name: 'Arrival and waiting', color: '#4A90D9', description: 'Where patients arrive and wait.', memberIds: ['q1', 'b1'] }] },
    });
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    expect(screen.getByText(/how it.s organised/i)).toBeInTheDocument();
    expect(screen.getByText('Where patients arrive and wait.')).toBeInTheDocument();
    expect(screen.getByText('1 queue · 1 arrival or event')).toBeInTheDocument();
  });

  it('leaves out the organisation panel when the model has no sections', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    expect(screen.queryByText(/how it.s organised/i)).not.toBeInTheDocument();
  });

  it('shows the evidence and assumption register in About', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    await waitFor(() => expect(screen.getByText(/the register/i)).toBeInTheDocument());
    expect(screen.getByText(/Observed triage-to-consultant intervals/)).toBeInTheDocument();
    expect(screen.getByText(/Weekend arrivals run at 40%/)).toBeInTheDocument();
    // A contested assumption is flagged, and its contestability is explained.
    expect(screen.getByText(/Contested — reasonable people could disagree/)).toBeInTheDocument();
  });

  it('hides the register when the owner kept it private', async () => {
    published.fetchPublishedModel.mockResolvedValue({ ...payload, registers: null });
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    expect(screen.queryByText(/the register/i)).not.toBeInTheDocument();
  });

  it('gives a citable reference', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await screen.findByRole('tab', { name: /^explore$/i });
    openAbout();
    await waitFor(() => expect(screen.getByText(/cite this model/i)).toBeInTheDocument());
    expect(screen.getByText(/A&E department, 24 hours, release v3/)).toBeInTheDocument();
    expect(screen.getByText(/Published by A Consultant/)).toBeInTheDocument();
  });

  it('says the same thing for a model that does not exist as for one that is not published', async () => {
    published.fetchPublishedModel.mockResolvedValue(null);
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/isn't available/i)).toBeInTheDocument());
    // It must not say WHY — that would let a stranger probe for drafts, and
    // it must not imply the model ever existed either.
    expect(screen.queryByText(/withdrawn/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/private/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/no longer be published/i)).not.toBeInTheDocument();
  });

  it('offers to run the model on Explore', async () => {
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    expect(await screen.findByRole('button', { name: /run the simulation/i }, { timeout: 5000 })).toBeInTheDocument();
  });

  it('opens a shared settings link with its values, without auto-running', async () => {
    window.history.replaceState(null, '', `${window.location.pathname}#/published/m1?p=${encodeURIComponent(JSON.stringify([['entityTypes.et_srv.count', 5]]))}`);
    render(<PublicModelPage modelId="m1" onBack={vi.fn()} />);
    const shared = await screen.findByRole('region', { name: /shared settings/i });
    expect(shared).toHaveTextContent(/5/);
    expect(shared).toHaveTextContent(/standard 3/);
    expect(screen.getByRole('button', { name: /re-run this result/i })).toBeInTheDocument();
  });
});

describe('PublicGallery', () => {
  const row = {
    modelId: 'm1',
    title: 'A&E department, 24 hours',
    summary: 'Queueing model of a 24-hour A&E department.',
    category: 'healthcare',
    licence: 'cc-by-4.0',
    coverImageUrl: null,
    author: 'A Consultant',
    publishedAt: '2026-10-01T00:00:00.000Z',
  };

  it('lists published models', async () => {
    published.fetchPublishedModelList.mockResolvedValue([row]);
    render(<PublicGallery onBack={vi.fn()} onOpenModel={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('A&E department, 24 hours')).toBeInTheDocument());
    expect(screen.getByText(/by A Consultant/)).toBeInTheDocument();
  });

  it('opens a model when its card is clicked', async () => {
    published.fetchPublishedModelList.mockResolvedValue([row]);
    const onOpenModel = vi.fn();
    render(<PublicGallery onBack={vi.fn()} onOpenModel={onOpenModel} />);
    await waitFor(() => expect(screen.getByText('A&E department, 24 hours')).toBeInTheDocument());
    fireEvent.click(screen.getByText('A&E department, 24 hours'));
    expect(onOpenModel).toHaveBeenCalledWith('m1');
  });

  it('filters by category', async () => {
    published.fetchPublishedModelList.mockResolvedValue([row]);
    render(<PublicGallery onBack={vi.fn()} onOpenModel={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('A&E department, 24 hours')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/filter by category/i), { target: { value: 'healthcare' } });
    await waitFor(() => expect(published.fetchPublishedModelList).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'healthcare' })
    ));
  });

  it('searches', async () => {
    published.fetchPublishedModelList.mockResolvedValue([]);
    render(<PublicGallery onBack={vi.fn()} onOpenModel={vi.fn()} />);
    await waitFor(() => expect(published.fetchPublishedModelList).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText(/search published models/i), { target: { value: 'warehouse' } });
    fireEvent.click(screen.getByRole('button', { name: /^search$/i }));
    await waitFor(() => expect(published.fetchPublishedModelList).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'warehouse' })
    ));
  });

  it('says so when nothing has been published', async () => {
    published.fetchPublishedModelList.mockResolvedValue([]);
    render(<PublicGallery onBack={vi.fn()} onOpenModel={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/nothing published here yet/i)).toBeInTheDocument());
  });
});

describe('summariseSections', () => {
  it('counts a section\'s members by kind and passes its description through', () => {
    const out = summariseSections({
      queues: [{ id: 'q1' }, { id: 'q2' }], cEvents: [{ id: 'c1' }], bEvents: [{ id: 'b1' }], entityTypes: [{ id: 'et1' }],
      sections: [{ id: 's', name: 'Intake', description: 'd', memberIds: ['q1', 'q2', 'c1', 'et1', 'unknown'] }],
    });
    expect(out).toEqual([{ id: 's', name: 'Intake', color: undefined, description: 'd', counts: '2 queues · 1 activity · 1 resource type' }]);
  });

  it('ignores unnamed sections and a missing list', () => {
    expect(summariseSections({ sections: [{ id: 'x', memberIds: [] }] })).toEqual([]);
    expect(summariseSections(undefined)).toEqual([]);
  });
});
