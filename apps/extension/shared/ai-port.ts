import { hostOf, isAiProvider, isRemoteProvider, type AiAdapter, type AiError, type AiEvent, type AiModel, type AiProviderId, type GenerateRequest } from './ai/types';
import { keyFor, type KeySource } from './ai/keys';
import { fromOwnPage, type Sender } from './messages';

/**
 * The worker port for AI calls (#30). Extension pages connect with this name, send one ask, get events back, and send `cancel`
 * or disconnect to stop. The worker reads the key itself (KEY-STORAGE rule 4): a key never crosses the port, in either way.
 */
export const AI_PORT = 'stubstage:ai';

/** Chrome stops the worker after 30 s without extension activity, also during a fetch; an ask calls an extension API this often. */
const KEEP_ALIVE_MS = 20_000;

/** What a page asks: the model list, the OpenRouter key check, or one structured answer. */
export type AiAsk = { type: 'models'; provider: AiProviderId } | { type: 'checkKey'; provider: AiProviderId } | { type: 'generate'; provider: AiProviderId; request: GenerateRequest };
/** What the worker answers: generate's events, or one `models` / `ok` / `error`. */
export type AiReply = AiEvent | { type: 'models'; models: AiModel[]; preselected?: string } | { type: 'ok' };

/** The part of `runtime.Port` used here, so tests can pass a fake. */
export interface AiPort {
  name: string;
  sender?: Sender;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export interface AiPortDeps {
  /** This extension's id and the start of the address of its own pages. */
  id: string;
  base: string;
  adapters: Record<AiProviderId, AiAdapter>;
  keys: KeySource;
  /** Whether the provider's host grant is there (`permissions.contains`). */
  hasAccess(host: string): Promise<boolean>;
  /** The chosen provider (`stubstage:ai`): the only one served (KEY-STORAGE rule 5). */
  chosen(): Promise<AiProviderId | undefined>;
  /** A harmless extension API call that keeps the worker awake (#291 AC-14). Its answer and its errors are ignored. */
  keepAlive(): unknown;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const only = (m: Obj, keys: readonly string[]) => Object.keys(m).every((k) => keys.includes(k));
const text = (x: unknown, max: number) => typeof x === 'string' && x.length <= max;
const SCHEMA_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function isRequest(r: unknown): r is GenerateRequest {
  return (
    isObj(r) &&
    only(r, ['model', 'system', 'prompt', 'schema', 'schemaName', 'seed']) &&
    text(r.model, 200) &&
    (r.model as string).length > 0 &&
    text(r.system, 200_000) &&
    text(r.prompt, 1_000_000) &&
    isObj(r.schema) &&
    typeof r.schemaName === 'string' &&
    SCHEMA_NAME.test(r.schemaName) &&
    (r.seed === undefined || (Number.isInteger(r.seed) && (r.seed as number) >= 0 && (r.seed as number) <= 2 ** 31 - 1))
  );
}

/** A checked ask, or undefined for any other shape. */
export function parseAsk(m: unknown): AiAsk | undefined {
  if (!isObj(m) || !isAiProvider(m.provider)) return undefined;
  if ((m.type === 'models' || m.type === 'checkKey') && only(m, ['type', 'provider'])) return { type: m.type, provider: m.provider };
  if (m.type === 'generate' && only(m, ['type', 'provider', 'request']) && isRequest(m.request)) return { type: 'generate', provider: m.provider, request: m.request };
  return undefined;
}

/**
 * Serves one AI port (worker only). Returns false when the port is not the AI port. A port from anything but this extension's
 * own pages (a content script, another extension) is closed with no event and no effect; so is a port whose first message is
 * not a known ask. One ask per port; the port is closed after the last event.
 */
export function serveAiPort(port: AiPort, deps: AiPortDeps): boolean {
  if (port.name !== AI_PORT) return false;
  const close = () => {
    try {
      port.disconnect();
    } catch {
      // already closed
    }
  };
  if (!port.sender || !fromOwnPage(port.sender, deps)) {
    close();
    return true;
  }
  const ctl = new AbortController();
  let started = false;
  const send = (reply: AiReply) => {
    if (ctl.signal.aborted) return;
    try {
      port.postMessage(reply);
    } catch {
      ctl.abort();
    }
  };
  port.onDisconnect.addListener(() => ctl.abort());
  port.onMessage.addListener((m) => {
    if (started) {
      if (isObj(m) && m.type === 'cancel' && only(m, ['type'])) {
        ctl.abort();
        close();
      }
      return;
    }
    const ask = parseAsk(m);
    started = true;
    if (!ask) {
      ctl.abort();
      return close();
    }
    // The port closed first: no abort is left to stop a timer.
    if (ctl.signal.aborted) return close();
    // Stopped by the abort, which every end reaches (result, error, cancel, closed port), even if the adapter never returns.
    const awake = setInterval(() => void (async () => deps.keepAlive())().catch(() => {}), KEEP_ALIVE_MS);
    ctl.signal.addEventListener('abort', () => clearInterval(awake), { once: true });
    void run(ask, deps, ctl.signal, send).finally(() => {
      ctl.abort();
      close();
    });
  });
  return true;
}

const fail = (error: AiError): AiReply => ({ type: 'error', error });

async function run(ask: AiAsk, deps: AiPortDeps, signal: AbortSignal, send: (r: AiReply) => void): Promise<void> {
  try {
    // Only the chosen provider is served, local ones too; checked before the key is read and any fetch (AC-10).
    const chosen = await deps.chosen().catch(() => undefined);
    if (signal.aborted) return;
    if (chosen !== ask.provider) return send(fail({ kind: 'noAccess' }));
    const adapter = deps.adapters[ask.provider];
    let secret = '';
    // Remote providers: the grant is checked before the key is read and before any fetch (AC-10). Local ones (Ollama, the Chrome
    // model) need neither a key nor a grant (#32 AC-8, AC-13): the store and `permissions` are not touched.
    if (adapter.needsKey && isRemoteProvider(ask.provider)) {
      const granted = await deps.hasAccess(hostOf(ask.provider)).catch(() => false);
      if (signal.aborted) return;
      if (!granted) return send(fail({ kind: 'noAccess' }));
      const key = await keyFor(deps.keys, ask.provider);
      if (signal.aborted) return;
      if (!key.ok) return send(fail(key.error));
      secret = key.key;
    }
    if (ask.type === 'models') {
      const list = await adapter.listModels(secret, signal);
      if (!list.ok) return send(fail(list.error));
      return send(list.preselected === undefined ? { type: 'models', models: list.models } : { type: 'models', models: list.models, preselected: list.preselected });
    }
    if (ask.type === 'checkKey') {
      const r = adapter.checkKey ? await adapter.checkKey(secret, signal) : { ok: true as const };
      return send(r.ok ? { type: 'ok' } : fail(r.error));
    }
    for await (const ev of adapter.generate(ask.request, secret, signal)) {
      if (signal.aborted) return;
      send(ev);
    }
  } catch {
    send(fail({ kind: 'provider' }));
  }
}

/** Page side: sends one ask, passes each reply on. Returns the cancel function (it sends `cancel` and disconnects). */
export function askAi(connect: () => AiPort, ask: AiAsk, onReply: (reply: AiReply) => void, onClose?: () => void): () => void {
  let open = true;
  const port = connect();
  port.onMessage.addListener((m) => {
    if (open) onReply(m as AiReply);
  });
  port.onDisconnect.addListener(() => {
    if (!open) return;
    open = false;
    onClose?.();
  });
  port.postMessage(ask);
  return () => {
    if (!open) return;
    open = false;
    try {
      port.postMessage({ type: 'cancel' });
      port.disconnect();
    } catch {
      // already closed
    }
  };
}

/** Page side: the one reply of a `models` or `checkKey` ask; a port closed without a reply is `offline`. `signal` cancels. */
export function askOnce(connect: () => AiPort, ask: AiAsk, signal?: AbortSignal): Promise<AiReply> {
  return new Promise((resolve) => {
    let done = false;
    const end = (r: AiReply) => {
      if (done) return;
      done = true;
      resolve(r);
    };
    const cancel = askAi(connect, ask, end, () => end(fail({ kind: 'offline' })));
    signal?.addEventListener('abort', () => {
      cancel();
      end(fail({ kind: 'offline' }));
    }, { once: true });
  });
}
