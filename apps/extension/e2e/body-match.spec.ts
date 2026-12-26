import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, stored } from './fixtures';
import { cue, mock, open, reply, test } from './rig';
import { axeBoth, clipping, panelFor, speak } from './layout';
import { editorMenu, savedNote, startMock, unsaved } from './ui';

// gh-51: match GraphQL by operation, and on a JSON body, from the form. Needs no lab.

interface Saved { name: string; match: Record<string, unknown> }
const saved = async (worker: Worker) => ((await stored(worker)) as { mocks: Saved[] }).mocks;
const bodyOf = async (worker: Worker, i = 0) => (await saved(worker))[i]!.match.body;
const editor = (p: Page) => p.getByRole('region', { name: 'Mock editor' });
const picker = (p: Page) => editor(p).getByLabel('Body match', { exact: true });
const opName = (p: Page) => editor(p).getByLabel('Operation name', { exact: true });
const variables = (p: Page) => editor(p).getByLabel('Variables (JSON, optional)', { exact: true });
const jsonBody = (p: Page) => editor(p).getByLabel('Body has this JSON', { exact: true });
const save = (p: Page) => p.getByRole('button', { name: 'Save', exact: true }).click();
const picked = (p: Page) => picker(p).evaluate((s: HTMLSelectElement) => s.selectedOptions[0]!.textContent);
const KEPT_NOTE = 'This body condition is edited as JSON. Pick Edit as JSON in the menu to change it.';

const withBody = (body?: unknown, id = 'g') => ({
  ...mock(id, '/api/echo', cue(reply({ json: { via: id } }))),
  match: { methods: ['POST'], url: { type: 'exact', value: '/api/echo' }, ...(body === undefined ? {} : { body }) },
});

async function editing(context: BrowserContext, worker: Worker, rig: Parameters<typeof open>[2], body?: unknown) {
  await open(context, worker, rig, [withBody(body)]);
  const p = await panelFor(context, worker, rig.url + '/');
  await p.getByRole('button', { name: 'Open g' }).click();
  await expect(picker(p)).toBeVisible();
  return p;
}

const send = (page: Page, how: 'fetch' | 'xhr', body: unknown) =>
  page.evaluate(
    async ([h, text]) => {
      if (h === 'fetch') return (await fetch('/api/echo', { method: 'POST', body: text })).json();
      return new Promise((done) => {
        const x = new XMLHttpRequest();
        x.open('POST', '/api/echo');
        x.onload = () => done(JSON.parse(x.responseText));
        x.send(text);
      });
    },
    [how, JSON.stringify(body)] as const,
  );

test.describe('gh-51 matching', () => {
  test('AC-1: two operations on one URL get their own answers by fetch and XHR; a third goes to the server', async ({ context, worker, rig }) => {
    const page = await open(context, worker, rig, [withBody({ json: { operationName: 'GetCart' } }, 'cart'), withBody({ json: { operationName: 'GetUser' } }, 'user')]);
    for (const how of ['fetch', 'xhr'] as const) {
      await expect.poll(() => send(page, how, { operationName: 'GetCart' })).toEqual({ via: 'cart' });
      expect(await send(page, how, { operationName: 'GetUser' })).toEqual({ via: 'user' });
      expect(await send(page, how, { operationName: 'GetOrder' })).toMatchObject({ via: 'real' });
    }
    expect(rig.hits.map((h) => JSON.parse(h.body).operationName)).toEqual(['GetOrder', 'GetOrder']);
  });
});

test.describe('gh-51 making a condition', () => {
  test('AC-3, AC-4, AC-5, AC-12: a new mock has no condition; GraphQL operation saves the name and variables', async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await panelFor(context, worker, rig.url + '/');
    await startMock(p, 'Answer it');
    await editor(p).getByLabel('Address', { exact: true }).fill('/api/echo');
    expect(await picked(p)).toBe('Any body');
    await expect(picker(p).locator('option')).toHaveText(['Any body', 'GraphQL operation', 'JSON body']);
    for (const field of [opName(p), variables(p), jsonBody(p)]) await expect(field).toHaveCount(0);
    await save(p);
    await expect(savedNote(p)).toBeVisible();
    expect(await bodyOf(worker)).toBeUndefined();

    await picker(p).selectOption({ label: 'GraphQL operation' });
    await opName(p).fill('GetCart');
    await save(p);
    await expect.poll(() => bodyOf(worker)).toEqual({ json: { operationName: 'GetCart' } });
    await variables(p).fill('{"id":1}');
    await save(p);
    await expect.poll(() => bodyOf(worker)).toEqual({ json: { operationName: 'GetCart', variables: { id: 1 } } });
    await variables(p).fill('');
    await expect(variables(p)).not.toHaveAttribute('aria-invalid', 'true');
    await save(p);
    await expect.poll(() => bodyOf(worker)).toStrictEqual({ json: { operationName: 'GetCart' } });
  });

  test('AC-6, AC-12, AC-13: JSON body saves exactly the JSON; switching keeps the rest of the mock', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig);
    const before = (await saved(worker))[0]!;
    await picker(p).selectOption({ label: 'JSON body' });
    await expect(jsonBody(p)).toHaveValue('{}');
    await jsonBody(p).fill('{"query":"q","variables":[1],"operationName":"A"}');
    await save(p);
    await expect.poll(() => bodyOf(worker)).toEqual({ json: { query: 'q', variables: [1], operationName: 'A' } });
    await picker(p).selectOption({ label: 'GraphQL operation' });
    await expect(opName(p)).toHaveValue('A');
    await expect(variables(p)).toHaveValue('[\n  1\n]');
    await picker(p).selectOption({ label: 'JSON body' });
    expect(JSON.parse(await jsonBody(p).inputValue())).toEqual({ variables: [1], operationName: 'A' });
    await picker(p).selectOption({ label: 'Any body' });
    await save(p);
    await expect.poll(() => bodyOf(worker)).toBeUndefined();
    expect((await saved(worker))[0]).toEqual(before);
  });
});

