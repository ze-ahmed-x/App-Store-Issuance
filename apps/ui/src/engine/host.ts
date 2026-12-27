import EngineWorker from './worker.ts?worker&inline';
import { createEngine, type CallName, type EngineCalls, type Response } from './protocol.ts';

export type EngineHost = {
  [K in CallName]: (...args: Parameters<EngineCalls[K]>) => Promise<ReturnType<EngineCalls[K]>>;
} & { close(): void };

const NAMES: CallName[] = ['loadMonth', 'keepOnly', 'setExportsIndex', 'query', 'batchesFor', 'build'];

/** The engine in a worker, or in the page itself where workers are not allowed. */
export function createEngineHost(): EngineHost {
  let worker: Worker | null = null;
  try {
    worker = new EngineWorker();
  } catch {
    // Falls through to the in-page engine.
  }
  const waiting = new Map<number, { name: CallName; args: unknown[]; resolve(v: unknown): void; reject(e: Error): void }>();
  let nextId = 1;
  let answered = false;
  let local: EngineCalls | null = worker ? null : createEngine();

  const runLocally = (name: CallName, args: unknown[]) =>
    ((local ??= createEngine())[name] as (...a: unknown[]) => unknown)(...args);

  if (worker) {
    worker.onmessage = (e: MessageEvent<Response>) => {
      answered = true;
      const call = waiting.get(e.data.id);
      if (!call) return;
      waiting.delete(e.data.id);
      if ('error' in e.data) call.reject(new Error(e.data.error));
      else call.resolve(e.data.value);
    };
    worker.onerror = () => {
      const calls = [...waiting.values()];
      waiting.clear();
      if (answered) {
        // It worked before, so this is a real fault such as running out of memory.
        for (const c of calls) c.reject(new Error('History ran out of memory. Choose a shorter date range.'));
        return;
      }
      worker = null;
      for (const c of calls) {
        try {
          c.resolve(runLocally(c.name, c.args));
        } catch (e) {
          c.reject(e as Error);
        }
      }
    };
  }

  const call = (name: CallName, args: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      if (!worker) {
        resolve(runLocally(name, args));
        return;
      }
      const id = nextId++;
      waiting.set(id, { name, args, resolve, reject });
      worker.postMessage({ id, name, args });
    });

  const host = { close: () => worker?.terminate() } as Record<string, unknown>;
  for (const name of NAMES) host[name] = (...args: unknown[]) => call(name, args);
  return host as EngineHost;
}
