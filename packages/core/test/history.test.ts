import { describe, expect, it } from 'vitest';
import {
  HistoryEngine, makeRowMatcher, parseExportsIndex, reprintJob, sampleMonth, summarize, toRuns,
  ExportLookup, type ExportBatch, type HistoryFilter,
} from '../src/index.ts';
import { filter, line, record, row } from './helpers.ts';

describe('filter', () => {
  const hit = (f: Partial<HistoryFilter>, r = record()) => makeRowMatcher(filter(f))(r);

  it('includes both end dates, by the depot clock', () => {
    const late = record({ timestamp: '2026-12-25T23:59:59+05:00' });
    const early = record({ timestamp: '2026-12-25T00:00:00+05:00' });
    const day = { fromDate: '2026-12-25', toDate: '2026-12-25' };
    expect(hit(day, late)).toBe(true);
    expect(hit(day, early)).toBe(true);
    expect(hit(day, record({ timestamp: '2026-12-26T00:00:00+05:00' }))).toBe(false);
  });
  it('matches organization, item and print status exactly', () => {
    expect(hit({ orgId: 'ORG-01', itemId: 'FLOUR', printStatus: 'PRINTED' })).toBe(true);
    expect(hit({ orgId: 'ORG-0' })).toBe(false);
    expect(hit({ itemId: 'RICE' })).toBe(false);
    expect(hit({ printStatus: 'FAILED' })).toBe(false);
  });
  it.each([
    ['label number', '000001'],
    ['label number in lower case', 's1-0000'],
    ['barcode content', '50.000|2026'],
    ['organization ID', 'org-01'],
    ['text with stray spaces', '  000001 '],
    ['nothing typed', '   '],
  ])('search finds %s', (_, search) => expect(hit({ search })).toBe(true));
  it('search leaves out other fields', () => {
    expect(hit({ search: 'Central' })).toBe(false);
  });
  it('requires every filter at once', () => {
    expect(hit({ orgId: 'ORG-01', search: 'nothing like this' })).toBe(false);
  });
});

describe('summary', () => {
  it('adds weights without floating point drift', () => {
    const rows = Array.from({ length: 100_000 }, () => ({
      gross_kg: 0.3, tare_kg: 0.1, net_kg: 0.2, reprint_count: 0, exported_batch: null,
    }));
    expect(summarize(rows)).toMatchObject({ grossKg: 30000, tareKg: 10000, netKg: 20000, rows: 100_000 });
  });
  it('splits exported from pending and counts reprints', () => {
    const s = summarize([
      row({ exported_batch: 'A', reprint_count: 2 }),
      row({ exported_batch: 'A' }),
      row({ exported_batch: 'B', reprint_count: 1 }),
      row(),
    ]);
    expect(s).toMatchObject({
      pendingRows: 1, exportedRows: 3, exportedBatches: 2, reprints: 3, reprintedRows: 2,
    });
  });
  it('is all zeros for no rows', () => {
    expect(summarize([])).toMatchObject({ rows: 0, netKg: 0, grossKg: 0, pendingRows: 0 });
  });
});

const batch = (over: Partial<ExportBatch>): ExportBatch => ({
  batch_id: 'EXP-1', created_at: '2026-12-25T18:00:00.000+05:00', file_name: 'x.xlsx',
  row_count: 1, net_kg: 1, filter: '', label_runs: [], ...over,
});

