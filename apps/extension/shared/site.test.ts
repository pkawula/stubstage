import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  listGrants, onGranted, PENDING_KEY, popupState, popupView, RELOAD_NOTE, removeSite, requestSite, siteOf, watchGrants, type SiteApi,
} from './site';

type Script = { id: string; matches?: string[] };

function fake(origins: string[] = [], tabs: Record<number, string> = {}) {
  const state = {
    origins,
    tabs: { ...tabs } as Record<number, string>,
    scripts: new Map<string, Script>(),
    session: new Map<string, unknown>(),
    reloads: [] as number[],
    requests: [] as string[][],
    answer: (() => Promise.resolve(true)) as () => Promise<boolean>,
    removeAnswer: true,
    failRegister: false,
    failRemove: false,
    log: [] as string[],
  };
  const api = {
    permissions: {
      getAll: async () => ({ origins: [...state.origins] }),
      contains: async ({ origins: o }: { origins: string[] }) => o.every((p) => state.origins.some((g) => g === p || g === '<all_urls>' || g === 'http://*/*' || g === '*://*/*')),
      request: (p: { origins: string[] }) => {
        state.requests.push(p.origins);
        return state.answer();
      },
      remove: async (p: { origins: string[] }) => {
        if (state.failRemove) throw new Error('boom');
        if (state.removeAnswer) state.origins = state.origins.filter((o) => !p.origins.includes(o));
        return state.removeAnswer;
      },
    },
    scripting: {
      getRegisteredContentScripts: async () => [...state.scripts.values()],
      registerContentScripts: async (list: Script[]) => {
        if (state.failRegister) throw new Error('nope');
        state.log.push('register');
        list.forEach((s) => state.scripts.set(s.id, s));
      },
      updateContentScripts: async (list: Script[]) => {
        if (state.failRegister) throw new Error('nope');
        state.log.push('register');
        list.forEach((s) => state.scripts.set(s.id, { ...state.scripts.get(s.id), ...s }));
      },
      unregisterContentScripts: async (f?: { ids?: string[] }) => void f?.ids?.forEach((id) => state.scripts.delete(id)),
    },
    tabs: {
      get: async (id: number) => {
        if (!(id in state.tabs)) throw new Error('no tab');
        return { url: state.tabs[id] };
      },
      reload: async (id: number) => {
        state.log.push('reload');
        state.reloads.push(id);
      },
    },
    storage: {
      session: {
        get: async (k: string) => (state.session.has(k) ? { [k]: state.session.get(k) } : {}),
        set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([k, v]) => state.session.set(k, v)),
        remove: async (k: string) => void state.session.delete(k),
      },
    },
  };
  return { state, api: api as unknown as SiteApi };
}

describe('siteOf (AC-2, AC-5)', () => {
  it('keeps scheme and exact host only', () => {
    expect(siteOf('http://user:pw@localhost:3000/a/b?c=1#d')).toEqual({ pattern: 'http://localhost/*', host: 'localhost' });
    expect(siteOf('https://sub.example.com:8443/')).toEqual({ pattern: 'https://sub.example.com/*', host: 'sub.example.com' });
    expect(siteOf('http://127.0.0.1:5173/x')?.pattern).toBe('http://127.0.0.1/*');
  });
  it('refuses pages Stubstage cannot run on', () => {
    for (const url of ['chrome://extensions', 'file:///a.html', 'about:blank', 'chrome-extension://abc/popup.html', 'http://[::1]:3000/', 'ftp://a.test/', 'not a url', '', undefined]) {
      expect(siteOf(url), String(url)).toBeUndefined();
    }
  });
});

