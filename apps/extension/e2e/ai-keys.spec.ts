import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page, Worker } from '@playwright/test';
import { DATA_KEY, expect } from './fixtures';
import { cue, mock, open, reply, test } from './rig';
import { en } from '../shared/text/en';

// Issue 29: API keys stay on the user's computer.
const ID = 'lcbebgocohhmkefplkbcjjfaghdekncp';
const t = en.ai;
const SENTINEL = 'sk-or-v1-SENTINEL-7f3a9c1e2b4d6f80a1c3e5';
const SENTINEL2 = 'sk-ant-SENTINEL2-0c9b8a7d6e5f4a3b2c1d';
const PASS = 'correct horse battery staple';
const PASS2 = 'a different long passphrase';
const secrets = [SENTINEL, SENTINEL2, btoa(SENTINEL), btoa(SENTINEL2), SENTINEL.slice(-12), SENTINEL2.slice(-12), PASS, PASS2];
const leaks = (text: string) => secrets.filter((s) => text.includes(s));

const idOf = (worker: Worker) => new URL(worker.url()).host;
const settings = async (context: import('@playwright/test').BrowserContext, worker: Worker) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${idOf(worker)}/options.html`);
  await expect(page.getByRole('heading', { name: t.title })).toBeVisible();
  return page;
};
const section = (page: Page) => page.locator('section.ai');
const row = (page: Page, name: string) => section(page).locator('li.ai-key', { hasText: name });
const session = (worker: Worker) => worker.evaluate(() => chrome.storage.session.get(null));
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

test('AC-17: the build has the store key, so the extension ID is fixed', async ({ worker }) => {
  expect(idOf(worker)).toBe(ID);
  for (const dir of ['chrome-mv3-e2e', 'chrome-mv3']) {
    const path = fileURLToPath(new URL(`../.output/${dir}/manifest.json`, import.meta.url));
    if (!existsSync(path)) continue;
    expect((JSON.parse(readFileSync(path, 'utf8')) as { key?: string }).key, dir).toMatch(/^MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApuhh29/);
  }
});

test('AC-14, AC-16, AC-9, AC-8, AC-10, AC-11, AC-12: a key entered in AI settings never leaks and is never shown', async ({ context, worker, rig }) => {
  const consoleText: string[] = [];
  context.on('console', (m) => consoleText.push(m.text()));
  worker.on('console', (m) => consoleText.push(m.text()));
  context.on('page', (p) => p.on('console', (m) => consoleText.push(m.text())));

  const lab = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => lab.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'))).toBe('on');
  const dataBefore = await worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], DATA_KEY);

  const page = await settings(context, worker);
  // AC-16: key and passphrase inputs are password fields with no autofill
  const keyInput = page.getByLabel(t.key, { exact: true });
  await expect(keyInput).toHaveAttribute('type', 'password');
  await expect(keyInput).toHaveAttribute('autocomplete', 'off');
  await page.getByLabel(t.provider).selectOption('openrouter');
  await keyInput.fill(`  ${SENTINEL}  `);
  await page.getByLabel(t.save).check();
  const passInput = page.getByLabel(t.passphrase, { exact: true });
  await expect(passInput).toHaveAttribute('type', 'password');
  await expect(passInput).toHaveAttribute('autocomplete', 'new-password');
  // AC-4: too short
  await passInput.fill('short');
  await page.getByRole('button', { name: t.add, exact: true }).click();
  await expect(section(page).getByRole('alert')).toHaveText('Use at least 12 characters. This one has 5.');
  await expect(passInput).toHaveValue('');
  expect(await vaultOf(page)).toBeUndefined();
  await passInput.fill(PASS);
  await page.getByRole('button', { name: t.add, exact: true }).click();
  await expect(section(page).getByRole('status')).toHaveText(t.added('OpenRouter'));
  // AC-16: input cleared; the list shows the provider and "saved" only
  await expect(keyInput).toHaveValue('');
  await expect(row(page, 'OpenRouter')).toHaveText(new RegExp(`OpenRouter\\s*${t.saved}\\s*${t.forget}`));
  // a memory-only key next to it
  await page.getByLabel(t.provider).selectOption('anthropic');
  await keyInput.fill(SENTINEL2);
  await page.getByLabel(t.save).uncheck();
  await page.getByRole('button', { name: t.add, exact: true }).click();
  await expect(row(page, 'Anthropic')).toHaveText(new RegExp(`Anthropic\\s*${t.inMemory}`));
  expect(leaks(await page.content())).toEqual([]);
  expect(await page.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value).join('|'))).not.toContain('SENTINEL');

  // AC-5 (in the browser): the vault is in the extension's IndexedDB, in the documented shape, and holds no plain key
  const vault = (await vaultOf(page)) as { v: number; iterations: number; salt: { bytes: number[] }; items: Record<string, { iv: { bytes: number[] } }> };
  expect(Object.keys(vault).sort()).toEqual(['items', 'iterations', 'salt', 'v']);
  expect(vault.iterations).toBe(600_000);
  expect(vault.salt.bytes).toHaveLength(16);
  expect(Object.keys(vault.items)).toEqual(['openrouter']);
  expect(vault.items.openrouter!.iv.bytes).toHaveLength(12);
  const vaultText = JSON.stringify(vault) + String.fromCharCode(...JSON.stringify(vault).match(/\d+/g)!.map(Number).filter((n) => n < 256));
  expect(leaks(vaultText)).toEqual([]);

  // the lab page does requests; the request log and the bridge messages see nothing of the key
  await lab.evaluate(async () => (await fetch('/api/echo')).json());
  await lab.reload();
  await expect.poll(() => lab.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'))).toBe('on');
  await lab.evaluate(async () => (await fetch('/api/echo')).json());

  // AC-14: storage.local and storage.sync hold no key-related data at all
  const local = await worker.evaluate(() => chrome.storage.local.get(null));
  expect(leaks(JSON.stringify(local))).toEqual([]);
  expect(Object.keys(local).filter((k) => /ai|vault|unlock|passphrase|secret/i.test(k))).toEqual([]);
  expect(await worker.evaluate(() => chrome.storage.sync.get(null))).toEqual({});
  // the memory copy is in session only; the request log there has no key
  const s = await session(worker);
  expect(s['stubstage:ai-keys']).toEqual({ openrouter: SENTINEL, anthropic: SENTINEL2 });
  expect(leaks(JSON.stringify(Object.entries(s).filter(([k]) => !k.startsWith('stubstage:ai-'))))).toEqual([]);
  // page DOM, page world, bridge messages
  expect(leaks(await lab.content())).toEqual([]);
  expect(leaks(await lab.evaluate(() => JSON.stringify({ html: document.documentElement.outerHTML, marks: performance.getEntries().map((e) => e.name), keys: Object.keys(window) })))).toEqual([]);
  expect(leaks((await worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages)).join('\n'))).toEqual([]);
  // a mock export file
  const bed = await context.newPage();
  await bed.goto(`chrome-extension://${idOf(worker)}/testbed.html`);
  await bed.waitForFunction(() => 'stubstageShare' in globalThis);
  const exported = await bed.evaluate(async () => {
    const g = globalThis as unknown as { stubstage: { read(): Promise<{ value: unknown }> }; stubstageShare: { exportText(f: unknown, s: unknown): string } };
    return g.stubstageShare.exportText((await g.stubstage.read()).value, { kind: 'all' });
  });
  expect(exported).toContain('"version": 1');
  expect(leaks(exported)).toEqual([]);

  // AC-9: "Lock now" warns, removes every key (memory-only too) and the derived key; the vault stays
  const lockButton = page.getByRole('button', { name: t.lockNow });
  await expect(lockButton).toContainText('keys not saved are lost');
  await lockButton.click();
  await expect(row(page, 'OpenRouter')).toHaveText(new RegExp(`OpenRouter\\s*${t.locked}`));
  await expect(row(page, 'Anthropic')).toHaveCount(0);
  expect(Object.keys(await session(worker)).filter((k) => k.startsWith('stubstage:ai-'))).toEqual([]);
  expect(await vaultOf(page)).toEqual(vault);

  // AC-8: wrong, then right passphrase
  const unlockInput = page.getByLabel(t.passphrase, { exact: true });
  await expect(unlockInput).toHaveAttribute('type', 'password');
  await unlockInput.fill('not my passphrase');
  await page.getByRole('button', { name: t.unlock, exact: true }).click();
  await expect(section(page).getByRole('alert')).toHaveText('Wrong passphrase. Try again.');
  expect(await vaultOf(page)).toEqual(vault);
  await unlockInput.fill(PASS);
  await page.getByRole('button', { name: t.unlock, exact: true }).click();
  await expect(row(page, 'OpenRouter')).toHaveText(new RegExp(`OpenRouter\\s*${t.saved}`));
  expect(await session(worker)).toMatchObject({ 'stubstage:ai-keys': { openrouter: SENTINEL }, 'stubstage:ai-unlock': { key: expect.any(String) } });

  // AC-10: change the passphrase
  const current = page.getByLabel(t.currentPassphrase);
  const next = page.getByLabel(t.newPassphrase);
  await expect(current).toHaveAttribute('type', 'password');
  await expect(next).toHaveAttribute('autocomplete', 'new-password');
  await current.fill(PASS);
  await next.fill(PASS2);
  await page.getByRole('button', { name: t.changeTitle }).click();
  await expect(section(page).getByRole('status')).toHaveText(t.changed);
  const changed = (await vaultOf(page)) as typeof vault;
  expect(changed.salt).not.toEqual(vault.salt);

  // AC-11: forget one key; the mocks stay
  await page.getByRole('button', { name: t.forgetLabel('OpenRouter') }).click();
  await expect(row(page, 'OpenRouter')).toHaveCount(0);
  expect(await vaultOf(page)).toBeUndefined();
  expect(await worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], DATA_KEY)).toEqual(dataBefore);

  // AC-12: forget saved keys while locked (forgotten passphrase), with a confirm step
  await page.getByLabel(t.provider).selectOption('openrouter');
  await keyInput.fill(SENTINEL);
  await page.getByLabel(t.save).check();
  await page.getByLabel(t.passphrase, { exact: true }).fill(PASS);
  await page.getByRole('button', { name: t.add, exact: true }).click();
  await expect(row(page, 'OpenRouter')).toHaveText(new RegExp(`OpenRouter\\s*${t.saved}`));
  await page.getByRole('button', { name: t.lockNow }).click();
  await expect(page.getByRole('heading', { name: t.unlockTitle })).toBeVisible();
  await page.getByRole('button', { name: t.forgetSaved, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: t.forgetSavedTitle });
  await dialog.getByRole('button', { name: en.common.cancel }).click();
  expect(await vaultOf(page)).toBeDefined();
  await page.getByRole('button', { name: t.forgetSaved, exact: true }).click();
  await dialog.getByRole('button', { name: t.forgetSaved }).click();
  await expect(section(page).getByText(t.none)).toBeVisible();
  expect(await vaultOf(page)).toBeUndefined();
  expect(Object.keys(await session(worker)).filter((k) => k.startsWith('stubstage:ai-'))).toEqual([]);
  expect(await worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], DATA_KEY)).toEqual(dataBefore);

  // AC-14: console output of every context
  expect(leaks(consoleText.join('\n'))).toEqual([]);
});

