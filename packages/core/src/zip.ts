import { Deflate, strToU8 } from 'fflate';

/**
 * A small ZIP writer for .xlsx files. Content is compressed as it is produced,
 * so a long sheet is never held in full as text. Sizes go in front of each
 * entry: fflate's own streaming writer puts them behind, and some spreadsheet
 * programs refuse to open such a file.
 */
export function buildZip(files: Array<{ name: string; parts: Iterable<string> }>): Uint8Array<ArrayBuffer> {
  const out: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;

  for (const { name, parts } of files) {
    const compressed: Uint8Array[] = [];
    const deflate = new Deflate({ level: 3 }, (chunk) => void compressed.push(chunk));
    let crc = 0xffffffff;
    let size = 0;
    for (const part of parts) {
      const bytes = strToU8(part);
      crc = updateCrc(crc, bytes);
      size += bytes.length;
      deflate.push(bytes, false);
    }
    deflate.push(new Uint8Array(0), true);
    const packed = compressed.reduce((n, c) => n + c.length, 0);
    const fileName = strToU8(name);

    // Shared by the local header and the directory: version, flags, method,
    // time, date (1 Jan 1980), checksum, sizes, name length, extra length.
    const common = [20, 0, 0, 0, 8, 0, 0, 0, 0x21, 0, ...u32((crc ^ 0xffffffff) >>> 0), ...u32(packed), ...u32(size), ...u16(fileName.length), 0, 0];
    const local = concat([Uint8Array.of(0x50, 0x4b, 3, 4, ...common), fileName]);
    directory.push(
      concat([Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0, ...common, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...u32(offset)), fileName]),
    );
    out.push(local, ...compressed);
    offset += local.length + packed;
  }

  const list = concat(directory);
  out.push(
    list,
    Uint8Array.of(0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(files.length), ...u16(files.length), ...u32(list.length), ...u32(offset), 0, 0),
  );
  return concat(out);
}

const u16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff];
const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function updateCrc(crc: number, bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length; i++) crc = CRC[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return crc;
}
