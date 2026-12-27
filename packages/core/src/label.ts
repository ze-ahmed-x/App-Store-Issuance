import type { PrintJob } from './hardware.ts';
import { wallClock } from './exportData.ts';

export type PrinterLanguage = 'tspl' | 'zpl' | 'escpos';
export type CodeType = 'qr' | 'code128';

export interface LabelSettings {
  language: PrinterLanguage;
  widthMm: number;
  heightMm: number;
  /** Dots per millimetre: 8 for a 203 dpi printer, 12 for 300 dpi. */
  dotsPerMm: 8 | 12;
  codeType: CodeType;
  depotName: string;
}

/**
 * What the code on the label holds. A QR code carries the whole weighment, so a
 * label can be checked with no lookup. Code 128 has room for the number only.
 */
export function makeBarcodePayload(
  r: { label_seq: string; org_id: string; item_id: string; net_kg: number; timestamp: string },
  codeType: CodeType,
): string {
  if (codeType === 'code128') return r.label_seq;
  const when = r.timestamp.slice(0, 16).replace(/[-:]/g, '');
  return [r.label_seq, r.org_id, r.item_id, r.net_kg.toFixed(3), when].join('|');
}

// ---------------------------------------------------------------------------
// Layout: one description of the label, used by both graphic printers and the
// on-screen preview, so what is previewed is what is printed.

export interface TextBox {
  kind: 'text';
  x: number;
  y: number;
  /** Character height in dots. */
  size: number;
  text: string;
  bold?: boolean;
}
export interface CodeBox {
  kind: 'qr' | 'code128';
  x: number;
  y: number;
  /** Dots per module. */
  module: number;
  /** Bar height for Code 128; unused for QR. */
  height: number;
  data: string;
}
export type LabelBox = TextBox | CodeBox;

export interface LabelLayout {
  width: number;
  height: number;
  boxes: LabelBox[];
}

/** Built-in printer fonts cover plain ASCII; anything else would print as junk. */
const ascii = (s: string) =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '?');

/** Average width of a printer font character is about 0.6 of its height. */
const fit = (s: string, size: number, width: number) => {
  const room = Math.max(1, Math.floor(width / (size * 0.6)));
  const t = ascii(s);
  return t.length <= room ? t : `${t.slice(0, room - 1).trimEnd()}.`;
};

/** Modules across a QR code at error level M in byte mode, for up to 106 characters. */
const qrModules = (length: number) =>
  ([[14, 21], [26, 25], [42, 29], [62, 33], [84, 37], [106, 41]] as const).find(([n]) => length <= n)?.[1] ?? 45;

const code128Modules = (length: number) => (length + 3) * 11 + 2;

export function layoutLabel(job: PrintJob, s: LabelSettings): LabelLayout {
  const { label } = job;
  const d = s.dotsPerMm;
  const width = Math.round(s.widthMm * d);
  const height = Math.round(s.heightMm * d);
  const margin = 3 * d;
  // Sizes are drawn for a 75 x 50 mm label and scale with smaller or larger stock.
  const u = Math.min(s.widthMm / 75, s.heightMm / 50) * d;
  const px = (mm: number) => Math.round(mm * u);
  const inner = width - 2 * margin;
  const boxes: LabelBox[] = [];
  const payload = ascii(label.barcode_payload);

  const code = placeCode(payload, s.codeType, { width, height, margin, inner, px });
  const textWidth = code.kind === 'qr' ? code.x - margin - px(2) : inner;

  const marker = 'REPRINT';
  const top = px(3);
  const markerWidth = job.reprint ? marker.length * top * 0.6 + px(2) : 0;
  boxes.push({ kind: 'text', x: margin, y: margin, size: top, text: fit(s.depotName, top, inner - markerWidth) });
  if (job.reprint) {
    boxes.push({
      kind: 'text',
      x: Math.round(width - margin - marker.length * top * 0.6),
      y: margin,
      size: top,
      text: marker,
      bold: true,
    });
  }

  let y = margin + px(5);
  const line = (text: string, mm: number, gap: number, bold = false) => {
    const size = px(mm);
    boxes.push({ kind: 'text', x: margin, y, size, text: fit(text, size, textWidth), bold });
    y += size + px(gap);
  };
  line(label.item_name, 4.4, 1.2, true);
  if (code.kind === 'qr') {
    line('Net weight', 2.6, 0.6);
    line(`${label.net_kg.toFixed(2)} kg`, 6, 1.4, true);
  } else {
    line(`Net ${label.net_kg.toFixed(2)} kg`, 6, 1.4, true);
  }
  line(`Gross ${label.gross_kg.toFixed(2)}  Tare ${label.tare_kg.toFixed(2)}`, 2.6, 1.2);
  if (label.org_id) line(`${label.org_id} ${label.org_name}`, 2.8, 1);
  line(wallClock(label.timestamp), 2.8, 1.2);
  line(`No. ${label.label_seq}`, 3.6, 1.2, true);
  boxes.push(code);
  return { width, height, boxes };
}

