import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { BrowserContext } from '@playwright/test';
import { expect, stored, type Page, type Worker } from './fixtures';
import { open, test } from './rig';

// Issue 25 chunks b and c: AsyncAPI files and OpenAPI 3.2 streams in the Import tab (AC-9 to AC-11), and stream steps checked
// against the kept files (AC-12 to AC-15).
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const API_KEY = 'stubstage:api';
const SHOTS = process.env.SHOTS;
const base = (worker: Worker) => worker.url().replace(/[^/]*$/, 'sidepanel.html');
const tabOf = (worker: Worker, url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))!.id!, url);
async function panel(context: BrowserContext, worker: Worker, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 420, height: 920 });
  await page.goto(`${base(worker)}?tab=${await tabOf(worker, url)}`);
  return page;
}
const importTab = async (context: BrowserContext, worker: Worker, url: string) => {
  const p = await panel(context, worker, url);
  await p.getByRole('tab', { name: 'Import' }).click();
  return p;
};
type Cue = { type: string; kind?: string; status?: number; format?: string; steps?: { do: string; text?: string; event?: string; reply?: { text: string } }[]; end?: string };
type Saved = { mocks: { id: string; name: string; enabled: boolean; sceneId?: string; match: { methods?: string[]; url: { type: string; value: string } }; sequence: { cues: Cue[] } }[]; scenes: { id: string; name: string }[] };
const data = async (worker: Worker) => ((await stored(worker)) as Saved | undefined) ?? { mocks: [], scenes: [] };
type Kept = { name: string; format: string; endpoints: unknown[]; channels?: { path: string; messages: { name: string }[] }[]; marks: unknown[]; asyncapi?: Kept };
const keptOf = (worker: Worker) => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], API_KEY) as Promise<Kept | undefined>;
const keep = (worker: Worker, value: unknown) => worker.evaluate(async ([k, v]) => chrome.storage.local.set({ [k as string]: v }), [API_KEY, value] as const);

const importer = (p: Page) => p.getByRole('region', { name: 'Import a file' });
const input = (p: Page) => p.getByLabel('Import a file (.har, .json, .yaml, .yml)');
const choose = (p: Page, name: string, text: string) => input(p).setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
const clip = (p: Page, text: string) =>
  p.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
