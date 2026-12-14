import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext, Locator } from '@playwright/test';
import { expect, type Page, type Worker } from './fixtures';
import { cue, mock, open, reply, test, type Rig } from './rig';

// #59: send feedback, feature requests and bug reports. The panel opens as a tab (`?tab=` names the tab it follows);
// `?github` shows the GitHub button in the test build (it is off until the repository is public).
const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const extensionId = (worker: Worker) => new URL(worker.url()).host;
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);

const SECRET = 'Bearer SECRET-123';
const secretMock = mock('Orders', '/api/orders', {
  match: { url: { type: 'contains', value: '/api/orders' }, headers: { authorization: { equals: SECRET } } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200, headers: { 'x-trace': 'TRACE-VALUE' }, json: { token: 'BODY-TOKEN', name: 'visible-name' } }] },
});
const other = mock('Other', '/api/other', cue(reply()));

/** Records every window.open (mailto is not opened: there is no mail app in the test browser). */
const SPY = `(() => {
  const real = window.open.bind(window);
  window.__opened = [];
  window.open = (url, target, features) => { window.__opened.push(String(url)); return String(url).startsWith('mailto:') ? null : real(url, target, features); };
})();`;
const opened = (p: Page) => p.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

async function panel(context: BrowserContext, worker: Worker, rig: Rig, mocks = [secretMock, other], extra = ''): Promise<{ p: Page; page: Page }> {
  const page = await open(context, worker, rig, mocks);
  const p = await context.newPage();
  await p.addInitScript({ content: SPY });
  await p.goto(`${base(worker)}?tab=${await tabOf(worker, rig.url + '/')}${extra}`);
  await expect(p.getByRole('tab', { name: 'Mocks' })).toBeVisible();
  return { p, page };
}
const form = (p: Page) => p.getByRole('region', { name: 'Send feedback' });
const bugButton = (p: Page) => p.getByRole('button', { name: 'Report a bug' });
const feedbackButton = (p: Page) => p.getByRole('button', { name: 'Feedback', exact: true });
const typeSelect = (p: Page) => form(p).getByLabel('Type', { exact: true });
const message = (p: Page) => form(p).getByLabel('Message', { exact: true });
const email = (p: Page) => form(p).getByRole('button', { name: 'Send by email' });
const download = (p: Page) => form(p).getByRole('link', { name: 'Download attachment' });
const mailLink = async (p: Page) => {
  await email(p).click();
  const all = await opened(p);
  return decodeURIComponent(all.at(-1)!);
};
const fileOf = (p: Page, link: Locator) => link.getAttribute('href').then((href) => p.evaluate(async (h) => (await fetch(h!)).text(), href));

/** Tabs forward from the top of the page until `target` has focus. */
async function reachByTab(p: Page, target: Locator) {
  await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < 80; i++) {
    await p.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error('not reachable by keyboard');
}

test('AC-1: the bug button is in the header and Feedback sits at the bottom on every tab, with an editor open or not; both keyboard reachable', async ({ context, worker, rig }) => {
  const { p } = await panel(context, worker, rig);
  for (const name of ['Mocks', 'Log', 'AI', 'Import']) {
    await p.getByRole('tab', { name }).click();
    await expect(bugButton(p), name).toBeVisible();
    await expect(feedbackButton(p), name).toBeVisible();
    expect(await bugButton(p).evaluate((b) => !!b.closest('header')), name).toBe(true);
    expect(((await bugButton(p).textContent()) ?? '').trim(), 'icon only').toBe('');
    const head = (await bugButton(p).boundingBox())!;
    const foot = (await feedbackButton(p).boundingBox())!;
    expect(foot.y, `${name}: Feedback below the header`).toBeGreaterThan(head.y + 100);
  }
  await p.getByRole('tab', { name: 'Mocks' }).click();
  await p.getByRole('button', { name: 'Open Orders' }).click();
  await expect(p.getByRole('region', { name: 'Mock editor' })).toBeVisible();
  await expect(bugButton(p)).toBeVisible();
  await expect(feedbackButton(p)).toBeVisible();
  await reachByTab(p, bugButton(p));
  await reachByTab(p, feedbackButton(p));
  await p.keyboard.press('Enter');
  await expect(form(p)).toBeVisible();
});

