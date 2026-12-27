import type { ArchiveLog, ArchiveMonth, BackupReceipt, MonthFileInfo } from '@depot/core';
import { Channel, invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { DeviceInfo, Platform, ScaleEvent } from './types.ts';

const toBytes = (v: unknown): Uint8Array =>
  v instanceof ArrayBuffer ? new Uint8Array(v) : Uint8Array.from(v as ArrayLike<number>);

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

/** A multiple of three, so only the last chunk carries base64 padding. */
const CHUNK = 3 * 256 * 1024;

export async function createTauriPlatform(): Promise<Platform> {
  const info = await invoke<DeviceInfo>('device_info', { space: 'live' });
  const isTablet = info.platform === 'android' || info.platform === 'ios';

  return {
    isTablet,
    deviceInfo: (space) => invoke('device_info', { space }),

    listMonths: (space) => invoke<MonthFileInfo[]>('list_months', { space }),
    readMonth: async (space, month) => toBytes(await invoke('read_month', { space, month })),
    appendLine: (space, month, line) => invoke('append_line', { space, month, line }),
    nextLabelSeq: (space, station) => invoke('next_label_seq', { space, station }),
    readDoc: (space, name) => invoke('read_doc', { space, name }),
    writeDoc: (space, name, text) => invoke('write_doc', { space, name, text }),
    writePracticeMonth: (month, text) => invoke('write_practice_month', { month, text }),

    async chooseFile(suggestedName, kind) {
      const address = await save({
        defaultPath: suggestedName,
        filters: [{ name: kind.label, extensions: [kind.extension] }],
      });
      if (address === null) return null;
      // On Android the address is an opaque content:// link, which means nothing to a person.
      return { address, label: address.startsWith('content:') ? suggestedName : address };
    },
    async chooseFolder() {
      const address = await open({ directory: true });
      return address === null ? null : { address, label: address };
    },
    async writeFile(to, bytes) {
      const id = await invoke<number>('export_begin', { destination: to.address });
      try {
        for (let at = 0; at < bytes.length; at += CHUNK) {
          await invoke('export_chunk', { id, data: toBase64(bytes.subarray(at, at + CHUNK)) });
        }
        await invoke('export_finish', { id });
      } catch (e) {
        await invoke('export_cancel', { id }).catch(() => undefined);
        throw e;
      }
    },

    archiveList: (space) => invoke<ArchiveMonth[]>('archive_list', { space }),
    archiveBackup: (space, months, kind, to, id, createdAt) =>
      invoke<BackupReceipt>('archive_backup', { space, months, kind, destination: to.address, id, createdAt }),
    archiveRemove: (space, months) => invoke<ArchiveLog>('archive_remove', { space, months }),

    watchScale(connection, poll, onEvent) {
      let active = true;
      const events = new Channel<ScaleEvent>();
      events.onmessage = (e) => {
        if (active) onEvent(e);
      };
      invoke('scale_start', { connection, poll: poll || null, events }).catch((e: unknown) =>
        onEvent({ type: 'disconnected', reason: String(e) }),
      );
      return () => {
        active = false;
        // Starting another watch already ends this one; this covers leaving for good.
        void invoke('scale_stop');
      };
    },
    sendToPrinter: async (connection, bytes, replyMs) =>
      toBytes(await invoke('printer_send', { connection, data: toBase64(bytes), replyMs })),
  };
}
