import { chromeScripting, syncScripts } from '../shared/register';
import { handleMessage } from '../shared/messages';
import { dropPending, onGranted, siteOf, type SiteApi } from '../shared/site';
import { store } from '../shared/store';
import { AI_KEY, CONFIRM_KEY, DATA_KEY, LIVE_KEY, OFF_KEY } from '../shared/keys';
import { parseOff, readOff } from '../shared/off';
import { badgeFor, tabStats, type Stats } from '../shared/tab-stats';
import { changedIds, tabCounters } from '../shared/tab-counters';
import { syncWithRetry } from '../shared/sync-retry';
import { netSync, type NetApi } from '../shared/net-sync';
import { pingReply } from '../shared/ping';
import { requestLog } from '../shared/request-log';
import { getLanguage } from '../shared/language-browser';
import { makeAdapters } from '../shared/ai';
import { scripted } from '../shared/ai/fake';
import type { LanguageModelApi } from '../shared/ai/types';
import { LM_PORT, lmProxy, offscreenOnce, type LmPort } from '../shared/ai/chrome-bridge';
import { serveAiPort, type AiPort } from '../shared/ai-port';
import { readPrefs } from '../shared/ai-settings-view';
import { keyStore, type SessionArea } from '../shared/key-store';
import { idbVault } from '../shared/key-vault';
import { serveSignInPort, SIGNIN_GRANTS, usedCodes, type IdentityApi, type SignInPort, type WindowsApi } from '../shared/openrouter-signin';

