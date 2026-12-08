import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { file, seed, stored, type Page, type Worker } from './fixtures';
import { expect } from '@playwright/test';
import { open, test } from './rig';

// #24 chunk b: an API file in the Import tab (AC-9 to AC-13). Since #28 it opens from the one import screen.
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
async function importTab(context: BrowserContext, worker: Worker, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${base(worker)}?tab=${await tabOf(worker, url)}`);
  await page.getByRole('tab', { name: 'Import' }).click();
  return page;
}
type Saved = { mocks: { name: string; enabled: boolean; sceneId?: string; match: { methods: string[]; url: { type: string; value: string } }; sequence: { cues: { status?: number; json?: unknown }[] } }[]; scenes: { id: string; name: string; enabled: boolean }[] };
const data = (worker: Worker) => stored(worker) as Promise<Saved>;

const API = `openapi: 3.1.0
info: { title: Pets API, version: 2.3.0 }
paths:
  /pets:
    get:
      tags: [pets]
      summary: List pets
      responses:
        '200': { description: ok, content: { application/json: { example: [{ id: 1 }] } } }
        '500': { description: boom }
  /pets/{id}:
    get:
      tags: [pets]
      operationId: getPet
      responses:
        '200': { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: integer } }, required: [id] } } } }
  /health:
    get:
      responses: {}
`;
const REMOTE = `openapi: 3.0.0
info: { title: Remote API, version: '1' }
paths:
  /r:
    get:
      responses:
        '200': { description: ok, content: { application/json: { schema: { $ref: 'https://remote.test/a.json#/Thing' } } } }
