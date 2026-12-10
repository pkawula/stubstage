import { Call } from './ai/call';
import { AI_ORIGINS, hostOf } from './ai/types';
import { fromOwnPage, type Sender } from './messages';

/**
 * Sign in with OpenRouter (#31): OAuth PKCE (S256) run in the worker (KEY-STORAGE rule 4 and 6). The panel asks for the grants
 * and sends `start`; the worker makes a verifier for that attempt only, opens the auth window, checks the redirect, exchanges
 * the code once and puts the key in the #29 store. Only `done`, `failed` or `cancelled` cross the port: never the key, the code
 * or the verifier. DOM-free: `fetch`, `identity`, random and digest are injected.
 */
export const SIGNIN_PORT = 'stubstage:openrouter-signin';
export const AUTH_URL = `${AI_ORIGINS.openrouter}/auth`;
export const KEYS_URL = `${AI_ORIGINS.openrouter}/api/v1/auth/keys`;
/** Where the user deletes a key at OpenRouter (AC-14). */
export const OPENROUTER_KEYS_PAGE = `${AI_ORIGINS.openrouter}/settings/keys`;
export const DEFAULT_LIMIT = '5';
/** OpenRouter's documented range for `limit`: positive, below 1,000,000, at most two decimals (else it silently uses no limit). */
const LIMIT = /^\d*(\.\d{0,2})?$/;
const LIMIT_MAX_TEXT = 20;

/** The spending limit as typed: empty is no limit; else a number > 0, below 1,000,000, at most 2 decimals, sent normalized ("05" -> "5", ".5" -> "0.5", "5." -> "5"). */
export function parseLimit(text: string): { ok: true; limit?: string } | { ok: false } {
  const v = text.trim();
  if (!v) return { ok: true };
  if (v.length > LIMIT_MAX_TEXT || !LIMIT.test(v)) return { ok: false };
  const n = Number(v);
  return n > 0 && n < 1_000_000 ? { ok: true, limit: String(n) } : { ok: false };
}

export function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export type Random = (a: Uint8Array<ArrayBuffer>) => Uint8Array;
export type Digest = (data: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>;
const webRandom: Random = (a) => crypto.getRandomValues(a);
const sha256: Digest = (d) => crypto.subtle.digest('SHA-256', d);

/** A new PKCE verifier: 32 random bytes, base64url (43 characters). */
export function newVerifier(random: Random = webRandom): string {
  return base64url(random(new Uint8Array(32)));
}
export async function challengeOf(verifier: string, digest: Digest = sha256): Promise<string> {
  return base64url(new Uint8Array(await digest(new TextEncoder().encode(verifier))));
}

export function authUrl(callback: string, challenge: string, limit?: string): string {
  const q = new URLSearchParams({ callback_url: callback, code_challenge: challenge, code_challenge_method: 'S256' });
  if (limit !== undefined) q.set('limit', limit);
  return `${AUTH_URL}?${q}`;
}

/** The code of a redirect, only when its origin and path are exactly the callback's and it has one non-empty `code`. */
export function codeFrom(redirect: unknown, callback: string): string | undefined {
  if (typeof redirect !== 'string') return undefined;
  let got: URL, want: URL;
  try {
    got = new URL(redirect);
    want = new URL(callback);
  } catch {
    return undefined;
  }
  if (got.origin !== want.origin || got.pathname !== want.pathname) return undefined;
  const codes = got.searchParams.getAll('code');
  if (codes.length !== 1) return undefined;
  return codes[0] || undefined;
}

/** POST /api/v1/auth/keys through the #30a origin guard (`Call`: OpenRouter origin only, no cookies, no redirects). */
export async function exchange(deps: { fetch: typeof fetch }, code: string, verifier: string, signal: AbortSignal): Promise<{ ok: true; key: string } | { ok: false }> {
  const call = new Call({ fetch: deps.fetch }, AI_ORIGINS.openrouter, signal);
  try {
    const got = await call.fetch(KEYS_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }) });
    if (!got.ok || got.value.status !== 200) return { ok: false };
    const body = await call.json(got.value);
    const key = body.ok && typeof body.value === 'object' && body.value !== null ? (body.value as { key?: unknown }).key : undefined;
    return typeof key === 'string' && key.trim() && key.length <= 1000 ? { ok: true, key } : { ok: false };
  } catch {
    return { ok: false };
  } finally {
    call.done();
  }
}

