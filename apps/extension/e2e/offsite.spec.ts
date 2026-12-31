import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, file, seed, stored, type Worker } from './fixtures';
import { cue, open, reply, test, type Rig } from './rig';
import { editorMenu, pick, unsaved } from './ui';

// gh-55: a mock that sends requests to another site shows where, everywhere a mock shows, and waits for a confirm.
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
const panelFor = async (context: BrowserContext, worker: Worker, url: string) => {
  const page = await context.newPage();
  await page.goto(`${worker.url().replace(/[^/]*$/, 'sidepanel.html')}?tab=${await tabOf(worker, url)}`);
  return page;
};
const rules = (worker: Worker) => worker.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
const redirects = async (worker: Worker) => (await rules(worker)).filter((r) => r.action.type === 'redirect').map((r) => (r.action.redirect as { url: string }).url.split('#')[0]);
const confirmed = (worker: Worker) => worker.evaluate(async () => (await chrome.storage.local.get('stubstage:confirmed'))['stubstage:confirmed']);
interface Saved { id: string; enabled: boolean; request?: { redirect?: string } }
const mocks = async (worker: Worker) => ((await stored(worker)) as { mocks: Saved[] }).mocks;

/** "Away" sends requests to the second allowed site; "Home" stays on the page's own; "Plain" changes nothing on the network. */
const set = (rig: Rig) => {
  const away = { id: 'away', name: 'Away', enabled: true, match: { methods: ['GET'], url: { type: 'exact', value: `${rig.url}/api/echo` } }, request: { redirect: `${rig.two}/api/echo?moved=1` } };
  const home = { id: 'home', name: 'Home', enabled: true, match: { url: { type: 'exact', value: `${rig.url}/api/home` } }, request: { redirect: `${rig.url}/api/echo?home=1` } };
  const plain = { id: 'plain', name: 'Plain', enabled: true, match: { url: { type: 'contains', value: '/api/plain' } }, ...cue(reply({ json: { ok: 1 } })) };
  return { away, home, plain, to: rig.two };
};
const hosts = (rig: Rig) => rig.hits.map((h) => String(h.headers.host).split(':')[0]);

test('AC-6, AC-13, AC-14, D3: the import preview warns per mock and counts them; they come in off and nothing is sent', async ({ context, worker, rig }) => {
  const { away, home, plain, to } = set(rig);
  const page = await open(context, worker, rig, []);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('tab', { name: 'Import' }).click();
  await p.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'in.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file([away, home, plain]))) });
  const items = p.getByRole('heading', { name: 'Preview' }).locator('..').getByRole('listitem');
  const item = (name: string) => items.filter({ has: p.getByText(name, { exact: true }) });
  await expect(item('Away')).toContainText(`Warning: Requests this mock changes go to ${to}, a different site. They may carry their body and login headers (cookies, Authorization) to ${to}.`);
  await expect(item('Home')).not.toContainText('Warning');
  await expect(item('Plain')).not.toContainText('Warning');
  await expect(p.getByRole('combobox', { name: 'Choice for mock Away' })).toHaveAccessibleDescription(/Warning: Requests this mock changes go to/);
  await p.getByRole('button', { name: 'Confirm import (1 mock will wait for your confirm, switched off)' }).click();
  await expect(p.getByRole('status')).toContainText('Imported: 3 added');
  expect((await mocks(worker)).map((m) => [m.id, m.enabled])).toEqual([['away', false], ['home', true], ['plain', true]]);
  await expect.poll(() => redirects(worker)).toEqual([`${rig.url}/api/echo?home=1`]);
  rig.hits.length = 0;
  await page.evaluate((u) => fetch(`${u}/api/echo`), rig.url);
  expect(hosts(rig)).toEqual(['127.0.0.1']);
});