describe('exports index', () => {
  it('stores consecutive labels as runs and finds them again', () => {
    const runs = toRuns(['S1-000003', 'S1-000001', 'S1-000002', 'S1-000009', 'T2-000001', 'LOOSE']);
    expect(runs).toEqual([['S1-000001', 'S1-000003'], ['S1-000009', 'S1-000009'], ['T2-000001', 'T2-000001'], ['LOOSE', 'LOOSE']]);
    const l = new ExportLookup({ version: 1, batches: [batch({ label_runs: runs })] });
    const ts = '2026-12-25T10:00:00+05:00';
    expect(l.latestFor('S1-000002', ts)).toBe('EXP-1');
    expect(l.latestFor('S1-000004', ts)).toBeNull();
    expect(l.latestFor('T2-000001', ts)).toBe('EXP-1');
    expect(l.latestFor('T2-000002', ts)).toBeNull();
    expect(l.latestFor('LOOSE', ts)).toBe('EXP-1');
  });
  it('does not mark a weighment made after the export', () => {
    const l = new ExportLookup({ version: 1, batches: [batch({ label_runs: [['S1-000001', 'S1-000001']] })] });
    expect(l.latestFor('S1-000001', '2026-12-25T18:00:01+05:00')).toBeNull();
  });
  it('treats an unreadable index as empty and says so', () => {
    expect(parseExportsIndex('{"version":1,"batches":[{')).toEqual({ index: { version: 1, batches: [] }, damaged: true });
    expect(parseExportsIndex(null).damaged).toBe(false);
  });
});

describe('history engine', () => {
  const engine = () => {
    const e = new HistoryEngine();
    e.loadMonth('2026-11', 'a', line({ label_seq: 'S1-000001', timestamp: '2026-11-30T23:00:00+05:00' }));
    e.loadMonth(
      '2026-12', 'a',
      line({ label_seq: 'S1-000002', timestamp: '2026-12-01T08:00:00+05:00' }) +
        line({ label_seq: 'S1-000003', timestamp: '2026-12-02T08:00:00+05:00', exported_batch: 'OLD-7' }) +
        '{"label_seq":"S1-00',
    );
    return e;
  };

  it('shows newest first across files and reports damage', () => {
    const p = engine().query(filter({ fromDate: '2026-11-30' }), 0, 50);
    expect(p.rows.map((r) => r.label_seq)).toEqual(['S1-000003', 'S1-000002', 'S1-000001']);
    expect(p.skippedLinesCount).toBe(1);
    expect(p.damaged).toEqual([{ month: '2026-12', count: 1, lineNumbers: [3] }]);
  });
  it('reads export state from the index first, then from the record', () => {
    const e = engine();
    e.setExportsIndex({ version: 1, batches: [batch({ label_runs: [['S1-000002', 'S1-000002']] })] });
    const p = e.query(filter({ fromDate: '2026-11-30' }), 0, 50);
    expect(p.rows.map((r) => [r.export_state, r.exported_batch])).toEqual([
      ['EXPORTED', 'OLD-7'], ['EXPORTED', 'EXP-1'], ['PENDING_EXPORT', null],
    ]);
    expect(e.query(filter({ fromDate: '2026-11-30', exportState: 'PENDING_EXPORT' }), 0, 50).summary.rows).toBe(1);
  });
  it('pages without losing or repeating a row', () => {
    const e = new HistoryEngine();
    const s = sampleMonth({ month: '2026-12', perDay: 9, firstSeq: 1 });
    e.loadMonth('2026-12', 'a', s.text);
    const seen: string[] = [];
    const first = e.query(filter(), 0, 50);
    for (let i = 0; i < first.pageCount; i++) seen.push(...e.query(filter(), i, 50).rows.map((r) => r.label_seq));
    expect(new Set(seen).size).toBe(s.rows);
    expect(seen).toHaveLength(s.rows);
    expect(e.query(filter(), 999, 50).page).toBe(first.pageCount - 1);
  });
});

describe('reprint', () => {
  it('sends the original label number, time and barcode, marked as a reprint', () => {
    const old = row({ label_seq: 'S1-000042', timestamp: '2026-01-05T09:30:00+05:00', reprint_count: 3 });
    const job = reprintJob(old);
    expect(job.reprint).toBe(true);
    expect(job.label.label_seq).toBe('S1-000042');
    expect(job.label.timestamp).toBe('2026-01-05T09:30:00+05:00');
    expect(job.label.barcode_payload).toBe(old.barcode_payload);
  });
});
