import type { BrowserContext, Request } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { file, stored, type Page, type Worker } from './fixtures';
import { expect } from '@playwright/test';
import { mock, cue, open, reply, test } from './rig';

// #28 chunk b: one import screen for every file type (AC-5 to AC-15).
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
async function importTab(context: BrowserContext, worker: Worker, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${base(worker)}?tab=${await tabOf(worker, url)}`);
  await page.getByRole('tab', { name: 'Import' }).click();
  return page;
}
type Saved = { mocks: { name: string; enabled: boolean }[]; scenes: { name: string }[] };
const data = async (worker: Worker) => ((await stored(worker)) as Saved | undefined) ?? { mocks: [], scenes: [] };
const allStorage = (worker: Worker) => worker.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));

const MARK = 'ONLY-IN-THE-IMPORTED-TEXT';
const API = `openapi: 3.1.0
info: { title: Shop API, version: 1.0.0, description: ${MARK} }
paths:
  /orders:
    get:
      responses:
        '200': { description: ok }
  /orders/{id}:
    get:
      responses:
        '200': { description: ok }
        '404': { description: missing }
  /payment:
    post:
      responses:
        '201': { description: ok }
`;
const BROKEN_API = 'openapi: 3.0.0\ninfo:\n  title: Broken\npaths:\n  /orders:\n\t  get:\n      responses: {}\n';
const har = (path = '/api/orders/1') =>
  JSON.stringify({
    log: {
      version: '1.2',
      creator: { name: 'WebInspector', version: '1' },
      entries: [
        {
          startedDateTime: '2026-12-01T10:00:00.000Z',
          request: { method: 'GET', url: `https://shop.test${path}`, httpVersion: 'HTTP/1.1', headers: [], cookies: [], queryString: [], headersSize: -1, bodySize: 0 },
          response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], cookies: [], content: { size: 10, mimeType: 'application/json', text: `{"note":"${MARK}"}` }, redirectURL: '', headersSize: -1, bodySize: -1 },
          cache: {},
          timings: { send: 0, wait: 1, receive: 0 },
          time: 1,
        },
      ],
    },
  });
const STUB = file([mock('in', '/api/in', { name: 'From a file', ...cue(reply({ json: { note: MARK } })) })]);

const importer = (p: Page) => p.getByRole('region', { name: 'Import a file' });
const input = (p: Page) => p.getByLabel('Import a file (.har, .json, .yaml, .yml)');
const card = (p: Page) => importer(p).locator('.file-card');
const dropArea = (p: Page) => importer(p).getByRole('group', { name: 'Drop a HAR, OpenAPI, AsyncAPI or Stubstage file' });
async function choose(p: Page, name: string, text: string | Buffer) {
  await input(p).setInputFiles({ name, mimeType: 'application/octet-stream', buffer: typeof text === 'string' ? Buffer.from(text) : text });
}
/** ⌘V / Ctrl+V as the browser sends it: a paste event on the focused element (the body when nothing has focus). */
const clip = (p: Page, text: string) =>
  p.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
