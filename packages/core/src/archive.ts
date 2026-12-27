import { isArchivable } from './dates.ts';

/** One month file as listed in Manage archive. */
export interface ArchiveMonth {
  month: string;
  size: number;
  modifiedMs: number;
  rows: number;
  damagedLines: number;
  /** SHA-256 of the file as it is now. */
  sha256: string;
}

export interface BackupReceipt {
  id: string;
  created_at: string;
  kind: 'zip' | 'folder';
  destination: string;
  files: Array<{ month: string; sha256: string; size: number; rows: number }>;
}

export interface ArchiveLog {
  version: 1;
  backups: BackupReceipt[];
  removed: Array<{ month: string; removed_at: string; backup_id: string; rows: number }>;
}

export const emptyArchiveLog = (): ArchiveLog => ({ version: 1, backups: [], removed: [] });

export type ArchiveState = 'in_use' | 'needs_backup' | 'changed_since_backup' | 'ready_to_remove';

/**
 * A month can be removed only when it is wholly older than 12 months and a
 * checked backup holds exactly the bytes that are on the device now. The native
 * layer applies the same rule again before it deletes anything.
 */
export function archiveState(m: ArchiveMonth, log: ArchiveLog, currentMonth: string): ArchiveState {
  if (!isArchivable(m.month, currentMonth)) return 'in_use';
  const copies = log.backups.flatMap((b) => b.files.filter((f) => f.month === m.month));
  if (copies.some((f) => f.sha256 === m.sha256)) return 'ready_to_remove';
  return copies.length > 0 ? 'changed_since_backup' : 'needs_backup';
}

export function backupFor(m: ArchiveMonth, log: ArchiveLog): BackupReceipt | null {
  const matching = log.backups.filter((b) =>
    b.files.some((f) => f.month === m.month && f.sha256 === m.sha256),
  );
  return matching[matching.length - 1] ?? null;
}
