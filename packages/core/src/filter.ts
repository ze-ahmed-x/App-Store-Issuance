import { localDateOf } from './dates.ts';
import type { ExportState, HistoryFilter, PrintStatus } from './types.ts';

interface Filterable {
  label_seq: string;
  timestamp: string;
  org_id: string;
  item_id: string;
  barcode_payload: string;
  print_status: PrintStatus;
}

/** Everything except export state, which is not stored on the row. */
export function makeRowMatcher(f: HistoryFilter): (r: Filterable) => boolean {
  const [from, to] = f.fromDate <= f.toDate ? [f.fromDate, f.toDate] : [f.toDate, f.fromDate];
  const needle = f.search.trim().toLowerCase();
  return (r) => {
    if (f.orgId !== null && r.org_id !== f.orgId) return false;
    if (f.itemId !== null && r.item_id !== f.itemId) return false;
    if (f.printStatus !== null && r.print_status !== f.printStatus) return false;
    const day = localDateOf(r.timestamp);
    if (day < from || day > to) return false;
    return (
      needle === '' ||
      r.label_seq.toLowerCase().includes(needle) ||
      r.org_id.toLowerCase().includes(needle) ||
      r.barcode_payload.toLowerCase().includes(needle)
    );
  };
}

export const matchesExportState = (batch: string | null, wanted: ExportState | null): boolean =>
  wanted === null || (batch === null) === (wanted === 'PENDING_EXPORT');
