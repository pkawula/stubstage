import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect } from './fixtures';
import { cue, mock, open, reply, test } from './rig';
import { tripleOver } from './series';
import { text as ui } from '../shared/text/text';

// Issue 31: Sign in with OpenRouter. The worker's `chrome.identity`, its OpenRouter fetch and the `identity` grant are stubbed
// (no network, no account): each auth window waits until the test answers it.
const t = ui.ai;
const s = ui.ai.signIn;
const CALLBACK = 'https://lcbebgocohhmkefplkbcjjfaghdekncp.chromiumapp.org/';
const KEY = 'sk-or-v1-SENTINEL31-e2e-7a6b5c4d3e2f1a0b';
const CODE_OLD = 'code-SENTINEL31-old';
const CODE_A = 'code-SENTINEL31-aaa';
const CODE_B = 'code-SENTINEL31-bbb';
const GRANTS = { permissions: ['identity'], origins: ['https://openrouter.ai/*'] };
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
/** AC-16 (the automatic part): axe finds nothing in the AI screens, light and dark (the test build page itself is not checked). */
const axe = async (page: Page, label: string) => {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const result = await page.evaluate(() =>
      (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run({ include: [['section.ai']] }, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      }),
    );
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), `${label} ${scheme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
};
const idOf = (worker: Worker) => new URL(worker.url()).host;
const section = (page: Page) => page.locator('section.ai');
const button = (page: Page, name: string) => section(page).getByRole('button', { name, exact: true });
const heading = (page: Page, name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible();

interface Stub {
  launches: { url: string; interactive: boolean }[];
  exchanges: { url: string; body: string; credentials?: string; method?: string }[];
  openrouterCalls: number;
  status: number;
  granted: boolean;
}

/** Stubs the worker's identity API, its `identity` grant check and its OpenRouter fetch. */
async function stubWorker(worker: Worker) {
  await worker.evaluate(
    ([callback, key]) => {
      const g = globalThis as unknown as { signin: Stub & { finish: ((how: { url?: string; error?: string }) => void)[] } };
      g.signin = { launches: [], exchanges: [], finish: [], openrouterCalls: 0, status: 200, granted: true };
      // The worker reads `browser.*` (Chrome's own `browser` namespace when it has one), so both get the stubs.
      const apis = [chrome, (globalThis as unknown as { browser?: typeof chrome }).browser].filter((x): x is typeof chrome => !!x);
      const identity = {
        getRedirectURL: () => callback,
        launchWebAuthFlow: (o: { url: string; interactive: boolean }) =>
          new Promise((resolve, reject) => {
            g.signin.launches.push({ url: o.url, interactive: o.interactive });
            g.signin.finish.push((how) => (how.error ? reject(new Error(how.error)) : resolve(how.url)));
          }),
      };
      for (const api of apis) {
        Object.defineProperty(api, 'identity', { configurable: true, value: identity });
        const contains = api.permissions.contains.bind(api.permissions);
        Object.defineProperty(api.permissions, 'contains', {
          configurable: true,
          value: (p: chrome.permissions.Permissions) => (p.permissions?.includes('identity') ? Promise.resolve(g.signin.granted) : contains(p)),
        });
      }
      const real = globalThis.fetch;
      globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.startsWith('https://openrouter.ai/')) return real(input, init);
        g.signin.openrouterCalls++;
        if (url === 'https://openrouter.ai/api/v1/auth/keys') g.signin.exchanges.push({ url, body: String(init?.body), credentials: init?.credentials, method: init?.method });
        return Promise.resolve(new Response(JSON.stringify(url.endsWith('/auth/keys') ? { key } : { data: [] }), { status: url.endsWith('/auth/keys') ? g.signin.status : 200 }));
      };
    },
    [CALLBACK, KEY],
  );
}
const stub = (worker: Worker) => worker.evaluate(() => (globalThis as unknown as { signin: Stub }).signin).then((x) => ({ ...x }));
const finish = (worker: Worker, i: number, how: { url?: string; error?: string }) =>
  worker.evaluate(([n, h]) => (globalThis as unknown as { signin: { finish: ((how: unknown) => void)[] } }).signin.finish[n as number]!(h), [i, how] as const);
const setStatus = (worker: Worker, status: number) => worker.evaluate((n) => void ((globalThis as unknown as { signin: Stub }).signin.status = n), status);
const settle = () => new Promise((r) => setTimeout(r, 300));
const paramsOf = (url: string) => new URL(url).searchParams;

/** The AI screens on the test build page; `chrome.permissions.request` answers what the test says and records each ask. */
async function aiScreens(context: BrowserContext, worker: Worker): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${idOf(worker)}/testbed.html?ai`);
  await heading(page, t.entryTitle);
  await page.evaluate(() => {
    const w = window as unknown as { asked: unknown[]; answer: boolean; activeAtAsk: boolean[] };
    w.asked = [];
    w.activeAtAsk = [];
    w.answer = false;
    Object.defineProperty(chrome.permissions, 'request', {
      configurable: true,
      value: (p: unknown) => {
        w.asked.push(p);
        w.activeAtAsk.push(navigator.userActivation.isActive);
        return Promise.resolve(w.answer);
      },
    });
  });
  return page;
}
const answer = (page: Page, yes: boolean) => page.evaluate((y) => void ((window as unknown as { answer: boolean }).answer = y), yes);
const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked);

