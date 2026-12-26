import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DistPicker } from '../../../src/ui/shared/components.jsx';

// ── Fixtures ─────────────────────────────────────────────────────────────────

const CSV_5_ROWS = `name,duration,count
Alice,5.2,3
Bob,bad_value,2
Carol,8.7,1
Dave,3.1,4
Eve,12.0,5`;

// CSV where >10% rows are non-numeric in the value column
const CSV_MOSTLY_BAD = `val\nbad1\nbad2\nbad3\nbad4\nbad5\nbad6\nbad7\nbad8\nbad9\n5.0`;

// Make a FileReader class whose readAsText fires onload synchronously via microtask
function makeFileReader(content) {
  return class {
    readAsText() {
      queueMicrotask(() => this.onload({ target: { result: content } }));
    }
  };
}

function triggerFileInput(content, fileName = 'test.csv') {
  const fileInput = document.querySelector('input[type="file"]');
  vi.stubGlobal('FileReader', makeFileReader(content));
  const file = new File([content], fileName, { type: 'text/csv' });
  Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
  fireEvent.change(fileInput);
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('DistPicker — CSV import (F2.9)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('the From data family exposes imported-data distributions and the CSV file input', () => {
    render(<DistPicker value={{ dist: 'Exponential', distParams: { mean: '3' } }} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /from data/i })).toBeInTheDocument();
    expect(document.querySelector('input[type="file"][accept=".csv"]')).not.toBeNull();
  });

  it('column picker appears after a CSV file is selected', async () => {
    render(<DistPicker value={{ dist: 'Exponential', distParams: { mean: '3' } }} onChange={vi.fn()} />);

    triggerFileInput(CSV_5_ROWS, 'times.csv');

    await waitFor(() =>
      expect(screen.getByText(/select numeric column/i)).toBeInTheDocument()
    );

    // All three column headers must appear as options in the column selector
    const comboboxes = screen.getAllByRole('combobox');
    const colSelect = comboboxes[comboboxes.length - 1];
    const colOptions = Array.from(colSelect.querySelectorAll('option')).map(o => o.textContent);
    expect(colOptions).toContain('name');
    expect(colOptions).toContain('duration');
    expect(colOptions).toContain('count');
  });

  it('calls onChange with Empirical format and values array after column confirmed', async () => {
    // 1 bad row / 5 = 20% → triggers the skip-rate warning dialog; confirm it.
    const handleChange = vi.fn();
    render(<DistPicker value={{ dist: 'Exponential', distParams: { mean: '3' } }} onChange={handleChange} />);

    triggerFileInput(CSV_5_ROWS, 'data.csv');
    await waitFor(() => expect(screen.getByText(/select numeric column/i)).toBeInTheDocument());

    // Select the 'duration' column (index 1)
    const comboboxes = screen.getAllByRole('combobox');
    const colSelect = comboboxes[comboboxes.length - 1];
    fireEvent.change(colSelect, { target: { value: '1' } });

    fireEvent.click(screen.getByRole('button', { name: /^Import$/ }));

    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(handleChange).toHaveBeenCalledOnce());
    const result = handleChange.mock.calls[0][0];
    expect(result.dist).toBe('Empirical');
    expect(result.sourceFile).toBe('data.csv');
    expect(result.column).toBe('duration');
    // Values array: 4 numeric rows (bad_value is skipped)
    expect(result.distParams.values).toHaveLength(4);
    expect(result.distParams.values).toEqual(expect.arrayContaining([5.2, 8.7, 3.1, 12.0]));
    // CSV file content is NOT stored — only the values array
    expect(result.distParams.values).not.toContain('bad_value');
  });

  it('shows skip-rate warning when >10% of rows are non-numeric', async () => {
    const handleChange = vi.fn();
    render(<DistPicker value={{ dist: 'Exponential', distParams: { mean: '3' } }} onChange={handleChange} />);

    triggerFileInput(CSV_MOSTLY_BAD, 'bad.csv');
    await waitFor(() => expect(screen.getByText(/select numeric column/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Import$/ }));

    expect(await screen.findByText(/skipped/i)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' })); // user cancels the import
    expect(handleChange).not.toHaveBeenCalled();
  });

  it('proceeds without warning when skip rate is ≤10%', async () => {
    const handleChange = vi.fn();
    // 1 bad row out of 10 = 10% — exactly at threshold (≤10% no warning)
    const CSV_10_PCT = `val\n1\n2\n3\n4\n5\n6\n7\n8\n9\nbad`;
    render(<DistPicker value={{ dist: 'Exponential', distParams: { mean: '3' } }} onChange={handleChange} />);

    triggerFileInput(CSV_10_PCT);
    await waitFor(() => expect(screen.getByText(/select numeric column/i)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Import$/ }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(handleChange).toHaveBeenCalledOnce());
    expect(handleChange.mock.calls[0][0].distParams.values).toHaveLength(9);
  });

  it('shows CSV summary after successful import', () => {
    render(
      <DistPicker
        value={{
          dist: 'Empirical',
          distParams: { values: [5.2, 8.7, 3.1, 12.0] },
          sourceFile: 'service_times.csv',
          column: 'duration',
          _csvStats: { count: 4, skipped: 1, min: 3.1, max: 12.0, mean: 7.25 },
        }}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByText(/service_times\.csv/)).toBeInTheDocument();
    expect(screen.getByText(/4 values/)).toBeInTheDocument();
    expect(screen.getByText(/Re-import CSV/i)).toBeInTheDocument();
  });

  it('Cancel button hides the column picker without calling onChange', async () => {
    const handleChange = vi.fn();
    render(<DistPicker value={{ dist: 'Exponential', distParams: { mean: '3' } }} onChange={handleChange} />);

    triggerFileInput(CSV_5_ROWS);
    await waitFor(() => expect(screen.getByText(/select numeric column/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));

    expect(screen.queryByText(/select numeric column/i)).not.toBeInTheDocument();
    expect(handleChange).not.toHaveBeenCalled();
  });
});

