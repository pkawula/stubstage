import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encode } from '@stubstage/core';
import { OFF_KEY } from './keys';
import {
  cueLine, dropPending, listGrants, mocksOn, onGranted, openPanel, PENDING_KEY, popupState, popupView, removeSite, requestSite, siteOf, watchGrants, type SiteApi,
} from './site';
import { text } from './text/text';

type Script = { id: string; matches?: string[] };

function fake(origins: string[] = [], tabs: Record<number, string> = {}) {
  const state = {
    origins,
    tabs: { ...tabs } as Record<number, string>,
    scripts: new Map<string, Script>(),
    session: new Map<string, unknown>(),
    local: new Map<string, unknown>(),
    failLocalSet: false,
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
      local: {
        get: async (k: string) => (state.local.has(k) ? { [k]: state.local.get(k) } : {}),
        set: async (items: Record<string, unknown>) => {
          if (state.failLocalSet) throw new Error('quota');
          Object.entries(items).forEach(([k, v]) => state.local.set(k, v));
        },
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
    expect(state).toEqual({ kind: 'allow', site: { pattern: 'http://localhost/*', host: 'localhost' }, off: false });
    const view = popupView(state);
    expect(view.host).toBe('localhost');
    expect(view.heading).toBe('Use Stubstage on localhost?');
    expect(view.text).toBe(text.site.permission);
    expect(view.button?.text).toBe('Turn on and reload');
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
      expect(view.heading).toBe('Stubstage cannot run on this page');
      expect(view.button).toBeUndefined();
    }
    expect(popupView(await popupState(api, { url: 'http://a.test/' })).button).toBeUndefined(); // no tab id
  });

  it('AC-6: allowed shows Remove; a wider grant links to settings with no Remove', async () => {
    const own = fake(['http://a.test/*']);
    const allowed = await popupState(own.api, { id: 1, url: 'http://a.test:81/' });
    expect(popupView(allowed).remove).toMatchObject({ kind: 'remove', text: 'Remove access', label: 'Remove access: a.test' });
    const wide = fake(['http://*/*']);
    const wider = await popupState(wide.api, { id: 1, url: 'http://a.test/' });
    expect(wider.kind).toBe('wider');
    const view = popupView(wider);
    expect(view.settings).toBeTruthy();
    expect(view.remove).toBeUndefined();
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
    expect(popupView({ kind: 'allow', site: { pattern: 'http://a.test/*', host: 'a.test' }, off: false }, 'refused').error).toBe('Access was not given');
    expect(state.scripts.size).toBe(0);
    state.origins = ['http://a.test/*']; // granted later, elsewhere
    await onGranted(api, { origins: ['http://a.test/*'] });
    expect(state.reloads).toEqual([]);
  });

  it('AC-4: a failed request does the same', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/' });
    state.answer = () => Promise.reject(new Error('x'));
    expect(await requestSite(api, { id: 7, url: 'http://a.test/' })).toBe('failed');
    expect(popupView({ kind: 'allow', site: { pattern: 'http://a.test/*', host: 'a.test' }, off: false }, 'failed').error).toBe('Access was not given');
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
    expect(popupView({ kind: 'allow', site: { pattern: 'http://a.test/*', host: 'a.test' }, off: false }, 'removed').note).toBe(text.site.reloadNote);
    expect(text.site.reloadNote).toBe('Reload open pages to stop mocking');
  });

  it('a failed removal keeps the site listed with an error', async () => {
    const refused = fake(['http://a.test/*']);
    refused.state.removeAnswer = false;
    expect((await removeSite(refused.api, 'http://a.test/*')).ok).toBe(false);
    expect((await listGrants(refused.api)).map((g) => g.origin)).toEqual(['http://a.test/*']);
    const thrown = fake(['http://a.test/*']);
    thrown.state.failRemove = true;
    expect(await removeSite(thrown.api, 'http://a.test/*')).toEqual({ ok: false, error: 'boom' });
    const view = popupView({ kind: 'allowed', site: { pattern: 'http://a.test/*', host: 'a.test' }, off: false }, { removeError: 'boom' });
    expect(view.error).toBe('boom');
    expect(view.remove?.kind).toBe('remove');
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

const A = { pattern: 'http://a.test/*', host: 'a.test' };

describe('gh-13-14 AC-1: the popup of an allowed site that is on', () => {
  it('shows the host, how many mocks are on, how many requests were answered, Turn off and a way to the panel', () => {
    const view = popupView({ kind: 'allowed', site: A, off: false }, undefined, { mocksOn: 3, answered: 4 });
    expect(view).toMatchObject({ heading: 'Mocking a.test', text: '3 mocks on. 4 requests answered since the page loaded.', button: { kind: 'off', text: 'Turn off', label: 'Turn off: a.test' } });
    expect(view.cue).toBeUndefined();
  });
  it('says "No mocks on" with none, and uses the singular', () => {
    expect(popupView({ kind: 'allowed', site: A, off: false }, undefined, { mocksOn: 0, answered: 0 }).text).toBe('No mocks on. 0 requests answered since the page loaded.');
    expect(popupView({ kind: 'allowed', site: A, off: false }, undefined, { mocksOn: 1, answered: 1 }).text).toBe('1 mock on. 1 request answered since the page loaded.');
  });
  it('a wider grant is on too, with the settings link and no Remove access', () => {
    const view = popupView({ kind: 'wider', site: A, off: false }, undefined, { mocksOn: 2, answered: 0 });
    expect(view.heading).toBe('Mocking a.test');
    expect(view.button?.text).toBe('Turn off');
    expect(view.settings).toBeTruthy();
    expect(view.remove).toBeUndefined();
  });
  it('mocks on counts the active mocks that would be sent to the top page (gh-5-17 AC-16)', () => {
    const mk = (id: string, page?: object) => ({ id, name: id, enabled: true, match: { ...(page ? { pageUrl: page } : {}) }, response: { status: 200 } });
    const live = encode([mk('all'), mk('here', { type: 'exact', value: 'http://a.test/x' }), mk('elsewhere', { type: 'exact', value: 'http://b.test/x' })] as never);
    expect(mocksOn(live, 'http://a.test/x?y')).toBe(2);
    expect(mocksOn(live, 'http://b.test/')).toBe(2);
    expect(mocksOn(live, 'http://a.test:3000/x')).toBe(1); // another origin: the mock for http://a.test is left out
    expect(mocksOn(encode([]), 'http://a.test/')).toBe(0);
    expect(mocksOn(undefined, 'http://a.test/')).toBe(0);
    expect(mocksOn('{broken', 'http://a.test/')).toBe(0);
    expect(mocksOn(live, undefined)).toBe(0);
  });
});

describe('gh-13-14 AC-3: a site that is off', () => {
  it('the popup says "Off for <host>" with Turn on', async () => {
    const { api } = fake(['http://a.test/*']);
    const state = await popupState(api, { id: 1, url: 'http://a.test/x' }, ['http://a.test/*']);
    expect(state).toMatchObject({ kind: 'allowed', off: true });
    expect(popupView(state)).toMatchObject({ heading: 'Off for a.test', button: { kind: 'on', text: 'Turn on' } });
    expect(await popupState(api, { id: 1, url: 'http://a.test/x' }, ['http://b.test/*'])).toMatchObject({ off: false });
  });
  it('a saving error is shown and the view stays', () => {
    expect(popupView({ kind: 'allowed', site: A, off: true }, { error: 'Could not save' }).error).toBe('Could not save');
  });
});

describe('gh-13-14 AC-4: the line about the next cue', () => {
  it('says the cue number, or the real server', () => {
    expect(cueLine({ id: 'm', name: 'Order status', next: 2 })).toBe('Order status plays cue 2 next');
    expect(cueLine({ id: 'm', name: 'Order status', next: 0 })).toBe('Order status goes to the real server next');
    expect(cueLine(undefined)).toBeUndefined();
    expect(popupView({ kind: 'allowed', site: A, off: false }, undefined, { mocksOn: 1, answered: 1, latest: { id: 'm', name: 'Order status', next: 2 } }).cue).toBe('Order status plays cue 2 next');
  });
});

describe('gh-13-14 AC-5: not allowed site', () => {
  it('asks "Use Stubstage on <host>?" with the design text and Turn on and reload', () => {
    const view = popupView({ kind: 'allow', site: A, off: false });
    expect(view).toMatchObject({ heading: 'Use Stubstage on a.test?', button: { kind: 'allow', text: 'Turn on and reload' } });
    expect(view.text).toBe('It will be able to read and answer this site\u2019s requests. Other sites stay off. The page reloads once.');
  });
  it('a site that was off is turned on when the question is accepted (worker, popup closed)', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/x' });
    state.local.set(OFF_KEY, ['http://a.test/*', 'http://b.test/*']);
    await requestSite(api, { id: 7, url: 'http://a.test/x' });
    state.origins = ['http://a.test/*'];
    await onGranted(api, { origins: ['http://a.test/*'] });
    expect(state.local.get(OFF_KEY)).toEqual(['http://b.test/*']);
    expect(state.reloads).toEqual([7]);
  });
  it('a refusal leaves the off list alone', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/x' });
    state.local.set(OFF_KEY, ['http://a.test/*']);
    state.answer = async () => false;
    await requestSite(api, { id: 7, url: 'http://a.test/x' });
    expect(state.local.get(OFF_KEY)).toEqual(['http://a.test/*']);
  });
});