async function drop(p: Page, files: { name: string; text: string }[]) {
  const dt = await p.evaluateHandle((fs) => {
    const d = new DataTransfer();
    for (const f of fs) d.items.add(new File([f.text], f.name, { type: '' }));
    return d;
  }, files);
  await dropArea(p).dispatchEvent('dragover', { dataTransfer: dt });
  await expect(dropArea(p)).toHaveClass(/over/);
  await dropArea(p).dispatchEvent('drop', { dataTransfer: dt });
}

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
async function axe(page: Page, label: string) {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const result = await page.evaluate(() =>
      (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      }),
    );
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`), `${label} ${scheme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}
/** Nothing sticks out of the 420 px panel. */
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test.describe('AC-5: the empty state', () => {
  test('one drop area, the list, the note, paste; the old sections are gone; export below', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, [mock('a', '/api/a', cue(reply()))]);
    const p = await importTab(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 420, height: 860 });
    const s = importer(p);
    await expect(dropArea(p)).toBeVisible();
    await expect(dropArea(p).getByRole('button', { name: 'Choose file' })).toBeVisible();
    await expect(input(p)).toHaveAttribute('type', 'file');
    await expect(input(p)).toHaveAttribute('accept', '.har,.json,.yaml,.yml');
    await expect(s.getByRole('heading', { name: 'What you can import' })).toBeVisible();
    await expect(s.getByRole('list', { name: 'What you can import' }).getByRole('listitem')).toHaveText([
      /^HAR.*A network log saved from Chrome or Firefox$/,
      /^OpenAPI 3\.x or Swagger 2\.0.*JSON or YAML/,
      /^AsyncAPI\s*WebSocket messages and their shape$/,
      /^Stubstage file.*Mocks exported from Stubstage$/,
    ]);
    await expect(s.getByText('Files are read on this computer. Nothing is sent anywhere.')).toBeVisible();
    await expect(s.getByRole('button', { name: 'Paste file text' })).toBeVisible();
    await expect(s.getByText(/^Or press (⌘V|Ctrl\+V) anywhere in this tab\. Works for OpenAPI, AsyncAPI, HAR and Stubstage text\.$/)).toBeVisible();
    // the three old sections are gone
    for (const old of ['Share mocks', 'Import an API file', 'Import a network log', 'Import a mock file']) await expect(p.getByText(old, { exact: true })).toHaveCount(0);
    await expect(p.locator('input[type=file]')).toHaveCount(1);
    // export stays reachable, below the importer
    const exp = p.getByRole('region', { name: 'Export mocks' });
    await expect(exp.getByRole('link', { name: 'Export all' })).toBeVisible();
    await expect(exp.getByRole('link', { name: 'Export mock a' })).toBeVisible();
    expect((await exp.boundingBox())!.y).toBeGreaterThan((await s.getByRole('button', { name: 'Paste file text' }).boundingBox())!.y);
    expect(await noOverflow(p)).toBe(true);
    await axe(p, 'empty');
  });

  test('keyboard: Tab reaches Choose file, then Paste file text; Enter opens the chooser', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    await p.getByRole('tab', { name: 'Import' }).focus();
    await p.keyboard.press('Tab');
    await expect(dropArea(p).getByRole('button', { name: 'Choose file' })).toBeFocused();
    // Record the chooser opening in the page (and stop the native dialog), so Enter can't race Playwright's file-chooser interception.
    await p.locator('input[type=file]').evaluate((el) => {
      (window as unknown as { chose: number }).chose = 0;
      el.addEventListener('click', (e) => { e.preventDefault(); (window as unknown as { chose: number }).chose++; });
    });
    await p.keyboard.press('Enter');
    await expect.poll(() => p.evaluate(() => (window as unknown as { chose: number }).chose)).toBe(1);
    await p.locator('input[type=file]').setInputFiles({ name: 'api.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
    await expect(card(p)).toContainText('api.yaml');
    await importer(p).getByRole('button', { name: 'Remove file' }).click();
    // #92 AC-10: focus goes to the control that took the card's place, the drop area's button
    await expect(dropArea(p).getByRole('button', { name: 'Choose file' })).toBeFocused();
    await p.keyboard.press('Tab');
    await expect(importer(p).getByRole('button', { name: 'Paste file text' })).toBeFocused();
  });
});

test.describe('AC-6: the type comes from the content', () => {
  test('an API file named .har opens the endpoint picker; a HAR named .json the HAR picker; a Stubstage file named .yaml the preview', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await choose(p, 'odd.har', API);
    await expect(card(p)).toContainText('odd.har');
    await expect(card(p)).toContainText('OpenAPI 3.1 · YAML · 3 endpoints');
    await expect(s.getByRole('button', { name: 'Import 3 endpoints' })).toBeInViewport();
    await s.getByRole('button', { name: 'Remove file' }).click();
    await expect(dropArea(p)).toBeVisible();

    await choose(p, 'log.json', har());
    await expect(card(p)).toContainText(/log\.json.*HAR from Chrome · 1 request/);
    await expect(s.getByRole('checkbox', { name: 'GET /api/orders/1', exact: true })).toBeVisible();
    await s.getByRole('button', { name: 'Remove file' }).click();
    await expect(dropArea(p)).toBeVisible();

    await choose(p, 'mocks.yaml', JSON.stringify(STUB));
    await expect(card(p)).toContainText('mocks.yaml');
    await expect(card(p)).toContainText('Stubstage file · 1 mock · 0 scenes');
    await expect(s.getByRole('heading', { name: 'Preview' })).toBeVisible();
    await expect(s.getByRole('combobox', { name: 'Choice for mock From a file' })).toBeVisible();
    await s.getByRole('button', { name: 'Confirm import' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Imported: 1 added' })).toBeVisible();
    await expect(dropArea(p)).toBeVisible();
    expect((await data(worker)).mocks.map((m) => m.name)).toEqual(['From a file']);
  });

  test('the API and Stubstage flows stay open while another tab is shown', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await choose(p, 'api.yaml', API);
    await s.getByRole('checkbox', { name: 'POST /payment' }).uncheck();
    await p.getByRole('tab', { name: 'Mocks' }).click();
    await p.getByRole('tab', { name: 'Import' }).click();
    await expect(s.getByRole('checkbox', { name: 'POST /payment' })).not.toBeChecked();
    await expect(s.getByRole('button', { name: 'Import 2 endpoints' })).toBeEnabled();
    await s.getByRole('button', { name: 'Remove file' }).click();
    await choose(p, 'mocks.json', JSON.stringify(STUB));
    await p.getByRole('tab', { name: 'Log' }).click();
    await p.getByRole('tab', { name: 'Import' }).click();
    await expect(s.getByRole('heading', { name: 'Preview' })).toBeVisible();
    // export is hidden while a flow is open
    await expect(p.getByRole('region', { name: 'Export mocks' })).toHaveCount(0);
  });
});

