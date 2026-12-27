import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseMonth, toIsoDate, type WeighmentRecord } from '@depot/core';
import { saveAndPrint, type Saved } from '../depot/actions.ts';
import { itemsOf, orgsOf, type Config } from '../depot/config.ts';
import type { Scale } from '../depot/useScale.ts';
import { errorText, type Platform } from '../platform/types.ts';
import { kg, showTime, STATUS_LABEL } from '../ui/format.ts';
import { LabelPreview } from '../ui/LabelPreview.tsx';
import { useNotices } from '../ui/notices.tsx';

/** Kilograms with up to three decimals, or null. */
const parseKg = (text: string): number | null => (/^\d+(\.\d{1,3})?$/.test(text.trim()) ? Number(text) : null);

export function WeighScreen(props: {
  platform: Platform;
  config: Config;
  scale: Scale;
  withoutOrg: boolean;
  onWithoutOrg(v: boolean): void;
  onSaved(): void;
  onOpenSettings(): void;
}) {
  const { platform, config, scale, withoutOrg } = props;
  const notices = useNotices();
  const orgs = orgsOf(config);
  const items = itemsOf(config);
  const [orgId, setOrgId] = useState('');
  const [itemId, setItemId] = useState('');
  const [tareText, setTareText] = useState('0');
  /** While this holds anything it is used in place of the scale. */
  const [manualText, setManualText] = useState('');
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<Saved | null>(null);
  const [recent, setRecent] = useState<WeighmentRecord[]>([]);
  /** The load just saved must come off before the next save, so one sack is not recorded twice. */
  const savedGross = useRef<number | null>(null);
  const [mustClear, setMustClear] = useState(false);

  const org = orgs.find((o) => o.id === orgId);
  const item = items.find((i) => i.id === itemId);
  const tareKg = parseKg(tareText);
  const w = scale.weight;
  const manual = manualText.trim() !== '';
  const gross = manual ? parseKg(manualText) : (w?.kg ?? null);
  const net = gross !== null && tareKg !== null ? Math.round((gross - tareKg) * 1000) / 1000 : null;

  const loadRecent = useCallback(async () => {
    const today = toIsoDate(new Date());
    const m = parseMonth(await platform.readMonth(config.practice ? 'practice' : 'live', today.slice(0, 7)));
    setRecent(m.rows.filter((r) => r.timestamp.startsWith(today)).slice(-8).reverse());
  }, [platform, config.practice]);
  useEffect(() => {
    loadRecent().catch(() => setRecent([]));
  }, [loadRecent]);

  useEffect(() => {
    if (w && savedGross.current !== null && w.kg < savedGross.current / 2) {
      savedGross.current = null;
      setMustClear(false);
    }
  }, [w]);

  const findWaiting = (): string | null => {
    if (items.length === 0) return 'Add items in Settings first.';
    if (manual) {
      if (gross === null) return 'Enter the weight in kg, for example 50.12.';
    } else {
      if (!w) return 'No weight from the scale. You can enter it by hand.';
      if (w.overload) return 'The scale is overloaded.';
      if (mustClear) return 'Saved. Take the load off before the next one.';
    }
    if (!withoutOrg && orgs.length === 0) return 'Add organizations in Settings, or tick "Issue without organization".';
    if (!withoutOrg && !org) return 'Choose an organization.';
    if (!item) return 'Choose an item.';
    if (tareKg === null) return 'Enter the tare in kg, for example 0.12.';
    if (net === null || net <= 0) return manual ? 'The weight must be more than the tare.' : 'Put a load on the scale.';
    if (!manual && !w?.stable) return 'Waiting for the weight to settle.';
    return null;
  };
  const waiting = findWaiting();

  const save = async () => {
    if (waiting || busy || gross === null || !item || tareKg === null) return;
    setBusy(true);
    try {
      const saved = await saveAndPrint(platform, config, {
        org: withoutOrg ? null : (org ?? null),
        item,
        tareKg,
        grossKg: gross,
        reading: manual ? null : w,
      });
      // Also after a typed weight, if the same load is sitting on a working scale.
      if (w && (!manual || w.kg >= gross / 2)) {
        savedGross.current = w.kg;
        setMustClear(true);
      }
      setManualText('');
      setLast(saved);
      props.onSaved();
      if (!saved.print.ok) {
        notices.show('bad', `Label ${saved.record.label_seq} is saved but did not print. ${saved.print.reason} Reprint it from History.`);
      }
      await loadRecent().catch(() => undefined);
    } catch (e) {
      notices.show('bad', `Not saved. ${errorText(e)}`);
    }
    setBusy(false);
  };

  const lastJob = useMemo(() => last && { label: last.record, reprint: false }, [last]);

  return (
    <div className="weigh">
      <section className={`readout ${(manual ? gross !== null : w?.stable) ? 'readout-stable' : ''}`} aria-label="Scale">
        <div className="readout-state">{manual ? 'Weight entered by hand' : config.practice ? 'Practice mode, no scale' : linkText(scale)}</div>
        <div className="readout-value">
          {gross === null ? '--.--' : kg(gross)} <small>kg</small>
        </div>
        <div className="readout-net">
          <span>Tare {tareKg === null ? '?' : kg(tareKg)}</span>
          <span>Net {net === null ? '--.--' : kg(net)}</span>
          <span>{manual || !w ? '' : w.stable ? 'Steady' : 'Moving'}</span>
        </div>
        <label className="field manual">
          <span>Enter weight by hand (kg)</span>
          <input
            inputMode="decimal"
            autoComplete="off"
            value={manualText}
            disabled={busy}
            onChange={(e) => setManualText(e.target.value)}
          />
          <small>Used instead of the scale. Leave empty to use the scale.</small>
        </label>
      </section>

      <section className="entry" aria-label="Weighment">
        <label className="check">
          <input type="checkbox" checked={withoutOrg} onChange={(e) => props.onWithoutOrg(e.target.checked)} />
          <span>Issue without organization</span>
        </label>
        <label className="field">
          <span>Organization</span>
          <select value={withoutOrg ? '' : orgId} disabled={withoutOrg} onChange={(e) => setOrgId(e.target.value)}>
            <option value="">{withoutOrg ? 'None' : 'Choose'}</option>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} ({o.id})
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span id="items-label">Item</span>
          <div className="tiles" role="group" aria-labelledby="items-label">
            {items.map((i) => (
              <button
                key={i.id}
                type="button"
                className="tile"
                aria-pressed={i.id === itemId}
                onClick={() => {
                  setItemId(i.id);
                  setTareText(String(i.tare_kg));
                }}
              >
                {i.name}
              </button>
            ))}
          </div>
        </div>
        <div className="tare">
          <label className="field">
            <span>Tare (kg)</span>
            <input inputMode="decimal" value={tareText} onChange={(e) => setTareText(e.target.value)} />
          </label>
          <button type="button" className="btn" disabled={!w?.stable || w.kg < 0} onClick={() => w && setTareText(String(w.kg))}>
            Use weight on scale
          </button>
        </div>
        <button type="button" className="btn btn-main btn-big" disabled={waiting !== null || busy} onClick={() => void save()}>
          {busy ? 'Saving' : 'Save and print'}
        </button>
        <p className="hint" role="status">
          {waiting ?? 'Ready.'}{' '}
          {(items.length === 0 || (!withoutOrg && orgs.length === 0) || (scale.link.state === 'off' && !config.practice)) && (
            <button type="button" className="link" onClick={props.onOpenSettings}>
              Open Settings
            </button>
          )}
        </p>
      </section>

      <section className="last" aria-label="Latest labels">
        {lastJob && <LabelPreview job={lastJob} settings={config.label} />}
        <h2>Today's latest</h2>
        {recent.length === 0 ? (
          <p className="hint">Nothing weighed yet today.</p>
        ) : (
          <ul className="recent">
            {recent.map((r) => (
              <li key={r.label_seq + r.timestamp}>
                <b>{r.label_seq}</b>
                <span>{showTime(r.timestamp)}</span>
                <span className="clip">{r.item_name}</span>
                <span className="num">{kg(r.net_kg)}</span>
                <span className={`status status-${r.print_status.toLowerCase()}`}>{STATUS_LABEL[r.print_status]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function linkText({ link }: Scale): string {
  switch (link.state) {
    case 'off':
      return 'No scale is set up';
    case 'connecting':
      return 'Connecting to the scale';
    case 'live':
      return 'Weight on scale';
    case 'unreadable':
      return `The scale is sending something unexpected: ${link.sample}`;
    case 'lost':
      return `Scale not connected: ${link.reason}. Trying again.`;
  }
}
