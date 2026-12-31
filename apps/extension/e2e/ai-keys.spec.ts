import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page, Worker } from '@playwright/test';
import { DATA_KEY, expect } from './fixtures';
import { cue, mock, open, reply, test } from './rig';
import { tripleOver } from './series';
import { text as ui } from '../shared/text/text';

// Issue 29: API keys stay on the user's computer.
const ID = 'lcbebgocohhmkefplkbcjjfaghdekncp';
const t = ui.ai;
const SENTINEL = 'sk-or-v1-SENTINEL-7f3a9c1e2b4d6f80a1c3e5';
const SENTINEL2 = 'sk-ant-SENTINEL2-0c9b8a7d6e5f4a3b2c1d';
const SENTINEL3 = 'sk-or-v1-SENTINEL3-5d4c3b2a1f0e9d8c7b6a';
const PASS = 'correct horse battery staple';
const PASS2 = 'a different long passphrase';
const secrets = [SENTINEL, SENTINEL2, SENTINEL3, ...[SENTINEL, SENTINEL2, SENTINEL3].flatMap((k) => [btoa(k), k.slice(-5)]), PASS, PASS2];
const leaks = (text: string) => secrets.filter((s) => text.includes(s));

const idOf = (worker: Worker) => new URL(worker.url()).host;
/** The AI tab screens on the test build page (the tab itself stays hidden until issue 34). */
const aiScreens = async (context: import('@playwright/test').BrowserContext, worker: Worker) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${idOf(worker)}/testbed.html?ai`);
  await expect(page.getByRole('heading', { name: t.entryTitle })).toBeVisible();
  return page;
};
const section = (page: Page) => page.locator('section.ai');
const heading = (page: Page, name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
const button = (page: Page, name: string) => section(page).getByRole('button', { name, exact: true });
/** A field's error: under it, role alert, and the field marked invalid and pointing at it. */
const fieldError = async (page: Page, label: string, text: string) => {
  const input = page.getByLabel(label, { exact: true });
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  const id = page.locator(`#${await input.getAttribute('id')}-err`);
  await expect(id).toHaveText(text);
  await expect(id).toHaveAttribute('role', 'alert');
  expect((await input.getAttribute('aria-describedby'))!.split(' ')).toContain(await id.getAttribute('id'));
};
const keyRow = (page: Page) => section(page).locator('.ai-row');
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
/** Key entry: provider, key, "Use key". */
const enterKey = async (page: Page, provider: string | undefined, key: string) => {
  if (provider) await page.getByLabel(t.provider).selectOption(provider);
  await page.getByLabel(t.key, { exact: true }).fill(key);
  await button(page, t.useKey).click();
};
/** "On this computer, with a passphrase" with no passphrase yet: the passphrase screen, then "Save key". */
const saveWith = async (page: Page, pass: string) => {
  await page.getByRole('radio', { name: t.keepSaved }).click();
  await heading(page, t.saveTitle);
  await page.getByLabel(t.passphrase, { exact: true }).fill(pass);
  await page.getByLabel(t.repeat, { exact: true }).fill(pass);
  await button(page, t.saveKey).click();
  await heading(page, t.title);
  await expect(keyRow(page).locator('.chip')).toHaveText(t.unlockedChip);
};

test('AC-17: the build has the store key, so the extension ID is fixed', async ({ worker }) => {
  expect(idOf(worker)).toBe(ID);
  for (const dir of ['chrome-mv3-e2e', 'chrome-mv3']) {
    const path = fileURLToPath(new URL(`../.output/${dir}/manifest.json`, import.meta.url));
    if (!existsSync(path)) continue;
    expect((JSON.parse(readFileSync(path, 'utf8')) as { key?: string }).key, dir).toMatch(/^MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApuhh29/);
  }
});