test.describe('AC-7, AC-10: the paste view', () => {
  test('heading, focused box, a chip after typing stops, Clear and Read text', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 420, height: 860 });
    const s = importer(p);
    await s.getByRole('button', { name: 'Paste file text' }).click();
    await expect(s.getByRole('heading', { name: 'Paste file text' })).toBeVisible();
    const box = s.getByLabel('File text');
    await expect(box).toBeFocused();
    await expect(box).toHaveCSS('font-family', /Martian Mono/);
    await expect(s.getByRole('button', { name: 'Clear' })).toBeVisible();
    await expect(s.getByRole('button', { name: 'Read text' })).toBeDisabled();
    await box.fill(API);
    const chip = s.getByRole('status', { name: 'What the text looks like' });
    await expect(chip).toContainText('OpenAPI 3.1 · YAML');
    await expect(chip).toContainText('3 endpoints found');
    await expect(s.getByRole('button', { name: 'Read text' })).toBeInViewport();
    expect(await noOverflow(p)).toBe(true);
    await axe(p, 'paste');
    await s.getByRole('button', { name: 'Read text' }).click();
    await expect(card(p)).toContainText('Pasted text');
    await expect(card(p)).toContainText('OpenAPI 3.1 · YAML · 3 endpoints');
  });

  test('a fragment shows the error box with Clear and Choose a file instead; the text stays editable; nothing imported', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await s.getByRole('button', { name: 'Paste file text' }).click();
    const box = s.getByLabel('File text');
    await box.fill('Order:\n  type: object\n  required: [id, status]\n  properties:\n    id: { type: integer }\n');
    await expect(s.getByRole('status', { name: 'What the text looks like' })).toContainText('Part of an API file');
    await s.getByRole('button', { name: 'Read text' }).press('Enter');
    const alert = s.getByRole('alert');
    await expect(alert.locator('strong')).toHaveText('This is only part of an API file');
    // focus leaves the button, so a second Enter does not open the file chooser; export stays (no flow is open)
    await expect(box).toBeFocused();
    await expect(p.getByRole('region', { name: 'Export mocks' })).toBeVisible();
    await expect(alert).toContainText('It has a schema called Order, but no openapi line and no paths, so there are no endpoints to mock.');
    await expect(alert).toContainText('Copy the whole file. On docs pages, look for a Download or Copy OpenAPI button.');
    await expect(s.getByText('Text that is not an API file, a HAR or a Stubstage file is never imported, so nothing breaks your mocks.')).toBeVisible();
    await expect(s.getByText('Other things that go wrong')).toHaveCount(0);
    await expect(s.getByRole('button', { name: 'Clear' })).toBeVisible();
    const instead = s.getByRole('button', { name: 'Choose a file instead' });
    await expect(instead).toBeInViewport();
    await axe(p, 'paste bad');
    await expect(box).toBeEditable();
    // editing brings Read text back
    await box.fill(API);
    await expect(s.getByRole('alert')).toHaveCount(0);
    await expect(s.getByRole('button', { name: 'Read text' })).toBeEnabled();
    await box.fill('nothing: [');
    await s.getByRole('button', { name: 'Read text' }).click();
    await expect(s.getByRole('alert')).toContainText(/Line \d+/);
    await expect(s.getByRole('alert')).not.toContainText(/YAMLParseError|BAD_INDENT|\(file\)/);
    // Choose a file instead opens the chooser; the file is read as usual
    const chooser = p.waitForEvent('filechooser');
    await s.getByRole('button', { name: 'Choose a file instead' }).click();
    await (await chooser).setFiles({ name: 'api.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
    await expect(card(p)).toContainText('api.yaml');
    expect((await data(worker)).mocks).toEqual([]);
  });

  test('Clear goes back to the start', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await s.getByRole('button', { name: 'Paste file text' }).click();
    await s.getByLabel('File text').fill('hello');
    await s.getByRole('button', { name: 'Clear' }).click();
    await expect(dropArea(p)).toBeVisible();
    await expect(s.getByLabel('File text')).toHaveCount(0);
  });
});

