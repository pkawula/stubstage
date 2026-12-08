import type { BrowserContext } from '@playwright/test';
import { stored, type Page, type Worker } from './fixtures';
import { expect } from '@playwright/test';
import { open, test } from './rig';

// #24 chunk b: the "Import an API file" section of the Import tab (AC-9 to AC-13).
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
const section = (p: Page) => p.getByRole('region', { name: 'Import an API file' });

test.describe('AC-9, AC-10, AC-11: pick and create', () => {
  test('a file shows the picker; creating adds switched-off mocks in a new scene and changes nothing else', async ({ context, worker, rig }) => {
    await open(context, worker, rig, [{ id: 'a', name: 'old', enabled: true, match: { methods: ['GET'], url: { type: 'exact', value: '/api/a' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200 }] } }]);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await expect(s.getByLabel('API file (.json, .yaml, .yml)')).toHaveAttribute('accept', '.json,.yaml,.yml');
    await s.getByLabel('API file (.json, .yaml, .yml)').setInputFiles({ name: 'api.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
    await expect(s.getByText('Pets API 2.3.0, OpenAPI 3.1, YAML')).toBeVisible();
    await expect(s.getByText("Each status becomes a cue. Bodies come from the file's examples, or a sample when there are none.")).toBeVisible();
    // grouped by first tag, untagged last
    await expect(s.locator('legend')).toHaveText(['pets', 'No tag']);
    await expect(s.getByRole('checkbox')).toHaveCount(3);
    for (const c of await s.getByRole('checkbox').all()) await expect(c).toBeChecked();
    // status chips: two on the list endpoint, none on the empty one
    await expect(s.getByRole('listitem').filter({ hasText: 'List pets' }).locator('.chip', { hasText: /^(200|500)$/ })).toHaveCount(2);
    await expect(s.getByRole('listitem').filter({ hasText: '/health' }).locator('.chip', { hasText: /^\d{3}$/ })).toHaveCount(0);
    await expect(s.getByRole('button', { name: 'Create 3 mocks' })).toBeEnabled();
    await s.getByRole('button', { name: 'Select none in pets' }).click();
    await expect(s.getByRole('button', { name: 'Create 1 mock' })).toBeEnabled();
    await s.getByRole('button', { name: 'Select none in No tag' }).click();
    await expect(s.getByRole('button', { name: 'Create 0 mocks' })).toBeDisabled();
    await s.getByRole('button', { name: 'Select all in pets' }).click();
    await s.getByRole('button', { name: 'Create 2 mocks' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Created 2 mocks' })).toContainText('Pets API');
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

  test('pasted text is read; a bad paste shows the alert, creates nothing and can be edited', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await s.getByLabel('Or paste the API description').fill('{"openapi": "3.0.0", ');
    await s.getByRole('button', { name: 'Read pasted text' }).click();
    await expect(s.getByRole('alert')).toContainText(/line \d/i);
    await expect(s.getByRole('button', { name: /^Create/ })).toHaveCount(0);
    // a schema fragment names what is missing
    await s.getByLabel('Or paste the API description').fill('{"type":"object"}');
    await s.getByRole('button', { name: 'Read pasted text' }).click();
    await expect(s.getByRole('alert')).toContainText("'openapi'");
    // edit to valid text
    await s.getByLabel('Or paste the API description').fill(API);
    await s.getByRole('button', { name: 'Read pasted text' }).click();
    await expect(s.getByRole('alert')).toHaveCount(0);
    await expect(s.getByText('Pets API 2.3.0, OpenAPI 3.1, YAML')).toBeVisible();
    expect((await data(worker))?.mocks ?? []).toEqual([]);
  });
});

test.describe('AC-13: broken files', () => {
  test('a broken file shows the alert, then another file can be picked', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    const input = s.getByLabel('API file (.json, .yaml, .yml)');
    await input.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('') });
    await expect(s.getByRole('alert')).toContainText('Nothing to import');
    await input.setInputFiles({ name: 'ok.yaml', mimeType: 'text/yaml', buffer: Buffer.from(API) });
    await expect(s.getByRole('alert')).toHaveCount(0);
    await expect(s.getByText('Pets API 2.3.0, OpenAPI 3.1, YAML')).toBeVisible();
    expect((await data(worker))?.mocks ?? []).toEqual([]);
  });

  test('the file input is cleared after reading, so the same file can be chosen again', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    const input = s.getByLabel('API file (.json, .yaml, .yml)');
    await input.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('') });
    await expect(s.getByRole('alert')).toContainText('Nothing to import');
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
    await s.getByLabel('Or paste the API description').fill(REMOTE);
    await s.getByRole('button', { name: 'Read pasted text' }).click();
    await expect(s.getByRole('listitem').filter({ hasText: 'https://remote.test/a.json' })).toBeVisible();
    await expect(s.getByRole('checkbox')).toHaveCount(0);
    expect(asked).toEqual([]);
    await s.getByRole('button', { name: 'Skip them' }).click();
    await expect(s.getByRole('checkbox')).toHaveCount(1);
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
    await s.getByLabel('Or paste the API description').fill(REMOTE);
    await s.getByRole('button', { name: 'Read pasted text' }).click();
    await s.getByRole('button', { name: 'Load them' }).click();
    await expect(s.getByText('These could not be loaded and are skipped')).toBeVisible();
    await expect(s.getByText('The server answered with 404')).toBeVisible();
    await expect(s.getByRole('checkbox')).toHaveCount(1);
    expect(asked.map((a) => a.url)).toEqual(['https://remote.test/a.json']);
    expect(asked[0]!.cookie).toBeUndefined();
  });

  test('a loaded file fills the body', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    await context.route('https://remote.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ Thing: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'], example: { n: 7 } } }) }));
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await s.getByLabel('Or paste the API description').fill(REMOTE);
    await s.getByRole('button', { name: 'Read pasted text' }).click();
    await s.getByRole('button', { name: 'Load them' }).click();
    await expect(s.getByRole('checkbox')).toHaveCount(1);
    await expect(s.getByText('could not be loaded')).toHaveCount(0);
    await s.getByRole('button', { name: 'Create 1 mock' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Created 1 mock' })).toBeVisible();
    expect((await data(worker)).mocks[0]!.sequence.cues[0]!.json).toEqual({ n: 7 });
  });

  test('a failed Load shows the alert and no old picker beside it', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    await context.route('https://remote.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' }));
    const p = await importTab(context, worker, rig.url + '/');
    const s = section(p);
    await s.getByLabel('Or paste the API description').fill(REMOTE);
    await s.getByRole('button', { name: 'Read pasted text' }).click();
    await s.getByRole('button', { name: 'Load them' }).click();
    await expect(s.getByRole('alert')).toContainText('does not exist');
    await expect(s.getByRole('checkbox')).toHaveCount(0);
    await expect(s.getByRole('button', { name: /^Create/ })).toHaveCount(0);
    expect((await data(worker))?.mocks ?? []).toEqual([]);
  });
});
