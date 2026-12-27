import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-400.css';
import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { defaultConfig, loadConfig } from './depot/config.ts';
import type { Platform } from './platform/types.ts';

async function start(): Promise<void> {
  const root = createRoot(document.getElementById('root')!);
  if ('__TAURI_INTERNALS__' in window) {
    const { createTauriPlatform } = await import('./platform/tauri.ts');
    const platform: Platform = await createTauriPlatform();
    const config = await loadConfig(platform);
    const ready = config.practice || (config.orgs.length > 0 && config.items.length > 0);
    root.render(<App platform={platform} initial={config} startOn={ready ? 'weigh' : 'settings'} />);
    return;
  }
  const { createBrowserPlatform } = await import('./platform/browser.ts');
  const perDay = Number(new URLSearchParams(location.search).get('perDay')) || 60;
  const initial = { ...defaultConfig(), practice: true };
  root.render(<App platform={createBrowserPlatform(perDay)} initial={initial} startOn="history" />);
}

start().catch((e: unknown) => {
  document.getElementById('root')!.textContent = `The app could not start. ${String(e)}`;
});