test.describe('AC-8, AC-9: ⌘V anywhere in the tab', () => {
  test('reads at once; a text field keeps its paste', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await p.locator('body').click({ position: { x: 5, y: 600 } });
    await clip(p, API);
    await expect(card(p)).toContainText('Pasted text');
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(3);
    await s.getByRole('button', { name: 'Remove file' }).click();
    // inside the paste box the text is pasted as text, not read
    await s.getByRole('button', { name: 'Paste file text' }).click();
    await clip(p, 'openapi');
    await expect(card(p)).toHaveCount(0);
    await expect(s.getByLabel('File text')).toBeVisible();
  });

  test('pasted text over 1 MB is not put in the box: it shows as a Pasted text card', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await clip(p, 'hello world\n'.repeat(110_000));
    await expect(s.getByRole('alert').locator('strong')).toHaveText('Stubstage does not know this text');
    await expect(card(p)).toContainText(/Pasted text1\.3 MB/);
    await expect(s.getByLabel('File text')).toHaveCount(0);
    await s.getByRole('button', { name: 'Remove pasted text' }).click();
    await expect(dropArea(p)).toBeVisible();
  });

  test('pasted HAR text is read in the HAR worker', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    const started = p.waitForEvent('worker');
    await clip(p, har());
    await started;
    await expect(card(p)).toContainText(/Pasted text.*HAR from Chrome · 1 request/);
    await s.getByRole('checkbox', { name: 'GET /api/orders/1', exact: true }).check();
    await s.getByRole('button', { name: 'Import 1 request', exact: true }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Created 1 mock in the scene "Pasted text"' })).toBeVisible();
  });
});

test.describe('AC-11, AC-13: unreadable files', () => {
  test('a broken API file: card with size and type, the box with where, 3 lines, the help, and Choose another file', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 420, height: 860 });
    const s = importer(p);
    await choose(p, 'orders-api.yaml', BROKEN_API);
    await expect(card(p)).toContainText('orders-api.yaml');
    await expect(card(p)).toContainText(/\d+ B · looks like OpenAPI 3\.0/);
    const alert = s.getByRole('alert');
    await expect(alert.locator('strong')).toHaveText('This file could not be read');
    await expect(alert).toContainText(/^.*Line 6, column \d+ is not valid YAML/);
    const lines = s.getByRole('group', { name: 'The lines around the problem' }).locator('.ex-line');
    await expect(lines).toHaveCount(3);
    await expect(lines.nth(0)).toContainText('5');
    await expect(lines.nth(1)).toHaveClass(/bad/);
    await expect(lines.nth(1)).toContainText('→');
    await expect(lines.nth(1)).toContainText('Problem on this line');
    await expect(s.getByText('Other things that go wrong')).toBeVisible();
    const another = s.getByRole('button', { name: 'Choose another file' });
    await expect(another).toBeInViewport();
    expect(await noOverflow(p)).toBe(true);
    await axe(p, 'file error');
    const chooser = p.waitForEvent('filechooser');
    await another.click();
    await (await chooser).setFiles({ name: 'api.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
    await expect(card(p)).toContainText('OpenAPI 3.1 · YAML · 3 endpoints');
  });

  test('an empty file and a binary file give the plain empty and unknown errors', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await choose(p, 'empty.json', '');
    await expect(s.getByRole('alert').locator('strong')).toHaveText('There is nothing to read');
    await expect(s.getByRole('alert')).toContainText('The file is empty.');
    await s.getByRole('button', { name: 'Remove file' }).click();
    await choose(p, 'logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0xff, 0xfe, 0x00]));
    await expect(s.getByRole('alert').locator('strong')).toHaveText('Stubstage does not know this file');
    await expect(s.getByRole('alert')).toContainText('Not a file Stubstage knows: no openapi, swagger, asyncapi or log key at the top');
    await expect(card(p)).not.toContainText('looks like');
  });

  test('several files dropped: only the first is read, with a note', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    await drop(p, [
      { name: 'first.yaml', text: API },
      { name: 'second.har', text: har() },
    ]);
    await expect(card(p)).toContainText('first.yaml');
    await expect(importer(p).getByText('2 files were dropped. Only the first, first.yaml, is read. Drop one file at a time.')).toBeVisible();
    await expect(importer(p).getByRole('group').getByRole('checkbox')).toHaveCount(3);
  });

  test('a file over 10 MB that is not a HAR is too big for an API file', async ({ context, worker, rig }, info) => {
    const path = info.outputPath('huge.json');
    writeFileSync(path, `{"openapi":"3.0.0","info":{"title":"${'x'.repeat(11 * 1024 * 1024)}"},"paths":{}}`);
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await input(p).setInputFiles(path);
    await expect(s.getByRole('alert').locator('strong')).toHaveText('This file is too big', { timeout: 60_000 });
    await expect(s.getByRole('alert')).toContainText('It is larger than 10 MB, the most Stubstage reads for an API or Stubstage file.');
    await expect(card(p)).toContainText(/11\.0 MB · looks like OpenAPI 3\.0/);
  });
});

