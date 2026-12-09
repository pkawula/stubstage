import { sseParser, type SseEvent } from '@stubstage/core';
import { httpError } from './errors';
import { AI_ORIGINS, type AiDeps, type AiError, type AiEvent, type AiProviderId } from './types';

/** A call with no data for this long is aborted and ends with `offline` (#30 AC-16). */
export const IDLE_MS = 60_000;
/** Largest JSON body read (a full OpenRouter model list is a few MB). */
const JSON_CAP = 16 * 1024 * 1024;

const STOP = Symbol('stop');
/** `ok: false` with no `error` means the caller cancelled: nothing more is sent. */
export type Got<T> = { ok: true; value: T } | { ok: false; error?: AiError };

export interface CallInit {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

/**
 * One request to one provider, with everything that keeps the key safe and the call bounded: the URL must be on the provider's
 * origin (checked before fetch), no cookies, no redirects, no cache; the caller's abort and 60 s without data abort the fetch.
 * Never throws. Call `done()` when finished: it clears the timer and aborts anything still open.
 */
export class Call {
  readonly #ctl = new AbortController();
  readonly #deps: AiDeps;
  readonly #origin: string;
  readonly #caller: AbortSignal;
  readonly #stopped: Promise<typeof STOP>;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #net = false;
  readonly #onAbort = (): void => this.#ctl.abort();

  constructor(deps: AiDeps, origin: string, caller: AbortSignal) {
    this.#deps = deps;
    this.#origin = origin;
    this.#caller = caller;
    this.#stopped = new Promise((resolve) => this.#ctl.signal.addEventListener('abort', () => resolve(STOP), { once: true }));
    caller.addEventListener('abort', this.#onAbort, { once: true });
    if (caller.aborted) this.#ctl.abort();
    else this.#touch();
  }

  /** Data arrived: the 60 s start again. */
  #touch(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#ctl.abort(), IDLE_MS);
  }

  /** Why the call stopped early: nothing to send when the caller cancelled, else `offline` (quiet for 60 s, or the network failed). */
  #stop<T>(): Got<T> {
    return this.#caller.aborted ? { ok: false } : { ok: false, error: { kind: 'offline' } };
  }

