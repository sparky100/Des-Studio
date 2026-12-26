import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WEEKLY_PATTERN_LIBRARY } from '../../../src/library/weeklyPatterns.js';
import { scalePattern } from '../../../src/ui/editors/weeklyPatternTools.js';
import { WeeklyPatternEditor } from '../../../src/ui/editors/WeeklyPatternEditor.jsx';
import { DistPicker } from '../../../src/ui/shared/components.jsx';

const find = (id) => WEEKLY_PATTERN_LIBRARY.find(e => e.id === id);

describe('shipped weekly pattern library', () => {
  it('has the A&E arrivals and five staffing groups, each with source and assumptions', () => {
    expect(WEEKLY_PATTERN_LIBRARY.filter(e => e.kind === 'arrivals')).toHaveLength(1);
    expect(WEEKLY_PATTERN_LIBRARY.filter(e => e.kind === 'staff')).toHaveLength(5);
    for (const e of WEEKLY_PATTERN_LIBRARY) {
      expect(e.source).toBeTruthy();
      expect(e.assumptions).toBeTruthy();
      expect(e.periods.length).toBeGreaterThan(0);
    }
  });

  it('has valid periods: days 1-7, start before end, no overlaps, whole staff numbers', () => {
    for (const e of WEEKLY_PATTERN_LIBRARY) {
      const byDay = {};
      for (const p of e.periods) {
        expect(p.dayOfWeek).toBeGreaterThanOrEqual(1);
        expect(p.dayOfWeek).toBeLessThanOrEqual(7);
        const s = parseInt(p.start, 10) * 60 + parseInt(p.start.slice(3), 10);
        const en = parseInt(p.end, 10) * 60 + parseInt(p.end.slice(3), 10);
        expect(s).toBeLessThan(en);
        (byDay[p.dayOfWeek] ||= []).push([s, en]);
        if (e.kind === 'staff') expect(Number.isInteger(p.capacity)).toBe(true);
      }
      for (const spans of Object.values(byDay)) {
        spans.sort((a, b) => a[0] - b[0]);
        for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBeGreaterThanOrEqual(spans[i - 1][1]);
      }
    }
  });

  it('scales staff to whole people and arrivals to two decimals', () => {
    const staff = scalePattern(find('ae-staff-doctor'), 1.5, true);
    expect(staff.periods.every(p => Number.isInteger(p.capacity))).toBe(true);
    const arr = scalePattern(find('ae-arrivals-qeuh'), 1.1, false);
    expect(arr.periods.some(p => !Number.isInteger(p.capacity))).toBe(true);
    expect(scalePattern(find('ae-arrivals-qeuh'), 'x', false).periods).toEqual(scalePattern(find('ae-arrivals-qeuh'), 1, false).periods);
  });

  it('staffing editor: shows source and assumptions, then replaces the grid', () => {
    const onChange = vi.fn();
    render(<WeeklyPatternEditor pattern={{ type: 'weekly', mode: 'multiplier', baseCapacity: 6, defaultCapacity: 0, periods: [], exceptions: [] }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Starting pattern'), { target: { value: 'ae-staff-doctor' } });
    expect(screen.getByText(/Every number and shift time is an assumption/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Use pattern'));
    const out = onChange.mock.calls.at(-1)[0];
    expect(out.mode).toBe('absolute');
    expect(out.baseCapacity).toBeUndefined();
    expect(out.periods.length).toBeGreaterThan(20);
  });

  it('arrivals editor: applies the A&E arrivals scaled by 1.2', () => {
    const onChange = vi.fn();
    render(<DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: { type: 'weekly', mode: 'absolute', defaultCapacity: 0, periods: [] } } }} onChange={onChange} epoch="2026-01-05T00:00:00" />);
    expect(screen.queryByRole('option', { name: /doctors/i })).toBeNull();
    fireEvent.change(screen.getByLabelText('Starting pattern'), { target: { value: 'ae-arrivals-qeuh' } });
    fireEvent.change(screen.getByLabelText('Scale pattern by'), { target: { value: '1.2' } });
    fireEvent.click(screen.getByText('Use pattern'));
    const sp = onChange.mock.calls.at(-1)[0].distParams.schedulePattern;
    expect(sp.periods[0].capacity).toBe(9.6);
  });
});
