import type { LanguageModelApi, LanguageModelSession } from './types';
import { fromOwnPage, type Sender } from '../messages';

/**
 * Chrome's built-in model from the worker (#32 D-1). The Prompt API is for windows (top-level pages and their same-origin frames);
 * its docs say it is not available in Web Workers and do not list service workers (developer.chrome.com/docs/ai/prompt-api,
 * "Permission Policy, iframes, and Web Workers"), so the worker uses its own `LanguageModel` when it has one, and else this
 * bridge: an offscreen document (a window) runs the model and the worker reaches it through the `stubstage:lm` port. Prompts and
 * answers stay on this computer; nothing here reads a key or opens a network call.
 */
export const LM_PORT = 'stubstage:lm';

/** The offscreen side's ask, one per port, and its answers. */
export type LmAsk = { type: 'availability' } | { type: 'run'; system: string; prompt: string; schema?: Record<string, unknown> };
export type LmReply = { type: 'availability'; value: Awaited<ReturnType<LanguageModelApi['availability']>> } | { type: 'chunk'; text: string } | { type: 'done' } | { type: 'error' };

/** The part of `runtime.Port` used here. */
export interface LmPort {
  name: string;
  sender?: Sender;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const AVAILABILITY = ['unavailable', 'downloadable', 'downloading', 'available'] as const;

function parseAsk(m: unknown): LmAsk | undefined {
  if (!isObj(m)) return undefined;
  const keys = Object.keys(m);
  if (m.type === 'availability' && keys.length === 1) return { type: 'availability' };
  if (m.type === 'run' && typeof m.system === 'string' && typeof m.prompt === 'string' && keys.every((k) => ['type', 'system', 'prompt', 'schema'].includes(k)) && (m.schema === undefined || isObj(m.schema)))
    return { type: 'run', system: m.system, prompt: m.prompt, ...(m.schema ? { schema: m.schema } : {}) };
  return undefined;
}

/** Offscreen document side: serves one ask per port from this extension's own pages, on the page's own `LanguageModel`. */
export function serveLm(port: LmPort, lm: LanguageModelApi | undefined, own: { id: string; base: string }): boolean {
  if (port.name !== LM_PORT) return false;
  const close = () => {
    try {
      port.disconnect();
    } catch {
      // already closed
    }
  };
  if (!port.sender || !fromOwnPage(port.sender, own)) {
    close();
    return true;
  }
  const ctl = new AbortController();
  let started = false;
  const send = (r: LmReply) => {
    if (ctl.signal.aborted) return;
    try {
      port.postMessage(r);
    } catch {
      ctl.abort();
    }
  };
  port.onDisconnect.addListener(() => ctl.abort());
  port.onMessage.addListener((m) => {
    if (started) {
      if (isObj(m) && m.type === 'cancel') {
        ctl.abort();
        close();
      }
      return;
    }
    started = true;
    const ask = parseAsk(m);
    if (!ask) {
      ctl.abort();
      return close();
    }
    void run(ask, lm, ctl.signal, send).finally(() => {
      ctl.abort();
      close();
    });
  });
  return true;
}

async function run(ask: LmAsk, lm: LanguageModelApi | undefined, signal: AbortSignal, send: (r: LmReply) => void): Promise<void> {
  if (!lm) return send(ask.type === 'availability' ? { type: 'availability', value: 'unavailable' } : { type: 'error' });
  let session: LanguageModelSession | undefined;
  let reader: ReadableStreamDefaultReader<string> | undefined;
  try {
    if (ask.type === 'availability') return send({ type: 'availability', value: await lm.availability() });
    session = await lm.create({ signal, initialPrompts: [{ role: 'system', content: ask.system }] });
    if (signal.aborted) return;
    reader = session.promptStreaming(ask.prompt, { signal, ...(ask.schema ? { responseConstraint: ask.schema } : {}) }).getReader();
    for (;;) {
      const r = await reader.read();
      if (signal.aborted) return;
      if (r.done) break;
      if (r.value) send({ type: 'chunk', text: r.value });
    }
    send({ type: 'done' });
  } catch {
    send({ type: 'error' });
  } finally {
    reader?.cancel().catch(() => {});
    try {
      session?.destroy();
    } catch {
      // already gone
    }
  }
}

export interface OffscreenApi {
  has(): Promise<boolean>;
  create(): Promise<void>;
}

/** Makes sure the one offscreen document is there (asked every time, so one the browser closed is made again; concurrent users share one try). */
export function offscreenOnce(api: OffscreenApi): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= (async () => {
      if (!(await api.has())) await api.create();
    })().finally(() => void (pending = undefined));
    return pending;
  };
}

/**
 * Worker side: a `LanguageModelApi` that runs on the offscreen document. `availability` and `create` wait for the document; each
 * `promptStreaming` opens its own port and sends the system prompt given to `create`; cancel (stream cancel or the signal) closes it.
 */
export function lmProxy(connect: () => LmPort, ensure: () => Promise<void>): LanguageModelApi {
  const ask = (a: LmAsk, onReply: (r: LmReply) => void, onClose: () => void): (() => void) => {
    const port = connect();
    port.onMessage.addListener((m) => onReply(m as LmReply));
    port.onDisconnect.addListener(onClose);
    port.postMessage(a);
    return () => {
      try {
        port.postMessage({ type: 'cancel' });
        port.disconnect();
      } catch {
        // already closed
      }
    };
  };
  return {
    async availability() {
      await ensure();
      return new Promise((resolve, reject) => {
        let done = false;
        const stop = ask(
          { type: 'availability' },
          (r) => {
            if (done || r.type !== 'availability' || !AVAILABILITY.includes(r.value)) return;
            done = true;
            resolve(r.value);
            stop();
          },
          () => void (!done && ((done = true), reject(new Error('offscreen closed')))),
        );
      });
    },
    async create(options) {
      await ensure();
      const system = options?.initialPrompts?.find((p) => p.role === 'system')?.content ?? '';
      const session: LanguageModelSession = {
        promptStreaming(input, o) {
          let stop: (() => void) | undefined;
          return new ReadableStream<string>({
            start(c) {
              // After `done` or `error` the port closing is expected and must not cut off chunks still waiting to be read.
              let over = false;
              const end = (f: () => void) => {
                try {
                  f();
                } catch {
                  // already closed
                }
              };
              stop = ask(
                { type: 'run', system, prompt: input, ...(o?.responseConstraint ? { schema: o.responseConstraint } : {}) },
                (r) => {
                  if (r.type === 'chunk' && typeof r.text === 'string') end(() => c.enqueue(r.text));
                  else if (r.type === 'done') end(() => ((over = true), c.close()));
                  else if (r.type === 'error') end(() => ((over = true), c.error(new Error('model failed'))));
                },
                () => void (!over && end(() => c.error(new Error('offscreen closed')))),
              );
              o?.signal?.addEventListener('abort', () => (stop?.(), end(() => c.error(new Error('aborted')))), { once: true });
            },
            cancel() {
              stop?.();
            },
          });
        },
        destroy() {},
      };
      return session;
    },
  };
}
