import { isTimestamp } from './dates.ts';
import type { PrintStatus, WeighmentRecord } from './types.ts';
import { rowKey } from './types.ts';

/** A weighment with its later events folded in. Export state is resolved per query. */
export interface StoredRow extends WeighmentRecord {
  reprints: string[];
}

export interface MonthData {
  /** In time order. */
  rows: StoredRow[];
  skippedLinesCount: number;
  /** 1-based numbers of the first damaged lines, for the notice and for support. */
  skippedLineNumbers: number[];
  /** Exact repeats of a line that were folded into one row. */
  duplicateCount: number;
}

const MAX_REPORTED_LINES = 20;
/** Shared by the many rows that were never reprinted. */
const NONE: string[] = [];
const STATUSES: ReadonlySet<string> = new Set(['PRINTED', 'QUEUED', 'FAILED']);

/**
 * Reads one month file. A line that is not a complete, valid weighment or event
 * is counted and skipped; it never stops the lines around it from loading.
 */
export function parseMonth(input: string | Uint8Array): MonthData {
  const text = typeof input === 'string' ? input : new TextDecoder().decode(input);
  const byKey = new Map<string, StoredRow>();
  // Twelve months hold a few dozen distinct names but 100,000+ rows.
  const names = new Map<string, string>();
  const intern = (s: string) => names.get(s) ?? (names.set(s, s), s);

  let skipped = 0;
  let duplicates = 0;
  const skippedLineNumbers: number[] = [];
  const events: Array<Record<string, unknown>> = [];

  let lineNumber = 0;
  for (let start = 0; start < text.length; ) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end).trim();
    start = end + 1;
    lineNumber++;
    if (line === '') continue;

    const value = parseLine(line);
    const record = value && (value.type === undefined || value.type === 'weighment') ? toRow(value, intern) : null;
    if (record) {
      const key = rowKey(record);
      if (byKey.has(key)) duplicates++;
      byKey.set(key, record);
    } else if (value && isEvent(value)) {
      events.push(value);
    } else {
      skipped++;
      if (skippedLineNumbers.length < MAX_REPORTED_LINES) skippedLineNumbers.push(lineNumber);
    }
  }

  for (const e of events) {
    const row = byKey.get(`${String(e.label_seq)}|${String(e.record_ts)}`);
    // An event whose weighment line was damaged has nothing to attach to; the
    // damaged line itself is already counted.
    if (!row) continue;
    if (e.type === 'status') {
      row.print_status = e.print_status as PrintStatus;
    } else if (e.ok === true) {
      row.reprints = [...row.reprints, String(e.at)];
      row.print_status = 'PRINTED';
    }
  }

  const rows = [...byKey.values()];
  // Already in order unless the device clock was changed mid-month.
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]!.timestamp < rows[i - 1]!.timestamp) {
      rows.sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
      break;
    }
  }
  return { rows, skippedLinesCount: skipped, skippedLineNumbers, duplicateCount: duplicates };
}

function parseLine(line: string): Record<string, unknown> | null {
  // U+FFFD appears when bytes on disk are no longer valid UTF-8.
  if (line.charCodeAt(0) !== 123 /* { */ || line.includes('\uFFFD')) return null;
  try {
    const v: unknown = JSON.parse(line);
    return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const isEvent = (v: Record<string, unknown>): boolean =>
  typeof v.label_seq === 'string' &&
  isTimestamp(v.record_ts) &&
  isTimestamp(v.at) &&
  ((v.type === 'status' && STATUSES.has(v.print_status as string)) ||
    (v.type === 'reprint' && typeof v.ok === 'boolean'));

const isWeight = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function toRow(v: Record<string, unknown>, intern: (s: string) => string): StoredRow | null {
  const seq = typeof v.label_seq === 'number' ? String(v.label_seq) : v.label_seq;
  if (typeof seq !== 'string' || seq === '' || !isTimestamp(v.timestamp)) return null;
  if (!isWeight(v.gross_kg) || !isWeight(v.tare_kg) || !isWeight(v.net_kg)) return null;
  if (typeof v.org_id !== 'string' || typeof v.item_id !== 'string') return null;
  if (!STATUSES.has(v.print_status as string)) return null;
  const text = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? x : null);
  return {
    label_seq: seq,
    timestamp: v.timestamp,
    org_id: intern(v.org_id),
    org_name: intern(text(v.org_name) ?? v.org_id),
    item_id: intern(v.item_id),
    item_name: intern(text(v.item_name) ?? v.item_id),
    gross_kg: v.gross_kg,
    tare_kg: v.tare_kg,
    net_kg: v.net_kg,
    barcode_payload: text(v.barcode_payload) ?? '',
    print_status: v.print_status as PrintStatus,
    scale_timestamp: text(v.scale_timestamp),
    scale_raw: text(v.scale_raw),
    exported_batch: text(v.exported_batch),
    reprints: NONE,
  };
}
