import type { ExportInput } from './exportData.ts';
import type { HistoryRow } from './types.ts';
import { buildZip } from './zip.ts';

/** Excel's own limit, less the header row. */
export const XLSX_MAX_ROWS = 1_048_575;

/**
 * Writes the workbook directly as XML so that a year of rows can be streamed
 * through the compressor in slices, without holding a cell object per value.
 */
export function buildXlsx(input: ExportInput): Uint8Array<ArrayBuffer> {
  if (input.rows.length > XLSX_MAX_ROWS) {
    throw new Error(
      `Excel holds at most ${XLSX_MAX_ROWS.toLocaleString('en')} rows. Choose a shorter date range.`,
    );
  }
  return buildZip([
    { name: '[Content_Types].xml', parts: [CONTENT_TYPES] },
    { name: '_rels/.rels', parts: [ROOT_RELS] },
    { name: 'docProps/core.xml', parts: [coreProps(input.meta.createdAt)] },
    { name: 'xl/workbook.xml', parts: [workbook(input.rows.length)] },
    { name: 'xl/_rels/workbook.xml.rels', parts: [WORKBOOK_RELS] },
    { name: 'xl/styles.xml', parts: [STYLES] },
    { name: 'xl/worksheets/sheet1.xml', parts: [summarySheet(input)] },
    { name: 'xl/worksheets/sheet2.xml', parts: weighmentsSheet(input) },
  ]);
}

// Indexes into <cellXfs> in STYLES.
const S = { text: 0, title: 1, head: 2, kg: 3, count: 4, date: 5, label: 6, headRight: 7, kgBold: 8, countBold: 9 } as const;
type Style = (typeof S)[keyof typeof S];

const esc = (s: string): string =>
  s
    // Characters XML 1.0 does not allow at all.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const str = (ref: string, v: string, s: Style = S.text) =>
  v === '' ? '' : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
const num = (ref: string, v: number, s: Style) => `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
/** A formula with its result stored, so viewers that do not calculate still show it. */
const calc = (ref: string, f: string, v: number, s: Style) =>
  `<c r="${ref}" s="${s}"><f>${esc(f)}</f><v>${v}</v></c>`;

/** Excel's day number for the depot's own clock time. */
const excelDate = (timestamp: string): number =>
  Date.parse(`${timestamp.slice(0, 19)}Z`) / 86_400_000 + 25_569;

const SHEET_OPEN =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>';
/** Prints one page wide and as many pages long as needed. */
const SHEET_CLOSE = '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';

const cols = (widths: number[]) =>
  `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;

const COLUMNS: Array<{ head: string; width: number; right?: boolean }> = [
  { head: 'Label no.', width: 14 },
  { head: 'Date and time', width: 19 },
  { head: 'Org ID', width: 10 },
  { head: 'Organization', width: 26 },
  { head: 'Item ID', width: 10 },
  { head: 'Item', width: 22 },
  { head: 'Gross (kg)', width: 12, right: true },
  { head: 'Tare (kg)', width: 12, right: true },
  { head: 'Net (kg)', width: 12, right: true },
  { head: 'Print status', width: 12 },
  { head: 'Reprints', width: 10, right: true },
  { head: 'Export batch', width: 28 },
  { head: 'Barcode content', width: 46 },
  { head: 'Scale reading time', width: 32 },
];

function* weighmentsSheet({ rows, meta }: ExportInput): Generator<string> {
  yield SHEET_OPEN +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    cols(COLUMNS.map((c) => c.width)) +
    `<sheetData><row r="1">${COLUMNS.map((c, i) => str(`${colName(i)}1`, c.head, c.right ? S.headRight : S.head)).join('')}</row>`;
  let buffer = '';
  for (let i = 0; i < rows.length; i++) {
    buffer += weighmentRow(rows[i]!, i + 2, meta.batchId);
    if (buffer.length > 262_144) {
      yield buffer;
      buffer = '';
    }
  }
  yield `${buffer}</sheetData><autoFilter ref="A1:${colName(COLUMNS.length - 1)}${rows.length + 1}"/>${SHEET_CLOSE}`;
}

const colName = (i: number) => String.fromCharCode(65 + i);

function weighmentRow(r: HistoryRow, n: number, batchId: string | null): string {
  return (
    `<row r="${n}">` +
    str(`A${n}`, r.label_seq) +
    num(`B${n}`, excelDate(r.timestamp), S.date) +
    str(`C${n}`, r.org_id) +
    str(`D${n}`, r.org_name) +
    str(`E${n}`, r.item_id) +
    str(`F${n}`, r.item_name) +
    num(`G${n}`, r.gross_kg, S.kg) +
    num(`H${n}`, r.tare_kg, S.kg) +
    num(`I${n}`, r.net_kg, S.kg) +
    str(`J${n}`, r.print_status) +
    num(`K${n}`, r.reprint_count, S.count) +
    str(`L${n}`, batchId ?? r.exported_batch ?? '') +
    str(`M${n}`, r.barcode_payload) +
    str(`N${n}`, r.scale_timestamp ?? '') +
    '</row>'
  );
}