/** The codes already sent, worker-wide, as SHA-256 hashes only (AC-12): a code is never sent twice. */
export function usedCodes(max = 64, digest: Digest = sha256) {
  const seen = new Set<string>();
  return {
    /** True the first time a code is seen (it may be sent), false after. */
    async take(code: string): Promise<boolean> {
      const h = base64url(new Uint8Array(await digest(new TextEncoder().encode(code))));
      if (seen.has(h)) return false;
      seen.add(h);
      if (seen.size > max) seen.delete(seen.values().next().value!);
      return true;
    },
    hashes: () => seen.values(),
  };
}
export type UsedCodes = ReturnType<typeof usedCodes>;

/** The part of `browser.identity` used here. */
export interface IdentityApi {
  getRedirectURL(path?: string): string;
  launchWebAuthFlow(o: { url: string; interactive: boolean }): Promise<string | undefined>;
}
/** A browser window as far as placing needs it. */
export interface WindowBounds {
  id?: number;
  type?: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}
/** The part of `browser.windows` used to place the auth window (it needs no permission). */
export interface WindowsApi {
  getLastFocused(): Promise<WindowBounds>;
  update(id: number, info: { left: number; top: number; width: number; height: number }): Promise<unknown>;
  onCreated: { addListener(cb: (w: WindowBounds) => void): void; removeListener(cb: (w: WindowBounds) => void): void };
}
export const AUTH_WINDOW = { width: 500, height: 700 };
/** The auth window's rectangle: 500x700, shrunk to fit inside `ref`, centered on it. Undefined when `ref` has no usable bounds. */
export function authWindowBox(ref: WindowBounds): { left: number; top: number; width: number; height: number } | undefined {
  const { left, top, width, height } = ref;
  if (![left, top, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)) || width! <= 0 || height! <= 0) return undefined;
  const w = Math.min(AUTH_WINDOW.width, width!);
  const h = Math.min(AUTH_WINDOW.height, height!);
  return { left: Math.round(left! + (width! - w) / 2), top: Math.round(top! + (height! - h) / 2), width: w, height: h };
}
export type SignInReply = { type: 'done' } | { type: 'failed' } | { type: 'cancelled' };

