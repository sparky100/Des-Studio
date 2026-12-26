// db/weeklyPatterns.js: wrappers (mocked Supabase) and the migration's security properties.
// A unit test cannot run Postgres, so the boundary (owner-only RLS, no anon, constraints)
// is asserted against the migration source, as tests/db/published-models.test.js does.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/db/supabase.js';
import { deleteWeeklyPattern, listWeeklyPatterns, normWeeklyPattern, saveWeeklyPattern } from '../../src/db/weeklyPatterns.js';

const SQL = readFileSync(new URL('../../supabase/migrations/20261226090000_weekly_patterns.sql', import.meta.url), 'utf8');
const mq = () => supabase.from('_');

const ROW = {
  id: 'p1', kind: 'staff', name: 'My doctors', description: '', source: '', assumptions: 'guess',
  default_capacity: '2', periods: [{ dayOfWeek: 1, start: '08:00', end: '16:00', capacity: 3 }],
};

beforeEach(() => vi.clearAllMocks());

describe('normWeeklyPattern', () => {
  it('maps a row to the picker shape, marked as the person\'s own', () => {
    expect(normWeeklyPattern(ROW)).toMatchObject({ id: 'p1', own: true, kind: 'staff', defaultCapacity: 2, assumptions: 'guess' });
    expect(normWeeklyPattern({ ...ROW, periods: null }).periods).toEqual([]);
  });
  it('round-trips periods exactly, decimals included', () => {
    const periods = [{ dayOfWeek: 2, start: '00:00', end: '24:00', capacity: 8.9 }];
    expect(normWeeklyPattern({ ...ROW, periods }).periods).toEqual(periods);
  });
});

describe('wrappers', () => {
  it('lists, optionally by kind', async () => {
    const q = mq();
    q.order.mockResolvedValueOnce({ data: [ROW], error: null });
    expect(await listWeeklyPatterns()).toHaveLength(1);
    expect(supabase.from).toHaveBeenCalledWith('weekly_patterns');
    q.order.mockReturnValueOnce(q);
    q.eq.mockResolvedValueOnce({ data: [], error: null });
    await listWeeklyPatterns('arrivals');
    expect(q.eq).toHaveBeenCalledWith('kind', 'arrivals');
  });

  it('saves without sending an owner (the database sets it)', async () => {
    const q = mq();
    q.single.mockResolvedValueOnce({ data: ROW, error: null });
    const out = await saveWeeklyPattern({ kind: 'staff', name: '  My doctors ', defaultCapacity: 2, periods: ROW.periods });
    const sent = q.insert.mock.calls[0][0];
    expect(sent).not.toHaveProperty('owner_id');
    expect(sent.name).toBe('My doctors');
    expect(out.own).toBe(true);
  });

  it('throws database errors rather than hiding them', async () => {
    mq().single.mockResolvedValueOnce({ data: null, error: { message: 'duplicate key' } });
    await expect(saveWeeklyPattern({ kind: 'staff', name: 'x', periods: [] })).rejects.toMatchObject({ message: 'duplicate key' });
    mq().eq.mockResolvedValueOnce({ error: { message: 'denied' } });
    await expect(deleteWeeklyPattern('p1')).rejects.toMatchObject({ message: 'denied' });
  });
});

describe('migration 20261226090000_weekly_patterns.sql', () => {
  it('enables RLS and gives anon nothing', () => {
    expect(SQL).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(SQL).toMatch(/REVOKE ALL ON public\.weekly_patterns FROM PUBLIC, anon/);
    expect(SQL).not.toMatch(/GRANT[^;]*\bTO\b[^;]*\banon\b/);
  });
  it('has an owner-only policy for each of select, insert, update and delete', () => {
    for (const op of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      expect(SQL).toMatch(new RegExp(`FOR ${op} TO authenticated`));
    }
    expect(SQL).not.toMatch(/USING \(true\)|FOR ALL|TO public/i);
    expect((SQL.match(/owner_id = \(SELECT auth\.uid\(\)\)/g) || []).length).toBeGreaterThanOrEqual(5);
  });
  it('sets the owner from the session and bounds the data', () => {
    expect(SQL).toMatch(/owner_id\s+uuid\s+NOT NULL DEFAULT auth\.uid\(\)/);
    expect(SQL).toMatch(/kind IN \('arrivals', 'staff'\)/);
    expect(SQL).toMatch(/jsonb_array_length\(periods\) BETWEEN 1 AND 400/);
    expect(SQL).toMatch(/pg_column_size\(periods\) <= 100000/);
  });
  it('the trigger function pins search_path and is not callable through the API', () => {
    expect(SQL).toMatch(/set_weekly_patterns_updated_at\(\)[\s\S]*?SET search_path = ''/);
    expect(SQL).toMatch(/REVOKE ALL ON FUNCTION public\.set_weekly_patterns_updated_at\(\) FROM PUBLIC, anon, authenticated/);
    expect(SQL).not.toMatch(/SECURITY DEFINER/);
  });
});
