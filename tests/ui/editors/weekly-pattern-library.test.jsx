import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WEEKLY_PATTERN_LIBRARY } from '../../../src/library/weeklyPatterns.js';
import { scalePattern } from '../../../src/ui/editors/weeklyPatternTools.js';
import { WeeklyPatternEditor } from '../../../src/ui/editors/WeeklyPatternEditor.jsx';
import { DistPicker } from '../../../src/ui/shared/components.jsx';

const find = (id) => WEEKLY_PATTERN_LIBRARY.find(e => e.id === id);

describe('shipped weekly pattern library', () => {
  it('has four generic arrivals shapes and four generic staffing shapes, none tied to a real place', () => {
    expect(WEEKLY_PATTERN_LIBRARY.filter(e => e.kind === 'arrivals')).toHaveLength(4);
    expect(WEEKLY_PATTERN_LIBRARY.filter(e => e.kind === 'staff')).toHaveLength(4);
    const ids = WEEKLY_PATTERN_LIBRARY.map(e => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of WEEKLY_PATTERN_LIBRARY) {
      expect(e.source).toBe('');
      expect(e.assumptions).toMatch(/Placeholder numbers?/);
      expect(e.periods.length).toBeGreaterThan(0);
      expect(JSON.stringify(e)).not.toMatch(/A&E|QEUH|Glasgow|hospital|Scotland|triage/i);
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
    const staff = scalePattern(find('staff-three-shift'), 1.5, true);
    expect(staff.periods.every(p => Number.isInteger(p.capacity))).toBe(true);
    const arr = scalePattern(find('arrivals-busy-days'), 1.1, false);
    expect(arr.periods.some(p => !Number.isInteger(p.capacity))).toBe(true);
    expect(scalePattern(find('arrivals-busy-days'), 'x', false).periods).toEqual(scalePattern(find('arrivals-busy-days'), 1, false).periods);
  });

  it('staffing editor: shows the assumptions, then replaces the grid', () => {
    const onChange = vi.fn();
    render(<WeeklyPatternEditor pattern={{ type: 'weekly', mode: 'multiplier', baseCapacity: 6, defaultCapacity: 0, periods: [], exceptions: [] }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Starting pattern'), { target: { value: 'staff-three-shift' } });
    expect(screen.getByText(/Placeholder numbers: 4 people on the early shift/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Use pattern'));
    const out = onChange.mock.calls.at(-1)[0];
    expect(out.mode).toBe('absolute');
    expect(out.baseCapacity).toBeUndefined();
    expect(out.periods.length).toBeGreaterThan(20);
  });

  it('arrivals editor: applies the busy-daytime arrivals scaled by 1.2', () => {
    const onChange = vi.fn();
    render(<DistPicker value={{ dist: 'SchedulePattern', distParams: { schedulePattern: { type: 'weekly', mode: 'absolute', defaultCapacity: 0, periods: [] } } }} onChange={onChange} epoch="2026-01-05T00:00:00" />);
    expect(screen.queryByRole('option', { name: /doctors/i })).toBeNull();
    fireEvent.change(screen.getByLabelText('Starting pattern'), { target: { value: 'arrivals-busy-days' } });
    fireEvent.change(screen.getByLabelText('Scale pattern by'), { target: { value: '1.2' } });
    fireEvent.click(screen.getByText('Use pattern'));
    const sp = onChange.mock.calls.at(-1)[0].distParams.schedulePattern;
    expect(sp.periods[0].capacity).toBe(14.4);
    expect(sp.defaultCapacity).toBe(3.6);
  });
});

describe('saved patterns', () => {
  const periods = [{ dayOfWeek: 1, start: '08:00', end: '12:00', capacity: 3 }];
  const pat = { type: 'weekly', mode: 'absolute', defaultCapacity: 1, periods, exceptions: [] };

  it('offers nothing to save when not signed in (no provider)', () => {
    render(<WeeklyPatternEditor pattern={pat} onChange={vi.fn()} />);
    expect(screen.queryByLabelText('Name for this pattern')).toBeNull();
  });

  it('saves the current grid under a name, and lists it under Yours', async () => {
    const { SavedPatternsContext } = await import('../../../src/ui/shared/SavedPatternsContext.js');
    const save = vi.fn().mockResolvedValue({ id: 'u1', own: true, kind: 'staff', name: 'Mine', periods, defaultCapacity: 1 });
    const value = { items: [{ id: 'u0', own: true, kind: 'staff', name: 'Old one', description: '', source: '', assumptions: '', periods, defaultCapacity: 0 }, { id: 'a0', own: true, kind: 'arrivals', name: 'Arr', periods, defaultCapacity: 0 }], error: '', save, remove: vi.fn() };
    render(<SavedPatternsContext.Provider value={value}><WeeklyPatternEditor pattern={pat} onChange={vi.fn()} /></SavedPatternsContext.Provider>);
    expect(screen.getByRole('option', { name: 'Old one' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Arr' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Name for this pattern'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByText('Save this pattern'));
    await screen.findByText('Saved "Mine".');
    expect(save).toHaveBeenCalledWith({ kind: 'staff', name: 'Mine', defaultCapacity: 1, periods });
  });

  it('says so when a save fails, and a duplicate name in plain words', async () => {
    const { SavedPatternsContext } = await import('../../../src/ui/shared/SavedPatternsContext.js');
    const save = vi.fn().mockRejectedValue(new Error('duplicate key value violates unique constraint'));
    render(<SavedPatternsContext.Provider value={{ items: [], error: '', save, remove: vi.fn() }}><WeeklyPatternEditor pattern={pat} onChange={vi.fn()} /></SavedPatternsContext.Provider>);
    fireEvent.change(screen.getByLabelText('Name for this pattern'), { target: { value: 'X' } });
    fireEvent.click(screen.getByText('Save this pattern'));
    await screen.findByText('You already have a pattern with that name.');
  });

  it('deletes one of your own patterns, and shows a load failure', async () => {
    const { SavedPatternsContext } = await import('../../../src/ui/shared/SavedPatternsContext.js');
    const remove = vi.fn().mockResolvedValue();
    const items = [{ id: 'u0', own: true, kind: 'staff', name: 'Old one', description: '', source: '', assumptions: '', periods, defaultCapacity: 0 }];
    render(<SavedPatternsContext.Provider value={{ items, error: 'Your saved patterns could not be loaded.', save: vi.fn(), remove }}><WeeklyPatternEditor pattern={pat} onChange={vi.fn()} /></SavedPatternsContext.Provider>);
    expect(screen.getByText('Your saved patterns could not be loaded.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Starting pattern'), { target: { value: 'u0' } });
    fireEvent.click(screen.getByText('Delete saved pattern'));
    await screen.findByText('Deleted "Old one".');
    expect(remove).toHaveBeenCalledWith('u0');
  });
});