const card = (p: Page) => importer(p).locator('.file-card');
const channel = (p: Page, title: string) => importer(p).getByRole('group', { name: title, exact: true });
const msg = (p: Page, title: string, name: string) => channel(p, title).getByRole('checkbox', { name: new RegExp(`^${name}\\b`) });
const apiCard = (p: Page, name: string) => p.getByRole('region', { name: `API file: ${name}` });
const row = (p: Page, name: string) => p.locator('li.mock').filter({ has: p.getByRole('button', { name: `Open ${name}`, exact: true }) });
const CHIPS = /^(Doesn't match|On purpose|Not in API file)$/;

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
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
/** Light and dark screenshots for the design comparison, when SHOTS names a folder. */
async function shots(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `${SHOTS}/${scheme}-${name}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

// The design's file: two channels on one wss server, a message the page sends.
const LIVE = `asyncapi: 3.0.0
info: { title: Live events, version: '1' }
servers:
  shop: { host: shop.test, protocol: wss }
channels:
  stock:
    address: /live
    title: Stock updates
    messages:
      stockChanged:
        payload: { type: object, required: [sku, stock], properties: { sku: { type: string }, stock: { type: integer, minimum: 0 } } }
        examples: [{ payload: { sku: A1, stock: 3 } }]
      soldOut:
        payload: { type: object, required: [sku, reason], properties: { sku: { type: string }, reason: { enum: [sold, recalled] } } }
        examples: [{ payload: { sku: A1, reason: sold } }]
      watchProduct:
        payload: { type: object, properties: { sku: { type: string } } }
  chat:
    address: /chat
    title: Chat
    messages:
      chatMessage: { payload: { type: object, required: [text], properties: { text: { type: string } } } }
      typing: { payload: { type: object, properties: { who: { type: string } } } }
operations:
  sendStock:
    action: send
    channel: { $ref: '#/channels/stock' }
    messages: [{ $ref: '#/channels/stock/messages/stockChanged' }, { $ref: '#/channels/stock/messages/soldOut' }]
  watch:
    action: receive
    channel: { $ref: '#/channels/stock' }
    messages: [{ $ref: '#/channels/stock/messages/watchProduct' }]
  sendChat: { action: send, channel: { $ref: '#/channels/chat' } }
`;
const AVRO = `asyncapi: 2.6.0
info: { title: Feed, version: '1' }
channels:
  /feed:
    subscribe:
      message:
        name: tick
        schemaFormat: application/vnd.apache.avro;version=1.9.0
        payload: { type: record, name: Tick, fields: [] }
        examples: [{ payload: { n: 1 } }]
`;
const STREAMS = `openapi: 3.2.0
info: { title: Live API, version: '1' }
paths:
  /api/events:
    get:
      responses:
        '200':
          description: events
          content:
            text/event-stream:
              itemSchema:
                type: object
                required: [data]
                properties:
                  event: { type: string }
                  data: { type: string, contentMediaType: application/json, contentSchema: { type: object, required: [n], properties: { n: { type: integer } } } }
              examples:
                two: { dataValue: [{ event: tick, data: '{"n":1}' }, { event: tick, data: '{"n":2}' }] }
  /api/rows:
    get:
      responses:
        '200':
          description: rows
          content:
            application/jsonl:
              itemSchema: { type: object, required: [id], properties: { id: { type: integer } } }
              examples:
                a: { value: { id: 1 } }
  /api/plain:
    get:
      responses:
        '200': { description: ok, content: { application/json: { schema: { type: object } } } }
`;

const CHANNELS = [
  { path: '/live', messages: [{ name: 'stockChanged', schema: { type: 'object', required: ['sku', 'stock'], properties: { sku: { type: 'string' }, stock: { type: 'integer', minimum: 0 } } } }, { name: 'soldOut', schema: { type: 'object', required: ['sku', 'reason'], properties: { sku: { type: 'string' }, reason: { enum: ['sold', 'recalled'] } } } }] },
  { path: '/chat', messages: [{ name: 'chatMessage', schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } } }] },
];
const ASYNC_KEPT = { name: 'live-events.yaml', format: 'AsyncAPI 3.0.0', updated: Date.now(), endpoints: [], channels: CHANNELS, notLoaded: 0, marks: [], newly: [] };
const OPEN_KEPT = { name: 'orders-api.yaml', format: 'OpenAPI 3.1', updated: Date.now(), endpoints: [{ method: 'GET', path: '/api/cart', responses: [{ status: 200, schema: { type: 'object', required: ['items'] } }] }], notLoaded: 0, marks: [], newly: [] };
const ws = (id: string, name: string, value: string, texts: string[], type = 'param') => ({
  id,
  name,
  enabled: true,
  match: { url: { type, value } },
  sequence: { pick: 'call', cues: [{ type: 'stream', kind: 'websocket', steps: texts.map((text) => ({ do: 'send', text })), end: 'never' }] },
});
const cart = { id: 'cart', name: 'Cart', enabled: true, match: { methods: ['GET'], url: { type: 'exact', value: '/api/cart' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: {} }] } };
const SOCKETS = [
  ws('good', 'Stock ok', '/live', ['{"sku":"A1","stock":2}', '{"sku":"A1","reason":"sold"}']),
  ws('bad', 'Stock bad', '/live', ['{"sku":"A1","stock":-1}']),
  ws('chat', 'Chat room', '/chat', ['{"text":"hi"}']),
  ws('lost', 'Old socket', '/gone', ['{}']),
  ws('loose', 'Any socket', '/live', ['{}'], 'contains'),
];

test.describe('AC-9, AC-10: the AsyncAPI picker', () => {
  test('the design: card, heading, channels, rows with chips, note, footer; default picks; keyboard; light + dark; 420 px', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    // the empty screen: AsyncAPI is a kind you can import now
    const kinds = s.getByRole('list', { name: 'What you can import' });
    await expect(kinds.getByRole('listitem').filter({ hasText: 'AsyncAPI' })).toHaveText(/^AsyncAPI\s*WebSocket messages and their shape$/);
    await expect(kinds.getByText('Not yet')).toHaveCount(0);
    await choose(p, 'live-events.yaml', LIVE);
    await expect(card(p)).toHaveText(/live-events\.yaml\s*Live events 1\s*AsyncAPI 3\.0 · YAML · 2 channels/);
    await expect(card(p).getByRole('button', { name: 'Remove file' })).toBeVisible();
    await expect(s.getByText('Pick messages to mock', { exact: true })).toBeVisible();
    await expect(channel(p, 'Stock updates').getByRole('heading', { name: 'Stock updates' })).toBeVisible();
    await expect(channel(p, 'Stock updates').locator('.mono')).toHaveText('wss://shop.test/live');
    await expect(channel(p, 'Chat').locator('.mono')).toHaveText('wss://shop.test/chat');
    await expect(channel(p, 'Stock updates').locator('label.ep')).toHaveText([/^stockChanged\s*Server sends$/, /^soldOut\s*Server sends$/, /^watchProduct\s*Page sends$/]);
    await expect(channel(p, 'Chat').locator('label.ep')).toHaveText([/^chatMessage\s*Server sends$/, /^typing\s*Server sends$/]);
    await expect(s.getByText('Shape not read')).toHaveCount(0);
    // AC-10: every "Server sends" row of the first channel, nothing else
    await expect(msg(p, 'Stock updates', 'stockChanged')).toBeChecked();
    await expect(msg(p, 'Stock updates', 'soldOut')).toBeChecked();
    await expect(msg(p, 'Stock updates', 'watchProduct')).not.toBeChecked();
    await expect(msg(p, 'Chat', 'chatMessage')).not.toBeChecked();
    await expect(msg(p, 'Chat', 'typing')).not.toBeChecked();
    await expect(s.getByText('Each message becomes a stream step. Steps you write later are checked against these shapes.')).toBeVisible();
    const go = s.getByRole('button', { name: 'Import 2 messages' });
    await expect(go).toBeEnabled();
    await axe(p, 'asyncapi picker');
    await fits(p);
    await shots(p, 'asyncapi-picker');
    // keyboard only: Tab to a row, Space toggles it
    await msg(p, 'Stock updates', 'soldOut').focus();
    await p.keyboard.press('Tab');
    await expect(msg(p, 'Stock updates', 'watchProduct')).toBeFocused();
    await p.keyboard.press('Space');
    await expect(msg(p, 'Stock updates', 'watchProduct')).toBeChecked();
    await expect(s.getByRole('button', { name: 'Import 3 messages' })).toBeVisible();
    await p.keyboard.press('Space');
    // 0 picked: disabled, with the reason
    for (const n of ['stockChanged', 'soldOut']) await msg(p, 'Stock updates', n).uncheck();
    const none = s.getByRole('button', { name: 'Import 0 messages' });
    await expect(none).toBeDisabled();
    await expect(none).toHaveAccessibleDescription('Pick at least one message to import.');
    await msg(p, 'Stock updates', 'stockChanged').check();
    await msg(p, 'Stock updates', 'soldOut').check();
    await s.getByRole('button', { name: 'Import 2 messages' }).click();
    // #24's done state
    await expect(s.getByRole('status').filter({ hasText: 'Created 1 mock in the scene "Live events", switched off.' })).toContainText('Mocks are now checked against live-events.yaml.');
    await expect(s.getByRole('group', { name: 'Drop a HAR, OpenAPI, AsyncAPI or Stubstage file' })).toBeVisible();
    const saved = await data(worker);
    expect(saved.scenes.map((x) => x.name)).toEqual(['Live events']);
    expect(saved.mocks).toHaveLength(1);
    const m = saved.mocks[0]!;
    expect(m).toMatchObject({ name: 'Stock updates', enabled: false, sceneId: saved.scenes[0]!.id, match: { url: { type: 'param', value: '/live' } } });
    expect(m.match.methods).toBeUndefined();
    expect(m.sequence.cues).toEqual([{ type: 'stream', kind: 'websocket', steps: [{ do: 'send', text: '{"sku":"A1","stock":3}' }, { do: 'send', text: '{"sku":"A1","reason":"sold"}' }], end: 'never' }]);
    // kept for checks: derived shapes only, under the AsyncAPI kind
    const kept = (await keptOf(worker))!;
    expect(kept.asyncapi).toMatchObject({ name: 'live-events.yaml', format: 'AsyncAPI 3.0.0', endpoints: [], marks: [] });
    expect(kept.asyncapi!.channels!.map((c) => [c.path, c.messages.map((x) => x.name)])).toEqual([['/live', ['stockChanged', 'soldOut']], ['/chat', ['chatMessage', 'typing']]]);
    expect(JSON.stringify(kept)).not.toContain('asyncapi: 3.0.0');
    // the imported mock matches its file: no label
    await p.getByRole('tab', { name: 'Mocks' }).click();
    await expect(apiCard(p, 'live-events.yaml')).toContainText('All checked mocks match it.');
    await expect(row(p, 'Stock updates').locator('.chip', { hasText: CHIPS })).toHaveCount(0);
  });

  test('pasted text opens the picker too; a payload in another schema format shows "Shape not read"; Remove goes back', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await clip(p, AVRO);
    await expect(card(p)).toHaveText(/Pasted text\s*Feed 1\s*AsyncAPI 2\.6 · YAML · 1 channel$/);
    await expect(channel(p, '/feed').locator('.mono')).toHaveText('/feed');
    await expect(channel(p, '/feed').locator('label.ep')).toHaveText([/^tick\s*Server sends\s*Shape not read$/]);
    await expect(msg(p, '/feed', 'tick')).toBeChecked();
    await card(p).getByRole('button', { name: 'Remove file' }).click();
    await expect(s.getByRole('group', { name: 'Drop a HAR, OpenAPI, AsyncAPI or Stubstage file' })).toBeVisible();
    expect((await data(worker)).mocks).toEqual([]);
  });
});

test.describe('AC-11: errors and OpenAPI 3.2 streams', () => {
  test('a reader error shows in an alert like #24, from a file and from pasted text; nothing imported', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await choose(p, 'events.yaml', 'asyncapi: 2.6.0\ninfo: { title: Events, version: 1.0.0 }\nchannels: {}\n');
    await expect(s.getByRole('alert')).toContainText('No WebSocket channels in this file');
    await expect(card(p)).toContainText('looks like AsyncAPI 2.6');
    await expect(s.getByRole('button', { name: 'Choose another file' })).toBeVisible();
    await s.getByRole('button', { name: 'Remove file' }).click();
    await clip(p, 'asyncapi: 4.0.0\nchannels: { a: {} }\n');
    await expect(s.getByRole('alert')).toContainText('AsyncAPI 4.0.0 is not supported. Use 2.x or 3.x');
    await expect(s.getByLabel('File text')).toHaveValue('asyncapi: 4.0.0\nchannels: { a: {} }\n');
    await s.getByRole('button', { name: 'Clear' }).click();
    await clip(p, 'asyncapi: 2.6.0\nservers: { b: { url: b.test, protocol: kafka } }\nchannels: { orders: { subscribe: { message: { payload: { type: string } } } } }\n');
    await expect(s.getByRole('alert')).toContainText('No WebSocket channels in this file. Found: kafka');
    expect((await data(worker)).mocks).toEqual([]);
  });

  test('an OpenAPI 3.2 file shows stream chips in the picker and imports stream cues', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const s = importer(p);
    await choose(p, 'live-api.yaml', STREAMS);
    await expect(card(p)).toContainText('OpenAPI 3.2 · YAML · 3 endpoints');
    const ep = (name: string) => s.locator('label.ep').filter({ hasText: name });
    await expect(ep('GET /api/events').locator('.chip')).toHaveText(['Stream · SSE', '200']);
    await expect(ep('GET /api/rows').locator('.chip')).toHaveText(['Stream · JSON lines', '200']);
    await expect(ep('GET /api/plain').locator('.chip')).toHaveText(['200']);
    await axe(p, 'openapi 3.2 picker');
    await fits(p);
    await shots(p, 'openapi32-picker');
    await s.getByRole('button', { name: 'Import 3 endpoints' }).click();
    await expect(s.getByRole('status').filter({ hasText: 'Created 3 mocks' })).toBeVisible();
    const cues = Object.fromEntries((await data(worker)).mocks.map((m) => [m.match.url.value, m.sequence.cues[0]]));
    expect(cues['/api/events']).toEqual({ type: 'stream', kind: 'eventsource', steps: [{ do: 'send', event: 'tick', text: '{"n":1}' }, { do: 'send', event: 'tick', text: '{"n":2}' }], end: 'never' });
    expect(cues['/api/rows']).toMatchObject({ type: 'stream', kind: 'fetch', status: 200, format: 'ndjson', headers: { 'content-type': 'application/jsonl' }, steps: [{ do: 'send', text: '{"id":1}' }], end: 'close' });
    expect(cues['/api/plain']).toMatchObject({ type: 'response', status: 200 });
  });
});

test.describe('AC-12, AC-13: WebSocket mocks checked against the kept AsyncAPI file', () => {
  test('labels per row: linked and good, bad, not in the file, not checked; the card counts them', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, SOCKETS);
    await keep(worker, { asyncapi: ASYNC_KEPT });
    const p = await panel(context, worker, rig.url + '/');
    await expect(apiCard(p, 'live-events.yaml')).toContainText('1 mock no longer matches it.');
    await expect(row(p, 'Stock ok').locator('.chip', { hasText: CHIPS })).toHaveCount(0);
    await expect(row(p, 'Stock bad').locator('.chip', { hasText: CHIPS })).toHaveText(["Doesn't match"]);
    await expect(row(p, 'Chat room').locator('.chip', { hasText: CHIPS })).toHaveCount(0);
    await expect(row(p, 'Old socket').locator('.chip', { hasText: CHIPS })).toHaveText(['Not in API file']);
    await expect(row(p, 'Any socket').locator('.chip', { hasText: CHIPS })).toHaveCount(0);
    await axe(p, 'socket labels');
    await fits(p);
    await shots(p, 'asyncapi-labels');
  });

  test('Save with a bad step: the box names steps[i] and the field; Keep on purpose; Save stores the mark with the AsyncAPI file', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, SOCKETS);
    await keep(worker, { asyncapi: ASYNC_KEPT });
    const p = await panel(context, worker, rig.url + '/');
    await p.getByRole('button', { name: 'Open Stock ok' }).click();
    const e = p.getByRole('region', { name: 'Mock editor' });
    // a good mock saves as today
    await e.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(e.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
    await e.getByRole('button', { name: 'Back' }).click();
    await p.getByRole('button', { name: 'Open Stock bad' }).click();
    await expect(e.getByRole('group', { name: 'Checked against live-events.yaml' })).toContainText('1 problem');
    await e.getByLabel('Name', { exact: true }).fill('Stock bad 2');
    await e.getByRole('button', { name: 'Save', exact: true }).click();
    const box = e.getByRole('alert');
    await expect(box).toContainText('Checked against live-events.yaml');
    await expect(box.locator('.check-field')).toHaveText(['steps[0].stock']);
    await expect(box.locator('.check-item')).toHaveText([/^steps\[0\]\.stock must be at least 0/]);
    await expect(box).toBeFocused();
    await axe(p, 'socket editor box');
    await fits(p);
    await shots(p, 'asyncapi-editor-box');
    expect((await data(worker)).mocks.find((m) => m.id === 'bad')!.name).toBe('Stock bad');
    await box.getByRole('button', { name: 'Keep on purpose' }).click();
    await box.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(e.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
    expect((await keptOf(worker))!.asyncapi!.marks).toEqual([{ mock: 'bad', status: 0, field: 'steps[0].stock' }]);
    await e.getByRole('button', { name: 'Back' }).click();
    await expect(row(p, 'Stock bad 2').locator('.chip', { hasText: CHIPS })).toHaveText(['On purpose']);
  });
});

test.describe('AC-14: OpenAPI 3.2 stream cues checked', () => {
  test('a stream step that breaks the item schema is flagged; imported ones match', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    await choose(p, 'live-api.yaml', STREAMS);
    await importer(p).getByRole('button', { name: 'Import 3 endpoints' }).click();
    await expect(importer(p).getByRole('status').filter({ hasText: 'Created 3 mocks' })).toBeVisible();
    await p.getByRole('tab', { name: 'Mocks' }).click();
    await expect(apiCard(p, 'live-api.yaml')).toContainText('All checked mocks match it.');
    // break one SSE event: its data must be {"n": integer}
    const saved = await data(worker);
    const events = saved.mocks.find((m) => m.match.url.value === '/api/events')!;
    events.sequence.cues[0]!.steps![1]!.text = '{"n":"two"}';
    await worker.evaluate(async (v) => chrome.storage.local.set({ 'stubstage:data': v }), saved);
    await expect(apiCard(p, 'live-api.yaml')).toContainText('1 mock no longer matches it.');
    await expect(row(p, events.name).locator('.chip', { hasText: CHIPS })).toHaveText(["Doesn't match"]);
    await p.getByRole('button', { name: `Open ${events.name}` }).click();
    await expect(p.getByRole('group', { name: 'Checked against live-api.yaml' }).locator('.check-field')).toHaveText(['steps[1].n']);
  });
});

test.describe('AC-15: one kept file per kind', () => {
  test('OpenAPI and AsyncAPI files coexist: a card each; importing one kind keeps the other; Remove acts on its kind only', async ({ context, worker, rig }) => {
    await context.addInitScript({ content: AXE });
    await open(context, worker, rig, [...SOCKETS, cart]);
    await keep(worker, OPEN_KEPT);
    const p = await importTab(context, worker, rig.url + '/');
    await choose(p, 'live-events.yaml', LIVE);
    await importer(p).getByRole('button', { name: 'Import 2 messages' }).click();
    await expect(importer(p).getByRole('status').filter({ hasText: 'Created 1 mock' })).toBeVisible();
    const kept = (await keptOf(worker))!;
    expect(kept.name).toBe('orders-api.yaml');
    expect(kept.asyncapi!.name).toBe('live-events.yaml');
    await p.getByRole('tab', { name: 'Mocks' }).click();
    await expect(apiCard(p, 'orders-api.yaml')).toContainText('1 mock no longer matches it.');
    await expect(apiCard(p, 'live-events.yaml')).toContainText('1 mock no longer matches it.');
    await expect(row(p, 'Cart').locator('.chip', { hasText: CHIPS })).toHaveText(["Doesn't match"]);
    await expect(row(p, 'Stock bad').locator('.chip', { hasText: CHIPS })).toHaveText(["Doesn't match"]);
    await axe(p, 'two cards');
    await fits(p);
    await shots(p, 'two-cards');
    // Remove the AsyncAPI file: the OpenAPI one and its labels stay
    await apiCard(p, 'live-events.yaml').getByRole('button', { name: 'Remove' }).click();
    await p.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(apiCard(p, 'live-events.yaml')).toHaveCount(0);
    await expect(apiCard(p, 'orders-api.yaml')).toBeVisible();
    await expect(row(p, 'Stock bad').locator('.chip', { hasText: CHIPS })).toHaveCount(0);
    await expect(row(p, 'Cart').locator('.chip', { hasText: CHIPS })).toHaveText(["Doesn't match"]);
    expect(await keptOf(worker)).toMatchObject({ name: 'orders-api.yaml' });
    expect((await keptOf(worker))!.asyncapi).toBeUndefined();
    // Replace on the AsyncAPI card reads an AsyncAPI file, and leaves the OpenAPI one
    await keep(worker, { ...OPEN_KEPT, asyncapi: ASYNC_KEPT });
    const replace = apiCard(p, 'live-events.yaml');
    await replace.getByLabel('Replace the API file (.json, .yaml, .yml)').setInputFiles({ name: 'live-v2.yaml', mimeType: 'text/yaml', buffer: Buffer.from(LIVE.replace('minimum: 0', 'minimum: 5')) });
    await expect(apiCard(p, 'live-v2.yaml')).toBeVisible();
    expect(await keptOf(worker)).toMatchObject({ name: 'orders-api.yaml', asyncapi: { name: 'live-v2.yaml' } });
    // Remove the OpenAPI file: the AsyncAPI one stays
    await apiCard(p, 'orders-api.yaml').getByRole('button', { name: 'Remove' }).click();
    await p.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(apiCard(p, 'orders-api.yaml')).toHaveCount(0);
    await expect(apiCard(p, 'live-v2.yaml')).toBeVisible();
    await expect(row(p, 'Cart').locator('.chip', { hasText: CHIPS })).toHaveCount(0);
    expect(Object.keys((await keptOf(worker))!)).toEqual(['asyncapi']);
  });
});

test.describe('#92 AC-13: the AsyncAPI card shows the API title and version like the OpenAPI card', () => {
  const OPENAPI = (info: string) => `openapi: 3.1.0\ninfo: ${info}\npaths:\n  /a:\n    get:\n      responses: { '200': { description: ok } }\n`;
  const ASYNC = (info: string) => `asyncapi: 2.6.0\ninfo: ${info}\nchannels:\n  /feed:\n    subscribe:\n      message: { name: tick, payload: { type: object } }\n`;
  test('title and version, the same fallbacks, the same layout and tokens', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const lines = () => card(p).locator('.grow > *').allInnerTexts();
    const look = () =>
      card(p)
        .locator('.grow > *')
        .evaluateAll((els) => els.map((el) => { const cs = getComputedStyle(el); return [el.tagName, el.className, cs.fontSize, cs.fontWeight, cs.color, cs.fontFamily]; }));
    const seen: Record<string, { lines: string[]; look: unknown }> = {};
    for (const [kind, make] of [['openapi', OPENAPI], ['asyncapi', ASYNC]] as const) {
      for (const [info, about] of [
        ["{ title: Shop events, version: '2.1' }", 'Shop events 2.1'],
        ["{ title: Shop events, version: '' }", 'Shop events'],
        ["{ title: '  ', version: '3' }", 'Imported API 3'],
      ] as const) {
        await choose(p, `${kind}.yaml`, make(info));
        await expect(card(p)).toBeVisible();
        const got = await lines();
        expect(got[0]).toBe(`${kind}.yaml`);
        expect(got[1], `${kind} ${info}`).toBe(about);
        seen[`${kind} ${info}`] = { lines: got, look: await look() };
        await card(p).getByRole('button', { name: 'Remove file' }).click();
      }
    }
    for (const info of ["{ title: Shop events, version: '2.1' }"]) expect(seen[`asyncapi ${info}`]!.look).toEqual(seen[`openapi ${info}`]!.look);
  });
});

test.describe('#92 review R-1: a long message name stays beside its checkbox', () => {
  test('at 420 px the name starts right of the checkbox, on its line; the chips go below; nothing scrolls sideways', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await importTab(context, worker, rig.url + '/');
    const name = 'stockLevelChangedForEveryWarehouseAndEveryRegionalDistributionCentre';
    await choose(p, 'long.yaml', `asyncapi: 2.6.0\ninfo: { title: Long, version: '1' }\nchannels:\n  /feed:\n    subscribe:\n      message: { name: ${name}, payload: { type: object } }\n`);
    const row = channel(p, '/feed').locator('label.ep').first();
    await expect(row).toContainText(name);
    const cb = (await row.getByRole('checkbox').boundingBox())!;
    const text = (await row.locator('.ep-path').boundingBox())!;
    const chips = (await row.locator('.ep-chips').boundingBox())!;
    expect(text.x).toBeGreaterThanOrEqual(cb.x + cb.width);
    expect(text.y).toBeLessThan(cb.y + cb.height);
    expect(chips.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await fits(p);
  });
});