`;
const section = (p: Page) => p.getByRole('region', { name: 'Import a file' });
const FILE = 'Import a file (.har, .json, .yaml, .yml)';
const DROP = 'Drop a HAR, OpenAPI, AsyncAPI or Stubstage file';
type Section = ReturnType<typeof section>;
/** "Paste file text" opens the box (if it is not open yet), then the text is read. */
async function paste(s: Section, text: string) {
  const opener = s.getByRole('button', { name: 'Paste file text' });
  if (await opener.isVisible()) await opener.click();
  await s.getByLabel('File text').fill(text);
  await s.getByRole('button', { name: 'Read text' }).click();
}
const card = (s: Section) => s.locator('.file-card');
/** A drop of one file on a drop area, as a browser does it. */
async function drop(p: Page, area: ReturnType<Page['getByRole']>, name: string, text: string) {
  const dt = await p.evaluateHandle(([n, t]) => {
    const d = new DataTransfer();
    d.items.add(new File([t], n, { type: 'text/plain' }));
    return d;
  }, [name, text] as const);
  await area.dispatchEvent('dragenter', { dataTransfer: dt });
  await area.dispatchEvent('dragover', { dataTransfer: dt });
  await expect(area).toHaveClass(/over/);
  await area.dispatchEvent('drop', { dataTransfer: dt });
}

test.describe('AC-9, AC-10, AC-11: pick and create', () => {
  test('a file shows the card and picker; creating adds switched-off mocks in a new scene and changes nothing else', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [{ id: 'a', name: 'old', enabled: true, match: { methods: ['GET'], url: { type: 'exact', value: '/api/a' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } }]);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await expect(s.getByLabel(FILE)).toHaveAttribute('accept', '.har,.json,.yaml,.yml');
    await s.getByLabel(FILE).setInputFiles({ name: 'api.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
    // the file card: name, title and version, format and count
    await expect(card(s)).toContainText('api.yaml');
    await expect(card(s)).toContainText('Pets API 2.3.0');
    await expect(card(s)).toContainText('OpenAPI 3.1 · YAML · 3 endpoints');
    await expect(s.getByText("Each status becomes a cue. Bodies come from the file's examples, or a sample when there are none.")).toBeVisible();
    // grouped by first tag, untagged last; plain headings, no fieldsets
    await expect(s.getByRole('group').getByRole('heading', { level: 3 })).toHaveText(['pets', 'No tag']);
    await expect(s.locator('fieldset')).toHaveCount(0);
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(3);
    for (const c of await s.getByRole('group').getByRole('checkbox').all()) await expect(c).toBeChecked();
    // status chips on the same row: two on the list endpoint, none on the empty one
    await expect(s.getByRole('listitem').filter({ hasText: 'List pets' }).locator('.chip', { hasText: /^(200|500)$/ })).toHaveCount(2);
    await expect(s.getByRole('listitem').filter({ hasText: '/health' }).locator('.chip', { hasText: /^\d{3}$/ })).toHaveCount(0);
    const create = s.getByRole('button', { name: 'Import 3 endpoints' });
    await expect(create).toBeEnabled();
    await expect(create).toBeInViewport();
    // with "Check my mocks" off, as before #26: 0 endpoints cannot be imported
    await s.getByRole('checkbox', { name: 'Check my mocks against this file' }).uncheck();
    await s.getByRole('button', { name: 'Select none in pets' }).click();
    await expect(s.getByRole('button', { name: 'Import 1 endpoint', exact: true })).toBeEnabled();
    await s.getByRole('button', { name: 'Select none in No tag' }).click();
    await expect(s.getByRole('button', { name: 'Import 0 endpoints' })).toBeDisabled();
    await expect(s.getByRole('button', { name: 'Import 0 endpoints' })).toHaveAccessibleDescription('Pick at least one endpoint to import.');
    await s.getByRole('button', { name: 'Select all in pets' }).click();
    await s.getByRole('button', { name: 'Import 2 endpoints' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Created 2 mocks' })).toContainText('Pets API');
    // back to the start, with the drop area again
    await expect(card(s)).toHaveCount(0);
    await expect(s.getByRole('group', { name: DROP })).toBeVisible();
    const d = await data(worker);
    expect(d.mocks.map((m) => m.name)).toEqual(['old', 'List pets', 'getPet']);
    expect(d.mocks[0]!.enabled).toBe(true);
    const scene = d.scenes.find((x) => x.name === 'Pets API')!;
    expect(scene.enabled).toBe(true);
    expect(d.mocks.slice(1).map((m) => [m.enabled, m.sceneId, m.match.methods, m.match.url])).toEqual([
      [false, scene.id, ['GET'], { type: 'param', value: '/pets' }],
      [false, scene.id, ['GET'], { type: 'param', value: '/pets/:id' }],
    ]);
    expect(d.mocks[1]!.sequence.cues.map((c) => c.status)).toEqual([200, 500]);
    expect(d.mocks[1]!.sequence.cues[0]!.json).toEqual([{ id: 1 }]);
  });

  test('a row shows its name only when it differs from METHOD path', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await paste(s, API);
    await expect(s.getByRole('listitem').filter({ hasText: '/health' })).toHaveText('GET /health');
    await expect(s.getByRole('listitem').filter({ hasText: 'List pets' })).toHaveText(/^GET \/petsList pets/);
    await expect(s.getByRole('listitem').filter({ hasText: 'getPet' }).locator('.ep-name')).toHaveText('getPet');
  });

  test('"Select all" / "Select none" toggles every endpoint and its words follow the state', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await paste(s, API);
    await s.getByRole('checkbox', { name: 'Check my mocks against this file' }).uncheck();
    const all = s.getByRole('button', { name: 'Select none', exact: true });
    await all.click();
    for (const c of await s.getByRole('group').getByRole('checkbox').all()) await expect(c).not.toBeChecked();
    await expect(s.getByRole('button', { name: 'Import 0 endpoints' })).toBeDisabled();
    await s.getByRole('button', { name: 'Select all', exact: true }).click();
    for (const c of await s.getByRole('group').getByRole('checkbox').all()) await expect(c).toBeChecked();
    await s.getByRole('checkbox', { name: 'GET /health' }).uncheck();
    await expect(s.getByRole('button', { name: 'Select all', exact: true })).toBeVisible();
    await expect(s.getByRole('button', { name: 'Select all in No tag' })).toBeVisible();
    await expect(s.getByRole('button', { name: 'Select none in pets' })).toBeVisible();
  });

  test('the remove button on the card goes back to the start, nothing created', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await paste(s, API);
    await expect(card(s)).toContainText('Pasted text');
    await s.getByRole('button', { name: 'Remove file' }).click();
    await expect(card(s)).toHaveCount(0);
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(0);
    await expect(s.getByRole('button', { name: /^Import \d/ })).toHaveCount(0);
    await expect(s.getByRole('group', { name: DROP })).toBeVisible();
    await expect(s.getByRole('button', { name: 'Paste file text' })).toBeVisible();
    // #92 AC-10: focus goes to the control that took the card's place
    await expect(s.getByRole('group', { name: DROP }).getByRole('button', { name: 'Choose file' })).toBeFocused();
    expect((await data(worker))?.mocks ?? []).toEqual([]);
  });

  test('pasted text is read; a bad paste shows a plain alert, creates nothing and can be edited', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await paste(s, '{"openapi": "3.0.0", ');
    await expect(s.getByRole('alert')).toContainText('This text could not be read');
    await expect(s.getByRole('alert')).toContainText(/Line \d+, column \d+ is not valid JSON/);
    await expect(s.getByRole('button', { name: /^Import \d/ })).toHaveCount(0);
    // a schema fragment says it is only part of a file, what is missing and what to do
    await paste(s, 'Order:\n  type: object\n  properties:\n    status: { enum: [preparing, shipped] }\n');
    const alert = s.getByRole('alert');
    await expect(alert.locator('strong')).toHaveText('This is only part of an API file');
    await expect(alert).toContainText('no openapi line and no paths');
    await expect(alert).toContainText('Copy the whole file. On docs pages, look for a Download or Copy OpenAPI button.');
    await expect(alert).not.toContainText('(file)');
    await expect(alert.locator('li')).toHaveCount(0);
    // edit to valid text
    await paste(s, API);
    await expect(s.getByRole('alert')).toHaveCount(0);
    await expect(card(s)).toContainText('Pets API 2.3.0');
    expect((await data(worker))?.mocks ?? []).toEqual([]);
  });
});

test.describe('Design: drop areas, paste anywhere, selects', () => {
  test('dropping an API file on the drop area reads it', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await drop(p, s.getByRole('group', { name: DROP }), 'dropped.yaml', API);
    await expect(card(s)).toContainText('dropped.yaml');
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(3);
  });

  test('dropping a mock file on the same drop area opens the preview', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const incoming = { version: 1, scenes: [], mocks: [{ id: 'd', name: 'Dropped', enabled: true, match: { methods: ['GET'], url: { type: 'exact', value: '/d' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } }] };
    await drop(p, p.getByRole('group', { name: DROP }), 'mocks.json', JSON.stringify(incoming));
    await expect(p.getByRole('heading', { name: 'Preview' })).toBeVisible();
    await expect(p.getByRole('listitem').filter({ hasText: 'Dropped' })).toBeVisible();
  });

  test('"Choose file" opens the real file input', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    const chooser = p.waitForEvent('filechooser');
    await s.getByRole('button', { name: 'Choose file' }).click();
    await (await chooser).setFiles({ name: 'chosen.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
    await expect(card(s)).toContainText('chosen.yaml');
  });

  test('pasting file text while the import has focus reads it', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await expect(s.getByText(/^Or press (⌘V|Ctrl\+V) anywhere in this tab\./)).toBeVisible();
    await s.getByRole('button', { name: 'Paste file text' }).focus();
    await p.evaluate((t) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', t);
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, API);
    await expect(card(s)).toContainText('Pasted text');
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(3);
  });

  test('every select has one chevron at the right, room for it, and the input height, light and dark', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    await p.getByRole('tab', { name: 'Log' }).click();
    const look = () =>
      p.evaluate(() =>
        [...document.querySelectorAll('select')].map((el) => {
          const c = getComputedStyle(el);
          return { appearance: c.appearance, image: c.backgroundImage, right: parseFloat(c.paddingRight), height: el.getBoundingClientRect().height, radius: c.borderRadius };
        }),
      );
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme });
      const got = await look();
      expect(got.length).toBeGreaterThan(1);
      for (const g of got) {
        expect(g.appearance).toBe('none');
        expect(g.image).toContain(scheme === 'light' ? '35102c' : 'fff1ec');
        expect(g.right).toBeGreaterThanOrEqual(32);
        expect(g.height).toBeGreaterThanOrEqual(44);
        expect(g.radius).toBe('8px');
      }
    }
  });
});

test.describe('AC-13: broken files', () => {
  test('a broken file shows the alert, then another file can be picked', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    const input = s.getByLabel(FILE);
    await input.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('') });
    await expect(s.getByRole('alert')).toContainText('There is nothing to read');
    await expect(s.getByRole('alert')).toContainText('The file is empty.');
    await input.setInputFiles({ name: 'bad.yaml', mimeType: 'text/yaml', buffer: Buffer.from('openapi: 3.0.0\ninfo: {}\npaths: {}\n') });
    await expect(s.getByRole('alert')).toContainText('There are no endpoints in this file');
    await expect(s.getByRole('alert')).not.toContainText('(file)');
    await input.setInputFiles({ name: 'ok.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
    await expect(s.getByRole('alert')).toHaveCount(0);
    await expect(card(s)).toContainText('Pets API 2.3.0');
    expect((await data(worker))?.mocks ?? []).toEqual([]);
  });

  test('the file input is cleared after reading, so the same file can be chosen again', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    const input = s.getByLabel(FILE);
    await input.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('') });
    await expect(s.getByRole('alert')).toContainText('There is nothing to read');
    await expect(input).toHaveValue('');
    expect(await input.evaluate((el: HTMLInputElement) => el.files?.length)).toBe(0);
  });
});

test.describe('AC-12: remote refs', () => {
  test('nothing is fetched before "Load them"; Skip goes to the picker', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const asked: string[] = [];
    await context.route('https://remote.test/**', (r) => (asked.push(r.request().url()), r.fulfill({ status: 200, contentType: 'application/json', body: '{}' })));
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await paste(s, REMOTE);
    await expect(s.getByRole('listitem').filter({ hasText: 'https://remote.test/a.json' })).toBeVisible();
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(0);
    // the warning: how many files, what loading tells them, and what skipping costs
    const box = s.getByRole('group', { name: 'This file points to a file on another site' });
    await expect(box).toHaveClass(/bad/);
    await expect(box).toContainText('Loading tells these sites your IP address.');
    await expect(s.getByRole('heading', { name: 'If you skip them' })).toBeVisible();
    await expect(s.getByRole('list', { name: 'If you skip them' }).getByRole('listitem')).toHaveText(['GET /rUses a.json']);
    // footer: Skip left (secondary), Load right (primary), in view
    const skip = s.getByRole('button', { name: 'Skip them' });
    const load = s.getByRole('button', { name: 'Load them' });
    await expect(skip).toBeInViewport();
    await expect(skip).toHaveClass(/secondary/);
    expect((await skip.boundingBox())!.x).toBeLessThan((await load.boundingBox())!.x);
    expect(asked).toEqual([]);
    await skip.click();
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(1);
    expect(asked).toEqual([]);
  });

  test('Load fetches each URL once without cookies; a failure is listed and skipped', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const asked: { url: string; cookie: string | undefined }[] = [];
    await context.route('https://remote.test/**', (r) => {
      asked.push({ url: r.request().url(), cookie: r.request().headers()['cookie'] });
      return r.fulfill({ status: 404, body: 'no', headers: { 'access-control-allow-origin': '*' } });
    });
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await paste(s, REMOTE);
    await s.getByRole('button', { name: 'Load them' }).click();
    await expect(s.getByText('These could not be loaded and are skipped')).toBeVisible();
    await expect(s.getByText('The server answered with 404')).toBeVisible();
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(1);
    expect(asked.map((a) => a.url)).toEqual(['https://remote.test/a.json']);
    expect(asked[0]!.cookie).toBeUndefined();
  });

  test('a loaded file fills the body', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    await context.route('https://remote.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ Thing: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'], example: { n: 7 } } }) }));
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await paste(s, REMOTE);
    await s.getByRole('button', { name: 'Load them' }).click();
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(1);
    await expect(s.getByText('could not be loaded')).toHaveCount(0);
    await s.getByRole('button', { name: 'Import 1 endpoint' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Created 1 mock' })).toBeVisible();
    expect((await data(worker)).mocks[0]!.sequence.cues[0]!.json).toEqual({ n: 7 });
  });

  test('a failed Load shows the alert and no old picker beside it', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    await context.route('https://remote.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' }));
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await paste(s, REMOTE);
    await s.getByRole('button', { name: 'Load them' }).click();
    await expect(s.getByRole('alert')).toContainText('does not exist');
    await expect(s.getByRole('group').getByRole('checkbox')).toHaveCount(0);
    await expect(s.getByRole('button', { name: /^Import \d/ })).toHaveCount(0);
    expect((await data(worker))?.mocks ?? []).toEqual([]);
  });
});

// #92 r2: import picker polish (AC-9 path wrap, AC-10 focus after Skip/Load, AC-11 scene names).
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const five = `responses: { '200': { description: a }, '201': { description: b }, '400': { description: c }, '404': { description: d }, '500': { description: e } }`;
const LONG_SEGMENT = 'averyveryveryveryveryveryveryveryveryveryverylongsegmentthatcannotfitonone';
const LONG = `openapi: 3.1.0
info: { title: Long API, version: '1' }
paths:
  /api/v1/organizations/{organizationId}/projects/{projectId}/members:
    get: { ${five} }
  /api/products:
    get: { ${five} }
  /api/lab/reset-everything-for-the-sandbox/{sandboxId}/now:
    post: { ${five} }
  /api/x:
    get: { responses: { '200': { description: ok } } }
  /api/${LONG_SEGMENT}/x:
    get: { ${five} }