describe('DistPicker — piecewise time-varying distributions (F7.5)', () => {
  it('shows a period editor for piecewise distributions and locks period 0 start time', () => {
    const { container } = render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [{ startTime: '0', distribution: { dist: 'Exponential', distParams: { mean: '3' } } }],
          },
        }}
        onChange={vi.fn()}
      />
    );

    expect(screen.getByText('+ Add Period')).toBeInTheDocument();
    expect(container.querySelector('input[type="number"]')).toBeDisabled();
  });

  it('adding a period emits an updated piecewise distribution', () => {
    const handleChange = vi.fn();
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [{ startTime: '0', distribution: { dist: 'Exponential', distParams: { mean: '3' } } }],
          },
        }}
        onChange={handleChange}
      />
    );

    fireEvent.click(screen.getByText('+ Add Period'));

    expect(handleChange).toHaveBeenCalledOnce();
    expect(handleChange.mock.calls[0][0].distParams.periods).toHaveLength(2);
  });

  it('shows inline validation for unsorted periods', () => {
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [
              { startTime: '0', distribution: { dist: 'Fixed', distParams: { value: '1' } } },
              { startTime: '10', distribution: { dist: 'Fixed', distParams: { value: '1' } } },
              { startTime: '5', distribution: { dist: 'Fixed', distParams: { value: '1' } } },
            ],
          },
        }}
        onChange={vi.fn()}
      />
    );

    expect(screen.getByText(/Periods must be sorted by start time/i)).toBeInTheDocument();
  });

  it('renders a cycleLength input that writes back distParams.cycleLength', () => {
    const handleChange = vi.fn();
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [{ startTime: '0', distribution: { dist: 'Exponential', distParams: { mean: '3' } } }],
          },
        }}
        onChange={handleChange}
      />
    );

    const cycleInput = screen.getByPlaceholderText(/blank = no repeat/i);
    fireEvent.change(cycleInput, { target: { value: '10080' } });

    expect(handleChange).toHaveBeenCalledOnce();
    expect(handleChange.mock.calls[0][0].distParams.cycleLength).toBe('10080');
  });

  it('shows an inline warning for a non-positive cycleLength', () => {
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [{ startTime: '0', distribution: { dist: 'Exponential', distParams: { mean: '3' } } }],
            cycleLength: '-5',
          },
        }}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByText(/Cycle length must be a positive number/i)).toBeInTheDocument();
  });

  it('shows an inline warning when a period start time is not less than cycleLength', () => {
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [
              { startTime: '0', distribution: { dist: 'Fixed', distParams: { value: '1' } } },
              { startTime: '960', distribution: { dist: 'Fixed', distParams: { value: '2' } } },
            ],
            cycleLength: '960',
          },
        }}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByText(/Every period's start time must be less than the cycle length/i)).toBeInTheDocument();
  });

  it('shows no cycleLength warnings when blank or valid', () => {
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [{ startTime: '0', distribution: { dist: 'Fixed', distParams: { value: '1' } } }],
          },
        }}
        onChange={vi.fn()}
      />
    );
    expect(screen.queryByText(/Cycle length must be a positive number/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Every period's start time must be less than the cycle length/i)).not.toBeInTheDocument();
  });
});

