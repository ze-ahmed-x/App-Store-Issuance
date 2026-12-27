import { createEngine, type Request, type Response } from './protocol.ts';

const engine = createEngine();
const post = (r: Response, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(r, transfer);

self.onmessage = (e: MessageEvent<Request>) => {
  const { id, name, args } = e.data;
  try {
    const value = (engine[name] as (...a: unknown[]) => unknown)(...args);
    const bytes = (value as { bytes?: Uint8Array } | undefined)?.bytes;
    post({ id, value }, bytes ? [bytes.buffer as ArrayBuffer] : []);
  } catch (error) {
    post({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
