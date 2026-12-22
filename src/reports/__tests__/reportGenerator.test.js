import { describe, test, expect, vi, beforeEach } from 'vitest';

vi.mock('../../llm/apiClient.js', () => ({
  callLLMOnce: vi.fn(),
}));

import { generateReport, buildModelDefinitionHtml } from '../reportGenerator.js';
import { callLLMOnce } from '../../llm/apiClient.js';

const minimalModel = {
  name: 'Test Clinic',
  description: 'A simple test model.',
  entityTypes: [
    { id: 'e1', name: 'Patient', role: 'customer' },
    { id: 'e2', name: 'Doctor', role: 'server', count: 2 },
  ],
  queues: [{ id: 'q1', name: 'Waiting Room', discipline: 'FIFO' }],
  bEvents: [],
  cEvents: [],
  goals: [],
};

const minimalResults = {
  summary: {
    total: 200,
    served: 195,
    reneged: 5,
    avgWait: 3.2,
    avgSvc: 5.0,
    avgSojourn: 8.2,
    avgWIP: 2.1,
    outcomes: {
      'route-exit:triage': { routeId: 'route-exit:triage', routeLabel: 'Exit', status: 'completed', endedBy: 'direct-routing', count: 12 },
    },
  },
  aggregateStats: {},
  waitDist: {},
};

const experimentConfig = {
  warmupPeriod: 50,
  maxSimTime: 500,
  replications: 1,
  seed: 12345,
};

const runMeta = {
  runId: 'run-001',
  runLabel: 'Test Run 1',
  engineVersion: '1.0',
  seed: 12345,
  prnAlgorithm: 'mulberry32',
  runTimestamp: '2025-05-17T10:00:00.000Z',
};

