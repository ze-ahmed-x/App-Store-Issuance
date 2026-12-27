import { useMemo, useState } from 'react';
import { reprintJob, type HistoryRow } from '@depot/core';
import { reprint } from '../depot/actions.ts';
import type { Config } from '../depot/config.ts';
import { errorText, type Platform } from '../platform/types.ts';
import { showDateTime } from '../ui/format.ts';
import { LabelPreview } from '../ui/LabelPreview.tsx';
import { useNotices } from '../ui/notices.tsx';
import { Sheet } from '../ui/Sheet.tsx';

/** Shows the exact label first, so a stray tap does not use up a sticker. */
export function ReprintDialog(props: {
  row: HistoryRow;
  platform: Platform;
  config: Config;
  onDone(): void;
  onClose(): void;
}) {
  const { row, platform, config } = props;
  const notices = useNotices();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const job = useMemo(() => reprintJob(row), [row]);

  const print = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await reprint(platform, config, row);
      if (result.ok) {
        notices.show('good', `Label ${row.label_seq} reprinted.`);
        props.onDone();
        return;
      }
      setProblem(result.reason);
    } catch (e) {
      setProblem(errorText(e));
    }
    setBusy(false);
  };

  return (
    <Sheet
      small
      title="Reprint label"
      busy={busy}
      onClose={props.onClose}
      footer={
        <button type="button" className="btn btn-main" onClick={() => void print()} disabled={busy}>
          {busy ? 'Printing' : 'Print label'}
        </button>
      }
    >
      <LabelPreview job={job} settings={config.label} />
      <p>
        Prints label {row.label_seq} again with its original number and time, {showDateTime(row.timestamp)}. Only the
        REPRINT marker is new.
      </p>
      {problem && (
        <p className="problem" role="alert">
          Not printed. {problem}
        </p>
      )}
    </Sheet>
  );
}