describe('popup state and view', () => {
  it('AC-2: an allowed-nowhere page shows the host and Allow this site', async () => {
    const { api } = fake([], { 1: 'http://localhost:3000/a?b' });
    const state = await popupState(api, { id: 1, url: 'http://localhost:3000/a?b' });
    expect(state).toEqual({ kind: 'allow', site: { pattern: 'http://localhost/*', host: 'localhost' } });
    const view = popupView(state);
    expect(view.host).toBe('localhost');
    expect(view.button?.text).toBe('Allow this site');
  });

  it('AC-2: the click calls permissions.request at once, with that site pattern only', async () => {
    const { api, state } = fake();
    const done = requestSite(api, { id: 1, url: 'https://user:pw@a.test:8443/p?q#h' });
    expect(state.requests).toEqual([['https://a.test/*']]); // before any await
    expect(await done).toBe('granted');
    expect(state.requests).toHaveLength(1);
  });

  it('AC-5: pages that cannot be allowed show the message, no button, no throw', async () => {
    const { api } = fake();
    for (const url of ['chrome://extensions', 'file:///x', 'about:blank', 'chrome-extension://a/b.html', 'http://[::1]/', undefined]) {
      const view = popupView(await popupState(api, { id: 1, url }));
      expect(view.text).toBe('Stubstage cannot run on this page');
      expect(view.button).toBeUndefined();
    }
    expect(popupView(await popupState(api, { url: 'http://a.test/' })).button).toBeUndefined(); // no tab id
  });

  it('AC-6: allowed shows Remove; a wider grant links to settings with no Remove', async () => {
    const own = fake(['http://a.test/*']);
    const allowed = await popupState(own.api, { id: 1, url: 'http://a.test:81/' });
    expect(popupView(allowed).button).toMatchObject({ kind: 'remove', label: 'Remove a.test' });
    const wide = fake(['http://*/*']);
    const wider = await popupState(wide.api, { id: 1, url: 'http://a.test/' });
    expect(wider.kind).toBe('wider');
    const view = popupView(wider);
    expect(view.settings).toBeTruthy();
    expect(view.button).toBeUndefined();
  });
});

describe('grant flow (AC-3, AC-4)', () => {
  it('AC-3: registers first, then reloads the tab once, even if the popup is gone', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/x' });
    await requestSite(api, { id: 7, url: 'http://a.test/x' });
    state.origins = ['http://a.test/*']; // Chrome grants
    await onGranted(api, { origins: ['http://a.test/*'] }); // the worker (maybe restarted) hears it
    expect(state.log).toEqual(['register', 'reload']);
    expect(state.reloads).toEqual([7]);
    expect(state.scripts.get('page')?.matches).toEqual(['http://a.test/*']);
    await onGranted(api, { origins: ['http://a.test/*'] }); // a second event does not reload again
    expect(state.reloads).toEqual([7]);
    expect(state.session.has(PENDING_KEY)).toBe(false);
  });

  it('AC-3: no reload when the tab closed or moved to another site', async () => {
    for (const tabs of [{} as Record<number, string>, { 7: 'http://other.test/' }]) {
      const { api, state } = fake([], tabs);
      await requestSite(api, { id: 7, url: 'http://a.test/' });
      state.origins = ['http://a.test/*'];
      await onGranted(api, { origins: ['http://a.test/*'] });
      expect(state.reloads).toEqual([]);
      expect(state.scripts.size).toBe(2); // access still works for later loads
    }
  });

  it('AC-3: another site getting access does not take the waiting tab', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/' });
    await requestSite(api, { id: 7, url: 'http://a.test/' });
    state.origins = ['http://b.test/*'];
    await onGranted(api, { origins: ['http://b.test/*'] });
    expect(state.reloads).toEqual([]);
    expect(state.session.has(PENDING_KEY)).toBe(true);
  });

  it('AC-4: a refusal registers and reloads nothing, and a later grant does not reload the old tab', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/' });
    state.answer = async () => false;
    expect(await requestSite(api, { id: 7, url: 'http://a.test/' })).toBe('refused');
    expect(popupView({ kind: 'allow', site: { pattern: 'http://a.test/*', host: 'a.test' } }, 'refused').error).toBe('Access was not given');
    expect(state.scripts.size).toBe(0);
    state.origins = ['http://a.test/*']; // granted later, elsewhere
    await onGranted(api, { origins: ['http://a.test/*'] });
    expect(state.reloads).toEqual([]);
  });

  it('AC-4: a failed request does the same', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/' });
    state.answer = () => Promise.reject(new Error('x'));
    expect(await requestSite(api, { id: 7, url: 'http://a.test/' })).toBe('failed');
    expect(popupView({ kind: 'allow', site: { pattern: 'http://a.test/*', host: 'a.test' } }, 'failed').error).toBe('Access was not given');
    state.origins = ['http://a.test/*'];
    await onGranted(api, { origins: ['http://a.test/*'] });
    expect(state.reloads).toEqual([]);
  });

  it('AC-4: a request that throws at once is a failure too', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/' });
    state.answer = () => {
      throw new Error('sync');
    };
    expect(await requestSite(api, { id: 7, url: 'http://a.test/' })).toBe('failed');
    expect(state.session.has(PENDING_KEY)).toBe(false);
  });

  it('AC-4: if registering fails there is no reload', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/' });
    await requestSite(api, { id: 7, url: 'http://a.test/' });
    state.origins = ['http://a.test/*'];
    state.failRegister = true;
    await onGranted(api, { origins: ['http://a.test/*'] });
    expect(state.reloads).toEqual([]);
    expect(state.session.has(PENDING_KEY)).toBe(false);
  });
});