test('AC-2: the bug button opens a bug report, Feedback opens feedback; Back and Cancel return with the editor draft untouched', async ({ context, worker, rig }) => {
  const { p } = await panel(context, worker, rig);
  await p.getByRole('button', { name: 'Open Orders' }).click();
  const editor = p.getByRole('region', { name: 'Mock editor' });
  await editor.getByLabel('Name', { exact: true }).fill('Orders draft');

  await bugButton(p).click();
  await expect(form(p)).toBeVisible();
  await expect(typeSelect(p)).toHaveValue('bug');
  await expect(editor).toBeHidden();
  await form(p).getByRole('button', { name: 'Back' }).click();
  await expect(form(p)).toHaveCount(0);
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('Orders draft');
  await expect(bugButton(p)).toBeFocused();

  await feedbackButton(p).click();
  await expect(typeSelect(p)).toHaveValue('feedback');
  // The bug button while the form is open as another type switches it to Bug report; what is typed stays.
  await message(p).fill('typed before');
  await bugButton(p).click();
  await expect(typeSelect(p)).toHaveValue('bug');
  // (by role: once filled, the wrapping label's text holds the value too)
  await expect(form(p).getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('typed before');
  await form(p).getByRole('button', { name: 'Cancel' }).click();
  await expect(form(p)).toHaveCount(0);
  await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('Orders draft');
  await expect(feedbackButton(p)).toBeFocused();
});

test('AC-3, AC-4, AC-14: the fields; Send waits for a message; feature and steps only for bug reports', async ({ context, worker, rig }) => {
  const { p } = await panel(context, worker, rig);
  await feedbackButton(p).click();
  await expect(form(p).getByText('Nothing is sent by Stubstage. You review and send it yourself on GitHub or by email.')).toBeVisible();
  await expect(typeSelect(p).locator('option')).toHaveText(['Feature request', 'Bug report', 'Feedback']);
  await expect(form(p).getByLabel('Topic (optional)')).toBeVisible();
  await expect(email(p)).toBeDisabled();
  await expect(form(p).getByText('Write a message to send it')).toBeVisible();
  await message(p).fill('   ');
  await expect(email(p)).toBeDisabled();
  await message(p).fill('Hello there');
  await expect(email(p)).toBeEnabled();
  await expect(form(p).getByText('Write a message to send it')).toHaveCount(0);

  await expect(form(p).getByLabel('Feature that broke')).toHaveCount(0);
  await expect(form(p).getByLabel('Steps (optional)')).toHaveCount(0);
  await typeSelect(p).selectOption('bug');
  const feature = form(p).getByLabel('Feature that broke');
  await expect(feature.locator('option:not([value=""])')).toHaveText([
    'Matching', 'Sequences', 'Redirects and request changes', 'Streams (SSE/WebSocket)', 'Import', 'Record', 'AI', 'Request log', 'Popup', 'Settings', 'Other',
  ]);
  await feature.selectOption({ label: 'Sequences' });
  await form(p).getByLabel('Steps (optional)').fill('1. open the page');
  let mail = await mailLink(p);
  expect(mail).toContain('Feature that broke: Sequences');
  expect(mail).toContain('1. open the page');

  await typeSelect(p).selectOption('feature');
  await expect(form(p).getByLabel('Feature that broke')).toHaveCount(0);
  await expect(form(p).getByLabel('Steps (optional)')).toHaveCount(0);
  mail = await mailLink(p);
  expect(mail).not.toContain('Feature that broke');
  expect(mail).not.toContain('1. open the page');
  expect(mail).toContain('Type: Feature request');
});

test('AC-5, AC-6, AC-8, AC-11: parts are off by default, previewed in full, removable; values hidden unless shown; the file holds what is previewed', async ({ context, worker, rig }) => {
  const { p, page } = await panel(context, worker, rig);
  // A mock open in the editor is not preselected.
  await p.getByRole('button', { name: 'Open Orders' }).click();
  await bugButton(p).click();
  const picker = form(p).getByLabel('One mock', { exact: true });
  await expect(picker).toHaveValue('');
  const logBox = form(p).getByRole('checkbox', { name: /Recent request log/ });
  const envBox = form(p).getByRole('checkbox', { name: /Environment/ });
  await expect(logBox).toBeDisabled();
  await expect(form(p).getByText('No log entries for this tab')).toBeVisible();
  await expect(envBox).not.toBeChecked();
  await expect(download(p)).toHaveCount(0);
  await message(p).fill('It broke');
  let mail = await mailLink(p);
  expect(mail).not.toMatch(/Orders|Extension:|api\/orders/);

  // Mock: hidden by default, shown on request, hidden again.
  await picker.selectOption({ label: 'Orders' });
  const preview = form(p).getByLabel('Mock to attach');
  await expect(preview).toHaveValue(/\[hidden\]/);
  const hidden = await preview.inputValue();
  expect(hidden).not.toContain('SECRET-123');
  expect(hidden).not.toContain('TRACE-VALUE');
  expect(hidden).not.toContain('BODY-TOKEN');
  expect(hidden).toContain('visible-name');
  expect(hidden).toContain('"authorization"');
  expect(JSON.parse(await fileOf(p, download(p))).mock).toEqual(JSON.parse(hidden));
  expect(await download(p).getAttribute('download')).toMatch(/^stubstage-feedback-\d{8}-\d{4}\.json$/);
  await expect(form(p).getByText('Attach this file to the issue or email.')).toBeVisible();
  const show = form(p).getByRole('checkbox', { name: 'Show hidden values' });
  await expect(show).not.toBeChecked();
  await show.check();
  await expect(preview).toHaveValue(/SECRET-123/);
  expect(await fileOf(p, download(p))).toContain('SECRET-123');
  await show.uncheck();
  await expect(preview).not.toHaveValue(/SECRET-123/);
  expect(await fileOf(p, download(p))).not.toContain('SECRET-123');
  mail = await mailLink(p);
  expect(mail).not.toMatch(/Orders|SECRET|hidden/);
  await form(p).getByRole('button', { name: 'Remove mock' }).click();
  await expect(preview).toHaveCount(0);
  await expect(picker).toHaveValue('');
  await expect(download(p)).toHaveCount(0);

  // Log: available once the tab made a request; the stored entries, as they are.
  await form(p).getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => fetch('/api/orders?token=abc'));
  const tab = await tabOf(worker, rig.url + '/');
  await expect.poll(() => worker.evaluate(async (k) => ((await chrome.storage.session.get(k))[k] as { entries: unknown[] } | undefined)?.entries.length ?? 0, `stubstage:log:${tab}`)).toBeGreaterThan(0);
  const stored = await worker.evaluate(async (k) => (await chrome.storage.session.get(k))[k] as { entries: { url: string }[] }, `stubstage:log:${tab}`);
  await bugButton(p).click();
  await expect(form(p).getByLabel('One mock', { exact: true })).toHaveValue('');
  await form(p).getByRole('checkbox', { name: /Recent request log/ }).click();
  const logPreview = form(p).getByLabel('Request log to attach');
  expect(JSON.parse(await logPreview.inputValue())).toEqual(stored.entries.slice(-50));
  expect(await logPreview.inputValue()).toContain('token=***');
  await form(p).getByRole('checkbox', { name: /Environment/ }).click();
  const envPreview = form(p).getByLabel('Environment to attach');
  const version = await worker.evaluate(() => chrome.runtime.getManifest().version);
  expect(JSON.parse(await envPreview.inputValue())).toMatchObject({ extension: version, os: expect.any(String), browser: expect.stringMatching(/^Chrom/) });
  const fileData = JSON.parse(await fileOf(p, download(p)));
  expect(Object.keys(fileData).sort()).toEqual(['environment', 'log']);
  await message(p).fill('With log');
  mail = await mailLink(p);
  expect(mail).toContain(`Extension: ${version}`);
  expect(mail).not.toContain('api/orders');
  await form(p).getByRole('button', { name: 'Remove request log' }).click();
  await expect(logPreview).toHaveCount(0);
  await form(p).getByRole('button', { name: 'Remove environment' }).click();
  await expect(envPreview).toHaveCount(0);
  await expect(download(p)).toHaveCount(0);

  // Show hidden values is off again each time the form opens; other types offer only the environment.
  await form(p).getByLabel('One mock', { exact: true }).selectOption({ label: 'Orders' });
  await form(p).getByRole('checkbox', { name: 'Show hidden values' }).check();
  await form(p).getByRole('button', { name: 'Back' }).click();
  await bugButton(p).click();
  await form(p).getByLabel('One mock', { exact: true }).selectOption({ label: 'Orders' });
  await expect(form(p).getByRole('checkbox', { name: 'Show hidden values' })).not.toBeChecked();
  await typeSelect(p).selectOption('feedback');
  await expect(form(p).getByLabel('One mock', { exact: true })).toHaveCount(0);
  await expect(form(p).getByLabel('Mock to attach')).toHaveCount(0);
  await expect(form(p).getByRole('checkbox', { name: /Recent request log/ })).toHaveCount(0);
  await expect(form(p).getByRole('checkbox', { name: /Environment/ })).toBeVisible();
  await expect(download(p)).toHaveCount(0);
});