describe('generateReport', () => {
  test('creates an anonymous report without contacting an AI provider', async () => {
    vi.clearAllMocks();
    const report = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta, { includeAi: false });
    expect(report).toContain('Test Clinic');
    expect(report).toContain('195');
    expect(callLLMOnce).not.toHaveBeenCalled();
  });

  test('shows the actual wait distribution per queue from raw values', async () => {
    const results = {
      ...minimalResults,
      waitDist: {
        'Waiting Room': { n: 4, mean: 2.5, p50: 2, p90: 4, p95: 4.5, p99: 5, values: [0.5, 1.5, 2.5, 5] },
      },
    };
    const html = await generateReport(minimalModel, results, experimentConfig, runMeta, { includeAi: false });
    expect(html).toContain('Waiting Room wait distribution (minutes)');
    expect(html).toContain('Median (p50)');
    expect(html).toContain('>p90<');
    expect(html).toContain('Actual wait distributions');
  });

  test('falls back to percentile bars when only summary percentiles survive (trimmed baseline)', async () => {
    const results = {
      ...minimalResults,
      waitDist: {
        'Waiting Room': { n: 200, mean: 2.5, p50: 2, p90: 4, p95: 4.5, p99: 5 },
      },
    };
    const html = await generateReport(minimalModel, results, experimentConfig, runMeta, { includeAi: false });
    expect(html).toContain('Waiting Room wait distribution (minutes)');
    expect(html).toContain('p50 (median)');
    expect(html).toContain('4.5');
  });

  test('drops the replication confidence intervals section when showConfidenceIntervals is false', async () => {
    const results = {
      ...minimalResults,
      aggregateStats: { 'summary.served': { n: 30, mean: 199, lower: 195, upper: 203 } },
    };
    const withCi = await generateReport(minimalModel, results, experimentConfig, runMeta, { includeAi: false });
    expect(withCi).toContain('Replication Confidence Intervals (95%)');

    const withoutCi = await generateReport(minimalModel, results, experimentConfig, runMeta, {
      includeAi: false, showConfidenceIntervals: false,
    });
    expect(withoutCi).not.toContain('Replication Confidence Intervals');
    expect(withoutCi).not.toContain('95% confidence intervals are shown in the results');
  });

  test('markdown report includes wait percentiles and can drop confidence intervals', async () => {
    const results = {
      ...minimalResults,
      waitDist: {
        'Waiting Room': { n: 4, mean: 2.5, p50: 2, p90: 4, p95: 4.5, p99: 5, values: [0.5, 1.5, 2.5, 5] },
      },
      aggregateStats: { 'summary.served': { n: 30, mean: 199, lower: 195, upper: 203 } },
    };
    const md = await generateReport(minimalModel, results, experimentConfig, runMeta, {
      includeAi: false, format: 'markdown', showConfidenceIntervals: false,
    });
    expect(md).toContain('Median p50 (minutes)');
    expect(md).toContain('Waiting Room');
    expect(md).not.toContain('Statistical Confidence Analysis');
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('returns a non-empty HTML string', async () => {
    callLLMOnce.mockResolvedValue('Test description for the model.');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    expect(typeof html).toBe('string');
    expect(html.length).toBeGreaterThan(0);
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<html');
    expect(html).toContain('</html>');
  });

  test('includes expected section headings', async () => {
    callLLMOnce.mockResolvedValue('A model description.');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    expect(html).toContain('Test Clinic');
    expect(html).toContain('Executive Summary');
    expect(html).toContain('Scope &amp; Methodology');
    expect(html).toContain('Simulation Results');
    expect(html).toContain('Recommendations');
    expect(html).toContain('Appendix');
    expect(html).toContain('Experiment Configuration'); // default type is 'technical'
  });

  test('still returns HTML when callLLMOnce throws (graceful fallback)', async () => {
    callLLMOnce.mockRejectedValue(new Error('LLM unavailable'));

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    expect(typeof html).toBe('string');
    expect(html).toContain('Executive Summary');
    expect(html).toContain('<!DOCTYPE html>');
  });

  test('works with empty model and results', async () => {
    callLLMOnce.mockResolvedValue('');

    const html = await generateReport({}, {}, {}, {});

    expect(typeof html).toBe('string');
    expect(html.length).toBeGreaterThan(0);
    expect(html).toContain('<!DOCTYPE html>');
  });

  test('includes run metadata in the output', async () => {
    callLLMOnce.mockResolvedValue('');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    expect(html).toContain('Test Run 1');
  });

  test('includes KPI values from results', async () => {
    callLLMOnce.mockResolvedValue('');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    expect(html).toContain('195');  // served
    expect(html).toContain('3.2'); // avgWait (1 dp)
  });

  test('includes journey outcome breakdowns', async () => {
    callLLMOnce.mockResolvedValue('');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    expect(html).toContain('Journey outcomes');
    expect(html).toContain('Exit');
    // Contract change: the outcomes table shows the user-facing route label
    // only — internal engine identifiers such as endedBy ('direct-routing')
    // are no longer leaked into the report (HTML and Markdown renderers agree).
    expect(html).not.toContain('direct-routing');
  });

  test('includes a queue balking/blocking table when perQueue has rejections (HTML)', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithRejections = { ...minimalResults, perQueue: { 'Waiting Room': { balkCount: 7, blockingCount: 2 } } };

    const html = await generateReport(minimalModel, resultsWithRejections, experimentConfig, runMeta);

    expect(html).toContain('Queue balking / blocking');
    expect(html).toContain('Waiting Room');
    expect(html).toContain('7');
    expect(html).toContain('2');
  });

  test('omits the balking/blocking table when no queue has any rejections (HTML)', async () => {
    callLLMOnce.mockResolvedValue('');
    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);
    expect(html).not.toContain('Queue balking / blocking');
  });

  test('includes per-skill utilisation rows when perResource has skillUtil (HTML)', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithSkill = { ...minimalResults, summary: { ...minimalResults.summary, perResource: { Doctor: { total: 2, utilisation: 0.6, skillUtil: { Surgery: 0.4 } } } } };

    const html = await generateReport(minimalModel, resultsWithSkill, experimentConfig, runMeta);

    expect(html).toContain('Per-skill utilisation');
    expect(html).toContain('Doctor (Surgery)');
    expect(html).toContain('40%');
  });

  test('includes a Balked KPI in the Executive Summary and Summary Statistics tables (HTML)', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithBalked = { ...minimalResults, summary: { ...minimalResults.summary, balked: 7 } };

    const html = await generateReport(minimalModel, resultsWithBalked, experimentConfig, runMeta);

    expect(html).toContain('Balked (left without joining)');
    expect(html).toContain('7');
  });

  test('includes container levels when summary has containerLevels (HTML)', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithContainer = { ...minimalResults, summary: { ...minimalResults.summary, containerLevels: { Tank: { min: 0, max: 100, avg: 42, final: 60 } } } };

    const html = await generateReport(minimalModel, resultsWithContainer, experimentConfig, runMeta);

    expect(html).toContain('Container levels');
    expect(html).toContain('Tank');
  });

  test('includes activity throughput when summary has activityCounts (HTML)', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithActivity = { ...minimalResults, summary: { ...minimalResults.summary, activityCounts: { repair: { name: 'Repair Job', count: 4 } } } };

    const html = await generateReport(minimalModel, resultsWithActivity, experimentConfig, runMeta);

    expect(html).toContain('Activity throughput');
    expect(html).toContain('Repair Job');
  });

  test('includes preemptions when summary has preemptCounts (HTML)', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithPreempt = { ...minimalResults, summary: { ...minimalResults.summary, preemptCounts: { RepairJob: { total: 4, byReason: { PREEMPT: 3, FAILURE: 1 } } } } };

    const html = await generateReport(minimalModel, resultsWithPreempt, experimentConfig, runMeta);

    expect(html).toContain('Preemptions');
    expect(html).toContain('RepairJob');
    expect(html).toContain('3 PREEMPT, 1 FAILURE');
  });

  test('includes entity types in appendix', async () => {
    callLLMOnce.mockResolvedValue('');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    expect(html).toContain('Patient');
    expect(html).toContain('Doctor');
  });

  test('includes model diagram when imageDataUrl provided', async () => {
    callLLMOnce.mockResolvedValue('');
    const fakeImg = 'data:image/png;base64,ABC123';

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta, fakeImg);

    expect(html).toContain('Model Diagram');
    expect(html).toContain(fakeImg);
  });

  test('omits model diagram section when no imageDataUrl', async () => {
    callLLMOnce.mockResolvedValue('');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta, null);

    expect(html).not.toContain('Model Diagram');
  });

  test('includes SVG wait/service chart for single-stage models', async () => {
    callLLMOnce.mockResolvedValue('');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    // Contract change: for a single-stage model the overall chart is titled
    // "Wait & Service Time Metrics" (a lone stage is not a journey breakdown);
    // the per-stage "Journey Time Breakdown by Stage" title is reserved for
    // multi-stage models (covered below).
    expect(html).toContain('<svg');
    expect(html).toContain('Wait &amp; Service Time Metrics');
  });

  test('includes per-stage Journey Time Breakdown chart for multi-stage models', async () => {
    callLLMOnce.mockResolvedValue('');
    const multiStageModel = {
      ...minimalModel,
      queues: [
        { id: 'q1', name: 'Waiting Room', discipline: 'FIFO' },
        { id: 'q2', name: 'Treatment', discipline: 'FIFO' },
      ],
    };
    const multiStageResults = {
      ...minimalResults,
      waitDist: {
        'Waiting Room': { n: 50, mean: 3.2 },
        'Treatment':    { n: 48, mean: 1.1 },
      },
      entitySummary: [
        {
          status: 'done',
          stages: [
            { queueName: 'Waiting Room', stageService: 5.0 },
            { queueName: 'Treatment',    stageService: 12.0 },
          ],
        },
      ],
    };

    const html = await generateReport(multiStageModel, multiStageResults, experimentConfig, runMeta);

    expect(html).toContain('<svg');
    expect(html).toContain('Journey Time Breakdown by Stage');
  });

  test('includes resource utilisation chart when perResource data present', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithUtil = {
      ...minimalResults,
      summary: {
        ...minimalResults.summary,
        perResource: {
          Doctor: { total: 2, utilisation: 0.72 },
        },
      },
    };

    const html = await generateReport(minimalModel, resultsWithUtil, experimentConfig, runMeta);

    expect(html).toContain('Resource Utilisation');
    expect(html).toContain('Doctor');
    expect(html).toContain('72%');
  });

  test('includes queue wait chart when waitDist data present', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithWait = {
      ...minimalResults,
      waitDist: {
        'Waiting Room': { n: 50, mean: 3.2, p50: 2.8, p90: 6.1, p95: 7.4, p99: 9.0 },
      },
    };

    const html = await generateReport(minimalModel, resultsWithWait, experimentConfig, runMeta);

    // Contract change: the wait-time section reports the mean wait per queue
    // (section "Queue wait-time distributions", chart "Average Queue Wait
    // Time") rather than the old per-percentile "Queue Wait-Time Distribution"
    // chart — the Markdown renderer ("Queue Wait Times", mean-only) agrees.
    expect(html).toContain('Queue wait-time distributions');
    expect(html).toContain('Average Queue Wait Time');
    expect(html).toContain('Waiting Room');
  });

  test('title element contains model name', async () => {
    callLLMOnce.mockResolvedValue('');

    const html = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta);

    expect(html).toContain('<title>');
    expect(html).toContain('Test Clinic');
  });

  test('reports per-run average counts (not pooled totals) for batch runs', async () => {
    callLLMOnce.mockResolvedValue('');
    // Pooled totals across 4 replications would be served=780/reneged=20; the
    // report must show the per-run average (195/5) sourced from aggregateStats.
    const batchResults = {
      ...minimalResults,
      summary: { ...minimalResults.summary, served: 780, reneged: 20 },
      aggregateStats: {
        'summary.served':  { n: 4, mean: 195, lower: 190, upper: 200 },
        'summary.reneged': { n: 4, mean: 5,   lower: 3,   upper: 7 },
      },
    };
    const batchConfig = { ...experimentConfig, replications: 4 };

    const html = await generateReport(minimalModel, batchResults, batchConfig, runMeta, {
      aggregateStats: batchResults.aggregateStats,
    });

    expect(html).toContain('195');
    expect(html).not.toContain('780');
    expect(html).not.toContain('20</div>');
  });

  test('formats percentage figures as whole integers', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithRatio = {
      ...minimalResults,
      summary: { ...minimalResults.summary, servedRatio: 0.8523 },
    };

    const html = await generateReport(minimalModel, resultsWithRatio, experimentConfig, runMeta);

    expect(html).toContain('85%');
    expect(html).not.toMatch(/85\.\d%/);
  });
});

