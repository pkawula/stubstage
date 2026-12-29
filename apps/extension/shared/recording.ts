import { checkRecord, type RecordedCall, type RecordItem } from '@stubstage/core';

// The panel side of "Record this page" (issue 22). The recording lives here, in panel memory only: never in storage, never
// in a log, never sent anywhere. The bridges of the recorded tab send their batches straight to the extension's pages; the
// worker does not keep them. Closing the panel drops the recording, and the bridges turn recording off at their next batch.

type Respond = (answer: unknown) => void;
type Listener = (message: unknown, sender: RecordSender, respond: Respond) => void;

export interface RecordSender {
  id?: string;
  url?: string;
  tab?: { id?: number };
  frameId?: number;
  documentId?: string;
}

/** What the recording needs from the browser; tests pass fakes. */
export interface RecordApi {
  /** This extension's id and the start of the address of its own pages. */
  id: string;
  base: string;
  /** To every frame of the tab. */
  sendToTab(tabId: number, message: unknown): Promise<unknown>;
  onMessage: { addListener(fn: Listener): void; removeListener(fn: Listener): void };
}

/** The browser's API for `recordTab`. */
export const browserRecordApi = (): RecordApi => ({
  id: browser.runtime.id,
  base: browser.runtime.getURL('/'),
  sendToTab: (tabId, message) => browser.tabs.sendMessage(tabId, message),
  onMessage: browser.runtime.onMessage as unknown as RecordApi['onMessage'],
});

const keys = (m: object, allowed: string[]) => Object.keys(m).every((k) => allowed.includes(k));

/** Calls kept per recording; at this count it stops itself. */
export const MAX_RECORD_CALLS = 2000;
/** Size kept per recording (characters of bodies, stream parts, addresses and headers); what would go over it stops it. */
export const MAX_RECORD_BYTES = 50 * 1024 * 1024;
export interface RecordCaps {
  calls: number;
  bytes: number;
}
/** What the panel shows of a call while recording: no body, no headers, no stream text. */
export interface CallHead {
  kind: RecordedCall['kind'];
  method: string;
  url: string;
  status: number;
  /** GraphQL operation of the request (#227). */
  operationName?: string;
  cut?: true;
  size?: number;
  /** Stream parts caught so far. */
  steps?: number;
}

const sizeOfCall = (c: RecordedCall) => c.url.length + (c.operationName?.length ?? 0) + c.headers.reduce((n, [k, v]) => n + k.length + v.length, 0) + (c.body ? ('text' in c.body ? c.body.text.length : c.body.base64.length) : 0);
const sizeOfPart = (p: { text?: string; base64?: string }) => (p.text?.length ?? 0) + (p.base64?.length ?? 0);

/**
 * Starts recording one tab (every frame, and again after each reload or navigation of it). `onChange` runs after each batch.
 * `calls()` is the recording so far (streams still open say `end: 'never'`); `stop()` ends it and gives the calls.
 */
export function recordTab(api: RecordApi, tabId: number, onChange?: () => void, caps: RecordCaps = { calls: MAX_RECORD_CALLS, bytes: MAX_RECORD_BYTES }) {
  /** Calls by frame document and the page's own number, in the order they came. */
  const calls = new Map<string, RecordedCall>();
  let live = true;
  let size = 0;
  /** Why the recording stopped itself. */
  let full: 'calls' | 'bytes' | undefined;
  /** Adds `n` to the size, or stops the recording when that would go over the cap. */
  const fits = (n: number) => {
    if (size + n > caps.bytes) {
      full = 'bytes';
      return false;
    }
    size += n;
    return true;
  };

  const take = (doc: string, item: RecordItem) => {
    const key = `${doc}:${item.id}`;
    if (item.op === 'call') {
      if (calls.has(key) || !fits(sizeOfCall(item.call))) return;
      calls.set(key, structuredClone(item.call));
      if (calls.size >= caps.calls) full = 'calls';
      return;
    }
    const s = calls.get(key)?.stream;
    if (!s || s.end !== 'never') return;
    if (item.op === 'part') {
      if (fits(sizeOfPart(item.part))) s.parts.push(item.part);
    } else Object.assign(s, { end: item.end, endAt: item.endAt }, item.code === undefined ? {} : { code: item.code, reason: item.reason ?? '' });
  };

  const listener: Listener = (message, sender, respond) => {
    // Only this extension's content scripts in the recorded tab (never an extension page) are heard.
    if (!live || sender.id !== api.id || sender.tab?.id !== tabId || typeof sender.url !== 'string' || sender.url.startsWith(api.base)) return;
    if (typeof message !== 'object' || message === null || Array.isArray(message)) return;
    const m = message as { type?: unknown; items?: unknown };
    if (m.type === 'recordAsk' && keys(m, ['type'])) return respond({ on: true });
    if (m.type !== 'recorded' || !keys(m, ['type', 'items']) || !Array.isArray(m.items)) return;
    const doc = sender.documentId ?? `frame-${sender.frameId ?? 0}`;
    for (const raw of m.items) {
      const item = checkRecord(raw);
      if (item) take(doc, item);
      if (full) break;
    }
    // At a cap the recording ends: the tab is told to stop, and this batch is not answered with "on".
    if (full) end();
    else respond({ on: true });
    onChange?.();
  };

  api.onMessage.addListener(listener);
  void api.sendToTab(tabId, { type: 'record', on: true }).catch(() => {});

  const list = (): RecordedCall[] => [...calls.values()].map((c) => structuredClone(c));
  const end = () => {
    if (!live) return;
    live = false;
    api.onMessage.removeListener(listener);
    void api.sendToTab(tabId, { type: 'record', on: false }).catch(() => {});
  };
  return {
    calls: list,
    /** The calls without their bodies, headers or stream text (what the panel shows while recording). */
    heads: (): CallHead[] =>
      [...calls.values()].map((c) => ({
        kind: c.kind,
        method: c.method,
        url: c.url,
        status: c.status,
        ...(c.operationName === undefined ? {} : { operationName: c.operationName }),
        ...(c.cut ? { cut: true as const } : {}),
        ...(c.size !== undefined && c.cut ? { size: c.size } : {}),
        ...(c.stream ? { steps: c.stream.parts.length } : {}),
      })),
    get recording() {
      return live;
    },
    /** Set when the recording stopped itself at a cap. */
    get full() {
      return full;
    },
    /** Ends recording (the tab's frames stop reading at once) and gives what was caught. */
    stop(): RecordedCall[] {
      end();
      return list();
    },
    /** Ends recording and drops everything. */
    discard() {
      end();
      calls.clear();
    },
  };
}

export type Recording = ReturnType<typeof recordTab>;
