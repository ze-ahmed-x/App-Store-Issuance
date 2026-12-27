import { wallClock, type ExportInput } from './exportData.ts';

const HEADER = [
  'label_seq', 'weighed_at', 'org_id', 'org_name', 'item_id', 'item_name',
  'gross_kg', 'tare_kg', 'net_kg', 'print_status', 'reprints', 'export_state',
  'exported_batch', 'barcode_payload', 'scale_timestamp',
];

/** Text that a spreadsheet would run as a formula is kept as text. */
const cell = (v: string | number): string => {
  if (typeof v === 'number') return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** UTF-8 with a byte-order mark, so Excel shows non-English names correctly. */
export function buildCsv({ rows }: ExportInput): Uint8Array {
  const lines = [HEADER.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.label_seq, wallClock(r.timestamp), r.org_id, r.org_name, r.item_id, r.item_name,
        r.gross_kg.toFixed(3), r.tare_kg.toFixed(3), r.net_kg.toFixed(3), r.print_status,
        r.reprint_count, r.export_state, r.exported_batch ?? '', r.barcode_payload,
        r.scale_timestamp ?? '',
      ]
        .map((v, i) => (i >= 6 && i <= 8 ? String(v) : cell(v)))
        .join(','),
    );
  }
  return new TextEncoder().encode(`\uFEFF${lines.join('\r\n')}\r\n`);
}
