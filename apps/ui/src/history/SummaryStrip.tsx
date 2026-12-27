import type { HistorySummary } from '@depot/core';
import { count, kg, plural } from '../ui/format.ts';

export function SummaryStrip(props: { summary: HistorySummary; onShowPending(): void }) {
  const s = props.summary;
  const share = s.rows === 0 ? 0 : (s.exportedRows / s.rows) * 100;
  return (
    <section className="summary" aria-label="Totals for the rows shown">
      <div className="indicator">
        <span className="indicator-label">Total net weight</span>
        <span className="indicator-value">
          {kg(s.netKg)} <small>kg</small>
        </span>
      </div>
      <dl className="facts">
        <div>
          <dt>Weighments</dt>
          <dd>{count(s.rows)}</dd>
        </div>
        <div>
          <dt>Total gross weight</dt>
          <dd>
            {kg(s.grossKg)} <small>kg</small>
          </dd>
        </div>
        <div>
          <dt>Reprints</dt>
          <dd>
            {count(s.reprints)}
            {s.reprints > 0 && <small> on {plural(s.reprintedRows, 'label')}</small>}
          </dd>
        </div>
        <div className="fact-export">
          <dt>Export status</dt>
          <dd>
            <div className="split" aria-hidden="true">
              <span style={{ width: `${share}%` }} />
            </div>
            <div className="split-key">
              <span>{count(s.exportedRows)} exported</span>
              {s.pendingRows > 0 ? (
                <button type="button" className="link link-pending" onClick={props.onShowPending}>
                  {count(s.pendingRows)} pending
                </button>
              ) : (
                <span>0 pending</span>
              )}
            </div>
          </dd>
        </div>
      </dl>
    </section>
  );
}
