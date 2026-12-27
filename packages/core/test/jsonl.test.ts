import { describe, expect, it } from 'vitest';
import { parseMonth } from '../src/index.ts';
import { line, record } from './helpers.ts';

const second = { label_seq: 'S1-000002', timestamp: '2026-12-25T10:01:00+05:00' };

describe('damaged month files', () => {
  it('keeps every whole line when a power cut truncates the last one', () => {
    const cut = line({ label_seq: 'S1-000003' }).slice(0, 90);
    const m = parseMonth(line() + line(second) + cut);
    expect(m.rows.map((r) => r.label_seq)).toEqual(['S1-000001', 'S1-000002']);
    expect(m.skippedLinesCount).toBe(1);
    expect(m.skippedLineNumbers).toEqual([3]);
  });

  it('survives a cut at every possible byte of the last line', () => {
    const whole = new TextEncoder().encode(line());
    const last = new TextEncoder().encode(line({ ...second, org_name: 'Größe کچن' }));
    for (let cut = 1; cut < last.length - 1; cut++) {
      const bytes = new Uint8Array(whole.length + cut);
      bytes.set(whole);
      bytes.set(last.subarray(0, cut), whole.length);
      const m = parseMonth(bytes);
      expect(m.rows).toHaveLength(1);
      expect(m.skippedLinesCount).toBe(1);
    }
  });

  it('reads on after damage in the middle', () => {
    const m = parseMonth(`${line()}{"label_seq":"S1-0\n\u0000\u0000\u0000\n[1,2]\nnull\n42\n${line(second)}`);
    expect(m.rows).toHaveLength(2);
    expect(m.skippedLinesCount).toBe(5);
  });

  it('ignores blank lines and Windows line endings without counting them', () => {
    const m = parseMonth(`\n${line().trim()}\r\n\r\n   \n${line(second)}\n`);
    expect(m.rows).toHaveLength(2);
    expect(m.skippedLinesCount).toBe(0);
  });

  it('counts complete JSON that is not a usable weighment', () => {
    const bad = [
      { ...record(), net_kg: 'fifty' },
      { ...record(), gross_kg: undefined },
      { ...record(), timestamp: '25/12/2026' },
      { ...record(), label_seq: '' },
      { ...record(), print_status: 'LOST' },
      { type: 'mystery' },
    ];
    const m = parseMonth(bad.map((b) => JSON.stringify(b)).join('\n'));
    expect(m.rows).toHaveLength(0);
    expect(m.skippedLinesCount).toBe(6);
  });

  it('counts a line whose bytes are no longer valid text', () => {
    const bytes = new TextEncoder().encode(line());
    bytes[bytes.indexOf('C'.charCodeAt(0))] = 0xff;
    expect(parseMonth(bytes)).toMatchObject({ rows: [], skippedLinesCount: 1 });
  });

  it('handles an empty file', () => {
    expect(parseMonth('')).toMatchObject({ rows: [], skippedLinesCount: 0 });
  });
});

it('reads a weighment typed by hand and issued without an organization', () => {
  const typed = parseMonth(line({ org_id: '', org_name: '', scale_timestamp: null, scale_raw: 'MANUAL' }));
  expect(typed.skippedLinesCount).toBe(0);
  expect(typed.rows[0]).toMatchObject({ org_id: '', org_name: '', scale_timestamp: null, scale_raw: 'MANUAL' });
});

describe('repeats and events', () => {
  it('folds a line that was written twice into one row', () => {
    const m = parseMonth(line() + line());
    expect(m.rows).toHaveLength(1);
    expect(m.duplicateCount).toBe(1);
  });

  it('keeps both weighments if a label number was ever used twice', () => {
    const m = parseMonth(line() + line({ timestamp: '2026-12-26T09:00:00+05:00' }));
    expect(m.rows).toHaveLength(2);
  });

  it('applies print results and counts only reprints that worked', () => {
    const base = { label_seq: 'S1-000001', record_ts: '2026-12-25T10:00:00+05:00', at: '2026-12-25T10:00:02+05:00' };
    const text =
      line({ print_status: 'QUEUED' }) +
      [
        { ...base, type: 'status', print_status: 'FAILED' },
        { ...base, type: 'reprint', ok: false },
        { ...base, type: 'reprint', ok: true },
        { ...base, type: 'reprint', ok: true, at: '2026-12-26T08:00:00+05:00' },
      ].map((e) => JSON.stringify(e)).join('\n');
    const [r] = parseMonth(text).rows;
    expect(r!.print_status).toBe('PRINTED');
    expect(r!.reprints).toEqual(['2026-12-25T10:00:02+05:00', '2026-12-26T08:00:00+05:00']);
  });

  it('puts rows back in time order if the clock was moved', () => {
    const m = parseMonth(line(second) + line());
    expect(m.rows.map((r) => r.label_seq)).toEqual(['S1-000001', 'S1-000002']);
  });
});