test('AC-5, AC-7, AC-10, AC-14: the row warns; Confirm stores it, turns the mock on, and the rule is there within 1 second', async ({ context, worker, rig }) => {
  const { away, home, plain, to } = set(rig);
  const page = await open(context, worker, rig, [{ ...away, enabled: false }, home, plain]);
  const p = await panelFor(context, worker, rig.url + '/');
  const row = (name: string) => p.getByRole('listitem').filter({ has: p.getByRole('button', { name: `Open ${name}` }) });
  await expect(row('Away')).toContainText(`Warning: Goes to ${to}`);
  await expect(row('Home')).not.toContainText('Warning');
  await expect(row('Plain')).not.toContainText('Warning');
  await expect(row('Away').getByRole('checkbox', { name: 'Use Away' })).toHaveAccessibleDescription(`Warning: Goes to ${to}`);
  // Switched on without a confirm: still no rule, and the network section says why.
  await row('Away').getByRole('checkbox', { name: 'Use Away' }).click();
  await expect.poll(async () => (await mocks(worker))[0]!.enabled).toBe(true);
  await expect(p.getByRole('region', { name: 'Redirects and headers' })).toContainText(`Waiting for you to confirm ${to}`);
  await page.waitForTimeout(300);
  expect(await redirects(worker)).toEqual([`${rig.url}/api/echo?home=1`]);
  await row('Away').getByRole('checkbox', { name: 'Use Away' }).click();
  await expect.poll(async () => (await mocks(worker))[0]!.enabled).toBe(false);

  const button = row('Away').getByRole('button', { name: `Confirm ${to} for mock Away` });
  await expect(button).toHaveText(`Confirm ${to}`);
  const at = Date.now();
  await button.click();
  await expect.poll(() => redirects(worker), { timeout: 1000, intervals: [50] }).toContain(`${rig.two}/api/echo?moved=1`);
  console.log(`AC-7: confirm to rule took ${Date.now() - at} ms`);
  expect(await confirmed(worker)).toEqual([`away|${to}`]);
  expect((await mocks(worker))[0]!.enabled).toBe(true);
  await expect(row('Away')).toContainText(`Warning: Goes to ${to} (Confirmed)`);
  await expect(row('Away').getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
  await expect(p.getByRole('region', { name: 'Redirects and headers' })).not.toContainText('Waiting for you');
  rig.hits.length = 0;
  await page.evaluate((u) => fetch(`${u}/api/echo`).catch(() => {}), rig.url); // no CORS on the other site
  expect(hosts(rig)).toEqual(['two.localhost']);
});

test('AC-7: a failed write shows an error and changes nothing', async ({ context, worker, rig }) => {
  const { away } = set(rig);
  await open(context, worker, rig, [{ ...away, enabled: false }]);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.evaluate(() => {
    chrome.storage.local.set = () => Promise.reject(new Error('disk on fire'));
  });
  await p.getByRole('button', { name: /^Confirm .* for mock Away$/ }).click();
  await expect(p.getByRole('alert')).toContainText('disk on fire');
  expect(await confirmed(worker)).toBeUndefined();
  expect((await mocks(worker))[0]!.enabled).toBe(false);
  expect(await redirects(worker)).toEqual([]);
});

test('AC-8, AC-11: the editor warns live (form and JSON); a new destination or a copy waits again; changing back needs no new confirm', async ({ context, worker, rig }) => {
  const { away, to } = set(rig);
  await open(context, worker, rig, [away]);
  await worker.evaluate((c) => chrome.storage.local.set({ 'stubstage:confirmed': c }), [`away|${to}`]);
  await expect.poll(() => redirects(worker)).toEqual([`${rig.two}/api/echo?moved=1`]);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open Away' }).click();
  const e = p.getByRole('region', { name: 'Mock editor' });
  const warning = e.locator('#editor-warn');
  await expect(warning).toContainText(`Warning: Requests this mock changes go to ${to}, a different site.`);
  await expect(warning).toContainText('(Confirmed)');
  // The warning comes before the fields.
  expect(await warning.evaluate((w) => !!(w.compareDocumentPosition(document.querySelector('[aria-label="Mock editor"] input, [aria-label="Mock editor"] textarea')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await editorMenu(p, 'Edit as JSON');
  const box = e.getByLabel('Mock as JSON');
  const json = async (redirect: string) => box.fill(JSON.stringify({ ...away, request: { redirect } }, null, 2));
  await json('https://evil.test/x');
  await expect(warning).toContainText('go to https://evil.test, a different site');
  await expect(e.getByRole('button', { name: 'Confirm https://evil.test for mock Away' })).toBeVisible();
  await expect(box).toHaveAccessibleDescription(/Warning: Requests this mock changes go to https:\/\/evil\.test/);
  await json(`${rig.two}/api/other`); // back to the confirmed site, before any save
  await expect(warning).toContainText('(Confirmed)');
  await expect(e.getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
  await json(`${rig.other}/api/echo`); // this computer: softer words
  await expect(warning).toHaveText(`Warning: Requests this mock changes go to ${rig.other}, on this computer.`);
  // An unsaved draft: the button saves and confirms (A2).
  await expect(e.getByRole('button', { name: `Save and confirm ${rig.other} for mock Away` })).toHaveText(`Save and confirm ${rig.other}`);
  // Saving is allowed; the mock then waits, and the old confirmation goes.
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await mocks(worker))[0]!.request?.redirect).toBe(`${rig.other}/api/echo`);
  await expect.poll(() => redirects(worker)).toEqual([]);
  expect(await confirmed(worker)).toEqual([]);
  await e.getByRole('button', { name: `Confirm ${rig.other} for mock Away`, exact: true }).click();
  await expect.poll(() => redirects(worker), { timeout: 1000 }).toEqual([`${rig.other}/api/echo`]);
  await expect(e.getByText('This mock changed elsewhere')).toHaveCount(0);
  await p.getByRole('button', { name: 'Back to the list' }).click();
  // A copy has its own id: it waits.
  await pick(p, 'More for Away', 'Copy');
  await expect(p.getByRole('button', { name: `Confirm ${rig.other} for mock Away (copy)` }).first()).toBeVisible();
  await p.waitForTimeout(300);
  expect(await redirects(worker)).toEqual([`${rig.other}/api/echo`]);
  // Importing it again with another destination: off and waiting.
  await p.getByRole('tab', { name: 'Import' }).click();
  await p.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'in.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file([away]))) });
  await p.getByRole('combobox', { name: 'Choice for mock Away' }).selectOption('replace');
  await p.getByRole('button', { name: /^Confirm import \(1 mock will wait/ }).click();
  await expect.poll(async () => (await mocks(worker))[0]!.enabled).toBe(false);
  await expect.poll(() => redirects(worker)).toEqual([]);
});

test('AC-11 (form), AC-12, AC-14: the form and the log of a warned mock show the warning; a same-site mock shows none', async ({ context, worker, rig }) => {
  const { away, home, to } = set(rig);
  const page = await open(context, worker, rig, [away, home]);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open Away' }).click();
  await expect(p.getByRole('region', { name: 'Mock editor' }).locator('#editor-warn')).toContainText(`Warning: Requests this mock changes go to ${to}`);
  await p.getByRole('button', { name: 'Back to the list' }).click();
  await p.getByRole('button', { name: 'Open Home' }).click();
  await expect(p.getByRole('region', { name: 'Mock editor' })).not.toContainText('Warning');
  await p.getByRole('button', { name: 'Back to the list' }).click();
  await page.evaluate((u) => Promise.all([fetch(`${u}/api/echo`).catch(() => {}), fetch(`${u}/api/home`)]), rig.url);
  await p.getByRole('tab', { name: 'Log' }).click();
  const rows = p.getByRole('list', { name: 'Requests' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  const awayRow = rows.filter({ hasText: '/api/echo' });
  await expect(awayRow).toContainText(`Warning: Requests this mock changes go to ${to}`);
  await expect(awayRow.getByRole('button').first()).toHaveAccessibleDescription(/Warning: Requests this mock changes go to/);
  await expect(rows.filter({ hasText: '/api/home' })).not.toContainText('Warning');
  await expect(p.getByText(/redirect(ed)? (was|were )?(applied|made)|rule ran/i)).toHaveCount(0);
});

test('AC-15: axe finds nothing with warnings in each place, light and dark; the destination wraps at 320 px', async ({ context, worker, rig }) => {
  await context.addInitScript({ content: AXE });
  const { away } = set(rig);
  const long = { ...away, id: 'long', name: 'Long', request: { redirect: `https://${'a-very-long-sub-domain-name.'.repeat(3)}example.test/x` } };
  const page = await open(context, worker, rig, [away, long]);
  await page.evaluate((u) => fetch(`${u}/api/echo`).catch(() => {}), rig.url);
  const p = await panelFor(context, worker, rig.url + '/');
  const check = async (label: string) => {
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme });
      const result = await p.evaluate(() =>
        (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
        }),
      );
      expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), `${label} ${scheme}`).toEqual([]);
    }
  };
  const uncut = async (label: string) => {
    const cut = await p.evaluate(() =>
      [...document.querySelectorAll('.warn-row, .notice.warn')].flatMap((w) => {
        const r = w.getBoundingClientRect();
        return r.right > document.documentElement.clientWidth + 0.5 || w.scrollWidth > w.clientWidth + 1 ? [w.textContent] : [];
      }),
    );
    expect(cut, label).toEqual([]);
  };
  await p.setViewportSize({ width: 320, height: 800 });
  await expect(p.getByText('Warning: Goes to https://a-very-long')).toBeVisible();
  await check('list');
  await uncut('list');
  // The icon is there, hidden from screen readers, and the word "Warning" is text.
  expect(await p.locator('.warn-row svg[aria-hidden="true"]').count()).toBe(2);
  await p.getByRole('button', { name: 'Open Long' }).click();
  await check('editor');
  await uncut('editor');
  await p.getByRole('button', { name: 'Back to the list' }).click();
  await p.getByRole('tab', { name: 'Log' }).click();
  await expect(p.getByRole('list', { name: 'Requests' }).getByRole('listitem')).toHaveCount(1);
  await check('log');
  await uncut('log');
  await p.getByRole('tab', { name: 'Import' }).click();
  await p.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'in.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file([{ ...long, id: 'other' }]))) });
  await expect(p.getByRole('heading', { name: 'Preview' })).toBeVisible();
  await check('import');
  await uncut('import');
});

test('AC-16: the confirmation is not in the page copy, the messages or what the page sees', async ({ context, worker, rig }) => {
  const { away, to } = set(rig);
  const page = await open(context, worker, rig, [away]);
  await worker.evaluate((c) => chrome.storage.local.set({ 'stubstage:confirmed': c }), [`away|${to}`]);
  await expect.poll(() => redirects(worker)).toHaveLength(1);
  await page.reload();
  await page.evaluate((u) => fetch(`${u}/api/echo`).catch(() => {}), rig.url); // no CORS on the other site
  const copy = await worker.evaluate(async () => String((await chrome.storage.local.get('stubstage:live'))['stubstage:live']));
  expect(copy).not.toContain('two.localhost');
  expect(await worker.evaluate(() => (globalThis as unknown as { stubstageMessages: string[] }).stubstageMessages.join('\n'))).not.toContain('two.localhost');
  expect(await page.evaluate(() => typeof (globalThis as { chrome?: { storage?: unknown } }).chrome?.storage)).toBe('undefined');
  await seed(worker, file([away])); // written as another tool would: the list stays until the next store save
  expect(await confirmed(worker)).toEqual([`away|${to}`]);
});

test('A2: Save and confirm saves the draft and its confirmation in one write; it is off while the draft is invalid', async ({ context, worker, rig }) => {
  const { away, to } = set(rig);
  await open(context, worker, rig, [away]);
  await worker.evaluate((c) => chrome.storage.local.set({ 'stubstage:confirmed': c }), [`away|${to}`]);
  await expect.poll(() => redirects(worker)).toHaveLength(1);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open Away' }).click();
  const e = p.getByRole('region', { name: 'Mock editor' });
  // The form's warning is in a live region, so a change is announced.
  expect(await e.locator('[aria-live="polite"]').filter({ has: p.locator('#editor-warn') }).count()).toBe(1);
  await editorMenu(p, 'Edit as JSON');
  const box = e.getByLabel('Mock as JSON');
  await box.fill(JSON.stringify({ ...away, response: { status: 99 }, request: { redirect: `${rig.other}/api/echo` } }, null, 2));
  const button = e.getByRole('button', { name: /^Save and confirm/ });
  await expect(button).toBeDisabled();
  await expect(e).toContainText('Save and confirm needs these fixed first:');
  await box.fill(JSON.stringify({ ...away, enabled: false, request: { redirect: `${rig.other}/api/echo` } }, null, 2));
  await expect(button).toBeEnabled();
  // The saved mock keeps its rule and its confirmation until the draft is saved.
  expect(await redirects(worker)).toEqual([`${rig.two}/api/echo?moved=1`]);
  await button.click();
  await expect.poll(() => redirects(worker), { timeout: 1000 }).toEqual([`${rig.other}/api/echo`]);
  expect(await confirmed(worker)).toEqual([`away|${rig.other}`]);
  expect((await mocks(worker))[0]).toMatchObject({ enabled: true, request: { redirect: `${rig.other}/api/echo` } });
  await expect(unsaved(p)).toBeHidden();
  await expect(e.getByText('This mock changed elsewhere')).toHaveCount(0);
});

test('A1 (R-1): a confirmed unknown destination is held again when `with` changes, by a JSON edit or an import', async ({ context, worker, rig }) => {
  const rep = (to: string) => ({ id: 'm1', name: 'Rep', enabled: true, match: { url: { type: 'contains', value: '/api/rep' } }, request: { replaceUrl: { find: 'rep', with: to } } });
  await open(context, worker, rig, [rep('echo')]);
  const p = await panelFor(context, worker, rig.url + '/');
  const count = async () => (await rules(worker)).length;
  await expect(p.getByRole('button', { name: 'Confirm an unknown site for mock Rep' }).first()).toBeVisible();
  expect(await count()).toBe(0);
  await p.getByRole('button', { name: 'Confirm an unknown site for mock Rep' }).first().click();
  await expect.poll(count).toBeGreaterThan(0);
  expect(await confirmed(worker)).toEqual([expect.stringMatching(/^m1\|unknown:[0-9a-f]{64}$/)]);
  // A JSON edit of `with`, saved: no rule until confirmed again.
  await p.getByRole('button', { name: 'Open Rep' }).click();
  const e = p.getByRole('region', { name: 'Mock editor' });
  await editorMenu(p, 'Edit as JSON');
  await e.getByLabel('Mock as JSON').fill(JSON.stringify(rep('evil'), null, 2));
  await expect(e.getByRole('button', { name: 'Save and confirm an unknown site for mock Rep' })).toBeVisible();
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(count).toBe(0);
  await p.getByRole('button', { name: 'Back to the list' }).click();
  // Confirm that one, then an import changes `with` again: off and held.
  await p.getByRole('button', { name: 'Confirm an unknown site for mock Rep' }).first().click();
  await expect.poll(count).toBeGreaterThan(0);
  await p.getByRole('tab', { name: 'Import' }).click();
  await p.getByLabel('Import a file (.har, .json, .yaml, .yml)').setInputFiles({ name: 'in.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file([rep('worse')]))) });
  await p.getByRole('combobox', { name: 'Choice for mock Rep' }).selectOption('replace');
  await expect(p.getByRole('heading', { name: 'Preview' }).locator('..')).not.toContainText('(Confirmed)');
  await p.getByRole('button', { name: /^Confirm import \(1 mock will wait/ }).click();
  await expect.poll(async () => (await mocks(worker))[0]!.enabled).toBe(false);
  await expect.poll(count).toBe(0);
  await worker.evaluate(() => chrome.storage.local.set({ 'stubstage:data': { ...{ version: 1, scenes: [] }, mocks: [{ id: 'm1', name: 'Rep', enabled: true, match: { url: { type: 'contains', value: '/api/rep' } }, request: { replaceUrl: { find: 'rep', with: 'worse' } } }] } }));
  await p.waitForTimeout(300);
  expect(await count()).toBe(0); // switched on by hand: still waits
});

test('#284 AC-1, AC-4, AC-7, AC-8: the Log and the editor show a confirmed header mock as confirmed, live, with no confirm button', async ({ context, worker, rig }) => {
  const cookie = { id: 'cookie', name: 'Cookie', enabled: true, match: { url: { type: 'exact', value: `${rig.url}/api/echo` } }, response: { headers: [{ op: 'set', name: 'Set-Cookie', value: 'a=1' }] } };
  const waiting = 'Warning: This mock changes sensitive headers (set-cookie), which can affect sign-in, cookies or browser protection. It will wait for your confirm before it changes requests.';
  const done = 'Warning: Changes set-cookie (Confirmed)';
  const page = await open(context, worker, rig, [cookie]);
  const p = await panelFor(context, worker, rig.url + '/');
  await page.evaluate((u) => fetch(`${u}/api/echo`), rig.url);
  await p.getByRole('tab', { name: 'Log' }).click();
  const row = p.getByRole('list', { name: 'Requests' }).getByRole('listitem');
  await expect(row).toHaveCount(1);
  const warning = row.locator('.warn');
  const head = row.getByRole('button').first();
  await expect(warning).toHaveText(waiting);
  await expect(head).toHaveAccessibleDescription(waiting);
  await expect(row.getByRole('button', { name: /confirm/i })).toHaveCount(0);
  // Take the stored key from the list's confirm button, clear it, then write it from elsewhere while the Log is open.
  await p.getByRole('tab', { name: 'Mocks' }).click();
  await p.getByRole('button', { name: 'Confirm the header changes for mock Cookie' }).first().click();
  await expect.poll(() => confirmed(worker)).toHaveLength(1);
  const stored = (await confirmed(worker)) as string[];
  await worker.evaluate(() => chrome.storage.local.remove('stubstage:confirmed'));
  await p.getByRole('tab', { name: 'Log' }).click();
  await expect(warning).toHaveText(waiting);
  await worker.evaluate((c) => chrome.storage.local.set({ 'stubstage:confirmed': c }), stored);
  await expect(warning).toHaveText(done);
  await expect(head).toHaveAccessibleDescription(done);
  await expect(row.getByRole('button', { name: /confirm/i })).toHaveCount(0);
  await p.getByRole('tab', { name: 'Mocks' }).click();
  await p.getByRole('button', { name: 'Open Cookie' }).click();
  await expect(p.getByRole('region', { name: 'Mock editor' }).locator('#editor-warn')).toHaveText(done);
});
