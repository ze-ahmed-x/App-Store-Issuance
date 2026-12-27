import {
  localDateOf, makeBarcodePayload, MANUAL_WEIGHT, printerFault, printableFrame, renderLabel, reprintJob, statusQuery, toLocalTimestamp,
  type DepotHardware, type HistoryRow, type LiveWeight, type PrintJob, type PrintResult, type WeighmentEvent,
  type WeighmentRecord,
} from '@depot/core';
import { errorText, type Platform, type Space } from '../platform/types.ts';
import type { Config, Item, Org } from './config.ts';

export function createHardware(platform: Platform, config: Config): DepotHardware {
  return {
    async printBarcode(job: PrintJob): Promise<PrintResult> {
      if (config.practice) {
        await new Promise((r) => setTimeout(r, 300));
        return { ok: true };
      }
      if (!config.printer) return { ok: false, reason: 'No printer is set up. Choose one in Settings.' };
      try {
        const bytes = renderLabel(job, config.label);
        if (config.printer.kind !== 'windowsPrinter') {
          const reply = await platform.sendToPrinter(config.printer, statusQuery(config.label.language), 400);
          const fault = printerFault(config.label.language, reply);
          if (fault) return { ok: false, reason: fault };
        }
        await platform.sendToPrinter(config.printer, bytes, 0);
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: errorText(e) };
      }
    },
  };
}

const monthOf = (timestamp: string) => localDateOf(timestamp).slice(0, 7);

const appendEvent = (platform: Platform, space: Space, e: WeighmentEvent) =>
  platform.appendLine(space, monthOf(e.record_ts), JSON.stringify(e));

export interface Saved {
  record: WeighmentRecord;
  print: PrintResult;
}

/**
 * Stores the weighment before printing it. If the power goes in between, the
 * record is safe and shows as Queued.
 */
export async function saveAndPrint(
  platform: Platform,
  config: Config,
  /** `org` is null when issued without one; `reading` is null when the weight was typed. */
  input: { org: Org | null; item: Item; tareKg: number; grossKg: number; reading: LiveWeight | null },
): Promise<Saved> {
  const space: Space = config.practice ? 'practice' : 'live';
  const { org, item, reading } = input;
  const grams = (kg: number) => Math.round(kg * 1000);
  const base = {
    label_seq: await platform.nextLabelSeq(space, config.stationId),
    timestamp: toLocalTimestamp(new Date()),
    org_id: org?.id ?? '',
    item_id: item.id,
    net_kg: (grams(input.grossKg) - grams(input.tareKg)) / 1000,
  };
  const record: WeighmentRecord = {
    ...base,
    org_name: org?.name ?? '',
    item_name: item.name,
    gross_kg: input.grossKg,
    tare_kg: input.tareKg,
    barcode_payload: makeBarcodePayload(base, config.label.codeType),
    print_status: 'QUEUED',
    scale_timestamp: reading && toLocalTimestamp(new Date(reading.at), true),
    scale_raw: reading ? printableFrame(reading.raw) : MANUAL_WEIGHT,
    exported_batch: null,
  };
  await platform.appendLine(space, monthOf(record.timestamp), JSON.stringify({ type: 'weighment', ...record }));

  const print = await createHardware(platform, config).printBarcode({ label: record, reprint: false });
  record.print_status = print.ok ? 'PRINTED' : 'FAILED';
  // The weighment itself is safe by now. If this note cannot be written the row
  // stays Queued in History, which is the cautious way to be wrong.
  await appendEvent(platform, space, {
    type: 'status',
    label_seq: record.label_seq,
    record_ts: record.timestamp,
    at: toLocalTimestamp(new Date()),
    print_status: record.print_status,
  }).catch(() => undefined);
  return { record, print };
}

/** Prints the same label again, marked REPRINT, and notes it against the original record. */
export async function reprint(platform: Platform, config: Config, row: HistoryRow): Promise<PrintResult> {
  const result = await createHardware(platform, config).printBarcode(reprintJob(row));
  await appendEvent(platform, config.practice ? 'practice' : 'live', {
    type: 'reprint',
    label_seq: row.label_seq,
    record_ts: row.timestamp,
    at: toLocalTimestamp(new Date()),
    ok: result.ok,
  }).catch((e: unknown) => {
    if (result.ok) throw new Error(`The label was printed, but the reprint could not be recorded. ${errorText(e)}`);
  });
  return result;
}
