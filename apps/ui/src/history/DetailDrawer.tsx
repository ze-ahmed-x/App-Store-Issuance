import { useEffect, useState } from 'react';
import { MANUAL_WEIGHT, type ExportBatch, type HistoryRow } from '@depot/core';
import type { HistoryClient } from '../engine/historyClient.ts';
import { kg, NO_ORG, showDateTime, STATUS_LABEL } from '../ui/format.ts';
import { Sheet } from '../ui/Sheet.tsx';

export function DetailDrawer(props: { row: HistoryRow; client: HistoryClient; onReprint(): void; onClose(): void }) {
  const { row: r, client } = props;
  const [batches, setBatches] = useState<ExportBatch[]>([]);
  useEffect(() => {
    let current = true;
    void client.batchesFor(r).then((b) => {
      if (current) setBatches(b);
    });
    return () => {
      current = false;
    };
  }, [client, r]);

  return (
    <Sheet
      title={`Label ${r.label_seq}`}
      onClose={props.onClose}
      footer={
        <button type="button" className="btn btn-main" onClick={props.onReprint}>
          Reprint label
        </button>
      }
    >
      <div className="detail-weights">
        <div>
          <span>Gross</span>
          <b>{kg(r.gross_kg)}</b>
        </div>
        <div>
          <span>Tare</span>
          <b>{kg(r.tare_kg)}</b>
        </div>
        <div className="detail-net">
          <span>Net (kg)</span>
          <b>{kg(r.net_kg)}</b>
        </div>
      </div>
      <dl className="detail">
        <dt>Weighed</dt>
        <dd>{showDateTime(r.timestamp)}</dd>
        <dt>Organization</dt>
        <dd>
          {r.org_id ? `${r.org_name} (${r.org_id})` : NO_ORG}
        </dd>
        <dt>Item</dt>
        <dd>
          {r.item_name} ({r.item_id})
        </dd>
        <dt>Barcode payload</dt>
        <dd>
          <code>{r.barcode_payload || 'Not recorded'}</code>
        </dd>
        <dt>Scale timestamp</dt>
        <dd>
          <code>{r.scale_timestamp ?? 'Not recorded'}</code>
        </dd>
        <dt>Scale sent</dt>
        <dd>
          {r.scale_raw === MANUAL_WEIGHT ? 'Nothing, weight entered by hand' : <code>{r.scale_raw ?? 'Not recorded'}</code>}
        </dd>
        <dt>Print status</dt>
        <dd>{STATUS_LABEL[r.print_status]}</dd>
        <dt>Reprints</dt>
        <dd>
          {r.reprints.length === 0 ? (
            'None'
          ) : (
            <ul>
              {r.reprints.map((at, i) => (
                <li key={i}>{showDateTime(at)}</li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Exported batch</dt>
        <dd>
          {r.exported_batch === null ? 'Pending export' : <code>{r.exported_batch}</code>}
          {batches.length > 0 && (
            <ul>
              {batches.map((b) => (
                <li key={b.batch_id}>
                  {batches.length > 1 && <code>{b.batch_id} </code>}
                  {showDateTime(b.created_at)}, {b.file_name}
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
    </Sheet>
  );
}
