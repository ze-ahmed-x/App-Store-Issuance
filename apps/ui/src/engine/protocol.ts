import {
  buildCsv, buildXlsx, HistoryEngine, toRuns,
  type ExportBatch, type ExportMeta, type ExportsIndex, type HistoryFilter, type HistoryPage, type HistorySummary,
} from '@depot/core';

export interface BuiltFile {
  bytes: Uint8Array;
  summary: HistorySummary;
  labelRuns: Array<[string, string]>;
  /** Rows that an earlier export already holds. */
  exportedBefore: number;
}

/** The work that can take long enough to be felt, and so runs off the main thread. */
export interface EngineCalls {
  loadMonth(month: string, signature: string, bytes: Uint8Array): void;
  keepOnly(months: string[]): void;
  setExportsIndex(index: ExportsIndex): void;
  query(filter: HistoryFilter, page: number, pageSize: number): HistoryPage;
  batchesFor(row: { label_seq: string; timestamp: string }): ExportBatch[];
  build(filter: HistoryFilter, format: 'xlsx' | 'csv', meta: ExportMeta): BuiltFile;
}

export function createEngine(): EngineCalls {
  const engine = new HistoryEngine();
  return {
    loadMonth: (month, signature, bytes) => engine.loadMonth(month, signature, bytes),
    keepOnly: (months) => engine.keepOnly(new Set(months)),
    setExportsIndex: (index) => engine.setExportsIndex(index),
    query: (filter, page, pageSize) => engine.query(filter, page, pageSize),
    batchesFor: (row) => engine.batchesFor(row),
    build(filter, format, meta) {
      const rows = engine.matching(filter);
      const { summary } = engine.query(filter, 0, 1);
      const input = { meta, summary, rows };
      return {
        bytes: format === 'xlsx' ? buildXlsx(input) : buildCsv(input),
        summary,
        labelRuns: toRuns(rows.map((r) => r.label_seq)),
        exportedBefore: summary.exportedRows,
      };
    },
  };
}

export type CallName = keyof EngineCalls;
export interface Request {
  id: number;
  name: CallName;
  args: unknown[];
}
export type Response = { id: number; value: unknown } | { id: number; error: string };
