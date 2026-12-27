import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

type Tone = 'good' | 'bad' | 'busy';
interface Notice {
  id: number;
  tone: Tone;
  text: string;
}
interface Notices {
  show(tone: Tone, text: string): number;
  dismiss(id: number): void;
}

const Context = createContext<Notices | null>(null);
let nextId = 1;

export function NoticeProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Notice[]>([]);
  const dismiss = useCallback((id: number) => setList((l) => l.filter((n) => n.id !== id)), []);
  const show = useCallback(
    (tone: Tone, text: string) => {
      const id = nextId++;
      setList((l) => [...l.filter((n) => n.tone === 'busy').slice(-1), { id, tone, text }]);
      // Problems stay until they are read.
      if (tone === 'good') setTimeout(() => dismiss(id), 7000);
      return id;
    },
    [dismiss],
  );
  const value = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  return (
    <Context.Provider value={value}>
      {children}
      <div className="notices" role="status" aria-live="polite">
        {list.map((n) => (
          <div key={n.id} className={`notice notice-${n.tone}`}>
            <span>{n.text}</span>
            {n.tone !== 'busy' && (
              <button type="button" onClick={() => dismiss(n.id)}>
                Dismiss
              </button>
            )}
          </div>
        ))}
      </div>
    </Context.Provider>
  );
}

export const useNotices = (): Notices => useContext(Context)!;
