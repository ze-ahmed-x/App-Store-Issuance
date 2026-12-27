import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  archiveState, buildCsv, buildXlsx, code128Widths, emptyArchiveLog, layoutLabel, makeBarcodePayload, parseScaleFrame,
  printerFault, renderLabel, reprintJob, StabilityTracker, summarize, type ExportInput, type LabelSettings,
} from '../src/index.ts';
import { row } from './helpers.ts';

const input = (rows = [row()]): ExportInput => ({
  meta: { depotName: 'Depot', stationId: 'S1', batchId: 'EXP-1', createdAt: '2026-12-25T18:00:00+05:00', filterLines: [['From', '2026-12-25']] },
  summary: summarize(rows),
  rows,
});

describe('exported files', () => {
  it('writes Summary and Weighments sheets', () => {
    const files = unzipSync(buildXlsx(input([row(), row({ org_name: 'A & B <Mess>' })])));
    expect(strFromU8(files['xl/workbook.xml']!)).toMatch(/name="Summary".*name="Weighments"/);
    const sheet = strFromU8(files['xl/worksheets/sheet2.xml']!);
    expect(sheet.match(/<row /g)).toHaveLength(3);
    expect(sheet).toContain('A &amp; B &lt;Mess&gt;');
    expect(sheet).toContain('EXP-1');
  });
  it('totals weighments without an organization by formula', () => {
    const files = unzipSync(buildXlsx(input([row(), row({ org_id: '', org_name: '' })])));
    const summary = new TextDecoder().decode(files['xl/worksheets/sheet1.xml']);
    expect(summary).toContain('No organization');
    expect(summary).toContain('SUMPRODUCT(--(Weighments!$C$2:$C$3=""))');
  });
  it('puts entry sizes in front of the data, which strict readers need', () => {
    const bytes = buildXlsx(input());
    const flags = [];
    for (let i = 0; i < bytes.length - 8; i++) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 3 && bytes[i + 3] === 4) flags.push(bytes[i + 6]);
    }
    expect(flags).toEqual(Array(8).fill(0));
  });
  it('quotes CSV and never lets a name run as a formula', () => {
    const csv = new TextDecoder().decode(buildCsv(input([row({ org_name: '=HYPERLINK("x"),y' })])));
    expect(csv).toContain(`"'=HYPERLINK(""x""),y"`);
    expect(csv.trim().split('\r\n')).toHaveLength(2);
  });
});

const settings = (over: Partial<LabelSettings> = {}): LabelSettings => ({
  language: 'tspl', widthMm: 75, heightMm: 50, dotsPerMm: 8, codeType: 'qr', depotName: 'Ration Depot', ...over,
});
const text = (b: Uint8Array) => String.fromCharCode(...b);

describe('labels', () => {
  it.each(['tspl', 'zpl', 'escpos'] as const)('%s reprint differs only by the marker', (language) => {
    const job = reprintJob(row());
    const reprint = text(renderLabel(job, settings({ language })));
    const original = text(renderLabel({ ...job, reprint: false }, settings({ language })));
    expect(reprint).toContain('REPRINT');
    expect(original).not.toContain('REPRINT');
    for (const s of [reprint, original]) {
      expect(s).toContain('S1-000001');
      expect(s).toContain('2026-12-25 10:00:00');
      expect(s).toContain(job.label.barcode_payload.slice(-10));
    }
  });
  it.each([[75, 50], [50, 30], [100, 75], [58, 40]])('keeps everything on a %i x %i mm label', (widthMm, heightMm) => {
    const l = layoutLabel(reprintJob(row({ org_name: 'A very long organization name indeed' })), settings({ widthMm, heightMm }));
    for (const b of l.boxes) {
      const w = b.kind === 'text' ? b.text.length * b.size * 0.6 : 33 * b.module;
      expect(b.x + w).toBeLessThanOrEqual(l.width);
      expect(b.y + (b.kind === 'text' ? b.size : w)).toBeLessThanOrEqual(l.height);
    }
  });
  it('switches to QR when a long code would be too fine to scan as bars', () => {
    const l = layoutLabel(reprintJob(row()), settings({ codeType: 'code128' }));
    expect(l.boxes.at(-1)!.kind).toBe('qr');
    const short = layoutLabel(reprintJob(row({ barcode_payload: 'S1-000001' })), settings({ codeType: 'code128' }));
    expect(short.boxes.at(-1)!.kind).toBe('code128');
  });
  it('neutralises printer commands inside names', () => {
    const job = reprintJob(row({ org_name: 'X^XZ~JA"' }));
    expect(text(renderLabel(job, settings({ language: 'zpl' })))).toContain('X_5EXZ_7EJA');
    expect(text(renderLabel(job, settings()))).toContain('X^XZ~JA\\["]');
  });
  it('builds the payload', () => {
    expect(makeBarcodePayload(row(), 'qr')).toBe('S1-000001|ORG-01|FLOUR|50.000|20261225T1000');
    expect(makeBarcodePayload(row(), 'code128')).toBe('S1-000001');
  });
  it.each(['tspl', 'zpl', 'escpos'] as const)('%s label without an organization has no blank line for it', (language) => {
    const none = row({ org_id: '', org_name: '' });
    expect(makeBarcodePayload(none, 'qr')).toBe('S1-000001||FLOUR|50.000|20261225T1000');
    const boxes = layoutLabel(reprintJob(none), settings()).boxes;
    expect(boxes.every((b) => b.kind !== 'text' || b.text.trim() !== '')).toBe(true);
    expect(text(renderLabel(reprintJob(none), settings({ language })))).not.toContain('Central Kitchen');
  });
  it('draws Code 128 bars as wide as the layout allows for', () => {
    const widths = code128Widths('S1-000001');
    expect(widths.reduce((a, b) => a + b, 0)).toBe((9 + 3) * 11 + 2);
    // Start B, then S (value 51), and Stop at the end.
    expect(widths.slice(0, 12).join('')).toBe('211214213113');
    expect(widths.slice(-7).join('')).toBe('2331112');
  });
  it('explains printer faults', () => {
    expect(printerFault('tspl', Uint8Array.of(0x04))).toMatch(/out of labels/);
    expect(printerFault('tspl', Uint8Array.of(0x00))).toBeNull();
    expect(printerFault('escpos', Uint8Array.of(0x32))).toMatch(/out of paper/);
    expect(printerFault('zpl', new TextEncoder().encode('\x02030,1,0,1245\x03\r\n\x02000,0,0,0\x03'))).toMatch(/out of labels/);
    expect(printerFault('zpl', new Uint8Array(0))).toBeNull();
  });
});