describe('removing access (AC-6)', () => {
  it('removes only that site and the scripts stop matching it', async () => {
    const { api, state } = fake(['http://a.test/*', 'https://b.test/*']);
    const { syncScripts } = await import('./register');
    await syncScripts(api);
    expect(await removeSite(api, 'http://a.test/*')).toEqual({ ok: true });
    expect(state.origins).toEqual(['https://b.test/*']);
    expect(state.scripts.get('page')?.matches).toEqual(['https://b.test/*']);
    expect(popupView({ kind: 'allow', site: { pattern: 'http://a.test/*', host: 'a.test' } }, 'removed').note).toBe(RELOAD_NOTE);
    expect(RELOAD_NOTE).toBe('Reload open pages to stop mocking');
  });

  it('a failed removal keeps the site listed with an error', async () => {
    const refused = fake(['http://a.test/*']);
    refused.state.removeAnswer = false;
    expect((await removeSite(refused.api, 'http://a.test/*')).ok).toBe(false);
    expect((await listGrants(refused.api)).map((g) => g.origin)).toEqual(['http://a.test/*']);
    const thrown = fake(['http://a.test/*']);
    thrown.state.failRemove = true;
    expect(await removeSite(thrown.api, 'http://a.test/*')).toEqual({ ok: false, error: 'boom' });
    const view = popupView({ kind: 'allowed', site: { pattern: 'http://a.test/*', host: 'a.test' } }, { removeError: 'boom' });
    expect(view.error).toBe('boom');
    expect(view.button?.kind).toBe('remove');
  });
});

describe('settings list (AC-7)', () => {
  it('lists exactly the grants, sorted by host, wider ones labelled, host in every button label', async () => {
    const { api } = fake(['https://zeta.test/*', 'http://alpha.test/*', 'http://*/*', '<all_urls>', 'https://*.beta.test/*']);
    const list = await listGrants(api);
    expect(list.map((g) => g.origin)).toEqual(['<all_urls>', 'http://*/*', 'https://*.beta.test/*', 'http://alpha.test/*', 'https://zeta.test/*']);
    expect(list[0]).toMatchObject({ label: 'All sites', wide: true });
    expect(list[1]).toMatchObject({ label: 'http://*/*', wide: true });
    expect(list[3]).toMatchObject({ label: 'alpha.test (http)', wide: false, removeLabel: 'Remove alpha.test (http)' });
    for (const g of list) expect(g.removeLabel).toContain(g.label);
  });

  it('is empty when nothing is granted', async () => {
    expect(await listGrants(fake().api)).toEqual([]);
  });

  it('follows changes made elsewhere, until stopped', async () => {
    const listeners = new Set<() => void>();
    const ev = { addListener: (f: () => void) => listeners.add(f), removeListener: (f: () => void) => listeners.delete(f) };
    let calls = 0;
    const stop = watchGrants({ onAdded: ev, onRemoved: ev }, () => calls++);
    listeners.forEach((f) => f());
    expect(calls).toBe(1);
    stop();
    expect(listeners.size).toBe(0);
  });
});

describe('AC-8: no executeScript anywhere in the extension code', () => {
  it('source files never call executeScript', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? (['node_modules', '.output', '.wxt', 'e2e'].includes(e.name) ? [] : files(join(dir, e.name))) : /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.test.ts') ? [join(dir, e.name)] : [],
      );
    const found = files(root).filter((f) => /executeScript/.test(readFileSync(f, 'utf8')));
    expect(found).toEqual([]);
  });
});