`;
/** What a keyboard user sees: focus on the element, matched by :focus-visible with a real outline. */
const ringed = (p: Page) =>
  p.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return 'body';
    const cs = getComputedStyle(el);
    return el.matches(':focus-visible') && cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 ? 'ring' : `no ring on ${el.outerHTML.slice(0, 80)}`;
  });

test.describe('#92 AC-9: long paths at 420 px', () => {
  test('paths break only after a slash, rows never scroll sideways, chips go below a path they do not fit beside', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    await p.setViewportSize({ width: 420, height: 900 });
    const s = section(p);
    await s.getByLabel(FILE).setInputFiles({ name: 'long.yaml', mimeType: 'text/yaml', buffer: Buffer.from(LONG) });
    const rows = s.locator('.pgroup label.ep');
    await expect(rows).toHaveCount(5);
    // Each rendered line of a path: the character it ends with (found from the box of every character).
    const lines = await s.locator('.pgroup .ep-path').evaluateAll((els) =>
      els.map((el) => {
        const ends: string[] = [];
        let top: number | undefined;
        let last = '';
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
          for (let i = 0; i < n.data.length; i++) {
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + 1);
            const box = r.getClientRects()[0];
            if (!box) continue;
            if (top !== undefined && box.top > top + box.height / 2) ends.push(last);
            top = box.top;
            last = n.data[i]!;
          }
        }
        ends.push(last);
        return { text: el.textContent ?? '', ends };
      }),
    );
    expect(lines.map((l) => l.text)).toEqual([
      'GET /api/v1/organizations/{organizationId}/projects/{projectId}/members',
      'GET /api/products',
      'POST /api/lab/reset-everything-for-the-sandbox/{sandboxId}/now',
      'GET /api/x',
      `GET /api/${LONG_SEGMENT}/x`,
    ]);
    for (const l of lines.slice(0, 4)) {
      expect(l.ends.slice(0, -1).every((c) => c === '/'), `${l.text}: ${l.ends.join(' ')}`).toBe(true);
      expect(l.ends.at(-1)).toBe(l.text.at(-1));
    }
    expect(lines[0]!.ends.length).toBeGreaterThan(1);
    expect(lines[2]!.ends.length).toBeGreaterThan(1);
    // a segment wider than the row may break inside, as a last resort
    expect(lines[4]!.ends.length).toBeGreaterThan(2);
    // no row scrolls sideways; nothing sticks out of the panel
    for (const r of await rows.all()) expect(await r.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    // chips: below a long path, beside a short one; always inside the row
    const box = async (i: number, sel: string) => (await rows.nth(i).locator(sel).boundingBox())!;
    for (const i of [0, 2, 4]) expect((await box(i, '.ep-chips')).y, `row ${i}`).toBeGreaterThanOrEqual((await box(i, '.ep-path')).y + (await box(i, '.ep-path')).height - 1);
    // the path always starts beside its checkbox, on the checkbox's line (review R-1)
    for (let i = 0; i < 5; i++) {
      const cb = (await rows.nth(i).getByRole('checkbox').boundingBox())!;
      const path = await box(i, '.ep-path');
      expect(path.x, `row ${i} path right of the checkbox`).toBeGreaterThanOrEqual(cb.x + cb.width);
      expect(path.y, `row ${i} path on the checkbox's line`).toBeLessThan(cb.y + cb.height);
    }
    const short = await box(3, '.ep-chips');
    const shortPath = await box(3, '.ep-path');
    expect(short.y).toBeLessThan(shortPath.y + shortPath.height);
    expect(short.x).toBeGreaterThan(shortPath.x + shortPath.width - 1);
    for (let i = 0; i < 5; i++) {
      const row = (await rows.nth(i).boundingBox())!;
      const chips = await box(i, '.ep-chips');
      expect(chips.x + chips.width).toBeLessThanOrEqual(row.x + row.width + 1);
      expect(chips.y + chips.height).toBeLessThanOrEqual(row.y + row.height + 1);
    }
  });
});

