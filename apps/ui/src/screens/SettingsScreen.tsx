import { useEffect, useState } from 'react';
import {
  addMonths, monthsInRange, sampleMonth, toIsoDate, toLocalTimestamp,
  type LabelSettings, type PrintJob, type ScaleFormat,
} from '@depot/core';
import { createHardware } from '../depot/actions.ts';
import type { Config, Item, Org } from '../depot/config.ts';
import type { Connection, DeviceInfo, Platform } from '../platform/types.ts';
import { errorText } from '../platform/types.ts';
import { count } from '../ui/format.ts';
import { LabelPreview } from '../ui/LabelPreview.tsx';
import { useNotices } from '../ui/notices.tsx';

const testLabel = (config: Config): PrintJob => ({
  reprint: false,
  label: {
    label_seq: `${config.stationId}-000000`,
    timestamp: toLocalTimestamp(new Date()),
    org_id: 'TEST',
    org_name: 'Test label',
    item_id: 'TEST',
    item_name: 'Test label',
    gross_kg: 50.12,
    tare_kg: 0.12,
    net_kg: 50,
    barcode_payload: config.label.codeType === 'qr' ? `${config.stationId}-000000|TEST|TEST|50.000|TEST` : `${config.stationId}-000000`,
  },
});

export function SettingsScreen(props: { platform: Platform; config: Config; onSave(c: Config): Promise<void> }) {
  const { platform, config, onSave } = props;
  const notices = useNotices();
  const [c, setC] = useState(config);
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [testing, setTesting] = useState(false);
  const [filling, setFilling] = useState('');
  const changed = JSON.stringify(c) !== JSON.stringify(config);

  useEffect(() => setC(config), [config]);
  useEffect(() => {
    platform.deviceInfo('live').then(setInfo).catch(() => setInfo(null));
  }, [platform]);

  const set = (change: Partial<Config>) => setC({ ...c, ...change });
  const setLabel = (change: Partial<LabelSettings>) => set({ label: { ...c.label, ...change } });

  const problem = findProblem(c);
  const save = async () => {
    try {
      await onSave(tidy(c));
      notices.show('good', 'Settings saved.');
    } catch (e) {
      notices.show('bad', `Settings not saved. ${errorText(e)}`);
    }
  };

  const printTest = async () => {
    setTesting(true);
    const r = await createHardware(platform, { ...c, practice: false }).printBarcode(testLabel(c));
    notices.show(r.ok ? 'good' : 'bad', r.ok ? 'Test label sent to the printer.' : `Test label not printed. ${r.reason}`);
    setTesting(false);
  };

  const fillPractice = async () => {
    const today = toIsoDate(new Date());
    const months = monthsInRange(addMonths(today, -15), today);
    let seq = 1;
    try {
      for (const [i, month] of months.entries()) {
        setFilling(`Writing month ${i + 1} of ${months.length}`);
        const s = sampleMonth({
          month,
          perDay: 300,
          firstSeq: seq,
          lastDay: month === today.slice(0, 7) ? Number(today.slice(8)) : undefined,
          offset: toLocalTimestamp(new Date()).slice(-6),
          truncateLast: i === months.length - 1,
        });
        await platform.writePracticeMonth(month, s.text);
        seq = s.nextSeq;
      }
      notices.show('good', `${count(seq - 1)} practice weighments written. Open History to try them.`);
    } catch (e) {
      notices.show('bad', `Practice records not written. ${errorText(e)}`);
    }
    setFilling('');
  };

  return (
    <div className="settings">
      <section>
        <h2>Practice mode</h2>
        <label className="check">
          <input type="checkbox" checked={c.practice} onChange={(e) => set({ practice: e.target.checked })} />
          <span>Use a pretend scale and printer</span>
        </label>
        <p className="hint">Practice records are kept in a separate folder and never mix with real ones.</p>
        {config.practice && (
          <button type="button" className="btn" disabled={filling !== ''} onClick={() => void fillPractice()}>
            {filling || 'Fill with 16 months of sample records'}
          </button>
        )}
      </section>

      <section>
        <h2>This station</h2>
        <div className="grid">
          <Text label="Depot name" hint="Printed at the top of every label" value={c.label.depotName} onChange={(depotName) => setLabel({ depotName })} />
          <Text label="Station ID" hint="Starts every label number. Give each PC and tablet its own." value={c.stationId} onChange={(v) => set({ stationId: v.toUpperCase() })} />
        </div>
      </section>

      <section>
        <h2>Scale</h2>
        <ConnectionFields
          value={c.scale.connection}
          info={info}
          isTablet={platform.isTablet}
          use="scale"
          onChange={(connection) => set({ scale: { ...c.scale, connection } })}
        />
        <div className="grid">
          <Pick
            label="Weight format"
            value={c.scale.format}
            options={[
              ['auto', 'Detect'],
              ['text', 'Readable text, e.g. ST,GS,+ 50.12kg'],
              ['yaohua', 'Yaohua XK3190 continuous'],
              ['toledo', 'Mettler Toledo continuous'],
            ]}
            onChange={(format) => set({ scale: { ...c.scale, format: format as ScaleFormat } })}
          />
          <Text label="Request command" hint="Leave empty if the scale sends weights by itself" value={c.scale.poll} onChange={(poll) => set({ scale: { ...c.scale, poll } })} />
        </div>
      </section>

      <section className="printer">
        <div>
          <h2>Label printer</h2>
          <ConnectionFields value={c.printer} info={info} isTablet={platform.isTablet} use="printer" onChange={(printer) => set({ printer })} />
          <div className="grid">
            <Pick
              label="Printer language"
              value={c.label.language}
              options={[
                ['tspl', 'TSPL (TSC, Xprinter, Gprinter)'],
                ['zpl', 'ZPL (Zebra)'],
                ['escpos', 'ESC/POS (receipt printers)'],
              ]}
              onChange={(v) => setLabel({ language: v as LabelSettings['language'] })}
            />
            <Pick
              label="Code on the label"
              value={c.label.codeType}
              options={[['qr', 'QR code, full weighment'], ['code128', 'Code 128, label number only']]}
              onChange={(v) => setLabel({ codeType: v as LabelSettings['codeType'] })}
            />
            <Num label="Label width (mm)" value={c.label.widthMm} onChange={(widthMm) => setLabel({ widthMm })} />
            <Num label="Label height (mm)" value={c.label.heightMm} onChange={(heightMm) => setLabel({ heightMm })} />
            <Pick
              label="Printer resolution"
              value={String(c.label.dotsPerMm)}
              options={[['8', '203 dpi'], ['12', '300 dpi']]}
              onChange={(v) => setLabel({ dotsPerMm: v === '12' ? 12 : 8 })}
            />
          </div>
          <button type="button" className="btn" disabled={!c.printer || testing || problem !== null} onClick={() => void printTest()}>
            Print a test label
          </button>
        </div>
        {problem === null && <LabelPreview job={testLabel(c)} settings={c.label} />}
      </section>

      <section>
        <h2>Organizations</h2>
        <ListEditor
          rows={c.orgs}
          blank={(): Org => ({ id: '', name: '' })}
          columns={[['id', 'ID'], ['name', 'Name']]}
          add="Add organization"
          onChange={(orgs) => set({ orgs })}
        />
      </section>
      <section>
        <h2>Items</h2>
        <ListEditor
          rows={c.items}
          blank={(): Item => ({ id: '', name: '', tare_kg: 0 })}
          columns={[['id', 'ID'], ['name', 'Name'], ['tare_kg', 'Usual tare (kg)']]}
          add="Add item"
          onChange={(items) => set({ items })}
        />
      </section>

      {info && <p className="hint data-folder">Records are stored in {info.dataFolder}</p>}

      <div className="save-bar">
        <p className="hint" role="status">
          {problem ?? (changed ? 'Not saved yet.' : 'All changes are saved.')}
        </p>
        <button type="button" className="btn btn-main" disabled={!changed || problem !== null} onClick={() => void save()}>
          Save settings
        </button>
      </div>
    </div>
  );
}

