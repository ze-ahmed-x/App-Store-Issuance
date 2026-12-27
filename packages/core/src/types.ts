export type PrintStatus = 'PRINTED' | 'QUEUED' | 'FAILED';
export type ExportState = 'PENDING_EXPORT' | 'EXPORTED';

/** Stands in `scale_raw` when a person typed the weight, so such records can be told apart. */
export const MANUAL_WEIGHT = 'MANUAL';

/** One weighment as stored: a single JSON line in data/YYYY-MM.jsonl. */
export interface WeighmentRecord {
  label_seq: string;
  /** Local wall-clock time with offset, e.g. 2026-12-25T18:52:11+05:00. */
  timestamp: string;
  /** Empty, like org_name, when issued without an organization. */
  org_id: string;
  org_name: string;
  item_id: string;
  item_name: string;
  gross_kg: number;
  tare_kg: number;
  net_kg: number;
  /** Exactly what the code on the label encodes. Reprints reuse it untouched. */
  barcode_payload: string;
  print_status: PrintStatus;
  /** When the indicator reading behind gross_kg arrived, to the millisecond. null if typed by hand. */
  scale_timestamp: string | null;
  /** The indicator's own text for that reading, or MANUAL_WEIGHT. */
  scale_raw: string | null;
  exported_batch: string | null;
}

/**
 * Later facts about a weighment. They are appended to the month file that holds
 * the weighment, so existing lines are never rewritten.
 */
export type WeighmentEvent =
  | {
      type: 'status';
      label_seq: string;
      record_ts: string;
      at: string;
      print_status: PrintStatus;
    }
  | { type: 'reprint'; label_seq: string; record_ts: string; at: string; ok: boolean };

export interface HistoryRow extends WeighmentRecord {
  /** Successful reprints only. */
  reprint_count: number;
  /** Times of successful reprints, oldest first. */
  reprints: string[];
  export_state: ExportState;
}

/** A row's identity. label_seq alone is not enough if a counter was ever reset. */
export const rowKey = (r: { label_seq: string; timestamp: string }) =>
  `${r.label_seq}|${r.timestamp}`;

export interface HistoryFilter {
  fromDate: string;
  toDate: string;
  orgId: string | null;
  itemId: string | null;
  search: string;
  printStatus: PrintStatus | null;
  exportState: ExportState | null;
}

export interface HistorySummary {
  rows: number;
  grossKg: number;
  tareKg: number;
  netKg: number;
  /** Total successful reprints across the matching rows. */
  reprints: number;
  /** Matching rows that were reprinted at least once. */
  reprintedRows: number;
  pendingRows: number;
  exportedRows: number;
  exportedBatches: number;
}

export interface MonthFileInfo {
  month: string;
  size: number;
  modifiedMs: number;
}
