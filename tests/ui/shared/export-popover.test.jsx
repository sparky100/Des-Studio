import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportPopover } from '../../../src/ui/shared/ExportPopover.jsx';
import { ThemeProvider } from '../../../src/ui/shared/ThemeContext.jsx';

// The real workbook path is covered by workbook.test.js and results-export-xlsx tests.
// Here the download boundary is mocked so ExcelJS/JSZip work can't outlive jsdom
// teardown (#630 CI flake: JSZip rejected after the environment was torn down).
const downloadWorkbook = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('../../../src/ui/shared/workbook.js', () => ({ downloadWorkbook }));

const model = { id: 'm1', name: 'Queue Demo' };
const results = {
  summary: { total: 10, served: 9, reneged: 1, avgWait: 1.2, avgSvc: 2.1 },
};

function renderPopover(props = {}) {
  const onClose = vi.fn();
  render(
    <ThemeProvider>
      <ExportPopover model={model} results={results} onClose={onClose} {...props} />
    </ThemeProvider>
  );
  return { onClose };
}

describe('ExportPopover', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:export-popover');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  it('mounts without crashing and lists the core export rows', () => {
    renderPopover();

    expect(screen.getByText(/full model results \(\.json\)/i)).toBeInTheDocument();
    expect(screen.getByText(/results table \(\.csv\)/i)).toBeInTheDocument();
    expect(screen.getByText(/results workbook \(\.xlsx\)/i)).toBeInTheDocument();
  });

  it('calls onClose after triggering a CSV export', () => {
    const { onClose } = renderPopover();

    fireEvent.click(screen.getByText(/results table \(\.csv\)/i));

    expect(onClose).toHaveBeenCalled();
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  });

  it('calls onClose after triggering a JSON export', () => {
    const { onClose } = renderPopover();

    fireEvent.click(screen.getByText(/full model results \(\.json\)/i));

    expect(onClose).toHaveBeenCalled();
  });

  it('calls onClose after triggering an XLSX export', async () => {
    const { onClose } = renderPopover();

    fireEvent.click(screen.getByText(/results workbook \(\.xlsx\)/i));

    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(downloadWorkbook).toHaveBeenCalledTimes(1));
  });

  it('does not render the AI & Reports section when onCreateReport is not provided', () => {
    renderPopover();

    expect(screen.queryByText(/create report/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/llm bundle/i)).not.toBeInTheDocument();
  });

  it('opens the schema reference modal', () => {
    renderPopover();

    fireEvent.click(screen.getByText(/schema reference/i));

    expect(screen.getByRole('dialog', { name: /json export schema reference/i })).toBeInTheDocument();
  });
});

// Regression: React error #185 (maximum update depth) when opening Export near
// the right edge. Real layout reports fractional positions that never settle
// exactly on the value the viewport-clamp asked for, so a measure → setState →
// re-measure loop never terminated.
describe('ExportPopover viewport clamp', () => {
  it('positions once without an update loop when layout reports drifting sub-pixel values', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
    let calls = 0;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      calls++;
      const left = parseFloat(this.style?.left || '0') || 0;
      // Anchor at x=300; each measurement is off by a tiny, changing amount.
      const x = 300 + left + calls * 0.0001;
      return { left: x, right: x + 260, width: 260, top: 0, bottom: 200, height: 200, x, y: 0, toJSON() {} };
    });
    try {
      expect(() => renderPopover()).not.toThrow();
      const menu = screen.getByText(/full model results \(\.json\)/i).closest('div[style*="absolute"]');
      const left = parseFloat(menu.style.left);
      // Right edge pulled inside the 360px viewport (8px margin): 300 + left + 260 <= 352.
      expect(300 + left + 260).toBeLessThanOrEqual(352.01);
      expect(calls).toBeLessThan(10);
    } finally {
      spy.mockRestore();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });
});

describe('ExportPopover on phones', () => {
  it.each([360, 390, 412])('renders as a bottom sheet at %ipx and closes from its backdrop', width => {
    vi.stubGlobal('matchMedia', vi.fn().mockImplementation(query => {
      const m = /max-width:\s*(\d+)px/.exec(query);
      return { matches: m ? width <= Number(m[1]) : false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    }));
    try {
      const { onClose } = renderPopover({ onCreateReport: true });
      const sheet = screen.getByRole('dialog', { name: 'Export' });
      expect(sheet.dataset.layout).toBe('sheet');
      expect(screen.getByText(/results table \(\.csv\)/i)).toBeInTheDocument();
      // A modal opened from the sheet is not hidden underneath it.
      fireEvent.click(screen.getByText(/create report/i));
      expect(screen.queryByRole('dialog', { name: 'Export' })).not.toBeInTheDocument();
      expect(screen.getByText('Generate Report')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Cancel'));
      fireEvent.click(screen.getByTestId('export-sheet-backdrop'));
      expect(onClose).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
