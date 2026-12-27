import type { HistoryRow, HistorySummary } from './types.ts';

type Weights = Pick<HistoryRow, 'gross_kg' | 'tare_kg' | 'net_kg'>;
type Summed = Weights & Pick<HistoryRow, 'reprint_count' | 'exported_batch'>;

/** Adds up in whole grams, so 100,000 rows of 0.1 kg come to exactly 10,000 kg. */
export class SummaryBuilder {
  private gross = 0;
  private tare = 0;
  private net = 0;
  private rows = 0;
  private reprints = 0;
  private reprintedRows = 0;
  private exportedRows = 0;
  private batches = new Set<string>();

  add(r: Weights, reprintCount: number, batch: string | null): void {
    this.rows++;
    this.gross += Math.round(r.gross_kg * 1000);
    this.tare += Math.round(r.tare_kg * 1000);
    this.net += Math.round(r.net_kg * 1000);
    if (reprintCount > 0) {
      this.reprints += reprintCount;
      this.reprintedRows++;
    }
    if (batch !== null) {
      this.exportedRows++;
      this.batches.add(batch);
    }
  }

  result(): HistorySummary {
    return {
      rows: this.rows,
      grossKg: this.gross / 1000,
      tareKg: this.tare / 1000,
      netKg: this.net / 1000,
      reprints: this.reprints,
      reprintedRows: this.reprintedRows,
      pendingRows: this.rows - this.exportedRows,
      exportedRows: this.exportedRows,
      exportedBatches: this.batches.size,
    };
  }
}

export function summarize(rows: Iterable<Summed>): HistorySummary {
  const b = new SummaryBuilder();
  for (const r of rows) b.add(r, r.reprint_count, r.exported_batch);
  return b.result();
}