test('AC-15: the built manifest has identity as an optional permission only; permissions, hosts and CSP unchanged', () => {
  let seen = 0;
  for (const dir of ['chrome-mv3', 'chrome-mv3-e2e', 'firefox-mv2', 'firefox-mv3']) {
    const path = fileURLToPath(new URL(`../.output/${dir}/manifest.json`, import.meta.url));
    if (!existsSync(path)) continue;
    seen++;
    const m = JSON.parse(readFileSync(path, 'utf8')) as { optional_permissions?: string[]; permissions: string[]; host_permissions?: string[] };
    expect(m.optional_permissions, dir).toEqual(['identity']);
    expect(m.permissions, dir).not.toContain('identity');
    expect(m.host_permissions ?? [], dir).not.toContain('https://openrouter.ai/*');
    expect('content_security_policy' in m, dir).toBe(false);
  }
  expect(seen).toBeGreaterThan(1);
});

test('AC-2..AC-12, AC-14: sign in with OpenRouter, refuse, cancel, close, open again, fail, retry, approve; nothing secret leaks', async ({ context, worker }) => {
  const consoleText: string[] = [];
  context.on('console', (m) => consoleText.push(m.text()));
  worker.on('console', (m) => consoleText.push(m.text()));
  await stubWorker(worker);
  await context.addInitScript({ content: AXE });
  const page = await aiScreens(context, worker);
  page.on('console', (m) => consoleText.push(m.text()));

  // Other providers have no sign-in; OpenRouter has it above the key field, paste stays.
  await page.getByLabel(t.provider).selectOption('anthropic');
  await expect(button(page, s.button)).toHaveCount(0);
  await page.getByLabel(t.provider).selectOption('openrouter');
  await expect(button(page, s.button)).toBeVisible();
  await expect(page.getByLabel(t.key, { exact: true })).toBeVisible();
  const order = await section(page).evaluate((el) => {
    const b = [...el.querySelectorAll('button')].find((x) => x.textContent === 'Sign in with OpenRouter')!;
    return !!(b.compareDocumentPosition(el.querySelector('#ai-key')!) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(order).toBe(true);
  // the "Keep the key" choice of a pasted key, before "Sign in": until the browser closes by default
  const keepGroup = section(page).getByRole('group', { name: t.keep });
  await expect(keepGroup.getByRole('radio', { name: t.keepSession })).toBeChecked();
  await expect(keepGroup.getByRole('radio', { name: t.keepSaved })).not.toBeChecked();
  const keepOrder = await section(page).evaluate((el) => {
    const b = [...el.querySelectorAll('button')].find((x) => x.textContent === 'Sign in with OpenRouter')!;
    return !!(el.querySelector('fieldset.ai-keep')!.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(keepOrder).toBe(true);

  // AC-6: the limit field, default 5, its hint, and a bad value refused under it with no access asked
  const limit = page.getByLabel(s.limit, { exact: true });
  await expect(limit).toHaveValue('5');
  await expect(limit).toHaveAccessibleDescription(s.limitHint);
  await limit.fill('1.234');
  await button(page, s.button).click();
  await expect(limit).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#ai-limit-err')).toHaveText(s.limitError);
  await expect(page.locator('#ai-limit-err')).toHaveAttribute('role', 'alert');
  expect(await asked(page)).toEqual([]);
  await axe(page, 'form with a limit error');

  // AC-2: refused: asked identity + the OpenRouter host straight from the click; the form stays and says why; no window
  await limit.fill('2');
  await expect(limit).not.toHaveAttribute('aria-invalid', 'true');
  await button(page, s.button).click();
  await expect(section(page).getByRole('alert').filter({ hasText: s.refused })).toBeVisible();
  expect(await asked(page)).toEqual([GRANTS]);
  expect(await page.evaluate(() => (window as unknown as { activeAtAsk: boolean[] }).activeAtAsk)).toEqual([true]);
  await settle();
  expect((await stub(worker)).launches).toHaveLength(0);

  // AC-3, AC-7: allowed: the waiting box, the limit disabled; the auth URL has the callback, S256 and the limit
  await answer(page, true);
  await button(page, s.button).click();
  await heading(page, ui.ai.signIn.button);
  for (const line of [s.waitTitle, s.waitText, s.keepNote]) await expect(section(page).getByText(line, { exact: true })).toBeVisible();
  const bar = section(page).getByRole('progressbar', { name: s.waiting });
  await expect(bar).toBeVisible();
  await expect(bar).not.toHaveAttribute('aria-valuenow');
  await expect(limit).toBeDisabled();
  await expect(limit).toHaveValue('2');
  for (const name of [ui.common.cancel, s.again]) await expect(button(page, name)).toBeVisible();
  await axe(page, 'waiting');
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(1);
  const l0 = (await stub(worker)).launches[0]!;
  expect(l0.interactive).toBe(true);
  expect(l0.url.startsWith('https://openrouter.ai/auth?')).toBe(true);
  expect(Object.fromEntries(paramsOf(l0.url))).toEqual({ callback_url: CALLBACK, code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), code_challenge_method: 'S256', limit: '2' });

  // AC-8: Cancel: back to the form, limit kept, no message; the late redirect of that attempt is ignored
  await button(page, ui.common.cancel).click();
  await expect(button(page, s.button)).toBeVisible();
  await expect(limit).toHaveValue('2');
  await expect(section(page).getByRole('alert')).toHaveCount(0);
  await finish(worker, 0, { url: `${CALLBACK}?code=${CODE_OLD}` });
  await settle();
  expect((await stub(worker)).exchanges).toHaveLength(0);

  // AC-8: the auth window closed by the user: cancelled, back to the form
  await button(page, s.button).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(2);
  await finish(worker, 1, { error: 'The user did not approve access.' });
  await expect(button(page, s.button)).toBeVisible();
  await expect(section(page).getByRole('alert')).toHaveCount(0);

  // AC-9: "Open the tab again": a new attempt with a new verifier; the abandoned one's code is ignored
  await button(page, s.button).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(3);
  await button(page, s.again).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(4);
  const ls = (await stub(worker)).launches;
  expect(new Set(ls.map((l) => paramsOf(l.url).get('code_challenge'))).size).toBe(4);
  await finish(worker, 2, { url: `${CALLBACK}?code=${CODE_OLD}` });
  await settle();
  expect((await stub(worker)).exchanges).toHaveLength(0);
  await expect(button(page, s.again)).toBeVisible();

  // AC-10: the exchange is refused (403): our words only, in an alert with a retry; no key
  await setStatus(worker, 403);
  await finish(worker, 3, { url: `${CALLBACK}?code=${CODE_A}` });
  const failed = section(page).getByRole('alert').filter({ hasText: s.failed });
  await expect(failed).toBeVisible();
  await expect(failed.getByRole('button', { name: t.tryAgain })).toBeVisible();
  await axe(page, 'failed');
  expect((await stub(worker)).exchanges).toHaveLength(1);
  expect(JSON.parse((await stub(worker)).exchanges[0]!.body)).toMatchObject({ code: CODE_A, code_challenge_method: 'S256' });

  // AC-12: retry is a new attempt; the same code replayed is never sent again
  await setStatus(worker, 200);
  await failed.getByRole('button', { name: t.tryAgain }).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(5);
  await expect(button(page, s.again)).toBeVisible();
  await finish(worker, 4, { url: `${CALLBACK}?code=${CODE_A}` });
  await expect(section(page).getByRole('alert').filter({ hasText: s.failed })).toBeVisible();
  expect((await stub(worker)).exchanges).toHaveLength(1);

  // AC-4: a redirect that is not the callback: failed, nothing sent
  await section(page).getByRole('button', { name: t.tryAgain }).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(6);
  await finish(worker, 5, { url: `https://evil.example/?code=${CODE_B}` });
  await expect(section(page).getByRole('alert').filter({ hasText: s.failed })).toBeVisible();
  expect((await stub(worker)).exchanges).toHaveLength(1);

  // AC-4, AC-5: approved: one POST with the code and S256, no cookies; the key goes to the store; AI settings as for a pasted key
  await section(page).getByRole('button', { name: t.tryAgain }).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(7);
  const challenge = paramsOf((await stub(worker)).launches[6]!.url).get('code_challenge')!;
  await finish(worker, 6, { url: `${CALLBACK}?code=${CODE_B}` });
  await heading(page, t.title);
  await expect(section(page).locator('.ai-row').first()).toHaveText(`OpenRouter${t.keyEnding} …${KEY.slice(-4)}`);
  await expect(section(page).getByRole('status')).toHaveText(s.done({ how: t.sessionNote }));
  await expect(page.getByRole('radio', { name: t.keepSession })).toBeChecked();
  await expect(page.getByRole('radio', { name: t.keepSaved })).toBeVisible();
  const ex = (await stub(worker)).exchanges;
  expect(ex).toHaveLength(2);
  expect(ex[1]!.method).toBe('POST');
  expect(ex[1]!.credentials).toBe('omit');
  const body = JSON.parse(ex[1]!.body) as Record<string, string>;
  expect(Object.keys(body).sort()).toEqual(['code', 'code_challenge_method', 'code_verifier']);
  expect(body.code).toBe(CODE_B);
  const digest = await page.evaluate(async (v) => {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
    return btoa(String.fromCharCode(...h)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }, body.code_verifier!);
  expect(digest).toBe(challenge);
  const verifier = body.code_verifier!;
  expect((await worker.evaluate(() => chrome.storage.session.get('stubstage:ai-keys')))['stubstage:ai-keys']).toEqual({ openrouter: KEY });
  expect((await worker.evaluate(() => chrome.storage.local.get('stubstage:ai')))['stubstage:ai']).toEqual({ provider: 'openrouter', models: {} });

  // AC-5: the key, the codes and the verifier are nowhere else: DOM, inputs, console, storage, worker messages, launches
  const secrets = [KEY, KEY.slice(-5), CODE_OLD, CODE_A, CODE_B, verifier];
  const leaks = (text: string) => secrets.filter((x) => text.includes(x));
  expect(leaks(await page.content())).toEqual([]);
  expect(leaks(await page.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value).join('|')))).toEqual([]);
  expect(leaks(JSON.stringify(await worker.evaluate(() => chrome.storage.local.get(null))))).toEqual([]);
  expect(await worker.evaluate(() => chrome.storage.sync.get(null))).toEqual({});
  const sess = await worker.evaluate(() => chrome.storage.session.get(null));
  expect(leaks(JSON.stringify(Object.entries(sess).filter(([k]) => k !== 'stubstage:ai-keys')))).toEqual([]);
  expect(leaks(JSON.stringify((await stub(worker)).launches))).toEqual([]);
  expect(leaks((await worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages)).join('\n'))).toEqual([]);
  // an export file
  const bed = await context.newPage();
  await bed.goto(`chrome-extension://${idOf(worker)}/testbed.html`);
  await bed.waitForFunction(() => 'stubstageShare' in globalThis);
  const exported = await bed.evaluate(async () => {
    const g = globalThis as unknown as { stubstage: { read(): Promise<{ value: unknown }> }; stubstageShare: { exportText(f: unknown, s: unknown): string } };
    return g.stubstageShare.exportText((await g.stubstage.read()).value, { kind: 'all' });
  });
  expect(leaks(exported)).toEqual([]);
  await bed.close();

  // AC-14: "Forget the key" removes it like a pasted key; the helper links to OpenRouter's key settings (new tab); no call to OpenRouter
  const calls = (await stub(worker)).openrouterCalls;
  const forget = button(page, t.forget);
  await expect(forget).toHaveAccessibleDescription(`${t.forgetHelp} ${s.deleteAt} ${s.keysPage} ${s.newTab}`);
  await axe(page, 'AI settings after sign-in');
  const link = section(page).getByRole('link', { name: s.keysPage });
  await expect(link).toHaveAttribute('href', 'https://openrouter.ai/settings/keys');
  await expect(link).toHaveAttribute('target', '_blank');
  await forget.click();
  await heading(page, t.entryTitle);
  expect((await worker.evaluate(() => chrome.storage.session.get('stubstage:ai-keys')))['stubstage:ai-keys']).toEqual({});
  await settle();
  expect((await stub(worker)).openrouterCalls).toBe(calls);

  // AC-6: an empty limit sends no limit
  await page.getByLabel(t.provider).selectOption('openrouter');
  await limit.fill('');
  await button(page, s.button).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(8);
  expect(paramsOf((await stub(worker)).launches[7]!.url).has('limit')).toBe(false);
  await button(page, ui.common.cancel).click();

  expect(leaks(consoleText.join('\n'))).toEqual([]);
});

test('AC-11, AC-13: closing the panel while waiting cancels; ports from a content script or a web page get nothing', async ({ context, worker, rig }) => {
  await stubWorker(worker);
  const lab = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => lab.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'))).toBe('on');

  // AC-11
  const page = await aiScreens(context, worker);
  await answer(page, true);
  await page.getByLabel(t.provider).selectOption('openrouter');
  await button(page, s.button).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(1);
  await page.close();
  await settle();
  await finish(worker, 0, { url: `${CALLBACK}?code=${CODE_A}` });
  await settle();
  expect((await stub(worker)).exchanges).toHaveLength(0);
  expect((await worker.evaluate(() => chrome.storage.session.get('stubstage:ai-keys')))['stubstage:ai-keys']).toBeUndefined();

  // AC-13: a content script (the bridge's isolated world of the lab page)
  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url?.startsWith(url))!.id!, rig.url);
  const fromScript = await worker.evaluate(
    async (tab) =>
      (
        await chrome.scripting.executeScript({
          target: { tabId: tab },
          world: 'ISOLATED',
          func: () =>
            new Promise<{ got: unknown[]; closed: boolean }>((done) => {
              const got: unknown[] = [];
              const port = chrome.runtime.connect({ name: 'stubstage:openrouter-signin' });
              port.onMessage.addListener((m) => void got.push(m));
              port.onDisconnect.addListener(() => done({ got, closed: true }));
              port.postMessage({ type: 'start', limit: '5' });
              setTimeout(() => done({ got, closed: false }), 2000);
            }),
        })
      )[0]!.result,
    tabId,
  );
  expect(fromScript).toEqual({ got: [], closed: true });
  // a web page (the lab origin may connect from outside): no one listens
  const fromWeb = await lab.evaluate(
    (id) =>
      new Promise<unknown[]>((done) => {
        const got: unknown[] = [];
        const port = chrome.runtime.connect(id, { name: 'stubstage:openrouter-signin' });
        port.onMessage.addListener((m) => void got.push(m));
        port.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          done(got);
        });
        port.postMessage({ type: 'start', limit: '5' });
        setTimeout(() => done(got), 2000);
      }),
    idOf(worker),
  );
  expect(fromWeb).toEqual([]);
  await settle();
  expect((await stub(worker)).launches).toHaveLength(1);
});