test('AC-15: session stays trusted-only; key-store messages from a content script or a web page get no reply and no effect', async ({ context, worker, rig }) => {
  const lab = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => lab.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'))).toBe('on');
  // the bridge still cannot read storage.session
  const marks = await lab.evaluate(() => performance.getEntriesByType('mark').map((m) => m.name));
  expect(marks).toContain('ss-session-closed');
  expect(marks).not.toContain('ss-session-readable');

  const page = await settings(context, worker);
  await page.getByLabel(t.provider).selectOption('openrouter');
  await page.getByLabel(t.key, { exact: true }).fill(SENTINEL);
  await page.getByRole('button', { name: t.add, exact: true }).click();
  await expect(row(page, 'OpenRouter')).toBeVisible();
  const ai = async () => Object.fromEntries(Object.entries(await session(worker)).filter(([k]) => k.startsWith('stubstage:ai-')));
  const before = await ai();

  const messages = [
    { type: 'getKey', provider: 'openrouter' }, { type: 'status' }, { type: 'setKey', provider: 'openrouter', key: 'sk-evil' }, { type: 'lock' }, { type: 'forget', provider: 'openrouter' },
    { type: 'forgetAllSaved' }, { type: 'unlock', passphrase: PASS }, { type: 'createPassphrase', passphrase: PASS },
  ];
  // from a content script (isolated world of the lab page)
  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url?.startsWith(url))!.id!, rig.url);
  const replies = await worker.evaluate(
    async ([tab, ms]) =>
      (
        await chrome.scripting.executeScript({
          target: { tabId: tab as number },
          world: 'ISOLATED',
          args: [ms],
          func: async (list: unknown[]) => {
            const out: string[] = [];
            for (const m of list) out.push(JSON.stringify(await chrome.runtime.sendMessage(m).then((r: unknown) => r ?? '__none__', () => '__none__')));
            return out;
          },
        })
      )[0]!.result,
    [tabId, messages] as const,
  );
  expect(replies).toEqual(messages.map(() => '"__none__"'));
  // from a web page (an externally_connectable origin)
  for (const m of messages) {
    const r = await lab.evaluate(
      ([id, msg]) =>
        new Promise((done) =>
          chrome.runtime.sendMessage(id as string, msg, (x: unknown) => {
            void chrome.runtime.lastError;
            done(x === undefined ? '__none__' : x);
          }),
        ),
      [idOf(worker), m] as const,
    );
    expect(r).toBe('__none__');
  }
  expect(await ai()).toEqual(before);
  expect(before).toEqual({ 'stubstage:ai-keys': { openrouter: SENTINEL } });
  expect(JSON.stringify(await worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages))).not.toContain(SENTINEL);
});
