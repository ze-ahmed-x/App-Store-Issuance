import { useEffect, useState } from 'react';
import { parseScaleFrame, StabilityTracker, type LiveWeight } from '@depot/core';
import type { Platform } from '../platform/types.ts';
import type { Config } from './config.ts';

export type ScaleLink =
  | { state: 'off' }
  | { state: 'connecting' }
  | { state: 'live' }
  | { state: 'unreadable'; sample: string }
  | { state: 'lost'; reason: string };

export interface Scale {
  link: ScaleLink;
  weight: LiveWeight | null;
}

/** A weight older than this is not shown, so a frozen link cannot be mistaken for a steady load. */
const STALE_MS = 2500;

export function useScale(platform: Platform, config: Config): Scale {
  const [link, setLink] = useState<ScaleLink>({ state: 'off' });
  const [weight, setWeight] = useState<LiveWeight | null>(null);
  const { practice, scale } = config;
  const setup = JSON.stringify([practice, scale]);

  useEffect(() => {
    setWeight(null);
    const tracker = new StabilityTracker();
    let lastGood = 0;
    let lastShown = 0;
    let shown: LiveWeight | null = null;

    const onFrame = (text: string, at: number) => {
      const reading = parseScaleFrame(text, scale.format);
      if (!reading) {
        if (Date.now() - lastGood > 3000) setLink({ state: 'unreadable', sample: text.slice(0, 40) });
        return;
      }
      lastGood = Date.now();
      setLink((l) => (l.state === 'live' ? l : { state: 'live' }));
      const next = tracker.push(reading, at, text);
      // Indicators send up to 50 frames a second; ten repaints are plenty.
      if (shown && next.kg === shown.kg && next.stable === shown.stable && lastGood - lastShown < 500) return;
      if (lastGood - lastShown < 100 && !next.stable) return;
      shown = next;
      lastShown = lastGood;
      setWeight(next);
    };

    const stale = setInterval(() => {
      if (shown && Date.now() - lastGood > STALE_MS) {
        shown = null;
        setWeight(null);
      }
    }, 500);

    let stop = () => undefined as void;
    if (!practice && scale.connection) {
      setLink({ state: 'connecting' });
      stop = platform.watchScale(scale.connection, scale.poll, (e) => {
        if (e.type === 'frame') onFrame(e.text, e.atMs);
        else if (e.type === 'connected') setLink({ state: 'connecting' });
        else {
          setLink({ state: 'lost', reason: e.reason });
          setWeight(null);
        }
      });
    } else {
      setLink({ state: 'off' });
    }
    return () => {
      clearInterval(stale);
      stop();
    };
    // `setup` stands for practice and scale by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platform, setup]);

  return { link, weight };
}