describe('DistPicker — distribution names stored as an alias (F: audit follow-up)', () => {
  // engine/distributions.js's normalizeDistributionName lets a model store a
  // distribution name in an alias/case-varied form (e.g. "lognormal") and
  // still simulate correctly. Without the same normalization in the
  // picker, an alias-cased dist matched neither DISTRIBUTIONS' canonical
  // keys nor any DIST_GROUPS entry, so it silently fell back to displaying
  // Fixed's own param UI ("value") instead of the real distribution's.
  it('displays the real distribution and its params for a lowercase alias, not Fixed', () => {
    render(
      <DistPicker
        value={{ dist: 'lognormal', distParams: { logMean: '2', logStdDev: '0.5' } }}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByRole('combobox').value).toBe('Lognormal');
    expect(screen.getByRole('spinbutton', { name: 'logMean' })).toHaveValue(2);
    expect(screen.getByRole('spinbutton', { name: 'logStdDev' })).toHaveValue(0.5);
    // Fixed's own param ("value") must not be shown instead.
    expect(screen.queryByRole('spinbutton', { name: 'value' })).not.toBeInTheDocument();
  });

  it('displays the real distribution for a hyphenated alias too', () => {
    render(
      <DistPicker
        value={{ dist: 'log-normal', distParams: { logMean: '1', logStdDev: '0.3' } }}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByRole('combobox').value).toBe('Lognormal');
  });
});

describe('DistPicker — piecewise periods stored in the flat shape', () => {
  // A period's distribution can legitimately be stored two ways: nested
  // ({startTime, distribution:{dist,distParams}} — what this editor itself
  // writes) or flat ({startTime, dist, distParams}, no wrapper — the shape
  // docs/model-schema-for-llm.md documents for AI-generated/imported
  // models, and what engine/distributions.js, engine/validation.js, and
  // engine/sweep-params.js all already tolerate via a `period.distribution
  // || period` fallback). Regression coverage for the editor adopting that
  // same fallback instead of silently defaulting every flat-shaped period
  // to Exponential(mean=1).
  it('shows a flat-shaped period’s real distribution instead of the hardcoded default', () => {
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [
              { startTime: '0', dist: 'Exponential', distParams: { mean: '33' } },
            ],
          },
        }}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByRole('spinbutton', { name: 'mean' })).toHaveValue(33);
  });

  it('renders flat- and nested-shaped periods side by side, each with its own correct value', () => {
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [
              { startTime: '0', dist: 'Exponential', distParams: { mean: '33' } },
              { startTime: '480', distribution: { dist: 'Exponential', distParams: { mean: '20' } } },
            ],
          },
        }}
        onChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    const meanInputs = screen.getAllByRole('spinbutton', { name: 'mean' });
    expect(meanInputs.map(i => i.value)).toEqual(['33', '20']);
  });

  it('editing a flat-shaped period normalizes it to the nested shape with no leftover stale fields', () => {
    const handleChange = vi.fn();
    render(
      <DistPicker
        value={{
          dist: 'Piecewise',
          distParams: {
            periods: [
              { startTime: '0', dist: 'Exponential', distParams: { mean: '33' } },
            ],
          },
        }}
        onChange={handleChange}
      />
    );

    fireEvent.change(screen.getByRole('spinbutton', { name: 'mean' }), { target: { value: '50' } });
    fireEvent.blur(screen.getByRole('spinbutton', { name: 'mean' }));

    expect(handleChange).toHaveBeenCalled();
    const period = handleChange.mock.calls.at(-1)[0].distParams.periods[0];
    expect(period.distribution).toEqual({ dist: 'Exponential', distParams: { mean: '50' } });
    expect(period.dist).toBeUndefined();
    expect(period.distParams).toBeUndefined();
  });
});