describe('gh-13-14 AC-6: a page where extensions cannot run', () => {
  it('the Chrome Web Store is one of them, and other pages of those hosts are not', () => {
    for (const url of ['https://chromewebstore.google.com/', 'https://chromewebstore.google.com/detail/x/abc', 'https://chrome.google.com/webstore/category/extensions']) expect(siteOf(url), url).toBeUndefined();
    expect(siteOf('https://chrome.google.com/other')?.host).toBe('chrome.google.com');
    expect(siteOf('https://www.google.com/')?.host).toBe('www.google.com');
  });
  it('has no On, Off or Allow, and Chrome Web Store pages count too', async () => {
    const { api } = fake();
    for (const url of ['chrome://extensions', 'about:blank', 'file:///x', 'chrome-extension://a/b.html', undefined]) {
      const view = popupView(await popupState(api, { id: 1, url }));
      expect(view).toEqual({ heading: 'Stubstage cannot run on this page' });
    }
  });
});

describe('gh-13-14 AC-7: Open panel', () => {
  it('calls sidePanel.open at once, with the window, before anything is awaited', async () => {
    const calls: unknown[] = [];
    const api = { sidePanel: { open: async (o: unknown) => void calls.push(o) } };
    const done = openPanel(api, 9);
    expect(calls).toEqual([{ windowId: 9 }]);
    expect(await done).toEqual({ ok: true });
  });
  it('shows an error when it fails, whether it rejects or throws, or the window is not known', async () => {
    expect(await openPanel({ sidePanel: { open: () => Promise.reject(new Error('no')) } }, 1)).toEqual({ ok: false, error: 'The panel did not open' });
    expect(
      await openPanel(
        {
          sidePanel: {
            open: () => {
              throw new Error('sync');
            },
          },
        },
        1,
      ),
    ).toEqual({ ok: false, error: 'The panel did not open' });
    expect(await openPanel({ sidePanel: { open: async () => {} } }, undefined)).toMatchObject({ ok: false });
  });
});

