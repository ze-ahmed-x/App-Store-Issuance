import type { ArchiveLog, ArchiveMonth, BackupReceipt, MonthFileInfo } from '@depot/core';

/** Practice records live in their own folder and never mix with real ones. */
export type Space = 'live' | 'practice';
export type DocName = 'config' | 'exports_index' | 'archive_log';

export type Connection =
  | { kind: 'tcp'; host: string; port: number }
  | {
      kind: 'serial';
      path: string;
      baud: number;
      dataBits: 7 | 8;
      parity: 'none' | 'even' | 'odd';
      stopBits: 1 | 2;
    }
  | { kind: 'windowsPrinter'; name: string };

export type ScaleEvent =
  | { type: 'connected' }
  | { type: 'disconnected'; reason: string }
  | { type: 'frame'; text: string; atMs: number };

export interface DeviceInfo {
  platform: string;
  serialPorts: string[];
  windowsPrinters: string[];
  dataFolder: string;
}

export interface FileKind {
  extension: 'xlsx' | 'csv' | 'zip';
  label: string;
}

/** Where a file goes. `label` is what to show; `address` is what to write to. */
export interface Destination {
  address: string;
  label: string;
}

/** Everything the screens need from the device. */
export interface Platform {
  /** The PC can also use COM ports, installed printers and backup folders. */
  isTablet: boolean;
  deviceInfo(space: Space): Promise<DeviceInfo>;

  listMonths(space: Space): Promise<MonthFileInfo[]>;
  readMonth(space: Space, month: string): Promise<Uint8Array>;
  appendLine(space: Space, month: string, line: string): Promise<void>;
  nextLabelSeq(space: Space, station: string): Promise<string>;
  readDoc(space: Space, name: DocName): Promise<string | null>;
  writeDoc(space: Space, name: DocName, text: string): Promise<void>;
  writePracticeMonth(month: string, text: string): Promise<void>;

  /** Asks where to save. null means the person cancelled. */
  chooseFile(suggestedName: string, kind: FileKind): Promise<Destination | null>;
  chooseFolder(): Promise<Destination | null>;
  /** Resolves only when the file is complete at its destination. */
  writeFile(to: Destination, bytes: Uint8Array): Promise<void>;

  archiveList(space: Space): Promise<ArchiveMonth[]>;
  archiveBackup(
    space: Space,
    months: string[],
    kind: 'zip' | 'folder',
    to: Destination,
    id: string,
    createdAt: string,
  ): Promise<BackupReceipt>;
  archiveRemove(space: Space, months: string[]): Promise<ArchiveLog>;

  /** Returns a function that stops watching. */
  watchScale(connection: Connection, poll: string, onEvent: (e: ScaleEvent) => void): () => void;
  sendToPrinter(connection: Connection, bytes: Uint8Array, replyMs: number): Promise<Uint8Array>;
}

export const errorText = (e: unknown): string =>
  typeof e === 'string' ? e : e instanceof Error ? e.message : String(e);
