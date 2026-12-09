import { describe, expect, it } from 'vitest';
import type { MockDef, NetRule } from '@stubstage/core/format';
import { AI_HOSTS, AI_ORIGINS, hostOf, siteGrants } from './ai/types';
import { DATA_KEY } from './keys';
import { netSync, type NetApi } from './net-sync';
import { syncScripts, type RegisterApi } from './register';
import { listGrants, onGranted, popupState, type SiteApi } from './site';

// #30 AC-9: a granted AI provider origin is not a site.
const SITE = 'http://a.test/*';

type Script = { id: string; matches?: string[] };
function fake(origins: string[]) {
  const state = { origins, scripts: new Map<string, Script>(), reloads: [] as number[], session: new Map<string, unknown>(), local: new Map<string, unknown>() };
  const api = {
    permissions: {
      getAll: async () => ({ origins: [...state.origins] }),
      contains: async ({ origins: o }: { origins: string[] }) => o.every((p) => state.origins.includes(p)),
      request: async () => true,
      remove: async () => true,
    },
    scripting: {
      getRegisteredContentScripts: async (f?: { ids?: string[] }) => [...state.scripts.values()].filter((s) => !f?.ids || f.ids.includes(s.id)),
      registerContentScripts: async (list: Script[]) => void list.forEach((s) => state.scripts.set(s.id, s)),
      updateContentScripts: async (list: Script[]) => void list.forEach((s) => state.scripts.set(s.id, { ...state.scripts.get(s.id), ...s })),
      unregisterContentScripts: async (f?: { ids?: string[] }) => void f?.ids?.forEach((id) => state.scripts.delete(id)),
    },
    tabs: { get: async () => ({ url: 'https://api.openai.com/' }), reload: async (id: number) => void state.reloads.push(id) },
    storage: {
      session: { get: async (k: string) => (state.session.has(k) ? { [k]: state.session.get(k) } : {}), set: async (i: Record<string, unknown>) => void Object.entries(i).forEach(([k, v]) => state.session.set(k, v)), remove: async (k: string) => void state.session.delete(k) },
      local: { get: async (k: string | string[]) => Object.fromEntries([k].flat().filter((x) => state.local.has(x)).map((x) => [x, state.local.get(x)])), set: async (i: Record<string, unknown>) => void Object.entries(i).forEach(([k, v]) => state.local.set(k, v)) },
    },
  };
  return { state, api: api as unknown as SiteApi & RegisterApi };
}

describe('#30 AC-9: provider grants are not sites', () => {
  it('the provider hosts come from the one origin list', () => {
    expect(AI_HOSTS).toEqual(Object.values(AI_ORIGINS).map((o) => `${o}/*`));
    expect(siteGrants([SITE, ...AI_HOSTS, 'https://*/*'])).toEqual([SITE, 'https://*/*']);
  });

  it('script registration: never matches a provider origin', async () => {
    const { state, api } = fake([SITE, hostOf('openai'), hostOf('anthropic')]);
    await syncScripts(api);
    expect([...state.scripts.values()].map((s) => s.matches)).toEqual([[SITE], [SITE]]);
    // Only provider grants: no scripts at all.
    const only = fake([...AI_HOSTS]);
    await syncScripts(only.api);
    expect(only.state.scripts.size).toBe(0);
    // Scripts registered before go when only a provider grant is left.
    state.origins = [hostOf('openrouter')];
    await syncScripts(api);
    expect(state.scripts.size).toBe(0);
  });

  it('a provider grant arriving registers no script and reloads nothing', async () => {
    const { state, api } = fake([hostOf('openai')]);
    await onGranted(api, { origins: [hostOf('openai')] });
    expect(state.scripts.size).toBe(0);
    expect(state.reloads).toEqual([]);
  });

  it('the sites list (options page) leaves provider grants out', async () => {
    const { api } = fake([SITE, ...AI_HOSTS]);
    expect((await listGrants(api)).map((g) => g.origin)).toEqual([SITE]);
  });

  it('popup and panel: a provider page is never an "allowed" site', async () => {
    for (const id of Object.keys(AI_ORIGINS) as (keyof typeof AI_ORIGINS)[]) {
      const { api } = fake([hostOf(id)]);
      expect((await popupState(api, { id: 1, url: `${AI_ORIGINS[id]}/v1/models` })).kind).toBe('unsupported');
    }
    // A site stays as it was.
    const { api } = fake([SITE]);
    expect((await popupState(api, { id: 1, url: 'http://a.test/' })).kind).toBe('allowed');
  });

  it('network rules: a provider grant is never a page the rules act on', async () => {
    const mk = (id: string, value: string): MockDef => ({ id, name: id, enabled: true, match: { url: { type: 'exact', value } }, request: { headers: [{ op: 'set', name: `x-${id}`, value: 'v' }] } });
    const run = async (origins: string[]) => {
      let rules: NetRule[] = [];
      const api: NetApi = {
        local: { get: async () => ({ [DATA_KEY]: { version: 1, mocks: [mk('a', '/x')], scenes: [] } }) },
        session: { get: async () => ({}), set: async () => {} },
        permissions: { getAll: async () => ({ origins }) },
        rules: {
          getDynamicRules: async () => rules,
          isRegexSupported: async () => ({ isSupported: true }),
          updateDynamicRules: async ({ removeRuleIds, addRules }) => void (rules = [...rules.filter((r) => !removeRuleIds.includes(r.id)), ...addRules]),
        },
      };
      await netSync(api)();
      return [...new Set(rules.flatMap((r) => r.condition.initiatorDomains ?? []))];
    };
    expect(await run([...AI_HOSTS])).toEqual([]);
    expect(await run([hostOf('openai'), SITE])).toEqual(['a.test']);
  });
});