describe('generateReport — markdown format', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('includes a Queue Balking / Blocking section when perQueue has rejections', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithRejections = { ...minimalResults, perQueue: { 'Waiting Room': { balkCount: 7, blockingCount: 2 } } };

    const md = await generateReport(minimalModel, resultsWithRejections, experimentConfig, runMeta, { format: 'markdown' });

    expect(md).toContain('### Queue Balking / Blocking');
    expect(md).toContain('Waiting Room');
    expect(md).toContain('7');
  });

  test('omits the Queue Balking / Blocking section when no queue has any rejections', async () => {
    callLLMOnce.mockResolvedValue('');
    const md = await generateReport(minimalModel, minimalResults, experimentConfig, runMeta, { format: 'markdown' });
    expect(md).not.toContain('Queue Balking / Blocking');
  });

  test('includes a Per-skill Utilisation subsection when perResource has skillUtil (previously HTML-only)', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithSkill = { ...minimalResults, summary: { ...minimalResults.summary, perResource: { Doctor: { total: 2, utilisation: 0.6, skillUtil: { Surgery: 0.4 } } } } };

    const md = await generateReport(minimalModel, resultsWithSkill, experimentConfig, runMeta, { format: 'markdown' });

    expect(md).toContain('#### Per-skill Utilisation');
    expect(md).toContain('Doctor (Surgery)');
    expect(md).toContain('40%');
  });

  test('includes Container Levels when summary has containerLevels', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithContainer = { ...minimalResults, summary: { ...minimalResults.summary, containerLevels: { Tank: { min: 0, max: 100, avg: 42, final: 60 } } } };

    const md = await generateReport(minimalModel, resultsWithContainer, experimentConfig, runMeta, { format: 'markdown' });

    expect(md).toContain('### Container Levels');
    expect(md).toContain('Tank');
  });

  test('includes Activity Throughput when summary has activityCounts', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithActivity = { ...minimalResults, summary: { ...minimalResults.summary, activityCounts: { repair: { name: 'Repair Job', count: 4 } } } };

    const md = await generateReport(minimalModel, resultsWithActivity, experimentConfig, runMeta, { format: 'markdown' });

    expect(md).toContain('### Activity Throughput');
    expect(md).toContain('Repair Job');
  });

  test('includes Preemptions when summary has preemptCounts', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithPreempt = { ...minimalResults, summary: { ...minimalResults.summary, preemptCounts: { RepairJob: { total: 4, byReason: { PREEMPT: 3, FAILURE: 1 } } } } };

    const md = await generateReport(minimalModel, resultsWithPreempt, experimentConfig, runMeta, { format: 'markdown' });

    expect(md).toContain('### Preemptions');
    expect(md).toContain('RepairJob');
    expect(md).toContain('3 PREEMPT, 1 FAILURE');
  });

  test('includes a balked KPI row in Key Results', async () => {
    callLLMOnce.mockResolvedValue('');
    const resultsWithBalked = { ...minimalResults, summary: { ...minimalResults.summary, balked: 7 } };

    const md = await generateReport(minimalModel, resultsWithBalked, experimentConfig, runMeta, { format: 'markdown' });

    expect(md).toMatch(/balked.*\|.*7/i);
  });
});

