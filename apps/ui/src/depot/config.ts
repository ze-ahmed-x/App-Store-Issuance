import { SAMPLE_ITEMS, SAMPLE_ORGS, type LabelSettings, type ScaleFormat } from '@depot/core';
import type { Connection, Platform } from '../platform/types.ts';

export interface Org {
  id: string;
  name: string;
}
export interface Item {
  id: string;
  name: string;
  /** Weight of the empty bag or tin, filled in when the item is chosen. */
  tare_kg: number;
}

export interface Config {
  version: 1;
  /** Made-up weights and an on-screen printer, with records kept apart from real ones. */
  practice: boolean;
  stationId: string;
  label: LabelSettings;
  printer: Connection | null;
  scale: { connection: Connection | null; format: ScaleFormat; poll: string };
  orgs: Org[];
  items: Item[];
}

export const defaultConfig = (): Config => ({
  version: 1,
  practice: false,
  stationId: 'S1',
  label: {
    language: 'tspl', widthMm: 75, heightMm: 50, dotsPerMm: 8, codeType: 'qr', depotName: 'Ration Depot',
  },
  printer: null,
  scale: { connection: null, format: 'auto', poll: '' },
  orgs: [],
  items: [],
});

/** Settings always live beside the real records, whichever mode is on. */
export async function loadConfig(platform: Platform): Promise<Config> {
  const text = await platform.readDoc('live', 'config');
  if (!text) return defaultConfig();
  try {
    const saved = JSON.parse(text) as Partial<Config>;
    const d = defaultConfig();
    return { ...d, ...saved, label: { ...d.label, ...saved.label }, scale: { ...d.scale, ...saved.scale } };
  } catch {
    return defaultConfig();
  }
}

export const saveConfig = (platform: Platform, config: Config): Promise<void> =>
  platform.writeDoc('live', 'config', JSON.stringify(config, null, 2));

export const orgsOf = (c: Config): Org[] => (c.practice ? SAMPLE_ORGS : c.orgs);
export const itemsOf = (c: Config): Item[] => (c.practice ? SAMPLE_ITEMS : c.items);
