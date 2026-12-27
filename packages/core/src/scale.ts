/**
 * Turns what a weighing indicator sends into kilograms. The native layer cuts
 * the byte stream at CR, LF and ETX and hands over one frame at a time.
 */
export type ScaleFormat = 'auto' | 'text' | 'yaohua' | 'toledo';

export interface ScaleReading {
  kg: number;
  /** null when the indicator does not say whether the load has settled. */
  stable: boolean | null;
  overload: boolean;
}

const TO_KG: Record<string, number> = { kg: 1, g: 0.001, lb: 0.45359237, t: 1000 };
const round3 = (n: number) => Math.round(n * 1000) / 1000 + 0;

export function parseScaleFrame(frame: string, format: ScaleFormat = 'auto'): ScaleReading | null {
  switch (format) {
    case 'yaohua':
      return parseYaohua(frame);
    case 'toledo':
      return parseToledo(frame);
    case 'text':
      return parseText(frame);
    case 'auto':
      return parseYaohua(frame) ?? parseToledo(frame) ?? parseText(frame);
  }
}

/** Yaohua XK3190 family: STX, sign, six digits, decimal places, two-digit XOR check. */
function parseYaohua(frame: string): ScaleReading | null {
  const m = /\x02([+-])(\d{6})([0-4])([0-9A-F]{2})$/.exec(frame);
  if (!m) return null;
  const body = m[1]! + m[2]! + m[3]!;
  let check = 0;
  for (const c of body) check ^= c.charCodeAt(0);
  if (check !== parseInt(m[4]!, 16)) return null;
  const kg = (Number(m[2]) / 10 ** Number(m[3])) * (m[1] === '-' ? -1 : 1);
  return { kg: round3(kg), stable: null, overload: false };
}

/** Mettler Toledo continuous: STX, three status characters, six-digit weight, six-digit tare. */
function parseToledo(frame: string): ScaleReading | null {
  const m = /\x02([\x20-\x7f])([\x20-\x7f])([\x20-\x7f])([ \d]{6})([ \d]{6})/.exec(frame);
  if (!m) return null;
  const a = m[1]!.charCodeAt(0);
  const b = m[2]!.charCodeAt(0);
  const digits = m[4]!.trim();
  if (!(a & 0x20) || !(b & 0x20) || digits === '') return null;
  // Low three bits of status A place the decimal point: 2 is none, 3 is one place...
  const scale = 10 ** (2 - (a & 0x07));
  const unit = b & 0x10 ? 1 : TO_KG.lb!;
  const kg = Number(digits) * scale * unit * (b & 0x02 ? -1 : 1);
  return { kg: round3(kg), stable: !(b & 0x08), overload: Boolean(b & 0x04) };
}

/** Readable text such as "ST,GS,+  50.250kg", "US,NT, 12.3 kg" or "  50.25". */
function parseText(frame: string): ScaleReading | null {
  const text = frame.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  const flag = /^\s*(ST|US|OL)\b/i.exec(text)?.[1]?.toUpperCase();
  if (flag === 'OL') return { kg: 0, stable: false, overload: true };
  const m = /([+-]?)\s*(\d+(?:\.\d+)?)\s*(kg|g|lb|t)?\b(?!.*\d)/i.exec(text);
  if (!m) return null;
  const factor = TO_KG[(m[3] ?? 'kg').toLowerCase()]!;
  const kg = Number(m[2]) * factor * (m[1] === '-' ? -1 : 1);
  return {
    kg: round3(kg),
    stable: flag === 'ST' ? true : flag === 'US' ? false : null,
    overload: false,
  };
}

export interface LiveWeight {
  kg: number;
  stable: boolean;
  overload: boolean;
  /** Milliseconds since 1970 when this frame arrived. */
  at: number;
  raw: string;
}

/**
 * Decides when a load has settled. If the indicator says so, that is used;
 * otherwise the weight must hold the same value for settleMs.
 */
export class StabilityTracker {
  private value: number | null = null;
  private since = 0;
  private count = 0;
  private settleMs: number;

  constructor(settleMs = 1000) {
    this.settleMs = settleMs;
  }

  push(r: ScaleReading, at: number, raw: string): LiveWeight {
    if (r.kg !== this.value) {
      this.value = r.kg;
      this.since = at;
      this.count = 0;
    }
    this.count++;
    const settled = this.count >= 3 && at - this.since >= this.settleMs;
    return { kg: r.kg, stable: !r.overload && (r.stable ?? settled), overload: r.overload, at, raw };
  }
}

/** Control characters made visible, for storage and for the detail view. */
export const printableFrame = (frame: string): string =>
  frame
    .replace(/[\x00-\x1f\x7f]/g, (c) => ({ '\x02': '<STX>', '\x03': '<ETX>' })[c] ?? '')
    .trim();
