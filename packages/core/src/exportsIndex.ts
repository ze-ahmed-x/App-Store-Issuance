/**
 * exports_index.json records which labels went into which Excel export.
 * Labels are kept as runs ("S1-000100".."S1-000450"), so exporting a whole year
 * adds a few lines to the file instead of 100,000 numbers.
 */
export interface ExportBatch {
  batch_id: string;
  created_at: string;
  file_name: string;
  row_count: number;
  net_kg: number;
  /** Plain words, e.g. "2026-12-01 to 2026-12-25, Wheat flour". */
  filter: string;
  label_runs: Array<[first: string, last: string]>;
}

export interface ExportsIndex {
  version: 1;
  batches: ExportBatch[];
}

export const emptyExportsIndex = (): ExportsIndex => ({ version: 1, batches: [] });

/** Never throws: an unreadable index means "nothing known to be exported". */
export function parseExportsIndex(text: string | null): { index: ExportsIndex; damaged: boolean } {
  if (text === null || text.trim() === '') return { index: emptyExportsIndex(), damaged: false };
  try {
    const v = JSON.parse(text) as Partial<ExportsIndex>;
    if (!Array.isArray(v.batches)) return { index: emptyExportsIndex(), damaged: true };
    const good = v.batches.filter(
      (b) =>
        b &&
        typeof b.batch_id === 'string' &&
        typeof b.created_at === 'string' &&
        Array.isArray(b.label_runs) &&
        b.label_runs.every((r) => Array.isArray(r) && r.every((x) => typeof x === 'string')),
    );
    return { index: { version: 1, batches: good }, damaged: good.length !== v.batches.length };
  } catch {
    return { index: emptyExportsIndex(), damaged: true };
  }
}

const splitSeq = (seq: string): { prefix: string; n: number; width: number } | null => {
  const m = /^(.*?)(\d{1,15})$/.exec(seq);
  return m ? { prefix: m[1]!, n: Number(m[2]), width: m[2]!.length } : null;
};

export function toRuns(labelSeqs: Iterable<string>): Array<[string, string]> {
  const loose: Array<[string, string]> = [];
  const groups = new Map<string, number[]>();
  for (const seq of new Set(labelSeqs)) {
    const p = splitSeq(seq);
    if (!p) {
      loose.push([seq, seq]);
      continue;
    }
    const key = `${p.width}:${p.prefix}`;
    const list = groups.get(key);
    if (list) list.push(p.n);
    else groups.set(key, [p.n]);
  }
  const runs: Array<[string, string]> = [];
  for (const [key, numbers] of groups) {
    const cut = key.indexOf(':');
    const width = Number(key.slice(0, cut));
    const prefix = key.slice(cut + 1);
    const name = (n: number) => prefix + String(n).padStart(width, '0');
    numbers.sort((a, b) => a - b);
    let first = numbers[0]!;
    let last = first;
    for (const n of numbers.slice(1)) {
      if (n === last + 1) {
        last = n;
      } else {
        runs.push([name(first), name(last)]);
        first = last = n;
      }
    }
    runs.push([name(first), name(last)]);
  }
  return [...runs, ...loose];
}

interface BatchRuns {
  batch: ExportBatch;
  createdMs: number;
  /** Sorted, non-overlapping [first, last] numbers per "width:prefix". */
  groups: Map<string, Array<[number, number]>>;
  loose: Set<string>;
}

/** Looks up the batches a label belongs to without expanding the runs. */
export class ExportLookup {
  /** Oldest first. */
  private batches: BatchRuns[];

  constructor(index: ExportsIndex) {
    this.batches = index.batches
      .map((batch) => {
        const entry: BatchRuns = {
          batch,
          createdMs: Date.parse(batch.created_at),
          groups: new Map(),
          loose: new Set(),
        };
        for (const [a, b] of batch.label_runs) {
          const pa = splitSeq(a);
          const pb = splitSeq(b);
          if (pa && pb && pa.prefix === pb.prefix && pa.width === pb.width) {
            const key = `${pa.width}:${pa.prefix}`;
            const list = entry.groups.get(key);
            if (list) list.push([pa.n, pb.n]);
            else entry.groups.set(key, [[pa.n, pb.n]]);
          } else {
            entry.loose.add(a).add(b);
          }
        }
        for (const list of entry.groups.values()) list.sort((x, y) => x[0] - y[0]);
        return entry;
      })
      .sort((x, y) => x.createdMs - y.createdMs);
  }

  /** Every batch that holds this label, oldest first. */
  batchesFor(labelSeq: string, timestamp: string): ExportBatch[] {
    const matches = this.matcher(labelSeq, timestamp);
    return this.batches.filter(matches).map((b) => b.batch);
  }

  latestFor(labelSeq: string, timestamp: string): string | null {
    if (this.batches.length === 0) return null;
    const matches = this.matcher(labelSeq, timestamp);
    for (let i = this.batches.length - 1; i >= 0; i--) {
      if (matches(this.batches[i]!)) return this.batches[i]!.batch.batch_id;
    }
    return null;
  }

  private matcher(labelSeq: string, timestamp: string): (b: BatchRuns) => boolean {
    const p = splitSeq(labelSeq);
    const key = p && `${p.width}:${p.prefix}`;
    const weighedMs = Date.parse(timestamp);
    return (b) => {
      // A weighment made after the export cannot have been in it. This only
      // matters if a label counter was ever reset and a number was used twice.
      if (b.createdMs < weighedMs) return false;
      if (!p) return b.loose.has(labelSeq);
      const runs = b.groups.get(key!);
      return runs !== undefined && inRuns(runs, p.n);
    };
  }
}

function inRuns(runs: Array<[number, number]>, n: number): boolean {
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [first, last] = runs[mid]!;
    if (n < first) hi = mid - 1;
    else if (n > last) lo = mid + 1;
    else return true;
  }
  return false;
}

export function makeBatchId(now: Date, stationId: string): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `EXP-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}` +
    `-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${stationId}`
  );
}
