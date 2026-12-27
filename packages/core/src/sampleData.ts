import { daysInMonth } from './dates.ts';
import { makeBarcodePayload } from './label.ts';
import type { PrintStatus, WeighmentEvent, WeighmentRecord } from './types.ts';

/** Made-up records for practice mode, the browser preview, tests and timing runs. */

export const SAMPLE_ORGS = [
  { id: 'ORG-01', name: 'Central Kitchen' },
  { id: 'ORG-02', name: 'North Camp Mess' },
  { id: 'ORG-03', name: 'Training Wing Mess' },
  { id: 'ORG-04', name: 'Field Hospital Kitchen' },
  { id: 'ORG-05', name: 'Transport Company' },
  { id: 'ORG-06', name: 'River Post Canteen' },
];

export const SAMPLE_ITEMS = [
  { id: 'FLOUR', name: 'Wheat flour', tare_kg: 0.12, typical_kg: 50 },
  { id: 'RICE', name: 'Basmati rice', tare_kg: 0.15, typical_kg: 40 },
  { id: 'LENTIL', name: 'Red lentils', tare_kg: 0.1, typical_kg: 25 },
  { id: 'SUGAR', name: 'Sugar', tare_kg: 0.12, typical_kg: 50 },
  { id: 'GHEE', name: 'Cooking ghee', tare_kg: 1.1, typical_kg: 16 },
  { id: 'TEA', name: 'Black tea', tare_kg: 0.4, typical_kg: 10 },
  { id: 'SALT', name: 'Table salt', tare_kg: 0.08, typical_kg: 20 },
];

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export interface SampleOptions {
  month: string;
  perDay: number;
  firstSeq: number;
  stationId?: string;
  /** Stop after this day of the month (for a month still in progress). */
  lastDay?: number;
  /** UTC offset written on the timestamps. */
  offset?: string;
  /** Cut the final line short, as a power cut would. */
  truncateLast?: boolean;
}

export function sampleMonth(o: SampleOptions): { text: string; nextSeq: number; rows: number } {
  const [y, m] = o.month.split('-').map(Number);
  const rnd = random(y! * 100 + m!);
  const station = o.stationId ?? 'S1';
  const offset = o.offset ?? '+05:00';
  const lines: string[] = [];
  let seq = o.firstSeq;
  const last = Math.min(o.lastDay ?? 31, daysInMonth(y!, m!));
  for (let day = 1; day <= last; day++) {
    const step = (9 * 3600) / o.perDay;
    for (let i = 0; i < o.perDay; i++) {
      const second = Math.floor(8 * 3600 + (i + rnd() * 0.8) * step);
      const clock = `${pad(Math.floor(second / 3600))}:${pad(Math.floor(second / 60) % 60)}:${pad(second % 60)}`;
      const timestamp = `${o.month}-${pad(day)}T${clock}${offset}`;
      const org = SAMPLE_ORGS[Math.floor(rnd() ** 1.4 * SAMPLE_ORGS.length)]!;
      const item = SAMPLE_ITEMS[Math.floor(rnd() ** 1.3 * SAMPLE_ITEMS.length)]!;
      const gross = Math.round((item.typical_kg + item.tare_kg + (rnd() - 0.4) * 0.9) * 50) / 50;
      const net = round3(gross - item.tare_kg);
      const roll = rnd();
      const status: PrintStatus = roll < 0.985 ? 'PRINTED' : roll < 0.995 ? 'FAILED' : 'QUEUED';
      const base = { label_seq: `${station}-${pad(seq++, 6)}`, org_id: org.id, item_id: item.id, net_kg: net, timestamp };
      const record: WeighmentRecord = {
        label_seq: base.label_seq,
        timestamp,
        org_id: org.id,
        org_name: org.name,
        item_id: item.id,
        item_name: item.name,
        gross_kg: gross,
        tare_kg: item.tare_kg,
        net_kg: net,
        barcode_payload: makeBarcodePayload(base, 'qr'),
        print_status: status,
        scale_timestamp: `${o.month}-${pad(day)}T${clock}.${pad(Math.floor(rnd() * 1000), 3)}${offset}`,
        scale_raw: `ST,GS,+${gross.toFixed(2).padStart(8)}kg`,
        exported_batch: null,
      };
      lines.push(JSON.stringify({ type: 'weighment', ...record }));
      if (rnd() < 0.02) {
        const e: WeighmentEvent = {
          type: 'reprint', label_seq: record.label_seq, record_ts: timestamp, at: timestamp, ok: true,
        };
        lines.push(JSON.stringify(e));
      }
    }
  }
  const rows = seq - o.firstSeq;
  let text = `${lines.join('\n')}\n`;
  if (o.truncateLast) text += '{"type":"weighment","label_seq":"S1-9999';
  return { text, nextSeq: seq, rows };
}
