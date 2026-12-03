import { describe, expect, it } from 'vitest';
import { syncScripts, type RegisterApi } from './register';

type Script = { id: string; matches?: string[]; persistAcrossSessions?: boolean; world?: string; runAt?: string };

function fake(origins: string[]) {
  const state = { origins, scripts: new Map<string, Script>() };
  const api = {
    permissions: { getAll: async () => ({ origins: state.origins }) },
    scripting: {
      getRegisteredContentScripts: async (f?: { ids?: string[] }) =>
        [...state.scripts.values()].filter((s) => !f?.ids || f.ids.includes(s.id)),
      registerContentScripts: async (list: Script[]) => void list.forEach((s) => state.scripts.set(s.id, s)),
      updateContentScripts: async (list: Script[]) =>
        void list.forEach((s) => state.scripts.set(s.id, { ...state.scripts.get(s.id), ...s })),
      unregisterContentScripts: async (f?: { ids?: string[] }) => void f?.ids?.forEach((id) => state.scripts.delete(id)),
    },
  };
  return { state, api: api as unknown as RegisterApi };
}

describe('syncScripts', () => {
  it('registers both scripts for the allowed sites, kept across sessions', async () => {
    const { state, api } = fake(['http://a.test/*']);
    await syncScripts(api);
    expect([...state.scripts.keys()].sort()).toEqual(['bridge', 'page']);
    for (const s of state.scripts.values()) {
      expect(s.matches).toEqual(['http://a.test/*']);
      expect(s.persistAcrossSessions).toBe(true);
      expect(s.runAt).toBe('document_start');
    }
    expect(state.scripts.get('page')?.world).toBe('MAIN');
    expect(state.scripts.get('bridge')?.world).toBe('ISOLATED');
  });

  it('follows access changes', async () => {
    const { state, api } = fake(['http://a.test/*']);
    await syncScripts(api);
    state.origins = ['http://a.test/*', 'https://b.test/*'];
    await syncScripts(api);
    expect(state.scripts.get('page')?.matches).toEqual(['http://a.test/*', 'https://b.test/*']);
    expect(state.scripts.get('bridge')?.matches).toEqual(['http://a.test/*', 'https://b.test/*']);
    state.origins = ['https://b.test/*'];
    await syncScripts(api);
    expect(state.scripts.get('page')?.matches).toEqual(['https://b.test/*']);
    expect(state.scripts.size).toBe(2);
  });

  it('removes both scripts when no sites are left', async () => {
    const { state, api } = fake(['http://a.test/*']);
    await syncScripts(api);
    state.origins = [];
    await syncScripts(api);
    expect(state.scripts.size).toBe(0);
    await syncScripts(api); // nothing to remove is fine
    expect(state.scripts.size).toBe(0);
  });

  it('removes a lone leftover script', async () => {
    const { state, api } = fake([]);
    state.scripts.set('page', { id: 'page' });
    await syncScripts(api);
    expect(state.scripts.size).toBe(0);
  });
});
