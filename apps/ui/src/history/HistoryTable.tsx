import { memo, type MouseEvent } from 'react';
import { rowKey, type HistoryRow } from '@depot/core';
import { kg, NO_ORG, showDate, showTime, STATUS_LABEL } from '../ui/format.ts';

interface Props {
  rows: HistoryRow[];
  onOpen(row: HistoryRow): void;
  onReprint(row: HistoryRow): void;
}

export function PrintStatusText({ row }: { row: HistoryRow }) {
  return (
    <span className={`status status-${row.print_status.toLowerCase()}`}>
      {STATUS_LABEL[row.print_status]}
      {row.reprint_count > 0 && (
        <span className="badge" title={`Reprinted ${row.reprint_count} ${row.reprint_count === 1 ? 'time' : 'times'}`}>
          R{row.reprint_count}
        </span>
      )}
    </span>
  );
}

export function ExportStateText({ row }: { row: HistoryRow }) {
  return row.export_state === 'PENDING_EXPORT' ? (
    <span className="export-pending">Pending export</span>
  ) : (
    <span className="export-done">
      Exported <small>({row.exported_batch})</small>
    </span>
  );
}

const stop = (run: () => void) => (e: MouseEvent) => {
  e.stopPropagation();
  run();
};

export const HistoryTable = memo(function HistoryTable({ rows, onOpen, onReprint }: Props) {
  return (
    <table className="table">
      <thead>
        <tr>
          <th scope="col">Seq</th>
          <th scope="col">Date/Time</th>
          <th scope="col">Org</th>
          <th scope="col">Item</th>
          <th scope="col" className="num">Gross (kg)</th>
          <th scope="col" className="num">Tare (kg)</th>
          <th scope="col" className="num">Net (kg)</th>
          <th scope="col">Status</th>
          <th scope="col">Export</th>
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={rowKey(r)} onClick={() => onOpen(r)}>
            <td>
              <button type="button" className="link seq" onClick={stop(() => onOpen(r))}>
                {r.label_seq}
              </button>
            </td>
            <td className="when">
              {showDate(r.timestamp)} <b>{showTime(r.timestamp)}</b>
            </td>
            <td className="clip" title={r.org_id}>{r.org_name || NO_ORG}</td>
            <td className="clip">{r.item_name}</td>
            <td className="num">{kg(r.gross_kg)}</td>
            <td className="num">{kg(r.tare_kg)}</td>
            <td className="num net">{kg(r.net_kg)}</td>
            <td><PrintStatusText row={r} /></td>
            <td><ExportStateText row={r} /></td>
            <td className="act">
              <button type="button" className="btn btn-small" onClick={stop(() => onReprint(r))}>
                Reprint
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
});

export const HistoryCards = memo(function HistoryCards({ rows, onOpen, onReprint }: Props) {
  return (
    <ul className="cards">
      {rows.map((r) => (
        <li key={rowKey(r)} className="card" onClick={() => onOpen(r)}>
          <div className="card-main">
            <button type="button" className="link seq" onClick={stop(() => onOpen(r))}>
              {r.label_seq}
            </button>
            <span className="when">
              {showDate(r.timestamp)} <b>{showTime(r.timestamp)}</b>
            </span>
            <strong>{r.item_name}</strong>
            <span>{r.org_name || NO_ORG}</span>
          </div>
          <div className="card-weight">
            <span className="net">
              {kg(r.net_kg)} <small>kg net</small>
            </span>
            <span>Gross {kg(r.gross_kg)}</span>
            <span>Tare {kg(r.tare_kg)}</span>
          </div>
          <div className="card-foot">
            <PrintStatusText row={r} />
            <ExportStateText row={r} />
            <button type="button" className="btn btn-small" onClick={stop(() => onReprint(r))}>
              Reprint
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
});