test('AC-10, AC-11: a message too long for a link is cut with a note, and the full text goes in the attachment', async ({ context, worker, rig }) => {
  const { p } = await panel(context, worker, rig);
  await bugButton(p).click();
  const long = 'This is a long report. '.repeat(200);
  await message(p).fill(long);
  await form(p).getByLabel('Steps (optional)').fill('step one');
  const mail = await mailLink(p);
  expect(mail).toContain('(cut: see attached file)');
  const raw = (await opened(p)).at(-1)!;
  expect(/body=([^&]*)/.exec(raw)![1]!.length).toBeLessThanOrEqual(1800);
  await expect(download(p)).toBeVisible();
  expect(JSON.parse(await fileOf(p, download(p)))).toEqual({ message: long.trim(), steps: 'step one' });
});

test('AC-12, AC-13: only email by default; GitHub opens a prefilled issue in a new tab; no request leaves the panel', async ({ context, worker, rig }) => {
  const plain = await panel(context, worker, rig);
  await bugButton(plain.p).click();
  await expect(form(plain.p).getByRole('button', { name: 'Open GitHub issue' })).toHaveCount(0);
  await expect(email(plain.p)).toBeVisible();

  await context.route('https://github.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>issue' }));
  const p = await context.newPage();
  await p.addInitScript({ content: SPY });
  await p.goto(`${base(worker)}?tab=${await tabOf(worker, rig.url + '/')}&github`);
  await bugButton(p).click();
  await form(p).getByLabel('Topic (optional)').fill('Cue skipped');
  await message(p).fill('Second cue never plays');
  await form(p).getByLabel('One mock', { exact: true }).selectOption({ label: 'Orders' });
  const requests: string[] = [];
  p.on('request', (r) => void requests.push(`${r.resourceType()} ${r.url()}`));
  const tabOpened = context.waitForEvent('page');
  await form(p).getByRole('button', { name: 'Open GitHub issue' }).click();
  const issue = await tabOpened;
  const url = new URL(issue.url());
  expect(url.origin + url.pathname).toBe('https://github.com/pkawula/stubstage/issues/new');
  expect(url.searchParams.get('template')).toBe('bug.yml');
  expect(url.searchParams.get('title')).toBe('Cue skipped');
  expect(url.searchParams.get('message')).toBe('Second cue never plays');
  expect(issue.url()).not.toMatch(/Orders|SECRET|hidden/);
  const mail = await mailLink(p);
  expect(mail.startsWith('mailto:hello@stubstage.com?subject=')).toBe(true);
  expect(mail).toContain('Second cue never plays');
  expect(requests.filter((r) => /^(fetch|xhr) /.test(r))).toEqual([]);
  expect(requests.filter((r) => !r.includes(`chrome-extension://${extensionId(worker)}/`))).toEqual([]);
});

