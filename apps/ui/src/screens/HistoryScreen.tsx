import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  presetRange, toIsoDate,
  type HistoryFilter, type HistoryRow,
} from '@depot/core';
import type { Config } from '../depot/config.ts';
import { itemsOf, orgsOf } from '../depot/config.ts';
import type { HistoryClient, QueryResult } from '../engine/historyClient.ts';
import { ArchiveDrawer } from '../history/ArchiveDrawer.tsx';
import { DetailDrawer } from '../history/DetailDrawer.tsx';
import { FilterBar } from '../history/FilterBar.tsx';
import { HistoryCards, HistoryTable } from '../history/HistoryTable.tsx';
import { ReprintDialog } from '../history/ReprintDialog.tsx';
import { SummaryStrip } from '../history/SummaryStrip.tsx';
import { errorText, type Platform, type Space } from '../platform/types.ts';
import { count, NO_ORG, plural, showMonth, showRange, STATUS_LABEL } from '../ui/format.ts';
import { useNotices } from '../ui/notices.tsx';

const NARROW = '(max-width: 899px)';
const PAGE_SIZE = 50;

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const m = matchMedia(NARROW);
    const update = () => setNarrow(m.matches);
    m.addEventListener('change', update);
    return () => m.removeEventListener('change', update);
  }, []);
  return narrow;
}

const openingFilter = (today: string): HistoryFilter => ({
  ...presetRange('today', today),
  orgId: null,
  itemId: null,
  search: '',
  printStatus: null,
  exportState: null,
});

