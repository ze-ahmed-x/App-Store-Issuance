import { describe, expect, it } from 'vitest';
import {
  addMonths, isArchivable, isIsoDate, monthsInRange, presetRange, resolveMonthFiles, toLocalTimestamp,
} from '../src/index.ts';

describe('date range to month files', () => {
  it('reads one file for a single day', () => {
    expect(monthsInRange('2026-12-25', '2026-12-25')).toEqual(['2026-12']);
  });
  it('reads both files when a week crosses a month end', () => {
    expect(monthsInRange('2026-11-28', '2026-12-04')).toEqual(['2026-11', '2026-12']);
  });
  it('crosses a year end', () => {
    expect(monthsInRange('2025-12-31', '2026-01-01')).toEqual(['2025-12', '2026-01']);
  });
  it('needs 13 files for the last 12 months, because both ends are part months', () => {
    const { fromDate, toDate } = presetRange('12m', '2026-12-25');
    expect([fromDate, toDate]).toEqual(['2025-12-26', '2026-12-25']);
    const months = monthsInRange(fromDate, toDate);
    expect(months).toHaveLength(13);
    expect(months[0]).toBe('2025-12');
    expect(months.at(-1)).toBe('2026-12');
  });
  it('accepts a range entered the wrong way round', () => {
    expect(monthsInRange('2026-03-10', '2026-01-05')).toEqual(['2026-01', '2026-02', '2026-03']);
  });
  it('reads nothing for a half-typed or impossible date', () => {
    expect(monthsInRange('', '2026-12-25')).toEqual([]);
    expect(monthsInRange('2026-02-30', '2026-03-01')).toEqual([]);
  });
  it('opens only files that exist, oldest first', () => {
    const files = ['2026-12', '2026-10', '2024-01'].map((month) => ({ month }));
    expect(resolveMonthFiles('2026-09-01', '2026-12-31', files).map((f) => f.month)).toEqual(['2026-10', '2026-12']);
  });
});

describe('quick ranges', () => {
  it.each([
    ['today', '2026-12-25', '2026-12-25'],
    ['7d', '2026-12-19', '2026-12-25'],
    ['month', '2026-12-01', '2026-12-25'],
  ] as const)('%s', (preset, fromDate, toDate) => {
    expect(presetRange(preset, '2026-12-25')).toEqual({ fromDate, toDate });
  });
  it('handles leap days', () => {
    expect(addMonths('2028-02-29', -12)).toBe('2027-02-28');
    expect(isIsoDate('2027-02-29')).toBe(false);
  });
});

describe('archive age', () => {
  it('keeps every month that Last 12 months can still show', () => {
    expect(isArchivable('2025-12', '2026-12')).toBe(false);
    expect(isArchivable('2025-11', '2026-12')).toBe(true);
    expect(isArchivable('2026-12', '2026-12')).toBe(false);
  });
});

it('writes local time with its offset', () => {
  expect(toLocalTimestamp(new Date('2026-12-25T13:52:11.007Z'), true)).toMatch(
    /^2026-12-2\dT\d\d:\d\d:11\.007[+-]\d\d:\d\d$/,
  );
});