test('AC-14, AC-16, AC-19..AC-22, AC-27, AC-3, AC-8..AC-12: the AI screens follow the designs, and a key entered there never leaks', async ({ context, worker, rig }) => {
  const consoleText: string[] = [];
  context.on('console', (m) => consoleText.push(m.text()));
  worker.on('console', (m) => consoleText.push(m.text()));
  context.on('page', (p) => p.on('console', (m) => consoleText.push(m.text())));

  const lab = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => lab.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'))).toBe('on');
  const dataBefore = await worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], DATA_KEY);
  const text = (page: Page) => section(page).innerText();

  const page = await aiScreens(context, worker);
  // AC-16: the key input is a password field with no autofill
  const keyInput = page.getByLabel(t.key, { exact: true });
  await expect(keyInput).toHaveAttribute('type', 'password');
  await expect(keyInput).toHaveAttribute('autocomplete', 'off');
  // AC-2, AC-27: an empty key is refused under its field, and the field is emptied
  await enterKey(page, 'openrouter', '   ');
  await fieldError(page, t.key, t.emptyKey);
  await expect(keyInput).toHaveValue('');
  await enterKey(page, 'openrouter', `  ${SENTINEL}  `);

  // AC-21: "AI settings", the provider row with the last 4 characters only, no chip for a key in memory only
  await heading(page, t.title);
  await expect(keyRow(page)).toHaveText(`OpenRouter${t.keyEnding} …${SENTINEL.slice(-4)}`);
  await expect(keyRow(page).locator('.chip')).toHaveCount(0);
  await expect(page.getByRole('group', { name: t.keep }).getByRole('radio')).toHaveCount(2);
  await expect(page.getByRole('radio', { name: t.keepSession })).toBeChecked();
  for (const name of [ui.ai.changeKeyTitle, t.anotherProvider, t.forget, t.done]) await expect(button(page, name)).toBeVisible();
  await expect(button(page, t.lockNow)).toBeVisible();
  await expect(button(page, t.changePassphrase)).toHaveCount(0);
  // #31 AC-14: an OpenRouter key's helper also points to OpenRouter's key settings
  await expect(button(page, t.forget)).toHaveAccessibleDescription(`${t.forgetHelp} ${t.signIn.deleteAt} ${t.signIn.keysPage} ${t.signIn.newTab}`);
  expect(await text(page)).not.toContain(SENTINEL.slice(-5));

  // AC-19: "Save the key on this computer"; Back saves nothing and keeps the key in memory
  await page.getByRole('radio', { name: t.keepSaved }).click();
  await heading(page, t.saveTitle);
  for (const line of [t.saveNote, t.noRecoveryTitle, t.noRecovery]) await expect(section(page).getByText(line, { exact: true })).toBeVisible();
  const passInput = page.getByLabel(t.passphrase, { exact: true });
  const repeatInput = page.getByLabel(t.repeat, { exact: true });
  for (const input of [passInput, repeatInput]) {
    await expect(input).toHaveAttribute('type', 'password');
    await expect(input).toHaveAttribute('autocomplete', 'new-password');
  }
  await expect(passInput).toHaveAccessibleDescription(t.passphraseHint);
  await button(page, t.back).click();
  await heading(page, t.title);
  await expect(page.getByRole('radio', { name: t.keepSession })).toBeChecked();
  expect(await vaultOf(page)).toBeUndefined();
  expect((await session(worker))['stubstage:ai-keys']).toEqual({ openrouter: SENTINEL });
  // AC-4: too short, then not repeated the same
  await page.getByRole('radio', { name: t.keepSaved }).click();
  await passInput.fill('short');
  await repeatInput.fill('short');
  await button(page, t.saveKey).click();
  await fieldError(page, t.passphrase, 'Use at least 12 characters. This one has 5.');
  await expect(passInput).toHaveValue('');
  await passInput.fill(PASS);
  await repeatInput.fill(`${PASS}!`);
  await button(page, t.saveKey).click();
  await fieldError(page, t.repeat, 'Passphrases do not match.');
  expect(await vaultOf(page)).toBeUndefined();
  expect((await session(worker))['stubstage:ai-unlock']).toBeUndefined();
  await passInput.fill(PASS);
  await repeatInput.fill(PASS);
  await button(page, t.saveKey).click();
  // AC-21: saved: chip "Unlocked", the radio follows; AC-22: "Lock now" and "Change passphrase" while unlocked
  await heading(page, t.title);
  await expect(keyRow(page).locator('.chip')).toHaveText(t.unlockedChip);
  await expect(page.getByRole('radio', { name: t.keepSaved })).toBeChecked();
  await expect(button(page, t.lockNow)).toHaveText('Lock now');
  await expect(button(page, t.changePassphrase)).toBeVisible();

  // AC-21: "Use another provider": a memory-only key next to it, which becomes the active one
  await button(page, t.anotherProvider).click();
  await heading(page, t.entryTitle);
  await enterKey(page, 'anthropic', SENTINEL2);
  await heading(page, t.title);
  await expect(keyRow(page)).toHaveText(`Anthropic${t.keyEnding} …${SENTINEL2.slice(-4)}`);
  expect(await page.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.value).join('|'))).not.toContain('SENTINEL');
  expect(leaks(await page.content())).toEqual([]);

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

  // AC-9: "Lock now" removes every key (memory-only too) and the derived key; the vault stays
  await button(page, t.lockNow).click();
  // AC-20: "Unlock your key"
  await heading(page, t.unlockTitle);
  await expect(section(page).getByText(/^Your/)).toHaveText(t.unlockNote({ provider: 'OpenRouter' }));
  expect(Object.keys(await session(worker)).filter((k) => k.startsWith('stubstage:ai-'))).toEqual([]);
  expect(await vaultOf(page)).toEqual(vault);
  // AC-16: nothing of a key when locked
  for (const k of [SENTINEL, SENTINEL2]) expect(await text(page)).not.toContain(k.slice(-4));
  for (const name of [t.forgetSaved, t.anotherKey, t.unlock]) await expect(button(page, name)).toBeVisible();
  await expect(button(page, t.forgetSaved)).toHaveAccessibleDescription(t.forgotIt);
  // "Use another key": key entry, the vault stays locked; Back returns
  await button(page, t.anotherKey).click();
  await heading(page, t.entryTitle);
  await button(page, t.back).click();
  await heading(page, t.unlockTitle);

  // AC-8: wrong, then right passphrase
  const unlockInput = page.getByLabel(t.passphrase, { exact: true });
  await expect(unlockInput).toHaveAttribute('type', 'password');
  await expect(unlockInput).toHaveAttribute('autocomplete', 'off');
  await unlockInput.fill('not my passphrase');
  await button(page, t.unlock).click();
  await fieldError(page, t.passphrase, 'Wrong passphrase. Try again.');
  expect(await vaultOf(page)).toEqual(vault);
  await unlockInput.fill(PASS);
  await button(page, t.unlock).click();
  await heading(page, t.title);
  await expect(keyRow(page)).toHaveText(`OpenRouter${t.keyEnding} …${SENTINEL.slice(-4)}${t.unlockedChip}`);
  expect(await session(worker)).toMatchObject({ 'stubstage:ai-keys': { openrouter: SENTINEL }, 'stubstage:ai-unlock': { key: expect.any(String) } });

  // AC-22: change the passphrase; errors under their fields
  await button(page, t.changePassphrase).click();
  await heading(page, t.changePassphrase);
  const current = page.getByLabel(t.currentPassphrase, { exact: true });
  const next = page.getByLabel(t.newPassphrase, { exact: true });
  const again = page.getByLabel(t.repeatNew, { exact: true });
  await expect(current).toHaveAttribute('autocomplete', 'off');
  for (const input of [next, again]) await expect(input).toHaveAttribute('autocomplete', 'new-password');
  await expect(next).toHaveAccessibleDescription(t.passphraseHint);
  await current.fill(PASS);
  await next.fill('short');
  await again.fill('short');
  await button(page, t.changePassphrase).click();
  await fieldError(page, t.newPassphrase, 'Use at least 12 characters. This one has 5.');
  await current.fill(PASS);
  await next.fill(PASS2);
  await again.fill(PASS);
  await button(page, t.changePassphrase).click();
  await fieldError(page, t.repeatNew, 'Passphrases do not match.');
  await current.fill('not my passphrase');
  await next.fill(PASS2);
  await again.fill(PASS2);
  await button(page, t.changePassphrase).click();
  await fieldError(page, t.currentPassphrase, 'Wrong passphrase. Try again.');
  expect(await vaultOf(page)).toEqual(vault);
  await current.fill(PASS);
  await next.fill(PASS2);
  await again.fill(PASS2);
  await button(page, t.changePassphrase).click();
  await heading(page, t.title);
  await expect(section(page).getByRole('status')).toHaveText(t.changed);
  const changed = (await vaultOf(page)) as typeof vault;
  expect(changed.salt).not.toEqual(vault.salt);

  // AC-3: "Change key" replaces the key, in memory and in the vault
  await button(page, ui.ai.changeKeyTitle).click();
  await heading(page, t.changeKeyTitle);
  await enterKey(page, undefined, SENTINEL3);
  await heading(page, t.title);
  await expect(keyRow(page)).toHaveText(`OpenRouter${t.keyEnding} …${SENTINEL3.slice(-4)}${t.unlockedChip}`);
  expect((await session(worker))['stubstage:ai-keys']).toEqual({ openrouter: SENTINEL3 });
  const replaced = (await vaultOf(page)) as typeof vault;
  expect(replaced.items.openrouter!.iv).not.toEqual(changed.items.openrouter!.iv);

  // AC-21: "Until the browser closes" drops the saved copy and keeps the key in memory
  await page.getByRole('radio', { name: t.keepSession }).click();
  await expect(keyRow(page).locator('.chip')).toHaveCount(0);
  expect(await vaultOf(page)).toBeUndefined();
  expect((await session(worker))['stubstage:ai-keys']).toEqual({ openrouter: SENTINEL3 });

  // AC-11: "Forget the key"; the mocks stay
  await saveWith(page, PASS);
  await button(page, t.forget).click();
  await heading(page, t.entryTitle);
  expect(await vaultOf(page)).toBeUndefined();
  expect((await session(worker))['stubstage:ai-keys']).toEqual({});
  expect(await worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], DATA_KEY)).toEqual(dataBefore);

  // AC-12: forget the saved key while locked (forgotten passphrase), with a confirm step
  await enterKey(page, 'openrouter', SENTINEL);
  await saveWith(page, PASS);
  await button(page, t.lockNow).click();
  await heading(page, t.unlockTitle);
  // AC-21 (R-1): locked vault + a memory-only key for another provider: "Lock now" is there and leads back to Unlock
  await button(page, t.anotherKey).click();
  await enterKey(page, 'anthropic', SENTINEL2);
  await heading(page, t.title);
  await button(page, t.lockNow).click();
  await heading(page, t.unlockTitle);
  expect(Object.keys(await session(worker)).filter((k) => k.startsWith('stubstage:ai-'))).toEqual([]);
  expect(await vaultOf(page)).toBeDefined();
  // a new key for the provider of the locked saved key asks first; Cancel keeps the saved key, "Replace key" replaces it
  const replace = page.getByRole('dialog', { name: t.replaceSavedTitle });
  await button(page, t.anotherKey).click();
  await enterKey(page, 'openrouter', SENTINEL3);
  await expect(replace).toContainText(t.replaceSavedText);
  await replace.getByRole('button', { name: ui.common.cancel }).click();
  await expect(replace).toHaveCount(0);
  await heading(page, t.entryTitle);
  expect(await vaultOf(page)).toBeDefined();
  expect(Object.keys(await session(worker)).filter((k) => k.startsWith('stubstage:ai-'))).toEqual([]);
  await enterKey(page, 'openrouter', SENTINEL3);
  await replace.getByRole('button', { name: t.replaceSaved }).click();
  await heading(page, t.title);
  await expect(keyRow(page)).toHaveText(`OpenRouter${t.keyEnding} …${SENTINEL3.slice(-4)}`);
  expect(await vaultOf(page)).toBeUndefined();
  expect((await session(worker))['stubstage:ai-keys']).toEqual({ openrouter: SENTINEL3 });
  // back to a locked saved key for the forgotten-passphrase case
  await saveWith(page, PASS);
  await button(page, t.lockNow).click();
  await heading(page, t.unlockTitle);
  await button(page, t.forgetSaved).click();
  const dialog = page.getByRole('dialog', { name: t.forgetSavedTitle });
  await dialog.getByRole('button', { name: ui.common.cancel }).click();
  await expect(dialog).toHaveCount(0);
  expect(await vaultOf(page)).toBeDefined();
  await button(page, t.forgetSaved).click();
  await dialog.getByRole('button', { name: t.forgetSaved }).click();
  await heading(page, t.entryTitle);
  expect(await vaultOf(page)).toBeUndefined();
  expect(Object.keys(await session(worker)).filter((k) => k.startsWith('stubstage:ai-'))).toEqual([]);
  expect(await worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], DATA_KEY)).toEqual(dataBefore);

  // AC-14: console output of every context
  expect(leaks(consoleText.join('\n'))).toEqual([]);
});

