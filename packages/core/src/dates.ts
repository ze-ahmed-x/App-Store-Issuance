/** All dates here are local calendar dates written YYYY-MM-DD. */

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export const isIsoDate = (s: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
};

export const daysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

export const toIsoDate = (d: Date): string =>
  `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** 2026-12-25T18:52:11+05:00, or with milliseconds when asked. */
export function toLocalTimestamp(d: Date, withMs = false): string {
  const off = -d.getTimezoneOffset();
  const abs = Math.abs(off);
  const ms = withMs ? `.${pad(d.getMilliseconds(), 3)}` : '';
  return (
    `${toIsoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${ms}` +
    `${off < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = split(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Moves by whole months and keeps the day, or the last day if the month is shorter. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = split(date);
  const index = y * 12 + (m - 1) + months;
  const ny = Math.floor(index / 12);
  const nm = (index % 12) + 1;
  return `${pad(ny, 4)}-${pad(nm)}-${pad(Math.min(d, daysInMonth(ny, nm)))}`;
}

const split = (date: string): [number, number, number] => {
  const [y, m, d] = date.split('-').map(Number);
  return [y!, m!, d!];
};

export type Preset = 'today' | '7d' | 'month' | '12m';

export function presetRange(preset: Preset, today: string): { fromDate: string; toDate: string } {
  switch (preset) {
    case 'today':
      return { fromDate: today, toDate: today };
    case '7d':
      return { fromDate: addDays(today, -6), toDate: today };
    case 'month':
      return { fromDate: `${today.slice(0, 7)}-01`, toDate: today };
    case '12m':
      return { fromDate: addDays(addMonths(today, -12), 1), toDate: today };
  }
}

/** The YYYY-MM keys a date range touches, oldest first. A reversed range is turned round. */
export function monthsInRange(fromDate: string, toDate: string): string[] {
  if (!isIsoDate(fromDate) || !isIsoDate(toDate)) return [];
  const [a, b] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  const months: string[] = [];
  for (let m = a.slice(0, 7); m <= b.slice(0, 7); m = addMonths(`${m}-01`, 1).slice(0, 7)) {
    months.push(m);
  }
  return months;
}

/** Only the files that both fall in the range and exist on the device. */
export function resolveMonthFiles<T extends { month: string }>(
  fromDate: string,
  toDate: string,
  available: readonly T[],
): T[] {
  const wanted = new Set(monthsInRange(fromDate, toDate));
  return available
    .filter((f) => wanted.has(f.month))
    .sort((a, b) => (a.month < b.month ? -1 : 1));
}

/** Whole calendar months between two YYYY-MM keys. */
export const monthsBetween = (older: string, newer: string): number => {
  const [ay, am] = older.split('-').map(Number);
  const [by, bm] = newer.split('-').map(Number);
  return by! * 12 + bm! - (ay! * 12 + am!);
};

/**
 * A month may be archived only when even its last day is more than 12 months old.
 * In December 2026 that means November 2025 and earlier: December 2025 still
 * holds days that "Last 12 months" shows.
 */
export const isArchivable = (month: string, currentMonth: string): boolean =>
  monthsBetween(month, currentMonth) >= 13;

/**
 * The local calendar date of a stored timestamp. Timestamps written by this app
 * carry their local date in the first ten characters; UTC ones are converted.
 */
export function localDateOf(timestamp: string): string {
  return timestamp.endsWith('Z') ? toIsoDate(new Date(timestamp)) : timestamp.slice(0, 10);
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;
export const isTimestamp = (s: unknown): s is string =>
  typeof s === 'string' && TIMESTAMP.test(s) && isIsoDate(s.slice(0, 10));
