import {
  makeBatchId, monthsInRange, parseExportsIndex, resolveMonthFiles, toIsoDate, toLocalTimestamp,
  type ArchiveLog, type ExportBatch, type ExportsIndex, type HistoryFilter, type HistoryPage, type MonthFileInfo,
} from '@depot/core';
import type { Destination, Platform, Space } from '../platform/types.ts';
import { createEngineHost, type EngineHost } from './host.ts';

export interface QueryResult extends HistoryPage {
  /** exports_index.json could not be read in full, so some rows may show as pending. */
  exportsIndexDamaged: boolean;
  /** Months in this range that were backed up and removed from the device. */
  removed: Array<{ month: string; destination: string }>;
}

export interface ExportResult {
  destination: Destination;
  rows: number;
  exportedBefore: number;
  batchId: string | null;
}

const signatureOf = (f: MonthFileInfo) => `${f.size}:${f.modifiedMs}`;

/** Loads the month files a query needs, once each, and asks the engine about them. */
export class HistoryClient {
  private host: EngineHost = createEngineHost();
  private loaded = new Map<string, string>();
  private index: ExportsIndex | null = null;
  private indexDamaged = false;
  private last: Promise<unknown> = Promise.resolve();
  private platform: Platform;
  private space: Space;

  constructor(platform: Platform, space: Space) {
    this.platform = platform;
    this.space = space;
  }

  close(): void {
    this.host.close();
  }

  /**
   * Loads the current month ahead of time, so History opens on Today without
   * waiting for the disk. Also lets go of any other months still held.
   */
  async warm(): Promise<void> {
    const today = toIsoDate(new Date());
    const filter: HistoryFilter = {
      fromDate: today, toDate: today, orgId: null, itemId: null, search: '', printStatus: null, exportState: null,
    };
    // A failure here shows up properly when History itself asks.
    await this.query(filter, 0, 1).catch(() => undefined);
  }

  /**
   * Returns null if `signal` was aborted, which happens when a newer query has
   * replaced this one. Queries run one at a time, so none reads a month twice.
   */
  query(...args: Parameters<HistoryClient['run']>): Promise<QueryResult | null> {
    const next = this.last.then(() => (args[3]?.aborted ? null : this.run(...args)));
    this.last = next.catch(() => undefined);
    return next;
  }

  private async run(
    filter: HistoryFilter,
    page: number,
    pageSize: number,
    signal?: AbortSignal,
    onProgress?: (done: number, total: number) => void,
  ): Promise<QueryResult | null> {
    await this.loadIndex();
    const files = resolveMonthFiles(filter.fromDate, filter.toDate, await this.platform.listMonths(this.space));
    const missing = files.filter((f) => this.loaded.get(f.month) !== signatureOf(f));

    // Months outside the range are let go, except the current one: every visit starts there.
    const keep = new Set([...files.map((f) => f.month), toIsoDate(new Date()).slice(0, 7)]);
    if ([...this.loaded.keys()].some((m) => !keep.has(m))) {
      for (const m of [...this.loaded.keys()]) if (!keep.has(m)) this.loaded.delete(m);
      await this.host.keepOnly([...keep]);
    }

    let done = 0;
    for (const f of missing) {
      if (signal?.aborted) return null;
      onProgress?.(done++, missing.length);
      const bytes = await this.platform.readMonth(this.space, f.month);
      await this.host.loadMonth(f.month, signatureOf(f), bytes);
      this.loaded.set(f.month, signatureOf(f));
    }
    if (signal?.aborted) return null;
    const result = await this.host.query(filter, page, pageSize);
    const removed = await this.removedMonths(filter);
    return signal?.aborted ? null : { ...result, exportsIndexDamaged: this.indexDamaged, removed };
  }

  batchesFor(row: { label_seq: string; timestamp: string }): Promise<ExportBatch[]> {
    return this.host.batchesFor({ label_seq: row.label_seq, timestamp: row.timestamp });
  }

  /**
   * Saves every matching row. An Excel export is recorded in exports_index.json,
   * and only once the file is complete, so a failed save leaves rows pending.
   */
  async export(
    filter: HistoryFilter,
    format: 'xlsx' | 'csv',
    about: { depotName: string; stationId: string; filterLines: Array<[string, string]> },
  ): Promise<ExportResult | null> {
    const now = new Date();
    const createdAt = toLocalTimestamp(now, true);
    const batchId = format === 'xlsx' ? makeBatchId(now, about.stationId) : null;
    const span = filter.fromDate === filter.toDate ? filter.fromDate : `${filter.fromDate} to ${filter.toDate}`;
    const destination = await this.platform.chooseFile(
      `Weighments ${span}.${format}`,
      format === 'xlsx' ? { extension: 'xlsx', label: 'Excel workbook' } : { extension: 'csv', label: 'CSV file' },
    );
    if (!destination) return null;

    // Picks up anything weighed since the table was drawn.
    if (!(await this.query(filter, 0, 1))) return null;
    const built = await this.host.build(filter, format, { ...about, batchId, createdAt });
    await this.platform.writeFile(destination, built.bytes);

    if (batchId) {
      const batch: ExportBatch = {
        batch_id: batchId,
        created_at: createdAt,
        file_name: destination.label,
        row_count: built.summary.rows,
        net_kg: built.summary.netKg,
        filter: about.filterLines.map(([k, v]) => `${k}: ${v}`).join(', '),
        label_runs: built.labelRuns,
      };
      const index: ExportsIndex = { version: 1, batches: [...this.index!.batches, batch] };
      try {
        await this.platform.writeDoc(this.space, 'exports_index', JSON.stringify(index));
      } catch (e) {
        throw new Error(`The file was saved, but its rows could not be marked as exported. ${String(e)}`);
      }
      this.index = index;
      await this.host.setExportsIndex(index);
    }
    return { destination, rows: built.summary.rows, exportedBefore: built.exportedBefore, batchId };
  }

  private async removedMonths(filter: HistoryFilter): Promise<QueryResult['removed']> {
    const text = await this.platform.readDoc(this.space, 'archive_log');
    if (!text) return [];
    try {
      const log = JSON.parse(text) as ArchiveLog;
      const wanted = new Set(monthsInRange(filter.fromDate, filter.toDate));
      return log.removed
        .filter((r) => wanted.has(r.month))
        .map((r) => ({ month: r.month, destination: log.backups.find((b) => b.id === r.backup_id)?.destination ?? r.backup_id }));
    } catch {
      return [];
    }
  }

  private async loadIndex(): Promise<void> {
    if (this.index) return;
    const { index, damaged } = parseExportsIndex(await this.platform.readDoc(this.space, 'exports_index'));
    this.index = index;
    this.indexDamaged = damaged;
    await this.host.setExportsIndex(index);
  }
}
