import { describe, expect, it } from 'vitest';
import { dayToHourly, copyDay, parseHourlyTable, applyHourlyColumns, setDays } from '../../../src/ui/editors/weeklyPatternTools.js';

const hours = (f) => Array.from({ length: 24 }, (_, h) => f(h));

describe('weeklyPatternTools', () => {
  it('copies one day onto weekdays and joins equal neighbouring hours', () => {
    const periods = [
      { dayOfWeek: 1, start: '08:00', end: '10:00', capacity: 3 },
      { dayOfWeek: 1, start: '10:00', end: '20:00', capacity: 4 },
      { dayOfWeek: 3, start: '00:00', end: '24:00', capacity: 9 },
    ];
    const out = copyDay(periods, 1, [1, 2, 3, 4, 5]);
    for (const d of [2, 3, 4, 5]) {
      expect(out.filter(p => p.dayOfWeek === d)).toEqual([
        { dayOfWeek: d, start: '08:00', end: '10:00', capacity: 3 },
        { dayOfWeek: d, start: '10:00', end: '20:00', capacity: 4 },
      ]);
    }
    expect(out.filter(p => p.dayOfWeek === 1)).toHaveLength(2);
  });

  it('leaves other days alone', () => {
    const periods = [{ dayOfWeek: 6, start: '09:00', end: '12:00', capacity: 2 }, { dayOfWeek: 1, start: '09:00', end: '10:00', capacity: 5 }];
    expect(copyDay(periods, 1, [2]).filter(p => p.dayOfWeek === 6)).toEqual([periods[0]]);
  });

  it('parses a single column of 24 values, keeping decimals', () => {
    const { columns, error } = parseHourlyTable(hours(h => (h === 3 ? '8.9' : String(h))).join('\n'));
    expect(error).toBeUndefined();
    expect(columns).toHaveLength(1);
    expect(columns[0][3]).toBe(8.9);
  });

  it('parses a spreadsheet block with a header row and hour labels', () => {
    const header = 'Hour\tMon\tTue\tWed';
    const rows = hours(h => `${String(h).padStart(2, '0')}:00\t${h}\t${h + 1}\t${h + 2}`);
    const { columns, error } = parseHourlyTable([header, ...rows].join('\n'));
    expect(error).toBeUndefined();
    expect(columns).toHaveLength(3);
    expect(columns[1][5]).toBe(6);
  });

  it('skips a numeric 0 to 23 label column', () => {
    const { columns } = parseHourlyTable(hours(h => `${h}\t7`).join('\n'));
    expect(columns).toEqual([Array(24).fill(7)]);
  });

  it('does not mistake a single 0 to 23 column for labels', () => {
    const { columns } = parseHourlyTable(hours(h => String(h)).join('\n'));
    expect(columns[0][23]).toBe(23);
  });

  it('rejects the wrong number of rows and non-numbers, saying why', () => {
    expect(parseHourlyTable('1\n2\n3').error).toMatch(/24 hourly rows/);
    expect(parseHourlyTable(hours(h => (h === 4 ? 'x' : '1')).join('\n')).error).toMatch(/"x"/);
    expect(parseHourlyTable(hours(h => (h === 4 ? '-2' : '1')).join('\n')).error).toMatch(/zero or more/);
  });

  it('one column fills the chosen days; several columns fill Mon onward', () => {
    const col = Array(24).fill(2);
    const one = applyHourlyColumns([], [col], [6, 7]);
    expect(one).toEqual([
      { dayOfWeek: 6, start: '00:00', end: '24:00', capacity: 2 },
      { dayOfWeek: 7, start: '00:00', end: '24:00', capacity: 2 },
    ]);
    const two = applyHourlyColumns([], [col, Array(24).fill(5)], [1]);
    expect(dayToHourly(two, 1)[0]).toBe(2);
    expect(dayToHourly(two, 2)[23]).toBe(5);
  });

  it('round-trips a week of hourly values', () => {
    const byDay = {};
    for (let d = 1; d <= 7; d++) byDay[d] = hours(h => d + h / 10);
    const periods = setDays([], byDay);
    for (let d = 1; d <= 7; d++) expect(dayToHourly(periods, d)).toEqual(byDay[d]);
  });
});
