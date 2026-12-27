/** Timing on a full year: pnpm bench [weighments per day] */
import { performance } from 'node:perf_hooks';
import { buildCsv, buildXlsx, HistoryEngine, monthsInRange, presetRange, sampleMonth, type HistoryFilter } from '../src/index.ts';

const perDay = Number(process.argv[2] ?? 300);
const today = '2026-12-25';
const all = { orgId: null, itemId: null, search: '', printStatus: null, exportState: null };
const year: HistoryFilter = { ...presetRange('12m', today), ...all };
const encoder = new TextEncoder();
let seq = 1;
const files = monthsInRange(year.fromDate, year.toDate).map((month) => {
  const s = sampleMonth({ month, perDay, firstSeq: seq, lastDay: month === '2026-12' ? 25 : undefined, truncateLast: true });
  seq = s.nextSeq;
  return { month, bytes: encoder.encode(s.text) };
});
const time = <T>(label: string, f: () => T): T => {
  const t = performance.now();
  const r = f();
  console.log(`${label.padEnd(44)} ${(performance.now() - t).toFixed(0).padStart(6)} ms`);
  return r;
};
const mb = files.reduce((n, f) => n + f.bytes.length, 0) / 1e6;
console.log(`${(seq - 1).toLocaleString('en')} weighments in ${files.length} files, ${mb.toFixed(1)} MB\n`);

const e = new HistoryEngine();
const now = files.at(-1)!;
time('Open on Today (parse current month, query)', () => {
  e.loadMonth(now.month, '1', now.bytes);
  return e.query({ fromDate: today, toDate: today, ...all }, 0, 100);
});
time('Switch to Last 12 months (parse the rest)', () => {
  for (const f of files.slice(0, -1)) e.loadMonth(f.month, '1', f.bytes);
});
const p = time('First query over the year', () => e.query(year, 0, 100));
time('Next page', () => e.query(year, 1, 100));
time('Search over the year', () => e.query({ ...year, search: '0421' }, 0, 100));
const rows = e.matching(year);
const input = {
  meta: { depotName: 'Depot', stationId: 'S1', batchId: 'EXP', createdAt: `${today}T18:00:00+05:00`, filterLines: [] },
  summary: p.summary,
  rows,
};
const x = time('Build the year as .xlsx', () => buildXlsx(input));
const c = time('Build the year as .csv', () => buildCsv(input));
console.log(`\nxlsx ${(x.length / 1e6).toFixed(1)} MB, csv ${(c.length / 1e6).toFixed(1)} MB, damaged lines skipped: ${p.skippedLinesCount}`);