const tidy = (c: Config): Config => ({
  ...c,
  orgs: c.orgs.filter((o) => o.id.trim() || o.name.trim()),
  items: c.items.filter((i) => i.id.trim() || i.name.trim()),
});

function findProblem(c: Config): string | null {
  if (!/^[A-Z0-9]{1,6}$/.test(c.stationId)) return 'The station ID must be 1 to 6 letters or digits.';
  if (!(c.label.widthMm >= 30 && c.label.widthMm <= 120)) return 'The label width must be 30 to 120 mm.';
  if (!(c.label.heightMm >= 20 && c.label.heightMm <= 200)) return 'The label height must be 20 to 200 mm.';
  for (const [list, what] of [[c.orgs, 'organization'], [c.items, 'item']] as const) {
    const used = list.filter((r) => r.id.trim() || r.name.trim());
    if (used.some((r) => !r.id.trim() || !r.name.trim())) return `Every ${what} needs an ID and a name.`;
    if (new Set(used.map((r) => r.id)).size !== used.length) return `Two ${what}s have the same ID.`;
  }
  if (c.items.some((i) => !(i.tare_kg >= 0))) return 'The usual tare must be a number.';
  return null;
}

const DEFAULTS: Record<Connection['kind'], (use: 'scale' | 'printer', info: DeviceInfo | null) => Connection> = {
  tcp: (use) => ({ kind: 'tcp', host: '192.168.1.50', port: use === 'printer' ? 9100 : 4001 }),
  serial: (_, info) => ({ kind: 'serial', path: info?.serialPorts[0] ?? 'COM1', baud: 9600, dataBits: 8, parity: 'none', stopBits: 1 }),
  windowsPrinter: (_, info) => ({ kind: 'windowsPrinter', name: info?.windowsPrinters[0] ?? '' }),
};