describe('DistPicker — Distance distribution (transport time)', () => {
  const queues = [{ id: 'q1', name: 'WarehouseQueue' }, { id: 'q2', name: 'DepotQueue' }];
  const entityTypes = [
    { id: 'S', name: 'Driver', role: 'server', attrDefs: [{ name: 'speed', valueType: 'number' }] },
    { id: 'C', name: 'Package', role: 'customer', attrDefs: [] },
  ];

  it('does not offer Distance as a selectable option when allowDistance is not set', () => {
    render(
      <DistPicker value={{ dist: 'Empirical', distParams: {} }} onChange={vi.fn()} queues={queues} entityTypes={entityTypes} />
    );
    fireEvent.click(screen.getByRole('button', { name: /from data/i }));
    const select = screen.getAllByRole('combobox')[0];
    const options = Array.from(select.querySelectorAll('option')).map(o => o.value);
    expect(options).not.toContain('Distance');
  });

  it('offers Distance and renders its dedicated editor when allowDistance is set', () => {
    render(
      <DistPicker value={{ dist: 'Distance', distParams: {} }} onChange={vi.fn()} allowDistance queues={queues} entityTypes={entityTypes} />
    );
    expect(screen.getByLabelText(/Distance from queue/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Distance to queue/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Distance speed source/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Distance speed attribute/i)).toBeInTheDocument();
  });

  it('the from/to dropdowns list the declared queues', () => {
    render(
      <DistPicker value={{ dist: 'Distance', distParams: {} }} onChange={vi.fn()} allowDistance queues={queues} entityTypes={entityTypes} />
    );
    const fromSelect = screen.getByLabelText(/Distance from queue/i);
    const options = Array.from(fromSelect.querySelectorAll('option')).map(o => o.textContent);
    expect(options).toContain('WarehouseQueue');
    expect(options).toContain('DepotQueue');
  });

  it('the speed attribute dropdown sources from server attrDefs when speedSource is "server"', () => {
    render(
      <DistPicker value={{ dist: 'Distance', distParams: { speedSource: 'server' } }} onChange={vi.fn()} allowDistance queues={queues} entityTypes={entityTypes} />
    );
    const attrSelect = screen.getByLabelText(/Distance speed attribute/i);
    const options = Array.from(attrSelect.querySelectorAll('option')).map(o => o.textContent);
    expect(options).toContain('speed');
  });

  it('choosing a from-queue updates distParams via onChange', () => {
    const handleChange = vi.fn();
    render(
      <DistPicker value={{ dist: 'Distance', distParams: {} }} onChange={handleChange} allowDistance queues={queues} entityTypes={entityTypes} />
    );
    fireEvent.change(screen.getByLabelText(/Distance from queue/i), { target: { value: 'WarehouseQueue' } });
    expect(handleChange).toHaveBeenCalledOnce();
    expect(handleChange.mock.calls[0][0].distParams.from).toBe('WarehouseQueue');
    expect(handleChange.mock.calls[0][0].dist).toBe('Distance');
  });

  it('switching speedSource clears the previously selected speedAttr', () => {
    const handleChange = vi.fn();
    render(
      <DistPicker value={{ dist: 'Distance', distParams: { speedSource: 'server', speedAttr: 'speed' } }} onChange={handleChange} allowDistance queues={queues} entityTypes={entityTypes} />
    );
    fireEvent.change(screen.getByLabelText(/Distance speed source/i), { target: { value: 'entity' } });
    expect(handleChange.mock.calls[0][0].distParams.speedSource).toBe('entity');
    expect(handleChange.mock.calls[0][0].distParams.speedAttr).toBe('');
  });
});