export function HistoryScreen(props: { platform: Platform; config: Config; client: HistoryClient }) {
  const { platform, config, client } = props;
  const space: Space = config.practice ? 'practice' : 'live';
  const notices = useNotices();
  const narrow = useNarrow();
  const today = toIsoDate(new Date());

  const [filter, setFilter] = useState(() => openingFilter(today));
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [openRow, setOpenRow] = useState<HistoryRow | null>(null);
  const [reprintRow, setReprintRow] = useState<HistoryRow | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [noticeClosed, setNoticeClosed] = useState('');
  const top = useRef<HTMLDivElement>(null);

  // A year of rows is not kept in memory once the screen is left.
  useEffect(() => () => void client.warm(), [client]);

  useEffect(() => {
    const abort = new AbortController();
    setProblem(null);
    client
      .query(filter, page, PAGE_SIZE, abort.signal, (done, total) => {
        if (total > 1) setProgress({ done, total });
      })
      .then((r) => {
        if (!r) return;
        setResult(r);
        setProgress(null);
      })
      .catch((e: unknown) => {
        if (abort.signal.aborted) return;
        setProgress(null);
        setProblem(errorText(e));
      });
    return () => abort.abort();
  }, [client, filter, page, version]);

  const change = useCallback((c: Partial<HistoryFilter>) => {
    setFilter((f) => ({ ...f, ...c }));
    setPage(0);
  }, []);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const goTo = (p: number) => {
    setPage(p);
    top.current?.scrollIntoView({ block: 'start' });
  };

  // Names from the settings list first, then any that only old records know.
  const orgs = useMemo(() => merge(orgsOf(config), result?.orgs), [config, result]);
  const items = useMemo(() => merge(itemsOf(config), result?.items), [config, result]);

  const filterLines = (): Array<[string, string]> => {
    const lines: Array<[string, string]> = [['From', filter.fromDate], ['To', filter.toDate]];
    if (filter.orgId !== null) lines.push(['Organization', orgs.find((o) => o.id === filter.orgId)?.name || filter.orgId || NO_ORG]);
    if (filter.itemId) lines.push(['Item', items.find((i) => i.id === filter.itemId)?.name ?? filter.itemId]);
    if (filter.printStatus) lines.push(['Print status', STATUS_LABEL[filter.printStatus]]);
    if (filter.exportState) lines.push(['Export status', filter.exportState === 'EXPORTED' ? 'Exported' : 'Pending export']);
    if (filter.search.trim()) lines.push(['Search', filter.search.trim()]);
    return lines;
  };

  const runExport = async (format: 'xlsx' | 'csv') => {
    setExporting(true);
    const busy = notices.show('busy', `Saving ${plural(result?.summary.rows ?? 0, 'weighment')}. Keep the drive connected.`);
    try {
      const done = await client.export(filter, format, {
        depotName: config.label.depotName,
        stationId: config.stationId,
        filterLines: filterLines(),
      });
      notices.dismiss(busy);
      if (done) {
        const again = done.exportedBefore > 0 && done.batchId ? ` ${count(done.exportedBefore)} of them had been exported before.` : '';
        notices.show(
          'good',
          `Saved ${plural(done.rows, 'weighment')} to ${done.destination.label}.` +
            (done.batchId ? ` Batch ${done.batchId}.${again}` : ' A CSV copy does not change export status.'),
        );
        refresh();
      }
    } catch (e) {
      notices.dismiss(busy);
      notices.show('bad', `Export not finished. ${errorText(e)}`);
    }
    setExporting(false);
  };

  const rows = result?.rows ?? [];
  const total = result?.summary.rows ?? 0;
  const first = result ? result.page * PAGE_SIZE + 1 : 0;
  const damageKey = result?.damaged.map((d) => `${d.month}:${d.count}`).join() ?? '';
  const empty = result !== null && total === 0;

  return (
    <div className="history" ref={top}>
      {result && <SummaryStrip summary={result.summary} onShowPending={() => change({ exportState: 'PENDING_EXPORT' })} />}
      {!result && <div className="summary summary-waiting" />}
      <FilterBar filter={filter} today={today} orgs={orgs} items={items} onChange={change} />

      {result && result.skippedLinesCount > 0 && noticeClosed !== damageKey && (
        <div className="damage" role="status">
          <span>
            {plural(result.skippedLinesCount, 'damaged line')} skipped in{' '}
            {result.damaged.map((d) => showMonth(d.month)).join(', ')}. This usually follows a power cut while saving. All
            other rows are shown.
          </span>
          <button type="button" className="link" onClick={() => setNoticeClosed(damageKey)}>
            Dismiss
          </button>
        </div>
      )}
      {result && result.removed.length > 0 && (
        <p className="archived">
          {result.removed.map((r) => showMonth(r.month)).join(', ')}{' '}
          {result.removed.length === 1 ? 'is' : 'are'} archived and no longer on this device. Backup:{' '}
          {[...new Set(result.removed.map((r) => r.destination))].join(' and ')}
        </p>
      )}
      {result?.exportsIndexDamaged && (
        <div className="damage" role="status">
          <span>The export list could not be read in full. Some exported rows may show as pending.</span>
        </div>
      )}
      {problem && (
        <div className="problem" role="alert">
          History could not be loaded. {problem}{' '}
          <button type="button" className="link" onClick={refresh}>
            Try again
          </button>
        </div>
      )}

      <div className="toolbar">
        <p aria-live="polite">
          {progress
            ? `Reading month ${progress.done + 1} of ${progress.total}`
            : result && `${plural(total, 'weighment')}, ${showRange(filter.fromDate, filter.toDate)}`}
        </p>
        <button type="button" className="btn btn-main" disabled={!total || exporting} onClick={() => void runExport('xlsx')}>
          Export to Excel
        </button>
        <button type="button" className="btn" disabled={!total || exporting} onClick={() => void runExport('csv')}>
          Export to CSV
        </button>
        <button type="button" className="btn" onClick={() => setArchiveOpen(true)}>
          Manage archive
        </button>
      </div>
      <div className="progress" aria-hidden="true">
        {progress && <span style={{ width: `${((progress.done + 1) / progress.total) * 100}%` }} />}
      </div>

      <div className={progress ? 'rows rows-stale' : 'rows'}>
        {result === null ? null : empty ? (
          <Empty filter={filter} today={today} onChange={change} />
        ) : narrow ? (
          <HistoryCards rows={rows} onOpen={setOpenRow} onReprint={setReprintRow} />
        ) : (
          <HistoryTable rows={rows} onOpen={setOpenRow} onReprint={setReprintRow} />
        )}
      </div>

      {result && result.pageCount > 1 && (
        <nav className="pager" aria-label="Pages">
          <button type="button" className="btn" disabled={result.page === 0} onClick={() => goTo(0)}>
            Newest
          </button>
          <button type="button" className="btn" disabled={result.page === 0} onClick={() => goTo(result.page - 1)}>
            Previous
          </button>
          <span>
            {count(first)} to {count(first + rows.length - 1)} of {count(total)}
          </span>
          <button type="button" className="btn" disabled={result.page >= result.pageCount - 1} onClick={() => goTo(result.page + 1)}>
            Next
          </button>
          <button type="button" className="btn" disabled={result.page >= result.pageCount - 1} onClick={() => goTo(result.pageCount - 1)}>
            Oldest
          </button>
        </nav>
      )}

      {openRow && (
        <DetailDrawer
          row={openRow}
          client={client}
          onClose={() => setOpenRow(null)}
          onReprint={() => {
            setReprintRow(openRow);
            setOpenRow(null);
          }}
        />
      )}
      {reprintRow && (
        <ReprintDialog
          row={reprintRow}
          platform={platform}
          config={config}
          onClose={() => {
            setReprintRow(null);
            refresh();
          }}
          onDone={() => {
            setReprintRow(null);
            refresh();
          }}
        />
      )}
      {archiveOpen && (
        <ArchiveDrawer
          platform={platform}
          space={space}
          stationId={config.stationId}
          onChanged={refresh}
          onClose={() => setArchiveOpen(false)}
        />
      )}
    </div>
  );
}

function Empty(props: { filter: HistoryFilter; today: string; onChange(c: Partial<HistoryFilter>): void }) {
  const f = props.filter;
  const narrowed = f.orgId !== null || f.itemId || f.printStatus || f.exportState || f.search.trim();
  return (
    <div className="empty">
      <h2>No weighments {f.fromDate === f.toDate && f.toDate === props.today ? 'today' : 'in this range'}{narrowed ? ' match these filters' : ''}</h2>
      {narrowed ? (
        <button
          type="button"
          className="btn"
          onClick={() => props.onChange({ orgId: null, itemId: null, printStatus: null, exportState: null, search: '' })}
        >
          Clear filters
        </button>
      ) : (
        <button type="button" className="btn" onClick={() => props.onChange(presetRange('12m', props.today))}>
          Show the last 12 months
        </button>
      )}
    </div>
  );
}

function merge<T extends { id: string; name: string }>(known: T[], seen: Array<{ id: string; name: string }> = []) {
  const ids = new Set(known.map((k) => k.id));
  return [...known.map(({ id, name }) => ({ id, name })), ...seen.filter((s) => !ids.has(s.id))];
}
