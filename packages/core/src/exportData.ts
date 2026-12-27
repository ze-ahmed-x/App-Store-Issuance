import type { HistoryRow, HistorySummary } from './types.ts';

/** What an exported file says about itself. */
export interface ExportMeta {
  depotName: string;
  stationId: string;
  batchId: string | null;
  createdAt: string;
  /** Label and value pairs describing the filter that was on screen. */
  filterLines: Array<[string, string]>;
}

export interface ExportInput {
  meta: ExportMeta;
  summary: HistorySummary;
  /** Oldest first. */
  rows: HistoryRow[];
}

/** "2026-12-25T18:52:11+05:00" as "2026-12-25 18:52:11", the clock time at the depot. */
export const wallClock = (timestamp: string): string => timestamp.slice(0, 19).replace('T', ' ');