test('AC-18: the options page has no AI section; the side panel has the AI tab since #34 (no connection: the key screens), and the test build page shows them', async ({ context, worker }) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${idOf(worker)}/options.html`);
  await expect(options.getByRole('heading', { name: 'Allowed sites' })).toBeVisible();
  await expect(options.getByText(/AI settings|API key|passphrase/i)).toHaveCount(0);
  await expect(options.locator('input[type=password]')).toHaveCount(0);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${idOf(worker)}/sidepanel.html`);
  await expect(panel.getByRole('tab')).toHaveText(['Mocks', 'Log', 'Import', 'AI']);
  const bed = await aiScreens(context, worker);
  await expect(bed.getByLabel(t.key, { exact: true })).toBeVisible();
});

test('AC-15: session stays trusted-only; key-store messages from a content script or a web page get no reply and no effect', async ({ context, worker, rig }) => {
  const lab = await open(context, worker, rig, [mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]);
  await expect.poll(() => lab.evaluate(() => document.documentElement.getAttribute('data-stubstage-state'))).toBe('on');
  // the bridge still cannot read storage.session
  const marks = await lab.evaluate(() => performance.getEntriesByType('mark').map((m) => m.name));
  expect(marks).toContain('ss-session-closed');
  expect(marks).not.toContain('ss-session-readable');

  const page = await aiScreens(context, worker);
  await enterKey(page, 'openrouter', SENTINEL);
  await heading(page, t.title);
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

test('#263 AC-2: later clicks of Forget the saved key, and of Use key over a locked saved key, leave the dialog and the key', async ({ context, worker }) => {
  const page = await aiScreens(context, worker);
  await enterKey(page, 'openrouter', SENTINEL);
  await saveWith(page, PASS);
  await button(page, t.lockNow).click();
  await heading(page, t.unlockTitle);
  const vault = await vaultOf(page);
  const forget = page.getByRole('dialog', { name: t.forgetSavedTitle });
  await tripleOver(page, button(page, t.forgetSaved), forget.getByRole('button', { name: t.forgetSaved }));
  await page.waitForTimeout(500);
  await expect(forget).toBeVisible();
  expect(await vaultOf(page)).toEqual(vault);
  await page.keyboard.press('Escape');

  await button(page, t.anotherKey).click();
  await page.getByLabel(t.provider).selectOption('openrouter');
  await page.getByLabel(t.key, { exact: true }).fill(SENTINEL3);
  const replace = page.getByRole('dialog', { name: t.replaceSavedTitle });
  await tripleOver(page, button(page, t.useKey), replace.getByRole('button', { name: t.replaceSaved }));
  await page.waitForTimeout(500);
  await expect(replace).toBeVisible();
  expect(await vaultOf(page)).toEqual(vault);
});
