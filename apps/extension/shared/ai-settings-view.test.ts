import { readFileSync } from 'node:fs';
import { exportText } from '@stubstage/core/format';
import { describe, expect, it } from 'vitest';
import { AI_ORIGINS, AI_PROVIDERS, SUGGESTED_MODELS, type AiError } from './ai/types';
import { afterAccess, connectionOf, defaultToKeep, errorText, homeModel, modelView, parsePrefs, readPrefs, removeAccess, requestAccess, withModel, withProvider, writePrefs, type AiPrefs } from './ai-settings-view';
import { AI_KEY } from './keys';
import type { KeyStatus } from './key-store';
import { text as ui } from './text/text';

const t = ui.ai;
const status = (providers: KeyStatus['providers'], locked = false, hasVault = false): KeyStatus => ({ providers, locked, hasVault });
const mem = (id: string) => ({ id, inMemory: true, saved: false, ending: 'abcd' });

function local(initial: Record<string, unknown> = {}) {
  const data = { ...initial };
  const writes: Record<string, unknown>[] = [];
  return {
    data,
    writes,
    area: {
      get: async (k: string) => (k in data ? { [k]: structuredClone(data[k]) } : {}),
      set: async (items: Record<string, unknown>) => {
        writes.push(structuredClone(items));
        Object.assign(data, structuredClone(items));
      },
    },
  };
}

describe('the provider list (#30 replaces the #29 placeholder)', () => {
  it('every provider has a name', () => {
    expect(AI_PROVIDERS).toEqual(['anthropic', 'openai', 'openrouter']);
    for (const id of AI_PROVIDERS) expect(t.providers[id]).toBeTruthy();
    expect(Object.keys(t.providers).sort()).toEqual([...AI_PROVIDERS, 'ollama', 'chrome'].sort());
  });
});

describe('#30 AC-12: the model pick is remembered per provider in storage.local stubstage:ai, never exported', () => {
  it('a missing, broken or odd value is nothing chosen; unknown providers and non-strings are dropped', () => {
    for (const x of [undefined, null, 5, 'x', [], { provider: 'evil' }, { models: 'x' }]) expect(parsePrefs(x)).toEqual({ models: {} });
    expect(parsePrefs({ provider: 'openai', models: { openai: 'gpt-5', anthropic: 7, evil: 'x', __proto__: 'y' } })).toEqual({ provider: 'openai', models: { openai: 'gpt-5' } });
  });
  it('picks per provider are kept apart; choosing a provider keeps the picks', () => {
    let p: AiPrefs = { models: {} };
    p = withModel(p, 'openai', 'gpt-5');
    p = withModel(p, 'anthropic', 'claude-x');
    p = withProvider(p, 'anthropic');
    p = withProvider(p, 'openai');
    expect(p).toEqual({ provider: 'openai', models: { openai: 'gpt-5', anthropic: 'claude-x' } });
  });
  it('read and write go through stubstage:ai only; a failing read is nothing chosen', async () => {
    const l = local();
    expect(await writePrefs(l.area, (p) => withModel(p, 'openrouter', 'a/b'))).toBe(true);
    expect(await writePrefs(l.area, (p) => withProvider(p, 'openrouter'))).toBe(true);
    expect(l.writes.map((w) => Object.keys(w))).toEqual([[AI_KEY], [AI_KEY]]);
    expect(l.data[AI_KEY]).toEqual({ provider: 'openrouter', models: { openrouter: 'a/b' } });
    expect(await readPrefs(l.area)).toEqual({ provider: 'openrouter', models: { openrouter: 'a/b' } });
    expect(await readPrefs({ get: () => Promise.reject(new Error('x')) })).toEqual({ models: {} });
    expect(await writePrefs({ get: async () => ({}), set: () => Promise.reject(new Error('x')) }, (p) => p)).toBe(false);
  });
  it('the key is never in an export and is not read by the page script, the bridge or the store', () => {
    const text = exportText({ version: 1, mocks: [], scenes: [] });
    expect(text).not.toContain(AI_KEY);
    for (const name of ['../entrypoints/page.content.ts', '../entrypoints/bridge.content.ts', './store.ts', '../../../packages/core/src/share.ts']) {
      expect(readFileSync(new URL(name, import.meta.url), 'utf8'), name).not.toMatch(/AI_KEY|stubstage:ai\b/);
    }
  });

  const LIST = { ok: true as const, models: [{ id: 'm-a', name: 'Model A' }, { id: 'm-b', name: 'Model B' }], preselected: 'm-b' };
  it('loaded list, nothing remembered: the preselected (suggested) model', () => {
    const v = modelView('openai', undefined, LIST);
    expect(v.selected).toBe('m-b');
    expect(v.options).toEqual([{ id: 'm-a', label: 'Model A' }, { id: 'm-b', label: 'Model B' }]);
    // The suggested model is labelled so.
    const s = modelView('openai', undefined, { ok: true, models: [{ id: SUGGESTED_MODELS.openai, name: 'GPT' }], preselected: SUGGESTED_MODELS.openai });
    expect(s.options).toEqual([{ id: SUGGESTED_MODELS.openai, label: `GPT ${t.suggested}` }]);
    expect(v.unavailable).toBe(false);
    expect(v.error).toBeUndefined();
    expect(v.hint).toBe(t.modelsFrom({ name: 'OpenAI' }));
  });
  it('loaded list, remembered pick in it: the pick', () => {
    expect(modelView('openai', 'm-a', LIST)).toMatchObject({ selected: 'm-a', unavailable: false });
  });
  it('the list fails: the last pick stays and "The model list could not load." shows; with no pick the suggested model', () => {
    const failed = { ok: false as const, error: { kind: 'offline' as const } };
    const kept = modelView('anthropic', 'claude-old', failed);
    expect(kept).toMatchObject({ selected: 'claude-old', unavailable: false, listError: t.listFailed });
    expect(kept.options.map((o) => o.id)).toEqual(['claude-old']);
    const none = modelView('anthropic', undefined, failed);
    expect(none).toMatchObject({ selected: SUGGESTED_MODELS.anthropic, listError: t.listFailed });
    expect(SUGGESTED_MODELS.anthropic).toBe('claude-sonnet-5-5');
  });
  it('not loaded yet (or no access): the pick or the suggested model, no error', () => {
    const v = modelView('openrouter', undefined, undefined);
    expect(v).toMatchObject({ selected: SUGGESTED_MODELS.openrouter, unavailable: false });
    expect(v.listError).toBeUndefined();
    expect(v.error).toBeUndefined();
    expect(modelView('openrouter', 'x/y', 'loading')).toMatchObject({ selected: 'x/y', hint: t.modelsLoading });
  });
});

