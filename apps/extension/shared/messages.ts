import { decode, forOrigin } from '@stubstage/core';
import { siteOf } from './site';
import type { From } from './tab-stats';

/** What the worker needs to answer messages; tests pass fakes. */
export interface MessageDeps {
  /** This extension's id and the start of the address of its own pages. */
  id: string;
  base: string;
  /** The checked page copy of the active mocks (JSON text), or undefined. */
  readLive(): Promise<unknown>;
  /** The saved off list (a missing, broken or unreadable one is an empty list). Never rejects. */
  readOff(): Promise<string[]>;
  tick(tabId: number, mock: string, key: string): Promise<{ calls: number; elapsed: number } | undefined>;
  restart(tabId: number, mock?: string): Promise<void>;
  /** A frame said a request was missed. `from` says which frame and document (they decide if it is this page load). */
  missed(tabId: number, from: From): void;
  /** The checked entries of one frame, for the counts of the popup and the badge (never limited by the log). An empty list says a page load started (top frame). */
  answered(tabId: number, from: From, items: unknown[]): void;
  /** Entries and notes of the request log from one frame of a tab. `frame` tells documents apart, `origin` is the frame's. Never waited for. */
  log(tabId: number, frame: string, origin: string, items: unknown[]): void;
  /** The panel's Clear button: the log of one tab. */
  clearLog(tabId: number): Promise<void>;
}

export interface Sender {
  id?: string;
  url?: string;
  tab?: { id?: number };
  frameId?: number;
  documentId?: string;
  parentDocumentId?: string;
}

/** Which frame and document a message came from, taken from the sender only. */
const fromSender = (sender: Sender): From => ({
  frame: sender.frameId ?? 0,
  ...(sender.documentId ? { doc: sender.documentId } : {}),
  ...(sender.parentDocumentId ? { parent: sender.parentDocumentId } : {}),
  ...(siteOf(sender.url) ? { site: siteOf(sender.url)!.pattern } : {}),
});

/** Most items and bytes of one `log` message (the bridge keeps its batches under both). */
export const LOG_ITEMS = 2000;
export const LOG_BYTES = 64 * 1024;

/** Longest wait for the page copy (a hung read must not hold a tab counter call for ever). */
export const READ_MS = 400;

const keysOf = (m: object, allowed: readonly string[]) => Object.keys(m).every((k) => allowed.includes(k));
const own = (m: object, k: string): unknown => (Object.hasOwn(m, k) ? (m as Record<string, unknown>)[k] : undefined);

/** The sender is one of this extension's own pages (not a content script, whose address is the web page, nor another extension). */
export const fromOwnPage = (sender: Sender, own: { id: string; base: string }): boolean => sender.id === own.id && typeof sender.url === 'string' && sender.url.startsWith(own.base);

/**
 * Answers one worker message. Returns a promise when there is an answer for the sender, undefined when the message is ignored.
 * Tab and frame always come from the sender, never from the message. A content script (its sender address is the web page)
 * may send only `missed`, `tick` and `log`; `restart` and `clearLog` only come from this extension's own pages.
 */
export function handleMessage(message: unknown, sender: Sender, deps: MessageDeps): Promise<unknown> | undefined {
  if (sender.id !== deps.id || typeof message !== 'object' || message === null || Array.isArray(message)) return undefined;
  const type = own(message, 'type');
  const fromPage = fromOwnPage(sender, deps);
  const tabId = sender.tab?.id;

  if (type === 'missed') {
    if (!keysOf(message, ['type']) || tabId === undefined || fromPage) return undefined;
    deps.missed(tabId, fromSender(sender));
    return undefined;
  }
  if (type === 'tick') {
    const mock = own(message, 'mock');
    const key = own(message, 'key');
    if (!keysOf(message, ['type', 'mock', 'key']) || tabId === undefined || fromPage || typeof mock !== 'string' || typeof key !== 'string' || typeof sender.url !== 'string') return undefined;
    return tick(tabId, sender.url, mock, key, deps);
  }
  if (type === 'log') {
    const entries = own(message, 'entries');
    if (!keysOf(message, ['type', 'entries']) || tabId === undefined || fromPage || !Array.isArray(entries) || entries.length > LOG_ITEMS || typeof sender.url !== 'string') return undefined;
    // Tab, frame and the frame's origin come from the sender, never from the message.
    let origin: string;
    try {
      origin = new URL(sender.url).origin;
      if (JSON.stringify(message).length > LOG_BYTES) return undefined;
    } catch {
      return undefined;
    }
    deps.answered(tabId, fromSender(sender), entries);
    deps.log(tabId, sender.documentId ?? String(sender.frameId ?? 0), origin, entries);
    return undefined;
  }
  if (type === 'clearLog') {
    const tab = own(message, 'tabId');
    if (!fromPage || !keysOf(message, ['type', 'tabId']) || typeof tab !== 'number' || !Number.isSafeInteger(tab)) return undefined;
    return deps.clearLog(tab);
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
  const read = await Promise.race([Promise.all([deps.readLive().catch(() => undefined), deps.readOff().catch(() => [] as string[])]), limit]);
  clearTimeout(timer);
  const [live, off] = read ?? [undefined, []];
  // A site that is off gets no call numbers (its frames follow their own site).
  const site = siteOf(url);
  if (!site || off.includes(site.pattern)) return undefined;
  const mocks = typeof live === 'string' ? decode(live) : undefined;
  const mock = mocks?.find((m) => m.id === mockId);
  if (!mock || !mock.enabled || mock.sequence?.count !== 'tab' || forOrigin([mock], origin).length === 0) return undefined;
  return deps.tick(tabId, mock.id, key);
}
