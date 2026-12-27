import { useCallback, useEffect, useMemo, useState } from 'react';
import { saveConfig, type Config } from './depot/config.ts';
import { HistoryClient } from './engine/historyClient.ts';
import { useScale } from './depot/useScale.ts';
import type { Platform } from './platform/types.ts';
import { HistoryScreen } from './screens/HistoryScreen.tsx';
import { SettingsScreen } from './screens/SettingsScreen.tsx';
import { WeighScreen } from './screens/WeighScreen.tsx';
import { NoticeProvider } from './ui/notices.tsx';

type Tab = 'weigh' | 'history' | 'settings';
const TABS: Array<[Tab, string]> = [
  ['weigh', 'Weigh'],
  ['history', 'History'],
  ['settings', 'Settings'],
];

export function App(props: { platform: Platform; initial: Config }) {
  const { platform } = props;
  const [config, setConfig] = useState(props.initial);
  const [tab, setTab] = useState<Tab>('weigh');
  // Kept here so a visit to another screen does not quietly tick the box again.
  const [withoutOrg, setWithoutOrg] = useState(true);
  const scale = useScale(platform, config);

  const client = useMemo(() => new HistoryClient(platform, config.practice ? 'practice' : 'live'), [platform, config.practice]);
  useEffect(() => {
    void client.warm();
    return () => client.close();
  }, [client]);
  const onSaved = useCallback(() => void client.warm(), [client]);

  return (
    <NoticeProvider>
      <header className="bar">
        <span className="brand">{config.label.depotName}</span>
        <nav aria-label="Screens">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </nav>
        <span className="station">
          {config.practice && <b className="practice-mark">Practice</b>}
          <span>Station {config.stationId}</span>
        </span>
      </header>
      <main>
        {tab === 'weigh' && (
          <WeighScreen
            platform={platform}
            config={config}
            scale={scale}
            withoutOrg={withoutOrg}
            onWithoutOrg={setWithoutOrg}
            onSaved={onSaved}
            onOpenSettings={() => setTab('settings')}
          />
        )}
        {tab === 'history' && <HistoryScreen key={String(config.practice)} platform={platform} config={config} client={client} />}
        {tab === 'settings' && (
          <SettingsScreen
            platform={platform}
            config={config}
            onSave={async (c) => {
              await saveConfig(platform, c);
              setConfig(c);
            }}
          />
        )}
      </main>
    </NoticeProvider>
  );
}
