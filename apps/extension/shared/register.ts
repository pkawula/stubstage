import { siteGrants } from './ai/types';

const SCRIPTS = [
  { id: 'page', js: ['/content-scripts/page.js'], world: 'MAIN' },
  { id: 'bridge', js: ['/content-scripts/bridge.js'], world: 'ISOLATED' },
] as const;

type Filter = chrome.scripting.ContentScriptFilter;
type Registered = chrome.scripting.RegisteredContentScript;

/** The parts of the browser API used here, so tests can pass a fake. */
export interface RegisterApi {
  permissions: { getAll(): Promise<{ origins?: string[] }> };
  scripting: {
    getRegisteredContentScripts(filter?: Filter): Promise<Registered[]>;
    registerContentScripts(scripts: Registered[]): Promise<void>;
    updateContentScripts(scripts: Registered[]): Promise<void>;
    unregisterContentScripts(filter?: Filter): Promise<void>;
  };
}

/** Production adapter: literal `chrome.scripting.*` calls, so the store can see the permission is used. */
export const chromeScripting: RegisterApi['scripting'] = {
  getRegisteredContentScripts: (filter?: Filter) => chrome.scripting.getRegisteredContentScripts(filter),
  registerContentScripts: (scripts: Registered[]) => chrome.scripting.registerContentScripts(scripts),
  updateContentScripts: (scripts: Registered[]) => chrome.scripting.updateContentScripts(scripts),
  unregisterContentScripts: (filter?: Filter) => chrome.scripting.unregisterContentScripts(filter),
};

let queue: Promise<void> = Promise.resolve();

/** Makes the registered scripts match the sites the user allowed. Calls run one at a time. */
export function syncScripts(api: RegisterApi = { permissions: browser.permissions, scripting: chromeScripting }): Promise<void> {
  queue = queue.catch(() => {}).then(() => sync(api));
  return queue;
}

async function sync({ permissions, scripting }: RegisterApi): Promise<void> {
  // AI provider grants (#30) are not sites: no script runs there.
  const origins = siteGrants((await permissions.getAll()).origins ?? []);
  const ids = SCRIPTS.map((s) => s.id);
  const registered = await scripting.getRegisteredContentScripts({ ids });

  if (origins.length === 0) {
    if (registered.length) await scripting.unregisterContentScripts({ ids: registered.map((s) => s.id) });
    return;
  }
  const wanted = SCRIPTS.map((s) => ({
    ...s,
    js: [...s.js],
    matches: origins,
    runAt: 'document_start' as const,
    allFrames: true,
    persistAcrossSessions: true,
  }));
  const known = new Set(registered.map((s) => s.id));
  const update = wanted.filter((s) => known.has(s.id));
  const add = wanted.filter((s) => !known.has(s.id));
  if (update.length) await scripting.updateContentScripts(update);
  if (add.length) await scripting.registerContentScripts(add);
}
