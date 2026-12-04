import { createEngine, type EngineOptions } from './engine';
import { patchFetch } from './fetch';
import { patchWebSocket } from './websocket';
import { patchXhr } from './xhr';

/** Replaces `fetch`, `XMLHttpRequest` and `WebSocket` of a page with ones that share one gate, matcher and set of counters. */
export function installStage(
  target: { fetch: typeof fetch; XMLHttpRequest?: typeof XMLHttpRequest; WebSocket?: typeof WebSocket; location?: { href: string } },
  options: EngineOptions = {},
): { setMocks(mocks: readonly import('./format').MockDef[]): void; restart(mockId?: string): void } {
  const engine = createEngine(options);
  patchFetch(target, engine);
  patchXhr(target, engine);
  patchWebSocket(target, engine);
  return { setMocks: (mocks) => engine.setMocks(mocks), restart: (mockId) => engine.restart(mockId) };
}
