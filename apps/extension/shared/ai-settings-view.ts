import { hostOf, isAiProvider, isLocalProvider, OLLAMA_ORIGIN, ollamaAddress, SUGGESTED_MODELS, type AiError, type AiModel, type AiProviderId, type ModelList, type RemoteProviderId } from './ai/types';
import { AI_KEY } from './keys';
import type { KeyStatus } from './key-store';
import { text } from './text/text';
import { aiErrors, providerName } from './text/compose';

/**
 * What AI settings (#30, side panel AI tab) show and keep, apart from React: the chosen provider and the model picked per
 * provider (`storage.local` `stubstage:ai`), the model select, the provider's host grant, the connection row and error text.
 */

const t = text.ai;
export const nameOf = (id: string): string => providerName(id);

/** `provider`: the chosen one (set once its host grant is given). `models`: the pick per provider. */
export interface AiPrefs {
  provider?: AiProviderId;
  models: Partial<Record<AiProviderId, string>>;
  /** Where Ollama is (a loopback origin, only when not the default): not a secret, so it lives here, not with the keys. */
  ollama?: string;
  /** A value is stored for the Ollama address but it is not a valid one (it is refused, never used). Never written back. */
  ollamaBad?: true;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const MODEL = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200;

/** The stored settings; anything missing, broken or unknown is left out. */
export function parsePrefs(x: unknown): AiPrefs {
  if (!isObj(x)) return { models: {} };
  const models: AiPrefs['models'] = {};
  if (isObj(x.models)) for (const [id, m] of Object.entries(x.models)) if (isAiProvider(id) && MODEL(m)) models[id] = m;
  const ollama = ollamaAddress(x.ollama);
  const bad = x.ollama !== undefined && !ollama;
  return { ...(isAiProvider(x.provider) ? { provider: x.provider } : {}), models, ...(ollama && ollama !== OLLAMA_ORIGIN ? { ollama } : {}), ...(bad ? { ollamaBad: true as const } : {}) };
}
/** The address Ollama is called on: the stored one, else the default. */
export const ollamaOf = (p: AiPrefs): string => p.ollama ?? OLLAMA_ORIGIN;
/** Keeps `address` (already checked by `ollamaAddress`); the default is stored as nothing. */
export const withOllama = (p: AiPrefs, address: string | undefined): AiPrefs => {
  const next: AiPrefs = { models: p.models, ...(p.provider ? { provider: p.provider } : {}) };
  return address && address !== OLLAMA_ORIGIN ? { ...next, ollama: address } : next;
};
export const withProvider = (p: AiPrefs, provider: AiProviderId): AiPrefs => ({ ...p, provider, models: { ...p.models } });
export const withModel = (p: AiPrefs, provider: AiProviderId, model: string): AiPrefs => ({ ...p, models: { ...p.models, [provider]: model } });

/** The part of `storage.local` used here. */
export interface PrefsArea {
  get(key: string): Promise<Record<string, unknown>>;
  set?(items: Record<string, unknown>): Promise<void>;
}
/** Never rejects: an unreadable value is nothing chosen. */
export async function readPrefs(local: PrefsArea): Promise<AiPrefs> {
  try {
    return parsePrefs((await local.get(AI_KEY))[AI_KEY]);
  } catch {
    return { models: {} };
  }
}
/** Reads, changes and writes the settings. False when it could not be written. */
export async function writePrefs(local: Required<PrefsArea>, change: (p: AiPrefs) => AiPrefs): Promise<boolean> {
  try {
    const next = change(await readPrefs(local));
    delete next.ollamaBad;
    await local.set({ [AI_KEY]: next });
    return true;
  } catch {
    return false;
  }
}

/** The model list: not asked (undefined), on its way, or the worker's answer. */
export type ListState = undefined | 'loading' | ModelList;
export interface ModelView {
  options: { id: string; label: string }[];
  selected: string;
  /** The remembered model is not in the fresh list (AC-13). */
  unavailable: boolean;
  /** The list did not load (AC-12). */
  listError?: string;
  /** The error box for an unavailable model. */
  error?: { title: string; text: string };
  hint?: string;
}

/**
 * The model select (AC-12, AC-13). The remembered pick always stays selected: missing from a fresh list it is marked
 * unavailable; with no list it is the only option. With no pick: the list's preselected model, else the suggested one.
 */
export function modelView(provider: AiProviderId, remembered: string | undefined, list: ListState): ModelView {
  const suggested = SUGGESTED_MODELS[provider];
  const label = (m: AiModel) => (m.id === suggested ? `${m.name} ${t.suggested}` : m.name);
  if (list === undefined || list === 'loading' || !list.ok) {
    const selected = remembered ?? suggested;
    return {
      options: [{ id: selected, label: selected === suggested ? `${selected} ${t.suggested}` : selected }],
      selected,
      unavailable: false,
      ...(list === 'loading' ? { hint: t.modelsLoading } : {}),
      ...(list && list !== 'loading' ? { listError: t.listFailed } : {}),
    };
  }
  const options = list.models.map((m) => ({ id: m.id, label: label(m) }));
  const name = nameOf(provider);
  if (remembered && !list.models.some((m) => m.id === remembered)) {
    return { options: [...options, { id: remembered, label: `${remembered} ${t.unavailable}` }], selected: remembered, unavailable: true, error: errorText({ kind: 'model' }, name), hint: t.modelsFrom({ name }) };
  }
  const selected = remembered ?? list.preselected ?? suggested;
  return { options: options.length ? options : [{ id: selected, label: selected }], selected, unavailable: false, hint: t.modelsFrom({ name }) };
}

/** The model the AiHome row shows: the pick, else what the select shows with no list (the suggested model). */
export const homeModel = (prefs: AiPrefs, provider: AiProviderId): string => prefs.models[provider] ?? modelView(provider, undefined, undefined).selected;

/**
 * With nothing picked, a loaded list whose default is not the suggested model (it is not listed): that default, to be kept as
 * the pick so the AiHome row and the select show the same model. Else undefined (nothing to keep).
 */
export function defaultToKeep(provider: AiProviderId, remembered: string | undefined, list: ListState): string | undefined {
  if (remembered || list === undefined || list === 'loading' || !list.ok) return undefined;
  const shown = modelView(provider, undefined, list).selected;
  return shown === homeModel({ models: {} }, provider) ? undefined : shown;
}

/** The words for an error, from en.ts only (AC-15): a provider's own message is never shown. */
export function errorText(e: AiError, name: string, local = false): { title: string; text: string } {
  const x = aiErrors;
  switch (e.kind) {
    case 'offline':
      return (local ? x.localOffline : x.offline)(name);
    case 'noAccess':
      return (local ? x.localNoAccess : x.noAccess)(name);
    case 'key':
    case 'credit':
    case 'model':
    case 'noKey':
    case 'locked':
    case 'output':
    case 'download':
    case 'addressInvalid':
      return x[e.kind](name);
    case 'limit':
      return aiErrors.limit(name, typeof e.retryAfterS === 'number' && Number.isFinite(e.retryAfterS) ? e.retryAfterS : undefined);
    default:
      return aiErrors.provider(name, typeof e.status === 'number' && Number.isInteger(e.status) ? e.status : undefined);
  }
}

export type Connection = 'ready' | 'needsKey' | 'locked' | 'needsAccess';
/** The AiHome connection row: the key first (none, locked), then the host grant. */
export function connectionOf(status: KeyStatus, provider: AiProviderId, granted: boolean): Connection {
  // Local providers need no key and no grant (#32 AC-8); whether Ollama answers is shown in AI settings.
  if (isLocalProvider(provider)) return 'ready';
  const row = status.providers.find((p) => p.id === provider);
  if (!row?.inMemory) return row?.saved && status.locked ? 'locked' : 'needsKey';
  return granted ? 'ready' : 'needsAccess';
}

export type AccessResult = 'granted' | 'refused' | 'failed';
type Permissions = { permissions: { request(p: { origins: string[] }): Promise<boolean> } };
/** Asks for the one provider's host. Nothing is awaited before `permissions.request` (Chrome wants it straight from the click). */
export function requestAccess(api: Permissions, provider: RemoteProviderId): Promise<AccessResult> {
  let asked: Promise<boolean>;
  try {
    asked = api.permissions.request({ origins: [hostOf(provider)] });
  } catch (e) {
    asked = Promise.reject(e);
  }
  return asked.then((ok): AccessResult => (ok ? 'granted' : 'refused'), (): AccessResult => 'failed');
}

/** Removes the one provider's host grant (removing the provider, AC-9). True when it is gone (or was never there). */
export async function removeAccess(api: { permissions: { contains(p: { origins: string[] }): Promise<boolean>; remove(p: { origins: string[] }): Promise<boolean> } }, provider: RemoteProviderId): Promise<boolean> {
  const origins = [hostOf(provider)];
  try {
    if (!(await api.permissions.contains({ origins }))) return true;
    return await api.permissions.remove({ origins });
  } catch {
    return false;
  }
}

/**
 * After the access question for `provider` (AC-8). Granted: it becomes the chosen provider. Otherwise the previous choice
 * stays (shown again when its key is still there) and the note says why; the new key stays in the key store.
 */
export function afterAccess(prefs: AiPrefs, provider: RemoteProviderId, result: AccessResult, status: KeyStatus): { prefs: AiPrefs; active: AiProviderId; note?: string } {
  if (result === 'granted') return { prefs: withProvider(prefs, provider), active: provider };
  const prev = prefs.provider;
  if (prev && prev !== provider && status.providers.some((p) => p.id === prev && (p.inMemory || p.saved))) {
    return { prefs, active: prev, note: t.accessKept({ name: nameOf(provider), prev: nameOf(prev) }) };
  }
  return { prefs, active: provider, note: t.accessRefused({ name: nameOf(provider) }) };
}