test.describe('AC-12: AsyncAPI', () => {
  // Issue 25: AsyncAPI files are read now. One with nothing to mock shows the reader's error, from a file and from text; nothing imported.
  test('a file and pasted text with no WebSocket channels say so in an alert; nothing imported', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await choose(p, 'events.yaml', 'asyncapi: 2.6.0\ninfo: { title: Events, version: 1.0.0 }\nchannels: {}\n');
    await expect(card(p)).toContainText('looks like AsyncAPI 2.6');
    await expect(s.getByRole('alert')).toContainText('No WebSocket channels in this file');
    await expect(s.getByText("can't be imported yet")).toHaveCount(0);
    await expect(s.getByRole('button', { name: 'Choose another file' })).toBeVisible();
    await s.getByRole('button', { name: 'Remove file' }).click();
    await clip(p, 'asyncapi: 3.0.0\nchannels: {}\n');
    await expect(s.getByRole('alert')).toContainText('No WebSocket channels in this file');
    await expect(s.getByLabel('File text')).toHaveValue('asyncapi: 3.0.0\nchannels: {}\n');
    await s.getByRole('button', { name: 'Clear' }).click();
    await expect(dropArea(p)).toBeVisible();
    expect((await data(worker)).mocks).toEqual([]);
  });
});