describe('#30 AC-13: a remembered model missing from a fresh list stays selected, marked unavailable, with the model message', () => {
  it('nothing switches silently', () => {
    const v = modelView('openai', 'gone-model', { ok: true, models: [{ id: 'm-a', name: 'Model A' }], preselected: 'm-a' });
    expect(v.selected).toBe('gone-model');
    expect(v.unavailable).toBe(true);
    expect(v.options).toContainEqual({ id: 'gone-model', label: `gone-model ${t.unavailable}` });
    expect(v.error).toEqual(errorText({ kind: 'model' }, 'OpenAI'));
  });
});

describe('#30 AC-15: error text comes from en.ts only', () => {
  const kinds: AiError['kind'][] = ['key', 'credit', 'limit', 'offline', 'model', 'noKey', 'locked', 'noAccess', 'output', 'provider'];
  it('each kind has its own title and text; provider words are never shown', () => {
    const seen = new Set<string>();
    for (const kind of kinds) {
      // Anything extra on the error (as if a provider message slipped in) is ignored.
      const e = { kind, message: 'sk-SENTINEL provider text', status: 500 } as AiError;
      const out = errorText(e, 'Anthropic');
      expect(JSON.stringify(out)).not.toContain('SENTINEL');
      expect(out.title).toBeTruthy();
      expect(out.text).toBeTruthy();
      seen.add(out.title);
    }
    expect(seen.size).toBe(kinds.length);
    expect(errorText({ kind: 'key' }, 'Anthropic')).toEqual({ title: 'Anthropic did not accept the key.', text: 'It may be mistyped or revoked. Nothing was sent apart from the request itself.' });
  });
  it('limit: with a number, else "Try again later"', () => {
    expect(errorText({ kind: 'limit', retryAfterS: 30 }, 'OpenAI').text).toBe('Try again in 30 seconds.');
    expect(errorText({ kind: 'limit' }, 'OpenAI').text).toBe('Try again later.');
  });
  it('provider: with its status when there is one', () => {
    expect(errorText({ kind: 'provider', status: 529 }, 'Anthropic').title).toBe('Anthropic had a problem (529).');
    expect(errorText({ kind: 'provider' }, 'Anthropic').title).toBe('Anthropic had a problem.');
  });
  it('an unknown kind still gives en text', () => {
    expect(errorText({ kind: 'weird' } as unknown as AiError, 'X')).toEqual(errorText({ kind: 'provider' }, 'X'));
  });
});