test.describe('gh-51 opening a condition', () => {
  const SHAPES: [string, unknown, string][] = [
    ['name only', { json: { operationName: 'A' } }, 'GraphQL operation'],
    ['variables first', { json: { variables: { b: 1, a: 2 }, operationName: 'A' } }, 'GraphQL operation'],
    ['null variables', { json: { operationName: 'A', variables: null } }, 'GraphQL operation'],
    ['extra query', { json: { query: 'q', operationName: 'A' } }, 'JSON body'],
    ['extensions', { json: { operationName: 'A', extensions: { x: 1 } } }, 'JSON body'],
    ['null name', { json: { operationName: null } }, 'JSON body'],
    ['number name', { json: { operationName: 3 } }, 'JSON body'],
    ['object name', { json: { operationName: {} } }, 'JSON body'],
    ['only variables', { json: { variables: {} } }, 'JSON body'],
    ['empty object', { json: {} }, 'JSON body'],
    ['list', { json: [1, 2] }, 'JSON body'],
    ['string', { json: 'x' }, 'JSON body'],
    ['number', { json: 0 }, 'JSON body'],
    ['false', { json: false }, 'JSON body'],
    ['null', { json: null }, 'JSON body'],
    ['equals', { equals: 'a' }, 'Set in JSON'],
    ['contains', { contains: 'a' }, 'Set in JSON'],
    ['regex', { regex: 'a+' }, 'Set in JSON'],
    ['json with contains', { json: { operationName: 'A' }, contains: 'A' }, 'Set in JSON'],
  ];
  for (const [name, body, type] of SHAPES) {
    test(`AC-7 to AC-10: ${name} opens as ${type} and a save keeps it`, async ({ context, worker, rig }) => {
      // `{}` is not here: the loader refuses it, so no saved mock can hold it (the unit tests read it as kept).
      const p = await editing(context, worker, rig, body);
      // Chrome's storage keeps object keys sorted: the order to keep is the stored one.
      const before = JSON.stringify(await bodyOf(worker));
      expect(await picked(p)).toBe(type);
      if (type === 'GraphQL operation') {
        const json = (body as { json: { operationName: string; variables?: unknown } }).json;
        await expect(opName(p)).toHaveValue(json.operationName);
        if ('variables' in json) expect(JSON.parse(await variables(p).inputValue())).toEqual(json.variables);
        else await expect(variables(p)).toHaveValue('');
      } else await expect(opName(p)).toHaveCount(0);
      if (type === 'JSON body') expect(JSON.parse(await jsonBody(p).inputValue())).toEqual((body as { json: unknown }).json);
      else await expect(jsonBody(p)).toHaveCount(0);
      if (type === 'Set in JSON') await expect(editor(p).getByText(KEPT_NOTE)).toBeVisible();
      await editorMenu(p, 'Edit as JSON');
      await editorMenu(p, 'Edit as form');
      expect(await picked(p)).toBe(type);
      await expect(unsaved(p)).toBeHidden();
      await editor(p).getByLabel('Name', { exact: true }).fill('renamed');
      await save(p);
      await expect.poll(async () => (await saved(worker))[0]!.name).toBe('renamed');
      expect(JSON.stringify(await bodyOf(worker))).toBe(before);
      expect(await bodyOf(worker)).toEqual(body);
    });
  }

  test('AC-10, AC-14: an empty name opens as GraphQL, a save asks for it, and JSON body saves it', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, { json: { operationName: '' } });
    expect(await picked(p)).toBe('GraphQL operation');
    await editor(p).getByLabel('Name', { exact: true }).fill('renamed');
    await save(p);
    await expect(opName(p)).toBeFocused();
    await expect(opName(p)).toHaveAttribute('aria-invalid', 'true');
    await expect(opName(p)).toHaveAccessibleDescription('Fill in the operation name');
    expect((await saved(worker))[0]).toMatchObject({ name: 'g', match: { body: { json: { operationName: '' } } } });
    await opName(p).fill('   ');
    await save(p);
    expect((await saved(worker))[0]!.name).toBe('g');
    await picker(p).selectOption({ label: 'JSON body' });
    await save(p);
    await expect.poll(async () => (await saved(worker))[0]!.name).toBe('renamed');
    expect(await bodyOf(worker)).toEqual({ json: { operationName: '   ' } });
  });
});

