import type { PrintStatus } from '@depot/core';

const kg3 = new Intl.NumberFormat('en', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const kg2 = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Two places unless the third says something. */
export const kg = (n: number) => (Math.round(n * 1000) % 10 === 0 ? kg2 : kg3).format(n);
export const count = (n: number) => whole.format(n);
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

export const showDate = (iso: string) =>
  `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
export const showTime = (ts: string) => ts.slice(11, 19);
export const showDateTime = (ts: string) => `${showDate(ts)}, ${showTime(ts)}`;
export const showMonth = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
export const showRange = (from: string, to: string) =>
  from === to ? showDate(from) : `${showDate(from)} to ${showDate(to)}`;

export const showSize = (bytes: number) =>
  bytes < 1000 ? `${bytes} bytes` : bytes < 1e6 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;

export const NO_ORG = 'No organization';

export const STATUS_LABEL: Record<PrintStatus, string> = {
  PRINTED: 'Printed',
  QUEUED: 'Queued',
  FAILED: 'Failed',
};