function placeCode(
  payload: string,
  wanted: CodeType,
  g: { width: number; height: number; margin: number; inner: number; px: (mm: number) => number },
): CodeBox {
  if (wanted === 'code128') {
    const modules = code128Modules(payload.length);
    // Bars narrower than two dots do not scan reliably, so a long code becomes a QR code.
    const module = Math.min(4, Math.floor(g.inner / modules));
    if (module >= 2) {
      const barHeight = g.px(8);
      return {
        kind: 'code128',
        x: g.margin,
        y: g.height - g.margin - barHeight,
        module,
        height: barHeight,
        data: payload,
      };
    }
  }
  const modules = qrModules(payload.length);
  const module = Math.max(2, Math.min(10, Math.floor(g.px(25) / modules)));
  const side = modules * module;
  return { kind: 'qr', x: g.width - g.margin - side, y: g.margin + g.px(5), module, height: 0, data: payload };
}

// ---------------------------------------------------------------------------
// Printer languages

export function renderLabel(job: PrintJob, s: LabelSettings): Uint8Array {
  switch (s.language) {
    case 'tspl':
      return latin1(renderTspl(layoutLabel(job, s), s));
    case 'zpl':
      return latin1(renderZpl(layoutLabel(job, s)));
    case 'escpos':
      return renderEscPos(job, s);
  }
}

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

/** TSC, Xprinter, Gprinter, Rongta and most other low-cost label printers. */
function renderTspl(l: LabelLayout, s: LabelSettings): string {
  const q = (t: string) => `"${t.replace(/"/g, '\\["]')}"`;
  const out = [
    `SIZE ${s.widthMm} mm,${s.heightMm} mm`,
    'GAP 2 mm,0 mm',
    'DIRECTION 1',
    'CLS',
  ];
  for (const b of l.boxes) {
    if (b.kind === 'text') {
      const { font, mul } = tsplFont(b.size);
      out.push(`TEXT ${b.x},${b.y},"${font}",0,${mul},${mul},${q(b.text)}`);
      // The built-in fonts have one weight; a second strike one dot over thickens it.
      if (b.bold) out.push(`TEXT ${b.x + 1},${b.y},"${font}",0,${mul},${mul},${q(b.text)}`);
    } else if (b.kind === 'qr') {
      out.push(`QRCODE ${b.x},${b.y},M,${b.module},A,0,M2,S7,${q(b.data)}`);
    } else {
      out.push(`BARCODE ${b.x},${b.y},"128",${b.height},0,0,${b.module},${b.module},${q(b.data)}`);
    }
  }
  out.push('PRINT 1,1', '');
  return out.join('\r\n');
}

/** Largest built-in font, whole-number magnified, that is no taller than asked. */
function tsplFont(size: number): { font: string; mul: number } {
  const fonts = [['1', 12], ['2', 20], ['3', 24], ['4', 32]] as const;
  let best = { font: '1', mul: 1, height: 12 };
  for (const [font, h] of fonts) {
    for (const mul of [1, 2, 3]) {
      if (h * mul <= size + 2 && h * mul >= best.height) best = { font, mul, height: h * mul };
    }
  }
  return best;
}

/** Zebra, and printers with a Zebra-compatible mode. */
function renderZpl(l: LabelLayout): string {
  // ^FH lets any character be sent as _XX, which keeps ^ and ~ in names harmless.
  const fd = (t: string) =>
    `^FH^FD${t.replace(/[\^~_\\]/g, (c) => `_${c.charCodeAt(0).toString(16).toUpperCase()}`)}^FS`;
  const out = ['^XA', '^CI0', `^PW${l.width}`, `^LL${l.height}`, '^LH0,0'];
  for (const b of l.boxes) {
    if (b.kind === 'text') {
      const w = Math.round(b.size * (b.bold ? 1.05 : 0.95));
      out.push(`^FO${b.x},${b.y}^A0N,${b.size},${w}${fd(b.text)}`);
    } else if (b.kind === 'qr') {
      out.push(`^FO${b.x},${b.y}^BQN,2,${b.module}${fd(`MA,${b.data}`)}`);
    } else {
      out.push(`^FO${b.x},${b.y}^BY${b.module}^BCN,${b.height},N,N,N${fd(b.data)}`);
    }
  }
  out.push('^PQ1', '^XZ', '');
  return out.join('\n');
}