test.describe('gh-51 editing and errors', () => {
  test('AC-11: the picked type and focus stay while the fields are edited', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, { json: { operationName: 'A' } });
    await opName(p).fill('');
    await expect(opName(p)).toBeFocused();
    expect(await picked(p)).toBe('GraphQL operation');
    await picker(p).selectOption({ label: 'JSON body' });
    await jsonBody(p).fill('{"operationName":"X"}');
    await expect(jsonBody(p)).toBeFocused();
    expect(await picked(p)).toBe('JSON body');
    await save(p);
    await expect(savedNote(p)).toBeVisible();
    expect(await picked(p)).toBe('JSON body');
    // edited in the JSON view: the form reads the condition anew
    await editorMenu(p, 'Edit as JSON');
    const box = editor(p).getByLabel('Mock as JSON');
    await box.fill((await box.inputValue()).replace('"X"', '"Y"'));
    await editorMenu(p, 'Edit as form');
    expect(await picked(p)).toBe('GraphQL operation');
  });

  test('AC-11: a JSON body opened as such stays one when it takes the GraphQL shape', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, { json: {} });
    await jsonBody(p).fill('{"operationName":"X"}');
    await expect(jsonBody(p)).toBeFocused();
    expect(await picked(p)).toBe('JSON body');
  });

  test('AC-15: text that is not JSON stays, is refused, and goes with a switch of type', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, { json: { operationName: 'A' } });
    for (const [type, field] of [['GraphQL operation', variables(p)], ['JSON body', jsonBody(p)]] as const) {
      await picker(p).selectOption({ label: type });
      await field.fill('{"id":');
      await expect(field).toHaveValue('{"id":');
      await expect(field).toHaveAccessibleDescription(/^Not valid JSON/);
      await save(p);
      await expect(field).toBeFocused();
      expect(await bodyOf(worker)).toEqual({ json: { operationName: 'A' } });
    }
    await jsonBody(p).fill('');
    await expect(jsonBody(p)).toHaveAccessibleDescription(/^Not valid JSON/);
    await picker(p).selectOption({ label: 'GraphQL operation' });
    await expect(editor(p).getByText(/Not valid JSON/)).toHaveCount(0);
    await opName(p).fill('B');
    await save(p);
    await expect.poll(() => bodyOf(worker)).toEqual({ json: { operationName: 'B' } });
  });

  test('AC-15: the error stays and a save is refused when another part of the form changes', async ({ context, worker, rig }) => {
    const p = await editing(context, worker, rig, { json: { operationName: 'A' } });
    const changes = [
      () => editor(p).getByLabel('Address match', { exact: true }).selectOption('contains'),
      () => editor(p).getByRole('button', { name: 'Add cue', exact: true }).click(),
      async () => {
        await editor(p).getByRole('button', { name: /Cue 2/ }).click();
        await p.getByRole('menuitem', { name: 'Delete', exact: true }).click();
      },
    ];
    for (const [type, field] of [['GraphQL operation', variables(p)], ['JSON body', jsonBody(p)]] as const) {
      await picker(p).selectOption({ label: type });
      await field.fill('{"id":');
      for (const [i, change] of changes.entries()) {
        await change();
        await expect(field, `${type}, change ${i}`).toHaveValue('{"id":');
        await expect(field, `${type}, change ${i}`).toHaveAccessibleDescription(/^Not valid JSON/);
        await save(p);
        await expect(field).toBeFocused();
        expect(await bodyOf(worker)).toEqual({ json: { operationName: 'A' } });
      }
      await editor(p).getByLabel('Address match', { exact: true }).selectOption('exact');
    }
  });

  test('AC-16: the fields fit, in long words, right to left and the shipped languages, and are axe-clean', async ({ context, worker, rig }) => {
    test.setTimeout(150_000);
    const p = await editing(context, worker, rig, { json: { operationName: 'AVeryLongOperationNameThatGoesOnAndOn', variables: { id: 1 } } });
    const states: [string, () => Promise<unknown>][] = [
      ['graphql', async () => undefined],
      ['json', () => picker(p).selectOption('json')],
      ['kept', async () => {
        await editorMenu(p, 'Edit as JSON');
        const box = editor(p).getByLabel('Mock as JSON');
        await box.fill(JSON.stringify(withBody({ contains: 'x' })));
        await editorMenu(p, 'Edit as form');
      }],
    ];
    for (const [name, reach] of states) {
      await reach();
      for (const lang of ['en-XL', 'ar-XB', 'de', 'es', 'ja', 'pl']) {
        await speak(worker, p, lang);
        for (const width of [320, 480]) {
          await p.setViewportSize({ width, height: 900 });
          expect(await clipping(p), `${name} ${lang} ${width}`).toEqual([]);
        }
        await axeBoth(p, `${name} ${lang}`);
      }
      await speak(worker, p, 'en');
    }
  });
});