test('AC-17: axe finds nothing on the form with every part picked, light and dark', async ({ context, worker, rig }) => {
  await context.addInitScript({ content: AXE });
  const { p, page } = await panel(context, worker, rig);
  await page.evaluate(() => fetch('/api/orders'));
  const tab = await tabOf(worker, rig.url + '/');
  await expect.poll(() => worker.evaluate(async (k) => ((await chrome.storage.session.get(k))[k] as { entries: unknown[] } | undefined)?.entries.length ?? 0, `stubstage:log:${tab}`)).toBeGreaterThan(0);
  for (const start of ['bug', 'empty'] as const) {
    await bugButton(p).click();
    if (start === 'bug') {
      await form(p).getByLabel('One mock', { exact: true }).selectOption({ label: 'Orders' });
      await form(p).getByRole('checkbox', { name: /Recent request log/ }).click();
      await form(p).getByRole('checkbox', { name: /Environment/ }).click();
      await message(p).fill('x');
    }
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme });
      const result = await p.evaluate(() =>
        (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
        }),
      );
      expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), `${start} ${scheme}`).toEqual([]);
    }
    await form(p).getByRole('button', { name: 'Cancel' }).click();
  }
});

// AC-13: `?github` is read in the test build only; the production side panel has no such check, so GitHub stays off there.
test('AC-13: the production build ignores ?github (the check is in the test build only)', () => {
  const HAS_GITHUB = /\.has\([`'"]github[`'"]\)/;
  const panelCode = (build: string) => {
    const dir = new URL(`../.output/${build}/chunks/`, import.meta.url);
    return readdirSync(dir)
      .filter((f) => f.startsWith('sidepanel') && f.endsWith('.js'))
      .map((f) => readFileSync(new URL(f, dir), 'utf8'))
      .join('\n');
  };
  expect(panelCode('chrome-mv3-e2e')).toMatch(HAS_GITHUB);
  expect(panelCode('chrome-mv3')).not.toMatch(HAS_GITHUB);
});
