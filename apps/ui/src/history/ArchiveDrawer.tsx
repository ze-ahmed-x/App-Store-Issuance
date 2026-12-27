import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  archiveState, backupFor, emptyArchiveLog, monthsBetween, toIsoDate, toLocalTimestamp,
  type ArchiveLog, type ArchiveMonth, type ArchiveState,
} from '@depot/core';
import { errorText, type Platform, type Space } from '../platform/types.ts';
import { count, plural, showDate, showMonth, showSize } from '../ui/format.ts';
import { Sheet } from '../ui/Sheet.tsx';

const STATE_LABEL: Record<ArchiveState, string> = {
  in_use: 'In the last 12 months',
  needs_backup: 'Not backed up',
  changed_since_backup: 'Changed since its backup',
  ready_to_remove: 'Backed up',
};

export function ArchiveDrawer(props: {
  platform: Platform;
  space: Space;
  stationId: string;
  onChanged(): void;
  onClose(): void;
}) {
  const { platform, space } = props;
  const [months, setMonths] = useState<ArchiveMonth[] | null>(null);
  const [log, setLog] = useState<ArchiveLog>(emptyArchiveLog);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [work, setWork] = useState<string | null>(null);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const currentMonth = toIsoDate(new Date()).slice(0, 7);

  const load = useCallback(async () => {
    const [list, text] = await Promise.all([platform.archiveList(space), platform.readDoc(space, 'archive_log')]);
    let nextLog = emptyArchiveLog();
    try {
      if (text) nextLog = JSON.parse(text) as ArchiveLog;
    } catch {
      setMessage({ bad: true, text: 'The archive log is damaged, so earlier backups are not recognised. Back up again before removing anything.' });
    }
    setLog(nextLog);
    // Oldest first, so the months that are due lead the list.
    setMonths(list.sort((a, b) => (a.month < b.month ? -1 : 1)));
    return { list, log: nextLog };
  }, [platform, space]);

  useEffect(() => {
    load()
      .then(({ list, log: l }) =>
        // Starts with the months that are due.
        setChosen(new Set(list.filter((m) => archiveState(m, l, currentMonth) !== 'in_use').map((m) => m.month))),
      )
      .catch((e: unknown) => setMessage({ bad: true, text: errorText(e) }));
  }, [load, currentMonth]);

  const picked = useMemo(() => (months ?? []).filter((m) => chosen.has(m.month)), [months, chosen]);
  const removable = picked.length > 0 && picked.every((m) => archiveState(m, log, currentMonth) === 'ready_to_remove');
  const old = (months ?? []).filter((m) => archiveState(m, log, currentMonth) !== 'in_use');

  const toggle = (month: string) => {
    const next = new Set(chosen);
    if (!next.delete(month)) next.add(month);
    setChosen(next);
    setConfirming(false);
  };

  const run = async (label: string, job: () => Promise<string | null>) => {
    setWork(label);
    setMessage(null);
    try {
      const text = await job();
      if (text) setMessage({ bad: false, text });
    } catch (e) {
      setMessage({ bad: true, text: errorText(e) });
    }
    setWork(null);
  };

  const backUp = (kind: 'zip' | 'folder') =>
    run('Backing up and checking the copy', async () => {
      const now = new Date();
      const id = `backup-${toLocalTimestamp(now).slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${props.stationId}`;
      const to =
        kind === 'zip'
          ? await platform.chooseFile(`Ration depot ${id}.zip`, { extension: 'zip', label: 'ZIP archive' })
          : await platform.chooseFolder();
      if (!to) return null;
      const names = picked.map((m) => m.month).sort();
      await platform.archiveBackup(space, names, kind, to, id, toLocalTimestamp(now));
      await load();
      return `Backed up ${plural(names.length, 'month')} to ${to.label}. The copy was read back and matches.`;
    });

  const remove = () =>
    run('Removing', async () => {
      const names = picked.map((m) => m.month);
      await platform.archiveRemove(space, names);
      setChosen(new Set());
      setConfirming(false);
      await load();
      props.onChanged();
      return `Removed ${plural(names.length, 'month')} from this device.`;
    });

  return (
    <Sheet
      wide
      title="Manage archive"
      busy={work !== null}
      onClose={props.onClose}
      footer={
        confirming ? (
          <div className="confirm">
            <p>
              Remove {plural(picked.reduce((n, m) => n + m.rows, 0), 'weighment')} in{' '}
              {plural(picked.length, 'month')} from this device? They will no longer show in History. The copy is in{' '}
              {[...new Set(picked.map((m) => backupFor(m, log)?.destination))].join(' and ')}.
            </p>
            <button type="button" className="btn btn-danger" onClick={() => void remove()} disabled={work !== null}>
              Remove from device
            </button>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              Keep them
            </button>
          </div>
        ) : (
          <>
            <button type="button" className="btn btn-main" disabled={!picked.length || work !== null} onClick={() => void backUp('zip')}>
              Back up to ZIP
            </button>
            {!platform.isTablet && (
              <button type="button" className="btn" disabled={!picked.length || work !== null} onClick={() => void backUp('folder')}>
                Back up to folder
              </button>
            )}
            <button type="button" className="btn btn-danger-quiet" disabled={!removable || work !== null} onClick={() => setConfirming(true)}>
              Remove from device
            </button>
          </>
        )
      }
    >
      <p className="lead">
        {months === null
          ? 'Reading the month files.'
          : old.length === 0
            ? 'Every month on this device is within the last 12 months. Nothing is due for archiving.'
            : `${plural(old.length, 'month')} on this device ${old.length === 1 ? 'is' : 'are'} older than 12 months. A month can be removed only after a backup of it has been checked.`}
      </p>
      {work && <p className="working" role="status">{work}. Keep the drive connected.</p>}
      {message && (
        <p className={message.bad ? 'problem' : 'success'} role="alert">
          {message.text}
        </p>
      )}
      {months && months.length > 0 && (
        <table className="table archive">
          <thead>
            <tr>
              <th scope="col">Month file</th>
              <th scope="col" className="num">Rows</th>
              <th scope="col" className="num">Size</th>
              <th scope="col">Age</th>
              <th scope="col">Backup</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => {
              const state = archiveState(m, log, currentMonth);
              const backup = backupFor(m, log);
              const age = monthsBetween(m.month, currentMonth);
              return (
                <tr key={m.month} onClick={() => toggle(m.month)}>
                  <td>
                    <label className="check" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={chosen.has(m.month)} onChange={() => toggle(m.month)} />
                      <span>
                        {showMonth(m.month)} <small>{m.month}.jsonl</small>
                      </span>
                    </label>
                  </td>
                  <td className="num">
                    {count(m.rows)}
                    {m.damagedLines > 0 && <small> +{count(m.damagedLines)} damaged</small>}
                  </td>
                  <td className="num">{showSize(m.size)}</td>
                  <td>{age === 0 ? 'This month' : plural(age, 'month')}</td>
                  <td className={`arch arch-${state}`}>
                    {STATE_LABEL[state]}
                    {backup && <small> on {showDate(backup.created_at)}</small>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {log.removed.length > 0 && (
        <>
          <h3>Removed earlier</h3>
          <ul className="removed">
            {log.removed.map((r) => (
              <li key={`${r.month}${r.removed_at}`}>
                {showMonth(r.month)}, {plural(r.rows, 'row')}, removed {showDate(r.removed_at)}. Copy:{' '}
                {log.backups.find((b) => b.id === r.backup_id)?.destination ?? r.backup_id}
              </li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  );
}