test.describe('#92 AC-10: focus after Skip them / Load them', () => {
  for (const how of ['Skip them', 'Load them'] as const) {
    test(`${how} with the keyboard: focus goes to the first endpoint, with a visible ring`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, []);
      await context.route('https://remote.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"Thing":{"type":"object"}}' }));
      const p = await importTab(context, worker, rig.url + '/');
      const s = section(p);
      await paste(s, REMOTE);
      await s.getByRole('button', { name: how }).focus();
      await p.keyboard.press('Enter');
      await expect(s.getByRole('group').getByRole('checkbox').first()).toBeFocused();
      expect(await ringed(p)).toBe('ring');
    });
  }
});

test.describe('#92 AC-11: an import never reuses a scene name', () => {
  test('the same API twice: "Pets API (2)", then "(3)"; mocks never go into the old scene; no landmark-unique', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, []);
    const old = { id: 'old', name: 'old', enabled: true, sceneId: 's1', match: { methods: ['GET'], url: { type: 'exact', value: '/api/old' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } };
    await seed(worker, file([old], [{ id: 's1', name: 'Pets API', enabled: true }]));
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    for (const [n, name] of [
      [1, 'Pets API (2)'],
      [2, 'Pets API (3)'],
    ] as const) {
      await s.getByLabel(FILE).setInputFiles({ name: 'api.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
      await s.getByRole('button', { name: 'Import 3 endpoints' }).click();
      await expect(s.getByRole('status').filter({ hasText: `Created 3 mocks in the scene "${name}"` })).toBeVisible();
      const d = await data(worker);
      expect(d.scenes.map((x) => x.name)).toEqual(['Pets API', 'Pets API (2)', 'Pets API (3)'].slice(0, n + 1));
      expect(d.mocks.filter((m) => m.sceneId === 's1').map((m) => m.name)).toEqual(['old']);
      expect(d.mocks.filter((m) => m.sceneId === d.scenes.at(-1)!.id)).toHaveLength(3);
    }
    await p.getByRole('tab', { name: 'Mocks' }).click();
    await expect(p.getByRole('button', { name: 'Open old', exact: true })).toBeVisible();
    const found = await p.evaluate(() =>
      (globalThis as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string }[] }> } }).axe.run(document, { runOnly: { type: 'rule', values: ['landmark-unique'] } }),
    );
    expect(found.violations.map((v) => v.id)).toEqual([]);
  });
});