/** The part of `runtime.Port` used here. */
export interface SignInPort {
  name: string;
  sender?: Sender;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export interface SignInDeps {
  id: string;
  base: string;
  /** `browser.identity`, read at each attempt (it appears once the optional grant is given); undefined without it. */
  identity(): IdentityApi | undefined;
  /** `browser.windows`: when given, the auth window is sized and centered on the window the panel is in. Best effort only. */
  windows?(): WindowsApi | undefined;
  /** Whether `identity` and the OpenRouter host are granted. */
  hasAccess(): Promise<boolean>;
  fetch: typeof fetch;
  /** Stores the key; `still` is asked right before the store writes, in the same tick: false stores nothing (AC-8). */
  setKey(provider: 'openrouter', key: string, still: () => boolean): Promise<{ ok: boolean }>;
  used: UsedCodes;
  random?: Random;
  digest?: Digest;
}

/** The grants sign-in needs, asked together. */
export const SIGNIN_GRANTS: { permissions: 'identity'[]; origins: string[] } = { permissions: ['identity'], origins: [hostOf('openrouter')] };
export type SignInAccess = 'granted' | 'refused' | 'failed';
/** Asks for `identity` and the OpenRouter host. Nothing is awaited before `permissions.request` (it must come straight from the click). */
export function requestSignInAccess(api: { permissions: { request(p: { permissions: 'identity'[]; origins: string[] }): Promise<boolean> } }): Promise<SignInAccess> {
  let asked: Promise<boolean>;
  try {
    asked = api.permissions.request({ permissions: [...SIGNIN_GRANTS.permissions], origins: [...SIGNIN_GRANTS.origins] });
  } catch (e) {
    asked = Promise.reject(e);
  }
  return asked.then((ok): SignInAccess => (ok ? 'granted' : 'refused'), (): SignInAccess => 'failed');
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const only = (m: Obj, keys: readonly string[]) => Object.keys(m).every((k) => keys.includes(k));
/** Chrome: "The user did not approve access."; Firefox: "User cancelled or denied access." */
const userClosed = (e: unknown) => /did not approve|cancel/i.test(e instanceof Error ? e.message : String(e));

/**
 * Serves one sign-in port (worker only). False when it is not the sign-in port. A port from anything but this extension's own
 * pages is closed with no reply and no effect (#30 AC-6 rule); unknown messages are ignored. `start` abandons any attempt of this
 * port and starts a new one; `cancel` and the port closing abandon it: its redirect and exchange are then ignored.
 */
export function serveSignInPort(port: SignInPort, deps: SignInDeps): boolean {
  if (port.name !== SIGNIN_PORT) return false;
  if (!port.sender || !fromOwnPage(port.sender, deps)) {
    try {
      port.disconnect();
    } catch {
      // already closed
    }
    return true;
  }
  let current = 0;
  let ctl: AbortController | undefined;
  const abandon = () => {
    current++;
    ctl?.abort();
    ctl = undefined;
  };
  const send = (r: SignInReply) => {
    try {
      port.postMessage(r);
    } catch {
      abandon();
    }
  };
  port.onDisconnect.addListener(abandon);
  port.onMessage.addListener((m) => {
    if (!isObj(m)) return;
    if (m.type === 'cancel' && only(m, ['type'])) return abandon();
    if (m.type !== 'start' || !only(m, ['type', 'limit']) || typeof m.limit !== 'string' || m.limit.length > LIMIT_MAX_TEXT) return;
    abandon();
    const n = current;
    const own = new AbortController();
    ctl = own;
    const live = () => n === current && !own.signal.aborted;
    void attempt(m.limit, deps, live, own.signal)
      .catch((): SignInReply => ({ type: 'failed' }))
      .then((r) => {
        if (!live()) return;
        ctl = undefined;
        if (r) send(r);
      });
  });
  return true;
}

/**
 * Before the auth window opens: remembers the window the panel is in and listens for the one popup the launch creates, then
 * centers and sizes it on that window. Best effort: any failure is swallowed and sign-in goes on. Returns the cleanup (removes
 * the listener); call it when the launch ends.
 */
async function placeAuthWindow(deps: SignInDeps, live: () => boolean): Promise<() => void> {
  try {
    const api = deps.windows?.();
    if (!api) return () => {};
    const box = authWindowBox(await api.getLastFocused());
    if (!box) return () => {};
    let done = false;
    const on = (w: WindowBounds) => {
      if (done || w.type !== 'popup' || typeof w.id !== 'number' || !live()) return;
      done = true;
      try {
        void Promise.resolve(api.update(w.id, box)).catch(() => {});
      } catch {
        // sign-in goes on in the default window
      }
    };
    api.onCreated.addListener(on);
    return () => {
      done = true;
      try {
        api.onCreated.removeListener(on);
      } catch {
        // gone
      }
    };
  } catch {
    return () => {};
  }
}

/** One attempt. Its verifier lives only in this call. Returns nothing once abandoned. */
async function attempt(limitText: string, deps: SignInDeps, live: () => boolean, signal: AbortSignal): Promise<SignInReply | undefined> {
  const failed: SignInReply = { type: 'failed' };
  const limit = parseLimit(limitText);
  if (!limit.ok) return failed;
  const identity = deps.identity();
  if (!identity) return failed;
  if (!(await deps.hasAccess().catch(() => false))) return failed;
  if (!live()) return undefined;
  const verifier = newVerifier(deps.random);
  const callback = identity.getRedirectURL();
  const url = authUrl(callback, await challengeOf(verifier, deps.digest), limit.limit);
  if (!live()) return undefined;
  let redirect: string | undefined;
  const unplace = await placeAuthWindow(deps, live);
  try {
    redirect = await identity.launchWebAuthFlow({ url, interactive: true });
  } catch (e) {
    if (!live()) return undefined;
    return userClosed(e) ? { type: 'cancelled' } : failed;
  } finally {
    unplace();
  }
  if (!live()) return undefined;
  const code = codeFrom(redirect, callback);
  if (!code) return failed;
  if (!(await deps.used.take(code))) return failed;
  if (!live()) return undefined;
  const got = await exchange(deps, code, verifier, signal);
  if (!live()) return undefined;
  if (!got.ok) return failed;
  // The last check is the store's, right before it writes: a Cancel after it cannot land before the key is stored.
  const stored = await deps.setKey('openrouter', got.key, live);
  if (!live()) return undefined;
  return stored.ok ? { type: 'done' } : failed;
}

/** Page side: one sign-in port. `start` again abandons the attempt and starts another; `close` cancels (and disconnects). */
export function signInPort(connect: () => SignInPort, onReply: (r: SignInReply | { type: 'closed' }) => void) {
  let open = true;
  const port = connect();
  port.onMessage.addListener((m) => {
    if (open && isObj(m) && (m.type === 'done' || m.type === 'failed' || m.type === 'cancelled')) onReply({ type: m.type });
  });
  port.onDisconnect.addListener(() => {
    if (!open) return;
    open = false;
    onReply({ type: 'closed' });
  });
  const post = (m: unknown) => {
    if (!open) return;
    try {
      port.postMessage(m);
    } catch {
      open = false;
      onReply({ type: 'closed' });
    }
  };
  return {
    start: (limit: string) => post({ type: 'start', limit }),
    cancel: () => post({ type: 'cancel' }),
    close: () => {
      if (!open) return;
      open = false;
      try {
        port.disconnect();
      } catch {
        // already closed
      }
    },
  };
}