  async #race<T>(p: Promise<T>): Promise<T | typeof STOP> {
    p.catch(() => {});
    return Promise.race([p, this.#stopped]);
  }

  async fetch(url: string, init: CallInit): Promise<Got<Response>> {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return { ok: false, error: { kind: 'provider' } };
    }
    // A URL off the provider's origin is a programming error in an adapter, not a provider reply; refused before fetch.
    if (target.origin !== this.#origin) return { ok: false, error: { kind: 'provider' } };
    if (this.#ctl.signal.aborted) return this.#stop();
    try {
      const res = await this.#race(this.#deps.fetch(target.href, { ...init, credentials: 'omit', redirect: 'error', cache: 'no-store', signal: this.#ctl.signal }));
      if (res === STOP) return this.#stop();
      this.#touch();
      return { ok: true, value: res };
    } catch {
      return this.#ctl.signal.aborted ? this.#stop() : { ok: false, error: { kind: 'offline' } };
    }
  }

  /** The body's chunks; ends early (without throwing) when the call stops. Check `outcome` after. */
  async *#chunks(res: Response): AsyncGenerator<Uint8Array> {
    const reader = res.body?.getReader();
    if (!reader) return;
    try {
      for (;;) {
        const r = await this.#race(reader.read());
        if (r === STOP || r.done) return;
        this.#touch();
        yield r.value;
        if (this.#ctl.signal.aborted) return;
      }
    } catch {
      if (!this.#ctl.signal.aborted) this.#net = true;
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  /** The body as SSE events. */
  async *sse(res: Response): AsyncGenerator<SseEvent> {
    const queue: SseEvent[] = [];
    const parser = sseParser({ event: (e) => void queue.push(e) });
    for await (const bytes of this.#chunks(res)) {
      parser.push(bytes);
      while (queue.length) yield queue.shift()!;
    }
  }

  /** How reading ended: `ok` when the body ended by itself, `cancel` when the caller cancelled, else the error. */
  get outcome(): 'ok' | 'cancel' | AiError {
    if (this.#caller.aborted) return 'cancel';
    return this.#net || this.#ctl.signal.aborted ? { kind: 'offline' } : 'ok';
  }

  /** The body as JSON (`undefined` when it is not JSON or too big). */
  async json(res: Response): Promise<Got<unknown>> {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const bytes of this.#chunks(res)) {
      size += bytes.length;
      if (size > JSON_CAP) return { ok: true, value: undefined };
      parts.push(bytes);
    }
    const end = this.outcome;
    if (end !== 'ok') return end === 'cancel' ? { ok: false } : { ok: false, error: end };
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    try {
      return { ok: true, value: JSON.parse(new TextDecoder().decode(all)) as unknown };
    } catch {
      return { ok: true, value: undefined };
    }
  }

  /** An HTTP error response as an AiError (its body is read only to tell kinds apart). */
  async httpError(provider: AiProviderId, res: Response): Promise<Got<never>> {
    const body = await this.json(res);
    if (!body.ok && !body.error) return { ok: false };
    return { ok: false, error: httpError(provider, res.status, res.headers, body.ok ? body.value : undefined, (this.#deps.now ?? Date.now)()) };
  }

  /** GET a JSON document; HTTP errors mapped, a body that is not JSON is a `provider` error. */
  async getJson(url: string, headers: Record<string, string>, provider: AiProviderId): Promise<Got<unknown>> {
    const got = await this.fetch(url, { method: 'GET', headers });
    if (!got.ok) return got;
    if (!got.value.ok) return this.httpError(provider, got.value);
    const body = await this.json(got.value);
    if (body.ok && body.value === undefined) return { ok: false, error: { kind: 'provider', status: got.value.status } };
    return body;
  }

  done(): void {
    clearTimeout(this.#timer);
    this.#caller.removeEventListener('abort', this.#onAbort);
    this.#ctl.abort();
  }
}

/** Reads one streamed answer. `push` gets each SSE event and returns the answer's length so far, an error to stop with, or nothing. */
export interface Decoder {
  push(e: SseEvent): number | AiError | undefined;
  /** Called once the stream ended by itself: the result, or `output` when the answer is cut off, refused or not an object. */
  end(): AiEvent;
}

/** One streamed POST, as events: progress, then one result or error. Nothing after the caller cancels. Never throws. */
export async function* streamCall(deps: AiDeps, provider: AiProviderId, signal: AbortSignal, path: string, init: CallInit, decoder: Decoder): AsyncGenerator<AiEvent> {
  const call = new Call(deps, AI_ORIGINS[provider], signal);
  try {
    const got = await call.fetch(AI_ORIGINS[provider] + path, init);
    if (!got.ok) {
      if (got.error) yield { type: 'error', error: got.error };
      return;
    }
    if (!got.value.ok) {
      const e = await call.httpError(provider, got.value);
      if (!e.ok && e.error) yield { type: 'error', error: e.error };
      return;
    }
    let chars = 0;
    for await (const ev of call.sse(got.value)) {
      // One network chunk can hold many events: once the caller cancels, none of the rest is sent.
      if (signal.aborted) return;
      const r = decoder.push(ev);
      if (typeof r === 'number') {
        if (r === chars) continue;
        chars = r;
        yield { type: 'progress', chars };
      } else if (r) {
        yield { type: 'error', error: r };
        return;
      }
    }
    const end = call.outcome;
    if (end === 'cancel') return;
    yield end === 'ok' ? decoder.end() : { type: 'error', error: end };
  } catch {
    if (!signal.aborted) yield { type: 'error', error: { kind: 'provider' } };
  } finally {
    call.done();
  }
}

/** The answer text as a JSON object, else `output`. */
export function asObject(text: string): AiEvent {
  try {
    const v = JSON.parse(text) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return { type: 'result', value: v as Record<string, unknown> };
  } catch {
    // not JSON
  }
  return { type: 'error', error: { kind: 'output' } };
}

/** Sorted by name, then id; the suggested model preselected when listed, else the first. */
export function modelList(models: { id: string; name: string }[], suggested: string): { ok: true; models: { id: string; name: string }[]; preselected?: string } {
  const sorted = [...new Map(models.map((m) => [m.id, m])).values()].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id, 'en'));
  const preselected = sorted.some((m) => m.id === suggested) ? suggested : sorted[0]?.id;
  return preselected === undefined ? { ok: true, models: sorted } : { ok: true, models: sorted, preselected };
}