test('#29 replace rule: over a locked saved OpenRouter key, Enter in the limit field and "Try again" ask "Replace key" first, no access asked', async ({ context, worker }) => {
  await stubWorker(worker);
  const page = await aiScreens(context, worker);
  await answer(page, true);
  const keys = () => worker.evaluate(() => chrome.storage.session.get('stubstage:ai-keys'));
  // a saved OpenRouter key, then locked
  await page.getByLabel(t.provider).selectOption('openrouter');
  await page.getByLabel(t.key, { exact: true }).fill('sk-or-v1-saved-locked-0123456789');
  await button(page, t.useKey).click();
  await heading(page, t.title);
  await page.getByRole('radio', { name: t.keepSaved }).click();
  await heading(page, t.saveTitle);
  await page.getByLabel(t.passphrase, { exact: true }).fill('correct horse battery staple');
  await page.getByLabel(t.repeat, { exact: true }).fill('correct horse battery staple');
  await button(page, t.saveKey).click();
  await heading(page, t.title);
  await button(page, t.lockNow).click();
  await heading(page, t.unlockTitle);
  await button(page, t.anotherKey).click();
  await heading(page, t.entryTitle);
  await page.getByLabel(t.provider).selectOption('openrouter');
  await page.evaluate(() => void ((window as unknown as { asked: unknown[] }).asked = []));

  // Enter in the limit field: the confirm, nothing asked, no window, the saved key kept
  const replace = page.getByRole('dialog', { name: t.replaceSavedTitle });
  const limit = page.getByLabel(s.limit, { exact: true });
  await limit.press('Enter');
  await expect(replace).toContainText(t.replaceSavedText);
  expect(await asked(page)).toEqual([]);
  await replace.getByRole('button', { name: ui.common.cancel }).click();
  await expect(replace).toHaveCount(0);
  await heading(page, t.entryTitle);
  await settle();
  expect(await asked(page)).toEqual([]);
  expect((await stub(worker)).launches).toHaveLength(0);

  // "Replace key" goes on: the grants asked from that click, the window opens (N-4: ".5" sent as 0.5); it fails, the saved key is still there
  await limit.fill('.5');
  await limit.press('Enter');
  await replace.getByRole('button', { name: t.replaceSaved }).click();
  await expect.poll(async () => (await stub(worker)).launches.length).toBe(1);
  expect(await asked(page)).toEqual([GRANTS]);
  expect(paramsOf((await stub(worker)).launches[0]!.url).get('limit')).toBe('0.5');
  await finish(worker, 0, { error: 'Authorization page could not be loaded.' });
  await expect(section(page).getByRole('alert').filter({ hasText: s.failed })).toBeVisible();
  expect((await keys())['stubstage:ai-keys']).toBeUndefined();

  // "Try again": the confirm again, nothing more asked, no window
  await button(page, ui.ai.tryAgain).click();
  await expect(replace).toContainText(t.replaceSavedText);
  await replace.getByRole('button', { name: ui.common.cancel }).click();
  await settle();
  expect(await asked(page)).toEqual([GRANTS]);
  expect((await stub(worker)).launches).toHaveLength(1);
  expect((await keys())['stubstage:ai-keys']).toBeUndefined();
  await button(page, ui.common.cancel).click();
  await heading(page, t.entryTitle);
});