export default defineBackground(() => {
  // The browser API, with the scripting calls spelled out as `chrome.scripting.*` (see register.ts).
  const siteApi = Object.assign(Object.create(browser), { scripting: chromeScripting }) as SiteApi;
  // The language (the stored choice or the browser's) is loaded before any hover text is made; a change repaints every tab.
  const language = getLanguage();
  const ready = language.start();
  const counters = tabCounters(browser.storage.session);
  // Test build: how long each task of the log took (it must stay short), and switches to make the log fail.
  const logStats = { tasks: 0, maxMs: 0 };
  const log = requestLog(browser.storage.session, {
    measure: import.meta.env.MODE === 'e2e' ? (ms) => void (logStats.tasks++, (logStats.maxMs = Math.max(logStats.maxMs, ms))) : undefined,
  });
  // The count and the next cue of each tab (popup and toolbar badge), kept in session storage.
  const BADGE = '#35102C';
  const MISS = '#CF1F40';
  /** Paints the badge and hover text of one tab: `!` for a miss, else the count; nothing when the site is off. */
  const paint = async (tabId: number, s: Stats, site: string | undefined = s.site) => {
    await ready; // the hover text is in the stored language, also right after the worker woke up
    const off = site !== undefined && (await readOff(browser.storage.local)).includes(site);
    const { text, title } = badgeFor(s, off, site?.replace(/^https?:\/\//, '').replace(/\/\*$/, ''));
    await Promise.all([
      browser.action.setBadgeBackgroundColor({ tabId, color: text === '!' ? MISS : BADGE }),
      browser.action.setBadgeText({ tabId, text }),
      browser.action.setTitle({ tabId, title }),
    ]).catch(() => {}); // the tab may be gone
  };
  const stats = tabStats(browser.storage.session, { changed: (tabId, s) => void paint(tabId, s) });
  /** Every open tab gets its badge again (the off list changed). */
  const repaintAll = async () => {
    const tabs = await browser.tabs.query({}).catch(() => []);
    for (const tab of tabs) if (tab.id !== undefined) void stats.read(tab.id).then((s) => paint(tab.id!, s, siteOf(tab.url)?.pattern ?? s.site));
  };
  let painted: string | undefined;
  language.subscribe(() => {
    // The first call is the load at startup; a later one with another language repaints.
    const before = painted;
    painted = language.language;
    if (before !== undefined && before !== painted) void repaintAll();
  });
  /** Start again: one mock's counters, or all, in every frame of this tab and in the tab counters. Nothing already answered changes. */
  const restart = async (tabId: number, mockId?: string) => {
    await counters.restart(tabId, mockId);
    void stats.restart(tabId, mockId);
    await browser.tabs.sendMessage(tabId, { type: 'restart', ...(mockId === undefined ? {} : { mock: mockId }) }).catch(() => {});
  };
  // The page copy of the mocks must match the data after install, update, startup, and data saved before the copy existed.
  // A failed read, set or remove is tried again after 1, 5 and 30 seconds, and at the next data change or worker start.
  const syncLive = syncWithRetry(() => store().syncLive());
  // Chrome's own rules (redirects, headers) follow the saved mocks, the allowed sites and the off list, with the same retries.
  // They stay in Chrome across restarts, so they work before this worker runs.
  const dnr = browser.declarativeNetRequest;
  const applyRules = netSync({
    local: browser.storage.local,
    session: browser.storage.session,
    permissions: browser.permissions,
    rules: {
      getDynamicRules: () => dnr.getDynamicRules(),
      isRegexSupported: (o) => dnr.isRegexSupported(o),
      updateDynamicRules: async (change) => {
        // Test build only: make the next updates fail.
        const test = globalThis as unknown as { stubstageNetFaults?: number };
        if (import.meta.env.MODE === 'e2e' && test.stubstageNetFaults) {
          test.stubstageNetFaults--;
          throw new Error('rules-failed');
        }
        await dnr.updateDynamicRules(change as Parameters<typeof dnr.updateDynamicRules>[0]);
      },
    } as NetApi['rules'],
  });
  const syncRules = syncWithRetry(async () => {
    // Test build only: leave the rules alone, to show that saved ones work without this worker.
    if (import.meta.env.MODE === 'e2e' && (await browser.storage.local.get('testNoRules')).testNoRules) return { ok: true, value: undefined };
    return applyRules();
  });
  browser.runtime.onInstalled.addListener(() => {
    void syncScripts();
    syncLive();
    syncRules();
  });
  browser.runtime.onStartup.addListener(() => {
    void syncScripts();
    syncLive();
    syncRules();
  });
  // Data written by anything other than the store (an import later, a fault) gets its copy too.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[DATA_KEY]) syncLive();
    // A confirmed destination (gh-55) lets a waiting mock have its rule.
    if (area === 'local' && (changes[DATA_KEY] || changes[OFF_KEY] || changes[CONFIRM_KEY])) syncRules();
    // A site switched off: its pages lose the line about the next cue and the badge goes. The count stays.
    if (area === 'local' && changes[OFF_KEY]) {
      const before = parseOff(changes[OFF_KEY].oldValue);
      void stats.forSites(parseOff(changes[OFF_KEY].newValue).filter((p) => !before.includes(p))).then(repaintAll);
    }
    // An edited, removed or switched-off mock starts its tab counters again.
    const live = area === 'local' ? changes[LIVE_KEY] : undefined;
    if (live) {
      const ids = changedIds(live.oldValue, live.newValue);
      void counters.drop(ids);
      void stats.forMocks(ids);
    }
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    void counters.close(tabId);
    void log.close(tabId);
    void stats.close(tabId);
  });
  // The question for a site was probably left (a refusal with the popup closed gives no other sign): forget the waiting tab.
  browser.tabs.onActivated.addListener(({ tabId }) => void dropPending(siteApi, (p) => p.tabId !== tabId));
  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url !== undefined) void dropPending(siteApi, (p) => p.tabId === tabId);
    // A page of a site that is off shows no badge, and the hover text says so.
    if (change.status === 'loading' || change.url !== undefined) {
      const site = siteOf(tab.url)?.pattern;
      if (site) void readOff(browser.storage.local).then((off) => (off.includes(site) ? stats.read(tabId).then((s) => paint(tabId, s, site)) : undefined));
    }
  });
  syncLive();
  syncRules();
  if (import.meta.env.MODE === 'e2e') {
    (globalThis as unknown as { stubstage: unknown }).stubstage = store();
    (globalThis as unknown as { stubstageRestart: unknown }).stubstageRestart = restart;
    (globalThis as unknown as { stubstageLogStats: unknown }).stubstageLogStats = logStats;
  }
  // A grant: scripts first, then the tab that waited for it is reloaded once (the popup may be gone by now).
  browser.permissions.onAdded.addListener((added) => {
    syncRules();
    void onGranted(siteApi, added);
  });
  browser.permissions.onRemoved.addListener(() => {
    syncRules();
    void syncScripts();
  });

  // The lab's ping (gh-68): its own listener, never handleMessage. Answers at once with the version, or not at all. Firefox has no such event.
  browser.runtime.onMessageExternal?.addListener((message: unknown, _sender, sendResponse) => {
    const reply = pingReply(message, browser.runtime.getManifest().version);
    if (reply) sendResponse(reply);
  });

  // AI calls (#30): only here, through the `stubstage:ai` port from this extension's own pages. The key is read here and never
  // sent back; only the chosen provider is called, and only while its host grant is there.
  const aiKeys = keyStore({ session: browser.storage.session as unknown as SessionArea, vault: idbVault() });
  // Chrome's built-in model (#32 D-1): the worker's own `LanguageModel` when it has one, else an offscreen document runs it (Chrome only).
  const offscreen = (chrome as unknown as { offscreen?: { hasDocument(): Promise<boolean>; createDocument(o: { url: string; reasons: string[]; justification: string }): Promise<void> } }).offscreen;
  const ownModel = (globalThis as unknown as { LanguageModel?: LanguageModelApi }).LanguageModel;
  const languageModel =
    ownModel ??
    (offscreen
      ? lmProxy(
          () => browser.runtime.connect({ name: LM_PORT }) as unknown as LmPort,
          offscreenOnce({
            has: () => offscreen.hasDocument(),
            create: () => offscreen.createDocument({ url: browser.runtime.getURL('/offscreen.html'), reasons: ['WORKERS'], justification: 'Run the browser built-in language model, which only windows can use.' }),
          }),
        )
      : undefined);
  const adapters = makeAdapters({
    fetch: (input, init) => fetch(input, init),
    languageModel,
    // The raw stored address: the Ollama adapter checks it again before every call (nothing stored is the default).
    ollamaAddress: async () => {
      const v = (await browser.storage.local.get(AI_KEY))[AI_KEY];
      return typeof v === 'object' && v !== null ? (v as { ollama?: unknown }).ollama : undefined;
    },
  });
  // Test build only (#34 AC-17): a fake provider behind the port replays recorded answers for Ollama when a test sets a script.
  if (import.meta.env.MODE === 'e2e') adapters.ollama = scripted(adapters.ollama, browser.storage.local);
  // Sign in with OpenRouter (#31): PKCE, the auth window and the exchange run here; the key goes to the #29 store, never back.
  const signInCodes = usedCodes();
  browser.runtime.onConnect.addListener((port) => {
    if (
      serveSignInPort(port as unknown as SignInPort, {
        id: browser.runtime.id,
        base: browser.runtime.getURL('/'),
        // Read at each attempt: the API appears once the optional `identity` grant is given.
        identity: () => (browser as unknown as { identity?: IdentityApi }).identity,
        windows: () => (browser as unknown as { windows?: WindowsApi }).windows,
        hasAccess: () => browser.permissions.contains({ permissions: [...SIGNIN_GRANTS.permissions], origins: [...SIGNIN_GRANTS.origins] }),
        fetch: (input, init) => fetch(input, init),
        setKey: (provider, key, still) => aiKeys.setKey(provider, key, { still }),
        used: signInCodes,
      })
    )
      return;
    serveAiPort(port as unknown as AiPort, {
      id: browser.runtime.id,
      base: browser.runtime.getURL('/'),
      adapters,
      keys: aiKeys,
      hasAccess: (host) => browser.permissions.contains({ origins: [host] }),
      chosen: () => readPrefs(browser.storage.local).then((p) => p.provider),
      keepAlive: () => browser.runtime.getPlatformInfo(),
    });
  });

  const messageLog: string[] = [];
  if (import.meta.env.MODE === 'e2e') (globalThis as unknown as { stubstageMessages: unknown }).stubstageMessages = messageLog;
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (import.meta.env.MODE === 'e2e' && messageLog.length < 20_000) messageLog.push(JSON.stringify([message, sender.tab?.id ?? null]));
    // Test build only: make the log fail ('throw') or never answer ('hang'), to show requests do not depend on it.
    const fault = import.meta.env.MODE === 'e2e' ? (globalThis as unknown as { stubstageLogFault?: string }).stubstageLogFault : undefined;
    if (fault && (message as { type?: unknown } | null)?.type === 'log') {
      if (fault === 'throw') throw new Error('log-failed');
      return true;
    }
    const answer = handleMessage(message, sender, {
      id: browser.runtime.id,
      base: browser.runtime.getURL('/'),
      readLive: async () => (await browser.storage.local.get(LIVE_KEY))[LIVE_KEY],
      readOff: () => readOff(browser.storage.local),
      tick: counters.tick,
      restart,
      log: (tabId, frame, origin, items) => void log.add(tabId, frame, origin, items),
      clearLog: (tabId) => log.clear(tabId),
      answered: (tabId, from, items) => void stats.add(tabId, from, items),
      // Chrome clears a tab's badge when the tab loads another page.
      missed: (tabId, from) => void stats.flag(tabId, from),
    });
    if (!answer) return;
    answer.then(sendResponse, () => sendResponse(undefined));
    return true;
  });
});