describe('buildModelDefinitionHtml', () => {
  test('extracts server name from ASSIGN effect in C-event when serverType is not set', () => {
    const model = {
      name: 'Test',
      entityTypes: [
        { id: 'e1', name: 'Customer', role: 'customer' },
        { id: 'e2', name: 'Engineer', role: 'server', count: 1 },
      ],
      queues: [{ id: 'q1', name: 'Service Queue', discipline: 'FIFO' }],
      bEvents: [],
      cEvents: [
        { id: 'c1', name: 'Do Work', effect: ['ASSIGN(Service Queue, Engineer)'], priority: 1, cSchedules: [{ dist: 'Fixed', distParams: { value: '10' } }] },
        { id: 'c2', name: 'Paperwork', effect: ['DELAY(Paperwork Queue)'], priority: 2, cSchedules: [{ dist: 'Fixed', distParams: { value: '5' } }] },
      ],
    };
    const html = buildModelDefinitionHtml(model);
    expect(html).toContain('Do Work');
    expect(html).toContain('Engineer');
    expect(html).toContain('Paperwork');
  });

  test('renders a Description column for containers, B-events, C-events, and goals', () => {
    const model = {
      name: 'Test',
      entityTypes: [{ id: 'e1', name: 'Customer', role: 'customer' }],
      queues: [{ id: 'q1', name: 'Queue', discipline: 'FIFO' }],
      containerTypes: [{ id: 'Fuel', capacity: 100, initialLevel: 50, description: 'Fuel reserve tank' }],
      bEvents: [{ id: 'b1', name: 'Arrival', effect: 'ARRIVE(Customer, Queue)', description: 'Customers arrive here' }],
      cEvents: [{ id: 'c1', name: 'Assign', effect: 'ASSIGN(Queue, Server)', condition: '', priority: 1, cSchedules: [], description: 'Hands out a server' }],
      goals: [{ label: 'Wait under 5', metric: 'avgWait', operator: '<', target: 5, description: 'Customer-facing target' }],
    };
    const html = buildModelDefinitionHtml(model);
    expect(html).toContain('Fuel reserve tank');
    expect(html).toContain('Customers arrive here');
    expect(html).toContain('Hands out a server');
    expect(html).toContain('Customer-facing target');
  });

  test('renders an Effect column and a Type classification for C-events', () => {
    const model = {
      name: 'Test',
      entityTypes: [{ id: 'e1', name: 'Customer', role: 'customer' }, { id: 'e2', name: 'Staff', role: 'server', count: 2 }],
      queues: [{ id: 'q1', name: 'Queue', discipline: 'FIFO' }],
      bEvents: [],
      cEvents: [
        { id: 'c1', name: 'Repair', effect: 'DELAY(Repair Queue)', cSchedules: [{ dist: 'Fixed', distParams: { value: '5' } }] },
        { id: 'c2', name: 'Preempt Trigger', effect: 'PREEMPT(Staff, PRIORITY(taskPriority))', condition: 'queue(Queue).length > 0', cSchedules: [] },
        { id: 'c3', name: 'Serve', effect: 'ASSIGN(Queue, Staff)', cSchedules: [{ dist: 'Fixed', distParams: { value: '3' } }] },
        { id: 'c4', name: 'Condition Only', effect: '', condition: 'idle(Staff).count > 0', cSchedules: [] },
      ],
    };
    const html = buildModelDefinitionHtml(model);
    expect(html).toContain('DELAY(Repair Queue)');
    expect(html).toContain('PREEMPT(Staff, PRIORITY(taskPriority))');
    expect(html).toContain('ASSIGN(Queue, Staff)');
    expect(html).toContain('>Delay<');
    expect(html).toContain('>Preempt<');
    expect(html).toContain('>Service<');
    expect(html).toContain('>Condition<');
  });

  test('renders routing info for a B-event with probabilisticRouting/routing/defaultQueueName/loopConfig, and "—" when none', () => {
    const model = {
      name: 'Test',
      entityTypes: [{ id: 'e1', name: 'Customer', role: 'customer' }],
      queues: [{ id: 'q1', name: 'A', discipline: 'FIFO' }, { id: 'q2', name: 'B', discipline: 'FIFO' }],
      bEvents: [
        {
          id: 'b1', name: 'Routed Release', effect: 'RELEASE(Server)',
          probabilisticRouting: [{ probability: 60, queueName: 'A' }, { probability: 40, queueName: 'B' }],
          defaultQueueName: 'A',
          loopConfig: { exitQueueName: 'B' },
        },
        { id: 'b2', name: 'Plain Release', effect: 'RELEASE(Server)' },
      ],
      cEvents: [],
    };
    const html = buildModelDefinitionHtml(model);
    expect(html).toContain('60% → A');
    expect(html).toContain('40% → B');
    expect(html).toContain('default → A');
    expect(html).toContain('loop exit → B');
    // The plain-release row (no routing fields at all) still shows a dash,
    // not an empty cell — confirms fmtRouting's fallback path.
    const plainRow = html.slice(html.indexOf('Plain Release'));
    expect(plainRow.slice(0, 400)).toContain('—');
  });

  test('printSection colWidths param emits <col style="width:..."> and table-layout:fixed', () => {
    const model = {
      name: 'Test',
      entityTypes: [{ id: 'e1', name: 'Customer', role: 'customer' }],
      queues: [{ id: 'q1', name: 'Queue', discipline: 'FIFO' }],
      bEvents: [{ id: 'b1', name: 'Arrival', effect: 'ARRIVE(Customer, Queue)' }],
      cEvents: [],
    };
    const html = buildModelDefinitionHtml(model);
    expect(html).toContain('<col style="width:90px">');
    expect(html).toContain('<col style="width:110px">');
    expect(html).toContain('table-layout:fixed');
  });
});