function ConnectionFields(props: {
  value: Connection | null;
  info: DeviceInfo | null;
  isTablet: boolean;
  use: 'scale' | 'printer';
  onChange(c: Connection | null): void;
}) {
  const { value: v, info, use, onChange } = props;
  const kinds: Array<[string, string]> = [['', 'Not connected'], ['tcp', 'Network (Wi-Fi or cable)']];
  if (!props.isTablet) {
    kinds.push(['serial', 'COM port']);
    if (use === 'printer') kinds.push(['windowsPrinter', 'Printer installed in Windows']);
  }
  const listed = (current: string, options: string[]): Array<[string, string]> =>
    [...new Set([current, ...options])].filter(Boolean).map((o) => [o, o]);
  return (
    <div className="grid">
      <Pick
        label="Connection"
        value={v?.kind ?? ''}
        options={kinds}
        onChange={(k) => onChange(k ? DEFAULTS[k as Connection['kind']](use, info) : null)}
      />
      {v?.kind === 'tcp' && (
        <>
          <Text label="IP address" value={v.host} onChange={(host) => onChange({ ...v, host: host.trim() })} />
          <Num label="Port" value={v.port} onChange={(port) => onChange({ ...v, port })} />
        </>
      )}
      {v?.kind === 'serial' && (
        <>
          <Pick label="Port" value={v.path} options={listed(v.path, info?.serialPorts ?? [])} onChange={(path) => onChange({ ...v, path })} />
          <Pick
            label="Speed (baud)"
            value={String(v.baud)}
            options={['1200', '2400', '4800', '9600', '19200', '38400', '115200'].map((b) => [b, b])}
            onChange={(b) => onChange({ ...v, baud: Number(b) })}
          />
          <Pick
            label="Data and parity"
            value={`${v.dataBits}${v.parity}`}
            options={[['8none', '8 bits, no parity'], ['7even', '7 bits, even parity'], ['7odd', '7 bits, odd parity'], ['8even', '8 bits, even parity']]}
            onChange={(x) => onChange({ ...v, dataBits: x[0] === '7' ? 7 : 8, parity: x.slice(1) as 'none' | 'even' | 'odd' })}
          />
        </>
      )}
      {v?.kind === 'windowsPrinter' && (
        <Pick label="Printer" value={v.name} options={listed(v.name, info?.windowsPrinters ?? [])} onChange={(name) => onChange({ ...v, name })} />
      )}
    </div>
  );
}

function Text(p: { label: string; hint?: string; value: string; onChange(v: string): void }) {
  return (
    <label className="field">
      <span>{p.label}</span>
      <input value={p.value} autoComplete="off" spellCheck={false} onChange={(e) => p.onChange(e.target.value)} />
      {p.hint && <small>{p.hint}</small>}
    </label>
  );
}

function Num(p: { label: string; value: number; onChange(v: number): void }) {
  const [text, setText] = useState(String(p.value));
  useEffect(() => setText((t) => (Number(t) === p.value ? t : String(p.value))), [p.value]);
  return (
    <label className="field">
      <span>{p.label}</span>
      <input
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(n)) p.onChange(n);
        }}
      />
    </label>
  );
}

function Pick(p: { label: string; value: string; options: Array<[string, string]>; onChange(v: string): void }) {
  return (
    <label className="field">
      <span>{p.label}</span>
      <select value={p.value} onChange={(e) => p.onChange(e.target.value)}>
        {p.options.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

function ListEditor<T extends object>(p: {
  rows: T[];
  columns: Array<[keyof T & string, string]>;
  blank(): T;
  add: string;
  onChange(rows: T[]): void;
}) {
  const update = (i: number, key: keyof T, text: string) => {
    const old = p.rows[i]!;
    const value = typeof old[key] === 'number' ? Number(text) : text;
    p.onChange(p.rows.map((r, n) => (n === i ? { ...r, [key]: value } : r)));
  };
  return (
    <div className="list-editor">
      {p.rows.map((r, i) => (
        <div className="list-row" key={i}>
          {p.columns.map(([key, label]) =>
            typeof r[key] === 'number' ? (
              <Num key={key} label={label} value={r[key] as number} onChange={(n) => update(i, key, String(n))} />
            ) : (
              <Text key={key} label={label} value={String(r[key])} onChange={(t) => update(i, key, t)} />
            ),
          )}
          <button type="button" className="btn btn-quiet" onClick={() => p.onChange(p.rows.filter((_, n) => n !== i))}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" className="btn" onClick={() => p.onChange([...p.rows, p.blank()])}>
        {p.add}
      </button>
    </div>
  );
}
