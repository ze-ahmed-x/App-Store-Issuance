import type { HistoryFilter, HistoryRow, WeighmentRecord } from '../src/index.ts';

export const record = (over: Partial<WeighmentRecord> = {}): WeighmentRecord => ({
  label_seq: 'S1-000001',
  timestamp: '2026-12-25T10:00:00+05:00',
  org_id: 'ORG-01',
  org_name: 'Central Kitchen',
  item_id: 'FLOUR',
  item_name: 'Wheat flour',
  gross_kg: 50.12,
  tare_kg: 0.12,
  net_kg: 50,
  barcode_payload: 'S1-000001|ORG-01|FLOUR|50.000|20261225T1000',
  print_status: 'PRINTED',
  scale_timestamp: '2026-12-25T09:59:59.412+05:00',
  scale_raw: 'ST,GS,+   50.12kg',
  exported_batch: null,
  ...over,
});

export const line = (over: Partial<WeighmentRecord> = {}) => `${JSON.stringify(record(over))}\n`;

export const row = (over: Partial<HistoryRow> = {}): HistoryRow => ({
  ...record(),
  reprint_count: 0,
  reprints: [],
  export_state: 'PENDING_EXPORT',
  ...over,
});

export const filter = (over: Partial<HistoryFilter> = {}): HistoryFilter => ({
  fromDate: '2026-12-01',
  toDate: '2026-12-31',
  orgId: null,
  itemId: null,
  search: '',
  printStatus: null,
  exportState: null,
  ...over,
});
