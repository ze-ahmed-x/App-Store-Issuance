import type { WeighmentRecord } from './types.ts';

/** Everything a label shows. Built once at weighing and rebuilt unchanged for a reprint. */
export type LabelData = Pick<
  WeighmentRecord,
  | 'label_seq' | 'timestamp' | 'org_id' | 'org_name' | 'item_id' | 'item_name'
  | 'gross_kg' | 'tare_kg' | 'net_kg' | 'barcode_payload'
>;

export interface PrintJob {
  label: LabelData;
  /** Adds the small REPRINT marker. Nothing else on the label changes. */
  reprint: boolean;
}

export type PrintResult = { ok: true } | { ok: false; reason: string };

export interface DepotHardware {
  /** Resolves once the printer has accepted the job; never rejects. */
  printBarcode(job: PrintJob): Promise<PrintResult>;
}

/** The only way a historical row reaches the printer: its own number and time, untouched. */
export function reprintJob(row: LabelData): PrintJob {
  const {
    label_seq, timestamp, org_id, org_name, item_id, item_name,
    gross_kg, tare_kg, net_kg, barcode_payload,
  } = row;
  return {
    reprint: true,
    label: {
      label_seq, timestamp, org_id, org_name, item_id, item_name,
      gross_kg, tare_kg, net_kg, barcode_payload,
    },
  };
}