describe('#30 AC-8: access is asked for the one chosen provider, straight from the click', () => {
  const api = (answer: () => Promise<boolean>) => {
    const asked: unknown[] = [];
    const removed: unknown[] = [];
    return { asked, removed, permissions: { request: (p: { origins: string[] }) => (asked.push(p), answer()), remove: async (p: { origins: string[] }) => (removed.push(p), true) } };
  };
  it('request is called before anything is awaited, for that origin only', async () => {
    for (const id of AI_PROVIDERS) {
      const a = api(async () => true);
      const pending = requestAccess(a, id);
      expect(a.asked).toEqual([{ origins: [`${AI_ORIGINS[id]}/*`] }]);
      expect(await pending).toBe('granted');
    }
    expect(await requestAccess(api(async () => false), 'openai')).toBe('refused');
    expect(await requestAccess(api(() => Promise.reject(new Error('x'))), 'openai')).toBe('failed');
    expect(await requestAccess(api(() => { throw new Error('x'); }), 'openai')).toBe('failed');
  });
  it('granted: the provider becomes the chosen one', () => {
    const r = afterAccess({ provider: 'anthropic', models: { anthropic: 'c' } }, 'openai', 'granted', status([mem('anthropic'), mem('openai')]));
    expect(r).toEqual({ prefs: { provider: 'openai', models: { anthropic: 'c' } }, active: 'openai' });
  });
  it('refused: the previous choice stays, and the note says why; the new key stays in the store', () => {
    const before = { provider: 'anthropic' as const, models: {} };
    const r = afterAccess(before, 'openai', 'refused', status([mem('anthropic'), mem('openai')]));
    expect(r).toEqual({ prefs: before, active: 'anthropic', note: t.accessKept({ name: 'OpenAI', prev: 'Anthropic' }) });
    // No previous choice (or its key is gone): the new provider shows, waiting for access.
    expect(afterAccess({ models: {} }, 'openai', 'refused', status([mem('openai')]))).toEqual({ prefs: { models: {} }, active: 'openai', note: t.accessRefused({ name: 'OpenAI' }) });
    expect(afterAccess(before, 'openai', 'failed', status([mem('openai')]))).toEqual({ prefs: before, active: 'openai', note: t.accessRefused({ name: 'OpenAI' }) });
  });
});

describe('#30 AC-9: removing the provider removes its grant', () => {
  it('only that origin', async () => {
    const removed: unknown[] = [];
    const granted = new Set(['https://openrouter.ai/*', 'https://api.openai.com/*', 'http://a.test/*']);
    const permissions = {
      contains: async (p: { origins: string[] }) => p.origins.every((o) => granted.has(o)),
      remove: async (p: { origins: string[] }) => (removed.push(p), p.origins.forEach((o) => granted.delete(o)), true),
    };
    expect(await removeAccess({ permissions }, 'openrouter')).toBe(true);
    expect(removed).toEqual([{ origins: ['https://openrouter.ai/*'] }]);
    expect([...granted]).toEqual(['https://api.openai.com/*', 'http://a.test/*']);
    // Not granted: nothing to remove.
    expect(await removeAccess({ permissions }, 'anthropic')).toBe(true);
    expect(removed).toHaveLength(1);
    expect(await removeAccess({ permissions: { contains: async () => true, remove: () => Promise.reject(new Error('x')) } }, 'openrouter')).toBe(false);
    expect(await removeAccess({ permissions: { contains: async () => true, remove: async () => false } }, 'openrouter')).toBe(false);
  });
});

describe('#30 AC-17: the AiHome connection row', () => {
  it('needs key / locked / needs access / ready', () => {
    expect(connectionOf(status([]), 'openai', true)).toBe('needsKey');
    expect(connectionOf(status([{ id: 'openai', inMemory: false, saved: true }], true, true), 'openai', true)).toBe('locked');
    expect(connectionOf(status([mem('openai')]), 'openai', false)).toBe('needsAccess');
    expect(connectionOf(status([mem('openai')]), 'openai', true)).toBe('ready');
    // Key first: a locked key with no access is still "locked".
    expect(connectionOf(status([{ id: 'openai', inMemory: false, saved: true }], true, true), 'openai', false)).toBe('locked');
  });
  it('the row and the model select show the same model when nothing is picked', () => {
    const none: AiPrefs = { provider: 'openai', models: {} };
    // No list: both the suggested model.
    expect(homeModel(none, 'openai')).toBe(modelView('openai', undefined, undefined).selected);
    expect(homeModel(none, 'openai')).toBe(SUGGESTED_MODELS.openai);
    expect(homeModel({ models: { openai: 'm-a' } }, 'openai')).toBe('m-a');
    // A list without the suggested model: its default is kept as the pick, then the row shows it too.
    const list = { ok: true as const, models: [{ id: 'm-a', name: 'A' }, { id: 'm-b', name: 'B' }], preselected: 'm-a' };
    const kept = defaultToKeep('openai', undefined, list);
    expect(kept).toBe('m-a');
    expect(homeModel(withModel(none, 'openai', kept!), 'openai')).toBe(modelView('openai', kept, list).selected);
    // Nothing to keep: the suggested model is the default, a pick exists, or no list.
    expect(defaultToKeep('openai', undefined, { ok: true, models: [{ id: SUGGESTED_MODELS.openai, name: 'G' }], preselected: SUGGESTED_MODELS.openai })).toBeUndefined();
    expect(defaultToKeep('openai', 'm-b', list)).toBeUndefined();
    expect(defaultToKeep('openai', undefined, 'loading')).toBeUndefined();
    expect(defaultToKeep('openai', undefined, { ok: false, error: { kind: 'offline' } })).toBeUndefined();
  });
});