function summarySheet({ meta, summary, rows }: ExportInput): string {
  const last = Math.max(2, rows.length + 1);
  const range = (col: string) => `Weighments!$${col}$2:$${col}$${last}`;
  const out: string[] = [];
  let n = 0;
  const row = (cells: (n: number) => string) => {
    n++;
    out.push(`<row r="${n}">${cells(n)}</row>`);
  };
  const pair = (label: string, value: string) =>
    row((r) => str(`A${r}`, label, S.label) + str(`B${r}`, value));

  row((r) => str(`A${r}`, `${meta.depotName} weighments`, S.title));
  n++;
  if (meta.batchId) pair('Export batch', meta.batchId);
  pair('Exported at', meta.createdAt.slice(0, 19).replace('T', ' '));
  pair('Station', meta.stationId);
  for (const [k, v] of meta.filterLines) pair(k, v);
  n++;

  const total = (label: string, f: string, v: number, s: Style) =>
    row((r) => str(`A${r}`, label, S.label) + calc(`B${r}`, f, v, s));
  total('Weighments', `COUNTA(${range('A')})`, summary.rows, S.count);
  total('Gross (kg)', `SUM(${range('G')})`, summary.grossKg, S.kg);
  total('Tare (kg)', `SUM(${range('H')})`, summary.tareKg, S.kg);
  total('Net (kg)', `SUM(${range('I')})`, summary.netKg, S.kg);
  total('Reprints', `SUM(${range('K')})`, summary.reprints, S.count);

  const breakdown = (title: string, idCol: string, groups: Group[]) => {
    n++;
    row(
      (r) =>
        str(`A${r}`, title, S.head) +
        str(`B${r}`, 'ID', S.head) +
        ['Weighments', 'Gross (kg)', 'Tare (kg)', 'Net (kg)']
          .map((h, i) => str(`${colName(i + 2)}${r}`, h, S.headRight))
          .join(''),
    );
    const first = n + 1;
    for (const g of groups) {
      // COUNTIF and SUMIF cannot match an empty ID through a cell reference.
      const none = `(${range(idCol)}="")`;
      const rowsOf = (r: number) => (g.id === '' ? `SUMPRODUCT(--${none})` : `COUNTIF(${range(idCol)},B${r})`);
      const sumOf = (r: number, col: string) =>
        g.id === '' ? `SUMPRODUCT(${none}*${range(col)})` : `SUMIF(${range(idCol)},B${r},${range(col)})`;
      row(
        (r) =>
          str(`A${r}`, g.name) +
          str(`B${r}`, g.id) +
          calc(`C${r}`, rowsOf(r), g.rows, S.count) +
          calc(`D${r}`, sumOf(r, 'G'), g.gross / 1000, S.kg) +
          calc(`E${r}`, sumOf(r, 'H'), g.tare / 1000, S.kg) +
          calc(`F${r}`, sumOf(r, 'I'), g.net / 1000, S.kg),
      );
    }
    const end = Math.max(first, n);
    row(
      (r) =>
        str(`A${r}`, 'Total', S.label) +
        calc(`C${r}`, `SUM(C${first}:C${end})`, summary.rows, S.countBold) +
        calc(`D${r}`, `SUM(D${first}:D${end})`, summary.grossKg, S.kgBold) +
        calc(`E${r}`, `SUM(E${first}:E${end})`, summary.tareKg, S.kgBold) +
        calc(`F${r}`, `SUM(F${first}:F${end})`, summary.netKg, S.kgBold),
    );
  };
  if (rows.length > 0) {
    breakdown('By item', 'E', group(rows, (r) => [r.item_id, r.item_name]));
    breakdown('By organization', 'C', group(rows, (r) => [r.org_id, r.org_name || 'No organization']));
  }

  return `${SHEET_OPEN}${cols([30, 30, 14, 16, 16, 16])}<sheetData>${out.join('')}</sheetData>${SHEET_CLOSE}`;
}

interface Group {
  id: string;
  name: string;
  rows: number;
  gross: number;
  tare: number;
  net: number;
}

function group(rows: HistoryRow[], by: (r: HistoryRow) => [string, string]): Group[] {
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const [id, name] = by(r);
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { id, name, rows: 0, gross: 0, tare: 0, net: 0 }));
    g.rows++;
    g.gross += Math.round(r.gross_kg * 1000);
    g.tare += Math.round(r.tare_kg * 1000);
    g.net += Math.round(r.net_kg * 1000);
  }
  return [...groups.values()].sort((a, b) => b.net - a.net);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const CONTENT_TYPES =
  XML +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
  '</Types>';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ROOT_RELS =
  XML +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>` +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
  '</Relationships>';
const WORKBOOK_RELS =
  XML +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
  `<Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/>` +
  `<Relationship Id="rId3" Type="${REL}/styles" Target="styles.xml"/>` +
  '</Relationships>';

const workbook = (rows: number) =>
  XML +
  `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}">` +
  '<sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Weighments" sheetId="2" r:id="rId2"/></sheets>' +
  `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">Weighments!$A$1:$N$${rows + 1}</definedName></definedNames>` +
  '</workbook>';

const coreProps = (createdAt: string) =>
  XML +
  '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
  `<dc:creator>Ration Depot</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date(createdAt).toISOString().slice(0, 19)}Z</dcterms:created>` +
  '</cp:coreProperties>';

const STYLES =
  XML +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.000"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts>' +
  '<fonts count="4"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
  '<font><b/><sz val="15"/><color rgb="FF12424F"/><name val="Calibri"/><family val="2"/></font>' +
  '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FF12424F"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
  '<border><left/><right/><top style="thin"><color rgb="FF12424F"/></top><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="10">' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="right"/></xf>' +
  '<xf numFmtId="164" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>' +
  '<xf numFmtId="3" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>' +
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';