describe('DistPicker — SchedulePattern arrival-rate distribution', () => {
  const emptyRatePattern = { type: 'weekly', mode: 'absolute', periods: [], defaultCapacity: 0 };

  it('is offered in the Time-varying family and renders the weekly grid rate editor', () => {
    render(
      <DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: emptyRatePattern } }} onChange={vi.fn()} />
    );
    expect(screen.getByText(/Default off-window arrivals\/hr/i)).toBeInTheDocument();
    expect(screen.getByText(/Click-drag cells to select/i)).toBeInTheDocument();
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach(d => {
      expect(screen.getByText(d)).toBeInTheDocument();
    });
  });

  it('does not show a mode selector or exception-date UI (v1: absolute-only, exceptions unsupported)', () => {
    render(
      <DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: emptyRatePattern } }} onChange={vi.fn()} />
    );
    expect(screen.queryByText(/Add Exception Date/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Mode:/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /mode/i })).not.toBeInTheDocument();
  });

  it('warns that an epoch is required when none is set', () => {
    render(
      <DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: emptyRatePattern } }} onChange={vi.fn()} />
    );
    expect(screen.getByText(/Requires a Real-world start date/i)).toBeInTheDocument();
  });

  it('does not warn about epoch once one is set', () => {
    render(
      <DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: emptyRatePattern } }} onChange={vi.fn()} epoch="2026-06-01" timeUnit="minutes" />
    );
    expect(screen.queryByText(/Requires a Real-world start date/i)).not.toBeInTheDocument();
  });

  it('drag-selecting a cell and clicking Apply writes a period at the entered arrivals/hr rate', () => {
    const handleChange = vi.fn();
    const { container } = render(
      <DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: emptyRatePattern } }} onChange={handleChange} epoch="2026-06-01" timeUnit="minutes" />
    );
    const rows = container.querySelectorAll('table tbody tr');
    const mondayNineAM = rows[9].querySelectorAll('td')[1]; // hour=9 row, day col 0 = Mon (col 0 is the hour label)
    fireEvent.mouseDown(mondayNineAM);
    fireEvent.mouseUp(mondayNineAM);
    expect(screen.getByText('1 cell selected')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Apply'));
    expect(handleChange).toHaveBeenCalledOnce();
    const written = handleChange.mock.calls[0][0];
    expect(written.dist).toBe('SchedulePattern');
    expect(written.distParams.schedulePattern.periods).toContainEqual(
      expect.objectContaining({ dayOfWeek: 1, start: '09:00', end: '10:00', capacity: 10 })
    );
  });

  it('keeps decimals in the entered rate and shades the cell', () => {
    const handleChange = vi.fn();
    const pattern = { ...emptyRatePattern, periods: [{ dayOfWeek: 2, start: '09:00', end: '10:00', capacity: 8.9 }] };
    const { container } = render(
      <DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: pattern } }} onChange={handleChange} epoch="2026-06-01" timeUnit="minutes" />
    );
    const cells = container.querySelectorAll('table tbody tr')[9].querySelectorAll('td');
    expect(cells[2]).toHaveTextContent('8.9');
    expect(cells[2].style.background).not.toBe('');
    fireEvent.mouseDown(cells[1]);
    fireEvent.mouseUp(cells[1]);
    const rate = screen.getByLabelText('Arrivals per hour');
    fireEvent.change(rate, { target: { value: '0.75' } });
    expect(rate).toBeValid();
    fireEvent.click(screen.getByText('Apply'));
    expect(handleChange.mock.calls[0][0].distParams.schedulePattern.periods).toContainEqual(
      expect.objectContaining({ dayOfWeek: 1, start: '09:00', end: '10:00', capacity: 0.75 })
    );
  });

  it('renders existing period rates in the grid', () => {
    const pattern = { type: 'weekly', mode: 'absolute', defaultCapacity: 0,
      periods: [{ dayOfWeek: 1, start: '09:00', end: '12:00', capacity: 120 }] };
    render(
      <DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: pattern } }} onChange={vi.fn()} epoch="2026-06-01" timeUnit="minutes" />
    );
    expect(screen.getAllByText('120').length).toBeGreaterThanOrEqual(3);
  });

  it('Clear All empties the periods', () => {
    const handleChange = vi.fn();
    const pattern = { type: 'weekly', mode: 'absolute', defaultCapacity: 5,
      periods: [{ dayOfWeek: 1, start: '09:00', end: '12:00', capacity: 120 }] };
    render(
      <DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: pattern } }} onChange={handleChange} epoch="2026-06-01" timeUnit="minutes" />
    );
    fireEvent.click(screen.getByText('Clear All'));
    expect(handleChange.mock.calls[0][0].distParams.schedulePattern.periods).toEqual([]);
  });
});

