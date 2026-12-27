import { useEffect, useState } from 'react';
import { isIsoDate, presetRange, type HistoryFilter, type Preset } from '@depot/core';
import { NO_ORG } from '../ui/format.ts';

const PRESETS: Array<[Preset, string]> = [
  ['today', 'Today'],
  ['7d', '7 Days'],
  ['month', 'This Month'],
  ['12m', 'Last 12 Months'],
];

export function FilterBar(props: {
  filter: HistoryFilter;
  today: string;
  orgs: Array<{ id: string; name: string }>;
  items: Array<{ id: string; name: string }>;
  onChange(change: Partial<HistoryFilter>): void;
}) {
  const { filter: f, today, onChange } = props;
  const [open, setOpen] = useState(false);
  const active = PRESETS.find(([p]) => {
    const r = presetRange(p, today);
    return r.fromDate === f.fromDate && r.toDate === f.toDate;
  })?.[0];
  const extra = [f.orgId, f.itemId, f.printStatus, f.exportState].filter((v) => v !== null).length;

  return (
    <section className="filters" aria-label="Filters">
      <div className="chips" role="group" aria-label="Quick date ranges">
        {PRESETS.map(([p, label]) => (
          <button
            key={p}
            type="button"
            className="chip"
            aria-pressed={active === p}
            onClick={() => onChange(presetRange(p, today))}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="dates">
        <DateField label="From" value={f.fromDate} max={today} onChange={(fromDate) => onChange({ fromDate })} />
        <DateField label="To" value={f.toDate} max={today} onChange={(toDate) => onChange({ toDate })} />
      </div>
      <SearchField value={f.search} onChange={(search) => onChange({ search })} />
      <button type="button" className="btn filters-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {extra > 0 ? `Filters (${extra})` : 'Filters'}
      </button>
      <div className={open ? 'selects selects-open' : 'selects'}>
        <Select label="Organization" value={f.orgId} options={props.orgs.map((o) => [o.id, o.id ? `${o.name} (${o.id})` : NO_ORG])} onChange={(orgId) => onChange({ orgId })} />
        <Select label="Item" value={f.itemId} options={props.items.map((i) => [i.id, i.name])} onChange={(itemId) => onChange({ itemId })} />
        <Select
          label="Print status"
          value={f.printStatus}
          options={[['PRINTED', 'Printed'], ['QUEUED', 'Queued'], ['FAILED', 'Failed']]}
          onChange={(v) => onChange({ printStatus: v as HistoryFilter['printStatus'] })}
        />
        <Select
          label="Export"
          value={f.exportState}
          options={[['PENDING_EXPORT', 'Pending export'], ['EXPORTED', 'Exported']]}
          onChange={(v) => onChange({ exportState: v as HistoryFilter['exportState'] })}
        />
        {(extra > 0 || f.search !== '') && (
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => onChange({ orgId: null, itemId: null, printStatus: null, exportState: null, search: '' })}
          >
            Clear filters
          </button>
        )}
      </div>
    </section>
  );
}

/** Reports only complete dates, so typing a year does not run a query per digit. */
function DateField(props: { label: string; value: string; max: string; onChange(v: string): void }) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  return (
    <label className="field">
      <span>{props.label}</span>
      <input
        type="date"
        value={text}
        max={props.max}
        required
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          if (isIsoDate(v) && v >= '2000-01-01') props.onChange(v);
        }}
        onBlur={() => setText(props.value)}
      />
    </label>
  );
}

function SearchField(props: { value: string; onChange(v: string): void }) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  useEffect(() => {
    if (text === props.value) return;
    const t = setTimeout(() => props.onChange(text), 250);
    return () => clearTimeout(t);
    // Only typing restarts the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return (
    <label className="field field-search">
      <span>Search</span>
      <input
        type="search"
        value={text}
        placeholder="Label number, barcode or org ID"
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
      />
    </label>
  );
}

function Select(props: {
  label: string;
  value: string | null;
  options: Array<[string, string]>;
  onChange(v: string | null): void;
}) {
  // Values carry a mark in front, because an empty ID (no organization) is not the same as All.
  // A chosen value stays listed even when the new date range has no such rows.
  const missing = props.value !== null && !props.options.some(([v]) => v === props.value);
  return (
    <label className="field">
      <span>{props.label}</span>
      <select value={props.value === null ? '' : `=${props.value}`} onChange={(e) => props.onChange(e.target.value === '' ? null : e.target.value.slice(1))}>
        <option value="">All</option>
        {missing && <option value={`=${props.value}`}>{props.value || NO_ORG}</option>}
        {props.options.map(([v, label]) => (
          <option key={v} value={`=${v}`}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
