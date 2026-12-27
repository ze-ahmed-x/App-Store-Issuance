import { monthsInRange } from './dates.ts';
import { ExportLookup, emptyExportsIndex, type ExportBatch, type ExportsIndex } from './exportsIndex.ts';
import { makeRowMatcher, matchesExportState } from './filter.ts';
import { parseMonth, type MonthData, type StoredRow } from './jsonl.ts';
import { SummaryBuilder } from './summary.ts';
import type { HistoryFilter, HistoryRow, HistorySummary } from './types.ts';

export interface DamagedFile {
  month: string;
  count: number;
  lineNumbers: number[];
}

export interface HistoryPage {
  summary: HistorySummary;
  /** Newest first. */
  rows: HistoryRow[];
  page: number;
  pageCount: number;
  skippedLinesCount: number;
  damaged: DamagedFile[];
  /** Organisations and items present in the loaded files, for the filter lists. */
  orgs: Array<{ id: string; name: string }>;
  items: Array<{ id: string; name: string }>;
}

interface LoadedMonth {
  /** Size and modified time of the file this was read from. */
  signature: string;
  data: MonthData;
  /** Latest export batch per row, in step with data.rows. */
  batches: Array<string | null>;
}

/**
 * Holds parsed months and answers queries over them. It does no file access, so
 * it runs the same in a web worker, in Node and in tests.
 */
export class HistoryEngine {
  private months = new Map<string, LoadedMonth>();
  private exports = new ExportLookup(emptyExportsIndex());
  private cached: {
    key: string;
    /** References into the loaded months, newest first; rows are built only for the page shown. */
    hits: StoredRow[];
    hitBatches: Array<string | null>;
    page: Omit<HistoryPage, 'rows' | 'page' | 'pageCount'>;
  } | null = null;

  hasMonth(month: string, signature: string): boolean {
    return this.months.get(month)?.signature === signature;
  }

  loadMonth(month: string, signature: string, content: string | Uint8Array): void {
    const data = parseMonth(content);
    this.months.set(month, { signature, data, batches: this.resolveBatches(data.rows) });
    this.cached = null;
  }

  /** Forgets every month not listed. */
  keepOnly(months: ReadonlySet<string>): void {
    for (const m of this.months.keys()) {
      if (!months.has(m)) {
        this.months.delete(m);
        this.cached = null;
      }
    }
  }

  setExportsIndex(index: ExportsIndex): void {
    this.exports = new ExportLookup(index);
    for (const m of this.months.values()) m.batches = this.resolveBatches(m.data.rows);
    this.cached = null;
  }

  query(filter: HistoryFilter, page: number, pageSize: number): HistoryPage {
    const { hits, hitBatches, page: base } = this.run(filter);
    const pageCount = Math.max(1, Math.ceil(hits.length / pageSize));
    const at = Math.min(Math.max(0, page), pageCount - 1);
    const start = at * pageSize;
    const rows = hits.slice(start, start + pageSize).map((r, i) => toHistoryRow(r, hitBatches[start + i]!));
    return { ...base, rows, page: at, pageCount };
  }

  /** Every matching row, oldest first, for an export. */
  matching(filter: HistoryFilter): HistoryRow[] {
    const { hits, hitBatches } = this.run(filter);
    return hits.map((r, i) => toHistoryRow(r, hitBatches[i]!)).reverse();
  }

  batchesFor(row: { label_seq: string; timestamp: string }): ExportBatch[] {
    return this.exports.batchesFor(row.label_seq, row.timestamp);
  }

  private resolveBatches(rows: StoredRow[]): Array<string | null> {
    return rows.map((r) => this.exports.latestFor(r.label_seq, r.timestamp) ?? r.exported_batch);
  }

  private run(filter: HistoryFilter) {
    const key = JSON.stringify(filter);
    if (this.cached?.key === key) return this.cached;

    const matches = makeRowMatcher(filter);
    const summary = new SummaryBuilder();
    const hits: StoredRow[] = [];
    const hitBatches: Array<string | null> = [];
    const damaged: DamagedFile[] = [];
    const orgs = new Map<string, string>();
    const items = new Map<string, string>();
    let skippedLinesCount = 0;

    for (const month of monthsInRange(filter.fromDate, filter.toDate).reverse()) {
      const loaded = this.months.get(month);
      if (!loaded) continue;
      const { rows, skippedLinesCount: skipped, skippedLineNumbers } = loaded.data;
      if (skipped > 0) {
        skippedLinesCount += skipped;
        damaged.push({ month, count: skipped, lineNumbers: skippedLineNumbers });
      }
      for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i]!;
        if (!orgs.has(r.org_id)) orgs.set(r.org_id, r.org_name);
        if (!items.has(r.item_id)) items.set(r.item_id, r.item_name);
        const batch = loaded.batches[i]!;
        if (!matches(r) || !matchesExportState(batch, filter.exportState)) continue;
        summary.add(r, r.reprints.length, batch);
        hits.push(r);
        hitBatches.push(batch);
      }
    }

    const list = (m: Map<string, string>) =>
      [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    this.cached = {
      key,
      hits,
      hitBatches,
      page: { summary: summary.result(), skippedLinesCount, damaged, orgs: list(orgs), items: list(items) },
    };
    return this.cached;
  }
}

const toHistoryRow = (r: StoredRow, batch: string | null): HistoryRow => ({
  ...r,
  reprint_count: r.reprints.length,
  exported_batch: batch,
  export_state: batch === null ? 'PENDING_EXPORT' : 'EXPORTED',
});
