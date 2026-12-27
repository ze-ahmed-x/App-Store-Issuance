import {
  addMonths, emptyArchiveLog, monthsInRange, sampleMonth, toIsoDate, toLocalTimestamp,
  isArchivable, parseMonth, type ArchiveLog, type ArchiveMonth, type ExportsIndex,
} from '@depot/core';
import type { Platform } from './types.ts';

/**
 * Stands in for the device when the app is opened in an ordinary browser, for
 * development and for a look round. Nothing is kept after the page is closed.
 */
export function createBrowserPlatform(perDay: number): Platform {
  const files = new Map<string, { text: string; modifiedMs: number }>();
  const docs = new Map<string, string>();
  const today = toIsoDate(new Date());
  const encoder = new TextEncoder();
  const offset = toLocalTimestamp(new Date()).slice(-6);

  let seq = 1;
  for (const month of monthsInRange(addMonths(today, -15), today)) {
    const isNow = month === today.slice(0, 7);
    const s = sampleMonth({
      month,
      perDay,
      firstSeq: seq,
      lastDay: isNow ? Number(today.slice(8)) : undefined,
      offset,
      // Two files that a power cut left unfinished.
      truncateLast: isNow || month === addMonths(today, -3).slice(0, 7),
    });
    files.set(month, { text: s.text, modifiedMs: Date.now() });
    if (!isNow) addExport(month, seq, s.nextSeq - 1);
    seq = s.nextSeq;
  }

  function addExport(month: string, first: number, last: number) {
    const index: ExportsIndex = docs.has('exports_index')
      ? (JSON.parse(docs.get('exports_index')!) as ExportsIndex)
      : { version: 1, batches: [] };
    const next = addMonths(`${month}-01`, 1);
    const label = (n: number) => `S1-${String(n).padStart(6, '0')}`;
    index.batches.push({
      batch_id: `EXP-${next.replace(/-/g, '')}-081500-S1`,
      created_at: `${next}T08:15:00.000${offset}`,
      file_name: `Weighments ${month}.xlsx`,
      row_count: last - first + 1,
      net_kg: 0,
      filter: month,
      label_runs: [[label(first), label(last)]],
    });
    docs.set('exports_index', JSON.stringify(index));
  }

  const log = (): ArchiveLog =>
    docs.has('archive_log') ? (JSON.parse(docs.get('archive_log')!) as ArchiveLog) : emptyArchiveLog();
  const fingerprint = (text: string) => `${text.length}:${text.slice(-80)}`;

  const list = (): ArchiveMonth[] =>
    [...files].map(([month, f]) => {
      const m = parseMonth(f.text);
      return {
        month,
        size: encoder.encode(f.text).length,
        modifiedMs: f.modifiedMs,
        rows: m.rows.length,
        damagedLines: m.skippedLinesCount,
        sha256: fingerprint(f.text),
      };
    });

  return {
    isTablet: false,
    deviceInfo: async () => ({ platform: 'browser', serialPorts: [], windowsPrinters: [], dataFolder: 'In this browser tab only' }),
    listMonths: async () =>
      [...files].map(([month, f]) => ({ month, size: f.text.length, modifiedMs: f.modifiedMs })),
    readMonth: async (_space, month) => encoder.encode(files.get(month)?.text ?? ''),
    async appendLine(_space, month, line) {
      const text = files.get(month)?.text ?? '';
      const gap = text === '' || text.endsWith('\n') ? '' : '\n';
      files.set(month, { text: `${text}${gap}${line}\n`, modifiedMs: Date.now() });
    },
    nextLabelSeq: async (_space, station) => `${station}-${String(seq++).padStart(6, '0')}`,
    readDoc: async (_space, name) => docs.get(name) ?? null,
    writeDoc: async (_space, name, text) => void docs.set(name, text),
    writePracticeMonth: async () => undefined,

    chooseFile: async (suggestedName) => ({ address: suggestedName, label: suggestedName }),
    chooseFolder: async () => ({ address: 'backup', label: 'a sample folder' }),
    async writeFile(to, bytes) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes as BlobPart]));
      a.download = to.address;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    },

    archiveList: async () => list(),
    async archiveBackup(_space, months, kind, to, id, createdAt) {
      const receipt = {
        id, created_at: createdAt, kind, destination: to.label,
        files: list()
          .filter((m) => months.includes(m.month))
          .map(({ month, sha256, size, rows }) => ({ month, sha256, size, rows })),
      };
      const l = log();
      l.backups.push(receipt);
      docs.set('archive_log', JSON.stringify(l));
      return receipt;
    },
    async archiveRemove(_space, months) {
      const l = log();
      for (const m of list().filter((x) => months.includes(x.month))) {
        if (!isArchivable(m.month, today.slice(0, 7))) throw new Error(`${m.month} is not yet wholly older than 12 months`);
        l.removed.push({ month: m.month, removed_at: toLocalTimestamp(new Date()), backup_id: l.backups[l.backups.length - 1]!.id, rows: m.rows });
        files.delete(m.month);
      }
      docs.set('archive_log', JSON.stringify(l));
      return l;
    },

    watchScale: (_connection, _poll, onEvent) => {
      onEvent({ type: 'disconnected', reason: 'A browser cannot reach the scale' });
      return () => undefined;
    },
    sendToPrinter: async () => {
      throw new Error('A browser cannot reach the printer');
    },
  };
}