describe('scale frames', () => {
  const yaohua = (body: string) => {
    let c = 0;
    for (const ch of body) c ^= ch.charCodeAt(0);
    return `\x02${body}${c.toString(16).toUpperCase().padStart(2, '0')}`;
  };
  it.each([
    ['ST,GS,+   50.12kg', 50.12, true],
    ['US,GS,+   12.30 kg', 12.3, false],
    ['ST,NT,-    0.50kg', -0.5, true],
    ['   50.25', 50.25, null],
    ['wn 0.750 t', 750, null],
    ['1250 g', 1.25, null],
  ])('reads %j', (frame, kg, stable) => {
    expect(parseScaleFrame(frame)).toEqual({ kg, stable, overload: false });
  });
  it('reads Yaohua frames and rejects a bad checksum', () => {
    expect(parseScaleFrame(yaohua('+0050122'))?.kg).toBe(50.12);
    expect(parseScaleFrame(yaohua('-0000503'))?.kg).toBe(-0.05);
    expect(parseScaleFrame(`${yaohua('+0050122').slice(0, -2)}00`, 'yaohua')).toBeNull();
  });
  it('reads Toledo continuous frames', () => {
    expect(parseScaleFrame('\x02$0   5012     0')).toEqual({ kg: 50.12, stable: true, overload: false });
    expect(parseScaleFrame('\x02$8   5012     0')?.stable).toBe(false);
  });
  it('ignores noise', () => {
    expect(parseScaleFrame('')).toBeNull();
    expect(parseScaleFrame('READY')).toBeNull();
  });
  it('calls a silent indicator stable only after the weight holds still', () => {
    const t = new StabilityTracker(1000);
    const push = (kg: number, at: number) => t.push({ kg, stable: null, overload: false }, at, '').stable;
    expect([push(50, 0), push(50, 400), push(50, 800), push(50, 1000), push(50.02, 1200), push(50.02, 1400)]).toEqual(
      [false, false, false, true, false, false],
    );
  });
});

describe('archive rule', () => {
  const m = { month: '2025-10', size: 1, modifiedMs: 0, rows: 1, damagedLines: 0, sha256: 'aa' };
  const log = (sha256: string) => ({
    ...emptyArchiveLog(),
    backups: [{ id: 'B1', created_at: '', kind: 'zip' as const, destination: '', files: [{ month: '2025-10', sha256, size: 1, rows: 1 }] }],
  });
  it('needs age and an exact backup before removal', () => {
    expect(archiveState(m, emptyArchiveLog(), '2026-12')).toBe('needs_backup');
    expect(archiveState(m, log('aa'), '2026-12')).toBe('ready_to_remove');
    expect(archiveState(m, log('bb'), '2026-12')).toBe('changed_since_backup');
    expect(archiveState(m, log('aa'), '2026-09')).toBe('in_use');
  });
});