/** The raw vault record from the extension's IndexedDB, bytes as plain number lists. */
const vaultOf = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<unknown>((resolve, reject) => {
        const req = indexedDB.open('stubstage-keys');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('vault')) return resolve(undefined);
          const get = db.transaction('vault').objectStore('vault').get('vault');
          get.onsuccess = () => {
            const plain = (x: unknown): unknown =>
              x instanceof Uint8Array ? { bytes: [...x] } : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v)])) : x;
            resolve(plain(get.result));
            db.close();
          };
        };
      }),
  );

test('#31 keep choice: "On this computer" before sign-in leads to the #29 save flow (passphrase, unlock or straight); Back keeps the key until the browser closes', async ({ context, worker }) => {
  const consoleText: string[] = [];
  context.on('console', (m) => consoleText.push(m.text()));
  worker.on('console', (m) => consoleText.push(m.text()));
  await stubWorker(worker);
  await context.addInitScript({ content: AXE });
  const page = await aiScreens(context, worker);
  await answer(page, true);
  const PASS = 'correct horse battery staple';
  const ANT = 'sk-ant-SENTINEL31-keep-0123456789';
  const codes = ['code-SENTINEL31-k1', 'code-SENTINEL31-k2', 'code-SENTINEL31-k3', 'code-SENTINEL31-k4'];
  const keys = async () => (await worker.evaluate(() => chrome.storage.session.get('stubstage:ai-keys')))['stubstage:ai-keys'];
  const note = section(page).getByRole('status');
  const keepGroup = section(page).getByRole('group', { name: t.keep });
  /** Chooses OpenRouter and "On this computer", signs in, and approves with the attempt's code. */
  const signInSaving = async () => {
    await page.getByLabel(t.provider).selectOption('openrouter');
    await expect(keepGroup.getByRole('radio', { name: t.keepSession })).toBeChecked();
    await keepGroup.getByRole('radio', { name: t.keepSaved }).check();
    await button(page, s.button).click();
  };
  const approve = async (n: number) => {
    await expect.poll(async () => (await stub(worker)).launches.length).toBe(n + 1);
    await finish(worker, n, { url: `${CALLBACK}?code=${codes[n]}` });
  };
  const savePass = async () => {
    await page.getByLabel(t.passphrase, { exact: true }).fill(PASS);
    await page.getByLabel(t.repeat, { exact: true }).fill(PASS);
    await button(page, t.saveKey).click();
  };

  // No passphrase yet: the passphrase step; Back keeps the key in memory only, and says so
  await signInSaving();
  await approve(0);
  await heading(page, t.saveTitle);
  expect(await keys()).toEqual({ openrouter: KEY });
  await button(page, t.back).click();
  await heading(page, t.title);
  await expect(note).toHaveText(s.notSaved);
  await expect(page.getByRole('radio', { name: t.keepSession })).toBeChecked();
  expect(await vaultOf(page)).toBeUndefined();
  expect(await keys()).toEqual({ openrouter: KEY });

  // Again, through the passphrase step: saved, encrypted, nothing in plain text
  await button(page, t.forget).click();
  await heading(page, t.entryTitle);
  await signInSaving();
  await approve(1);
  await heading(page, t.saveTitle);
  await axe(page, 'passphrase step after sign-in');
  await savePass();
  await heading(page, t.title);
  await expect(note).toHaveText(s.done({ how: t.savedNote }));
  await expect(page.getByRole('radio', { name: t.keepSaved })).toBeChecked();
  const vault = (await vaultOf(page)) as { salt: { bytes: number[] }; items: Record<string, { iv: { bytes: number[] }; data: { bytes: number[] } }> };
  expect(Object.keys(vault.items)).toEqual(['openrouter']);
  expect(vault.items.openrouter!.iv.bytes).toHaveLength(12);
  const secrets = [KEY, KEY.slice(-5), ANT, ...codes];
  const leaks = (text: string) => secrets.filter((x) => text.includes(x));
  const vaultText = (v: unknown) => JSON.stringify(v) + String.fromCharCode(...JSON.stringify(v).match(/\d+/g)!.map(Number).filter((n) => n < 256));
  expect(leaks(vaultText(vault))).toEqual([]);

  // A locked vault (another provider saved): Replace, then the unlock step saves it with the others
  await button(page, t.anotherProvider).click();
  await page.getByLabel(t.provider).selectOption('anthropic');
  await page.getByLabel(t.key, { exact: true }).fill(ANT);
  await button(page, t.useKey).click();
  await heading(page, t.title);
  await page.getByRole('radio', { name: t.keepSaved }).click();
  await expect(page.getByRole('radio', { name: t.keepSaved })).toBeChecked();
  await button(page, t.lockNow).click();
  await heading(page, t.unlockTitle);
  await button(page, t.anotherKey).click();
  await heading(page, t.entryTitle);
  await signInSaving();
  await page.getByRole('dialog', { name: t.replaceSavedTitle }).getByRole('button', { name: t.replaceSaved }).click();
  await approve(2);
  await heading(page, t.unlockTitle);
  await expect(button(page, t.forgetSaved)).toHaveCount(0);
  await axe(page, 'unlock step after sign-in');
  await page.getByLabel(t.passphrase, { exact: true }).fill('not the passphrase');
  await button(page, t.unlock).click();
  await expect(page.locator('#ai-unlock-err')).toHaveText(t.wrongPassphrase);
  expect(Object.keys(((await vaultOf(page)) as typeof vault).items)).toEqual(['anthropic']);
  await page.getByLabel(t.passphrase, { exact: true }).fill(PASS);
  await button(page, t.unlock).click();
  await heading(page, t.title);
  await expect(note).toHaveText(s.done({ how: t.savedNote }));
  await expect(page.getByRole('radio', { name: t.keepSaved })).toBeChecked();
  expect(Object.keys(((await vaultOf(page)) as typeof vault).items).sort()).toEqual(['anthropic', 'openrouter']);
  expect(await keys()).toEqual({ anthropic: ANT, openrouter: KEY });

  // An unlocked vault: saved straight away
  await button(page, t.anotherProvider).click();
  await signInSaving();
  await approve(3);
  await heading(page, t.title);
  await expect(note).toHaveText(s.done({ how: t.savedNote }));
  await expect(page.getByRole('radio', { name: t.keepSaved })).toBeChecked();
  const last = (await vaultOf(page)) as typeof vault;
  expect(Object.keys(last.items).sort()).toEqual(['anthropic', 'openrouter']);
  expect(leaks(vaultText(last))).toEqual([]);

  // The key, the codes and the verifiers are nowhere else: DOM, inputs, console, storage, worker messages, launches
  const verifiers = (await stub(worker)).exchanges.map((e) => (JSON.parse(e.body) as { code_verifier: string }).code_verifier);
  secrets.push(...verifiers);
  expect(leaks(await page.content())).toEqual([]);
  expect(leaks(await page.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value).join('|')))).toEqual([]);
  expect(leaks(JSON.stringify(await worker.evaluate(() => chrome.storage.local.get(null))))).toEqual([]);
  expect(await worker.evaluate(() => chrome.storage.sync.get(null))).toEqual({});
  const sess = await worker.evaluate(() => chrome.storage.session.get(null));
  expect(leaks(JSON.stringify(Object.entries(sess).filter(([k]) => k !== 'stubstage:ai-keys')))).toEqual([]);
  expect(leaks(JSON.stringify((await stub(worker)).launches))).toEqual([]);
  expect(leaks((await worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages)).join('\n'))).toEqual([]);
  expect(leaks(consoleText.join('\n'))).toEqual([]);
});