/** Receipt printers: lines of text with the code below. */
function renderEscPos(job: PrintJob, s: LabelSettings): Uint8Array {
  const { label } = job;
  const ESC = '\x1b';
  const GS = '\x1d';
  const LF = '\n';
  const size = (n: 0 | 1) => `${GS}!${String.fromCharCode(n * 0x11)}`;
  const bold = (on: boolean) => `${ESC}E${on ? '\x01' : '\x00'}`;
  const payload = ascii(label.barcode_payload);
  const out = [
    `${ESC}@`,
    ascii(s.depotName) + (job.reprint ? '   REPRINT' : '') + LF,
    bold(true), size(1), ascii(label.item_name), LF, `${label.net_kg.toFixed(2)} kg net`, LF, size(0), bold(false),
    `Gross ${label.gross_kg.toFixed(2)}  Tare ${label.tare_kg.toFixed(2)}`, LF,
    ...(label.org_id ? [ascii(`${label.org_id} ${label.org_name}`), LF] : []),
    wallClock(label.timestamp), LF,
    bold(true), `No. ${label.label_seq}`, LF, bold(false), LF,
  ];
  if (s.codeType === 'code128' && payload.length <= 14) {
    const data = `{B${payload}`;
    out.push(`${GS}h\x50${GS}w\x02${GS}k\x49${String.fromCharCode(data.length)}${data}`);
  } else {
    const n = payload.length + 3;
    out.push(
      `${GS}(k\x04\x00\x31\x41\x32\x00`,
      `${GS}(k\x03\x00\x31\x43\x06`,
      `${GS}(k\x03\x00\x31\x45\x31`,
      `${GS}(k${String.fromCharCode(n & 0xff, n >> 8)}\x31\x50\x30${payload}`,
      `${GS}(k\x03\x00\x31\x51\x30`,
    );
  }
  out.push(LF, LF, LF, `${GS}V\x42\x00`);
  return latin1(out.join(''));
}

// ---------------------------------------------------------------------------
// Printer status

/** Asks the printer for its state. Many printers never answer, which is not an error. */
export function statusQuery(language: PrinterLanguage): Uint8Array {
  switch (language) {
    case 'tspl':
      return latin1('\x1b!?');
    case 'zpl':
      return latin1('~HS');
    case 'escpos':
      return latin1('\x10\x04\x02');
  }
}

/** The reason the printer cannot print, or null if it is ready or did not say. */
export function printerFault(language: PrinterLanguage, reply: Uint8Array): string | null {
  if (reply.length === 0) return null;
  if (language === 'tspl') {
    const b = reply[0]!;
    if (b & 0x04) return 'The printer is out of labels.';
    if (b & 0x08) return 'The printer is out of ribbon.';
    if (b & 0x02) return 'Labels are jammed in the printer.';
    if (b & 0x01) return 'The printer cover is open.';
    if (b & 0x10) return 'The printer is paused.';
    return b & 0x80 ? 'The printer reports an error.' : null;
  }
  if (language === 'escpos') {
    const b = reply[0]!;
    // Bits 1 and 4 are always set and 0 and 7 always clear in a real status byte.
    if ((b & 0x93) !== 0x12) return null;
    if (b & 0x20) return 'The printer is out of paper.';
    if (b & 0x04) return 'The printer cover is open.';
    return b & 0x40 ? 'The printer reports an error.' : null;
  }
  const strings = [...String.fromCharCode(...reply).matchAll(/\x02([^\x03]*)\x03/g)].map((m) => m[1]!.split(','));
  if (strings[0]?.[1] === '1') return 'The printer is out of labels.';
  if (strings[1]?.[2] === '1') return 'The printer head is open.';
  if (strings[1]?.[3] === '1') return 'The printer is out of ribbon.';
  return strings[0]?.[2] === '1' ? 'The printer is paused.' : null;
}
