import { decode, forOrigin } from '@stubstage/core';

/** What the worker needs to answer messages; tests pass fakes. */
export interface MessageDeps {
  /** This extension's id and the start of the address of its own pages. */
  id: string;
  base: string;
  /** The checked page copy of the active mocks (JSON text), or undefined. */
  readLive(): Promise<unknown>;
  tick(tabId: number, mock: string, key: string): Promise<{ calls: number; elapsed: number } | undefined>;
  restart(tabId: number, mock?: string): Promise<void>;
  missed(tabId: number): void;
}

export interface Sender {
  id?: string;
  url?: string;
  tab?: { id?: number };
}

/** Longest wait for the page copy (a hung read must not hold a tab counter call for ever). */
export const READ_MS = 400;

const keysOf = (m: object, allowed: readonly string[]) => Object.keys(m).every((k) => allowed.includes(k));
const own = (m: object, k: string): unknown => (Object.hasOwn(m, k) ? (m as Record<string, unknown>)[k] : undefined);

/**
 * Answers one worker message. Returns a promise when there is an answer for the sender, undefined when the message is ignored.
 * Tab and frame always come from the sender, never from the message. A content script (its sender address is the web page)
 * may send only `missed` and `tick`; `restart` only comes from this extension's own pages.
 */
export function handleMessage(message: unknown, sender: Sender, deps: MessageDeps): Promise<unknown> | undefined {
  if (sender.id !== deps.id || typeof message !== 'object' || message === null || Array.isArray(message)) return undefined;
  const type = own(message, 'type');
  const fromPage = typeof sender.url === 'string' && sender.url.startsWith(deps.base);
  const tabId = sender.tab?.id;

  if (type === 'missed') {
    if (!keysOf(message, ['type']) || tabId === undefined || fromPage) return undefined;
    deps.missed(tabId);
    return undefined;
  }
  if (type === 'tick') {
    const mock = own(message, 'mock');
    const key = own(message, 'key');
    if (!keysOf(message, ['type', 'mock', 'key']) || tabId === undefined || fromPage || typeof mock !== 'string' || typeof key !== 'string' || typeof sender.url !== 'string') return undefined;
    return tick(tabId, sender.url, mock, key, deps);
  }
  if (type === 'restart') {
    const tab = own(message, 'tabId');
    const mock = own(message, 'mock');
    if (!fromPage || !keysOf(message, ['type', 'tabId', 'mock']) || typeof tab !== 'number' || !Number.isSafeInteger(tab) || (mock !== undefined && typeof mock !== 'string')) return undefined;
    return deps.restart(tab, mock);
  }
  return undefined;
}

/** A call number only for a mock that is active, uses `count: tab` and would be sent to the sender's site. */
async function tick(tabId: number, url: string, mockId: string, key: string, deps: MessageDeps): Promise<{ calls: number; elapsed: number } | undefined> {
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return undefined;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<undefined>((resolve) => void (timer = setTimeout(() => resolve(undefined), READ_MS)));
  const live = await Promise.race([deps.readLive().catch(() => undefined), limit]);
  clearTimeout(timer);
  const mocks = typeof live === 'string' ? decode(live) : undefined;
  const mock = mocks?.find((m) => m.id === mockId);
  if (!mock || !mock.enabled || mock.sequence?.count !== 'tab' || forOrigin([mock], origin).length === 0) return undefined;
  return deps.tick(tabId, mock.id, key);
}