test('#263 AC-2: later clicks of Sign in with OpenRouter over a locked saved key leave the dialog', async ({ context, worker }) => {
  await stubWorker(worker);
  const page = await aiScreens(context, worker);
  await answer(page, true);
  await page.getByLabel(t.provider).selectOption('openrouter');
  await page.getByLabel(t.key, { exact: true }).fill('sk-or-v1-saved-locked-0123456789');
  await button(page, t.useKey).click();
  await heading(page, t.title);
  await page.getByRole('radio', { name: t.keepSaved }).click();
  await heading(page, t.saveTitle);
  await page.getByLabel(t.passphrase, { exact: true }).fill('correct horse battery staple');
  await page.getByLabel(t.repeat, { exact: true }).fill('correct horse battery staple');
  await button(page, t.saveKey).click();
  await heading(page, t.title);
  await button(page, t.lockNow).click();
  await heading(page, t.unlockTitle);
  await button(page, t.anotherKey).click();
  await heading(page, t.entryTitle);
  await page.getByLabel(t.provider).selectOption('openrouter');
  await page.evaluate(() => void ((window as unknown as { asked: unknown[] }).asked = []));
  const replace = page.getByRole('dialog', { name: t.replaceSavedTitle });
  await tripleOver(page, button(page, s.button), replace.getByRole('button', { name: t.replaceSaved }));
  await settle();
  await expect(replace).toBeVisible();
  expect(await asked(page)).toEqual([]);
  expect((await stub(worker)).launches).toHaveLength(0);
});