describe('gh-5-17 review nit 1 (fixed in gh-13-14): the waiting tab could not be saved', () => {
  it('when the write failed and the grant came, the popup turns the site on, registers and reloads the tab itself', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/x' });
    state.local.set(OFF_KEY, ['http://a.test/*']);
    api.storage.session.set = async () => {
      throw new Error('quota');
    };
    state.answer = async () => {
      state.origins = ['http://a.test/*'];
      return true;
    };
    expect(await requestSite(api, { id: 7, url: 'http://a.test/x' })).toBe('granted');
    expect(state.log).toEqual(['register', 'reload']);
    expect(state.reloads).toEqual([7]);
    expect(state.local.get(OFF_KEY)).toEqual([]);
    // the worker hears of the grant, finds no waiting tab and reloads nothing more
    await onGranted(api, { origins: ['http://a.test/*'] });
    expect(state.reloads).toEqual([7]);
  });
  it('does not reload a tab that left the site, or when registering fails', async () => {
    const left = fake([], { 7: 'http://other.test/' });
    left.api.storage.session.set = async () => {
      throw new Error('quota');
    };
    left.state.answer = async () => ((left.state.origins = ['http://a.test/*']), true);
    await requestSite(left.api, { id: 7, url: 'http://a.test/x' });
    expect(left.state.reloads).toEqual([]);
    const broken = fake([], { 7: 'http://a.test/x' });
    broken.api.storage.session.set = async () => {
      throw new Error('quota');
    };
    broken.state.failRegister = true;
    broken.state.answer = async () => ((broken.state.origins = ['http://a.test/*']), true);
    expect(await requestSite(broken.api, { id: 7, url: 'http://a.test/x' })).toBe('granted');
    expect(broken.state.reloads).toEqual([]);
  });
  it('when the write worked, the popup does not reload (the worker does)', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/x' });
    state.answer = async () => ((state.origins = ['http://a.test/*']), true);
    await requestSite(api, { id: 7, url: 'http://a.test/x' });
    expect(state.reloads).toEqual([]);
  });
});

describe('gh-5-17 review nit 2 (fixed in gh-13-14): a refusal with the popup closed', () => {
  it('the waiting tab is forgotten when the user goes to another tab, so a later grant from settings reloads nothing', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/x', 8: 'chrome://settings' });
    state.answer = () => new Promise(() => {}); // the popup closed: nobody hears the answer
    void requestSite(api, { id: 7, url: 'http://a.test/x' });
    await Promise.resolve();
    expect(state.session.has(PENDING_KEY)).toBe(true);
    await dropPending(api, (p) => p.tabId !== 8); // the user opened settings: tab 8 is active
    expect(state.session.has(PENDING_KEY)).toBe(false);
    state.origins = ['http://a.test/*']; // granted from the settings page
    await onGranted(api, { origins: ['http://a.test/*'] });
    expect(state.reloads).toEqual([]);
    expect(state.scripts.size).toBe(2);
  });
  it('the waiting tab stays while the user is on it, and is forgotten when it goes to another page', async () => {
    const { api, state } = fake([], { 7: 'http://a.test/x' });
    state.answer = () => new Promise(() => {});
    void requestSite(api, { id: 7, url: 'http://a.test/x' });
    await Promise.resolve();
    await dropPending(api, (p) => p.tabId !== 7);
    expect(state.session.has(PENDING_KEY)).toBe(true);
    await dropPending(api, (p) => p.tabId === 7);
    expect(state.session.has(PENDING_KEY)).toBe(false);
  });
});