describe('DistPicker — piecewise periods collapse by default', () => {
  const threePeriods = {
    dist: 'Piecewise',
    distParams: {
      periods: [
        { startTime: '0', distribution: { dist: 'Exponential', distParams: { mean: '20' } } },
        { startTime: '480', dist: 'Exponential', distParams: { mean: '9' } },
        { startTime: '960', distribution: { dist: 'Fixed', distParams: { value: '30' } } },
      ],
    },
  };

  it('shows each period as a one-line summary with no inputs until expanded', () => {
    render(<DistPicker value={threePeriods} onChange={vi.fn()} />);
    expect(screen.queryByRole('spinbutton', { name: 'mean' })).not.toBeInTheDocument();
    expect(screen.getByText('3 periods')).toBeInTheDocument();
    const second = screen.getByRole('button', { name: 'Show period 2' });
    expect(second).toHaveAttribute('aria-expanded', 'false');
    expect(second.textContent).toContain('t=480');
    expect(second.textContent).toContain('Exponential(mean=9)');
    expect(screen.getByRole('button', { name: 'Show period 3' }).textContent).toContain('Fixed(value=30)');
    // Removing still works from the collapsed row.
    expect(screen.getByRole('button', { name: 'Remove piecewise period 2' })).toBeInTheDocument();
  });

  it('expands one period on click and collapses it again', () => {
    render(<DistPicker value={threePeriods} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show period 2' }));
    expect(screen.getAllByRole('spinbutton', { name: 'mean' }).map(i => i.value)).toEqual(['9']);
    fireEvent.click(screen.getByRole('button', { name: 'Hide period 2' }));
    expect(screen.queryByRole('spinbutton', { name: 'mean' })).not.toBeInTheDocument();
  });

  it('Expand all / Collapse all toggle every period', () => {
    render(<DistPicker value={threePeriods} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getAllByRole('button', { name: /^Hide period/ })).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.getAllByRole('button', { name: /^Show period/ })).toHaveLength(3);
  });

  it('a lone period starts open, and a newly added period opens for editing', () => {
    const one = { dist: 'Piecewise', distParams: { periods: [threePeriods.distParams.periods[0]] } };
    const handleChange = vi.fn();
    const { rerender } = render(<DistPicker value={one} onChange={handleChange} />);
    expect(screen.getByRole('spinbutton', { name: 'mean' })).toHaveValue(20);
    fireEvent.click(screen.getByText('+ Add Period'));
    rerender(<DistPicker value={handleChange.mock.calls[0][0]} onChange={handleChange} />);
    expect(screen.getByRole('button', { name: 'Hide period 2' })).toBeInTheDocument();
  });
});

describe('arrivals weekly pattern: quick entry', () => {
  it('fills a week of arrivals per hour from pasted hourly values, decimals kept', () => {
    const onChange = vi.fn();
    render(<DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: { type: 'weekly', mode: 'absolute', defaultCapacity: 0, periods: [] } } }} onChange={onChange} epoch="2026-01-05T00:00:00" />);
    fireEvent.change(screen.getByLabelText('Paste hourly values'), { target: { value: Array.from({ length: 24 }, () => '8.9').join('\n') } });
    fireEvent.click(screen.getByText('Fill from pasted values'));
    const sp = onChange.mock.calls.at(-1)[0].distParams.schedulePattern;
    expect(sp.periods).toHaveLength(7);
    expect(sp.periods[0].capacity).toBe(8.9);
  });
});