test.describe('AC-14: nothing leaves the computer', () => {
  test('detect, read, preview and import of every type send no request and store no file text', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const sent: string[] = [];
    const watch = (r: Request) => {
      if (!r.url().startsWith('chrome-extension://')) sent.push(r.url());
    };
    const p = await importTab(context, worker, rig.url + '/');
    context.on('request', watch);
    const s = importer(p);
    // OpenAPI from a file
    await choose(p, 'api.yaml', API);
    await s.getByRole('button', { name: 'Import 3 endpoints' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Created 3 mocks' })).toBeVisible();
    // HAR from pasted text
    await clip(p, har('/api/other'));
    await s.getByRole('button', { name: 'See the calls of GET /api/other' }).click();
    await s.getByRole('button', { name: 'Use this request' }).click();
    await s.getByRole('button', { name: 'Import 1 request', exact: true }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Created 1 mock' })).toBeVisible();
    // Stubstage file by paste
    await s.getByRole('button', { name: 'Paste file text' }).click();
    await s.getByLabel('File text').fill(JSON.stringify(STUB));
    await s.getByRole('button', { name: 'Read text' }).click();
    await s.getByRole('button', { name: 'Confirm import' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Imported: 1 added' })).toBeVisible();
    // errors too
    await clip(p, 'Order:\n  type: object\n');
    await expect(s.getByRole('alert')).toBeVisible();
    context.off('request', watch);
    expect(sent).toEqual([]);
    const all = await allStorage(worker);
    expect(all).not.toContain('openapi: 3.1.0');
    expect(all).not.toContain('"entries"');
    expect(all).not.toContain('Order:');
    // the HAR body is a mock body now (picked by the user); the API description is never stored
    expect((await data(worker)).mocks).toHaveLength(5);
  });
});

test.describe('saved mocks that cannot be used', () => {
  const block = (worker: Worker) => worker.evaluate(() => chrome.storage.local.set({ 'stubstage:data': { version: 99, mocks: [], scenes: [] } }));

  test('Choose another file and Choose a file instead are disabled', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const failed = await importTab(context, worker, rig.url + '/');
    await choose(failed, 'orders-api.yaml', BROKEN_API);
    await expect(importer(failed).getByRole('button', { name: 'Choose another file' })).toBeEnabled();
    const pasted = await importTab(context, worker, rig.url + '/');
    await importer(pasted).getByRole('button', { name: 'Paste file text' }).click();
    await importer(pasted).getByLabel('File text').fill('Order:\n  type: object\n');
    await importer(pasted).getByRole('button', { name: 'Read text' }).click();
    await expect(importer(pasted).getByRole('button', { name: 'Choose a file instead' })).toBeEnabled();
    await block(worker);
    await expect(importer(failed).getByRole('button', { name: 'Choose another file' })).toBeDisabled();
    await expect(importer(pasted).getByRole('button', { name: 'Choose a file instead' })).toBeDisabled();
  });

  test('an API file that cannot be saved says so, not that the file could not be read', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await choose(p, 'api.yaml', API);
    await expect(s.getByRole('button', { name: 'Import 3 endpoints' })).toBeVisible();
    await block(worker);
    await s.getByRole('button', { name: 'Import 3 endpoints' }).click();
    const alert = s.locator('.problem[role=alert]');
    await expect(alert.locator('strong')).toHaveText('The mocks could not be saved');
    await expect(alert).toContainText('The saved mocks cannot be used now, so nothing was created');
    await expect(alert).toContainText('Nothing was changed. Import again once this is fixed.');
    await expect(s.getByText('This file could not be read')).toHaveCount(0);
  });
});

test.describe('#92 AC-10: focus after Read text and Remove file', () => {
  /** Where focus is, for a keyboard user: 'ring' when it is on an element with :focus-visible and a real outline. */
  const ringed = (p: Page) =>
    p.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return 'body';
      const cs = getComputedStyle(el);
      return el.matches(':focus-visible') && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 ? 'ring' : `no ring on ${el.outerHTML.slice(0, 80)}`;
    });
  test('keyboard only: Read text -> the file heading; Remove file -> Choose file; never the body', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 420, height: 860 });
    const s = importer(p);
    await s.getByRole('button', { name: 'Paste file text' }).focus();
    await p.keyboard.press('Enter');
    await expect(s.getByLabel('File text')).toBeFocused();
    await p.keyboard.insertText(API);
    await s.getByRole('button', { name: 'Read text' }).focus();
    await p.keyboard.press('Enter');
    const title = card(p).getByRole('heading', { name: 'Pasted text' });
    await expect(title).toBeFocused();
    await expect(title).toHaveAttribute('tabindex', '-1');
    expect(await ringed(p)).toBe('ring');
    // the card name keeps its look
    await expect(title).toHaveCSS('font-size', '15px');
    await expect(title).toHaveCSS('font-weight', '700');
    await p.keyboard.press('Tab');
    await expect(card(p).getByRole('button', { name: 'Remove file' })).toBeFocused();
    await p.keyboard.press('Enter');
    await expect(dropArea(p).getByRole('button', { name: 'Choose file' })).toBeFocused();
    expect(await ringed(p)).toBe('ring');
    // a file read from the drop area: its card heading
    await choose(p, 'api.yaml', API);
    await expect(card(p).getByRole('heading', { name: 'api.yaml' })).toBeFocused();
    await card(p).getByRole('button', { name: 'Remove file' }).focus();
    await p.keyboard.press('Enter');
    await expect(dropArea(p).getByRole('button', { name: 'Choose file' })).toBeFocused();
    // a HAR and a Stubstage file: the same
    await choose(p, 'shop.har', har());
    await expect(card(p).getByRole('heading', { name: 'shop.har' })).toBeFocused();
    await card(p).getByRole('button', { name: 'Remove file' }).focus();
    await p.keyboard.press('Enter');
    await expect(dropArea(p).getByRole('button', { name: 'Choose file' })).toBeFocused();
    await choose(p, 'mocks.json', JSON.stringify(STUB));
    await expect(card(p).getByRole('heading', { name: 'mocks.json' })).toBeFocused();
    await card(p).getByRole('button', { name: 'Remove file' }).focus();
    await p.keyboard.press('Enter');
    await expect(dropArea(p).getByRole('button', { name: 'Choose file' })).toBeFocused();
    expect(await ringed(p)).toBe('ring');
  });
});
