import type { BrowserContext } from '@playwright/test';
import { previewImport, type MockFile } from '@stubstage/core/format';
import { expect, file, seed, stored, type Page, type Worker } from './fixtures';
import { open, test } from './rig';
import { m, panelFor, panelTab, settingsPage, shot, speak } from './layout';

// #270: the preview of a Stubstage file in the language of the extension, on the settings page and in the Import tab.

type Words = { importFile: string; preview: string; choiceMock: string; choiceScene: string };
const PL: Words = { importFile: 'Importuj plik mocków', preview: 'Podgląd', choiceMock: 'Wybór dla mocka', choiceScene: 'Wybór dla sceny' };

const scene = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, enabled: true, ...over });
/** Saved: one item of each kind that the file has unchanged, and one it changes. */
const SAVED = file([m('m-same', { name: 'Alfa' }), m('m-diff', { name: 'Beta' })], [scene('s-same', 'Gamma'), scene('s-diff', 'Delta')]);
const INCOMING = file(
  [m('m-same', { name: 'Alfa' }), m('m-diff', { name: 'Beta', enabled: false }), m('m-new', { name: 'Zeta' })],
  [scene('s-same', 'Gamma'), scene('s-diff', 'Delta', { enabled: false }), scene('s-new', 'Kappa')],
);
/** A new mock in a new scene. */
const ORPHAN = file([m('m-new', { name: 'Zeta', sceneId: 's-new' })], [scene('s-new', 'Kappa')]);

const ROWS = ['(scena, wł., taka sama)', '(scena, wył., inna)', '(scena, wł., nowa)', '(mock, wł., taki sam)', '(mock, wył., inny)', '(mock, wł., nowy)'];

const upload = (p: Page, data: unknown) => p.locator('input[type=file]').first().setInputFiles({ name: 'mocks.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });

type Where = { name: string; open: (context: BrowserContext, worker: Worker, url: string) => Promise<Page> };
const PLACES: Where[] = [
  { name: 'settings', open: (context, worker) => settingsPage(context, worker) },
  {
    name: 'the Import tab',
    open: async (context, worker, url) => {
      const p = await panelFor(context, worker, url);
      await panelTab(p, 'Import').click();
      return p;
    },
  },
];

/** The preview of `data` in a language, at one of the two places. */
async function preview(context: BrowserContext, worker: Worker, url: string, where: Where, lang: string, data: unknown) {
  const p = await where.open(context, worker, url);
  await speak(worker, p, lang);
  await upload(p, data);
  return p;
}
const rows = (p: Page) => p.locator('li.mock');
const options = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true }).locator('option').allTextContents();

for (const where of PLACES) {
  test.describe(`#270: ${where.name}`, () => {
    test(`#270 AC-1, AC-2, AC-3: the rows, the choices and their names are Polish (${where.name})`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, []);
      await seed(worker, SAVED);
      const p = await preview(context, worker, rig.url + '/', where, 'pl', INCOMING);
      await expect(p.getByRole('heading', { name: PL.preview })).toBeVisible();
      await expect(rows(p).locator(':scope > span.muted')).toHaveText(ROWS);
      await p.setViewportSize({ width: 360, height: 900 });
      await shot(p, `preview-pl-${where.name}`);
      for (const [kind, same, diff, fresh] of [
        [PL.choiceScene, 'Gamma', 'Delta', 'Kappa'],
        [PL.choiceMock, 'Alfa', 'Beta', 'Zeta'],
      ] as const) {
        expect(await options(p, `${kind} ${same}`)).toEqual(['pomiń']);
        expect(await options(p, `${kind} ${diff}`)).toEqual(['pomiń', 'zastąp', 'dodaj jako kopię']);
        expect(await options(p, `${kind} ${fresh}`)).toEqual(['dodaj', 'pomiń']);
      }
      const shown = (await rows(p).allInnerTexts()).join('\n') + (await rows(p).locator('option').allTextContents()).join('\n');
      expect(shown).not.toMatch(/(?<!\p{L})(scene|new|same|different|add|skip|replace)(?!\p{L})/iu);
    });

    test(`#270 AC-3: the accessible name in German, Spanish and Japanese, and the Spanish rows (${where.name})`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, []);
      await seed(worker, SAVED);
      const p = await preview(context, worker, rig.url + '/', where, 'de', INCOMING);
      for (const [lang, mockName, sceneName] of [
        ['de', 'Auswahl für den Mock Alfa', 'Auswahl für die Szene Gamma'],
        ['es', 'Opción para el mock Alfa', 'Opción para la escena Gamma'],
        ['ja', 'モック Alfa の選択', 'シーン Gamma の選択'],
      ] as const) {
        await speak(worker, p, lang);
        await expect(p.getByRole('combobox', { name: mockName, exact: true })).toBeVisible();
        await expect(p.getByRole('combobox', { name: sceneName, exact: true })).toBeVisible();
      }
      // The state word agrees with "escena" (feminine) and with "mock" (masculine).
      await speak(worker, p, 'es');
      await expect(rows(p).locator(':scope > span.muted')).toHaveText(['(escena, activada, igual)', '(escena, desactivada, diferente)', '(escena, activada, nueva)', '(mock, activado, igual)', '(mock, desactivado, diferente)', '(mock, activado, nuevo)']);
    });

    test(`#270 AC-6: the note about a mock added without a scene is in the language (${where.name})`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, []);
      const p = await preview(context, worker, rig.url + '/', where, 'en', ORPHAN);
      await p.getByRole('combobox', { name: 'Choice for scene Kappa' }).selectOption('skip');
      await expect(p.getByRole('note')).toHaveText('Added without a scene: its scene is skipped and does not exist.');
      await speak(worker, p, 'pl');
      await expect(p.getByRole('note')).toHaveText('Dodano bez sceny: jego scena jest pominięta i nie istnieje.');
    });
  });

  test(`#270 AC-5: choices made in Polish import what the same choices do in English (${where.name})`, async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const run = async (lang: string, mockWord: string, sceneWord: string, confirm: string) => {
      await seed(worker, SAVED);
      const p = await preview(context, worker, rig.url + '/', where, lang, INCOMING);
      await p.getByRole('combobox', { name: `${mockWord} Beta`, exact: true }).selectOption('replace');
      await p.getByRole('combobox', { name: `${sceneWord} Delta`, exact: true }).selectOption('copy');
      await p.getByRole('combobox', { name: `${mockWord} Zeta`, exact: true }).selectOption('skip');
      await p.getByRole('button', { name: confirm, exact: true }).click();
      await expect(p.getByRole('heading', { level: 3 }).filter({ hasText: /^(Preview|Podgląd)$/ })).toHaveCount(0);
      const data = (await stored(worker)) as { mocks: { name: string; enabled: boolean }[]; scenes: { name: string; enabled: boolean }[] };
      await p.close();
      return [data.mocks, data.scenes].map((list) => list.map((x) => `${x.name} ${x.enabled}`));
    };
    const english = await run('en', 'Choice for mock', 'Choice for scene', 'Confirm import');
    expect(english).toEqual([['Alfa true', 'Beta false'], ['Gamma true', 'Delta true', 'Delta (copy) false', 'Kappa true']]);
    expect(await run('pl', PL.choiceMock, PL.choiceScene, 'Potwierdź import')).toEqual(english);
  });
}

// #280: the lines that say what an imported mock changes.

const set = (name: string) => ({ op: 'set', name, value: 'SECRET' });
const add = (name: string) => ({ op: 'add', name, value: 'SECRET' });
const gone = (name: string) => ({ op: 'remove', name });
const netMock = (id: string, request: Record<string, unknown> | undefined, response: unknown[] = []) =>
  m(id, { name: id, match: { url: { type: 'contains', value: '/api' } }, ...(request ? { request } : {}), response: { headers: response } });

/** All three kinds of line with words in them. */
const CHANGES = file([netMock('n', { headers: [set('Cookie'), set('X-A')], query: { set: { page: 'SECRET' }, remove: ['old'] } }, [add('X-Out'), gone('X-Gone')])]);
/** All five fields, all three header ops, a marked and an unmarked header, and a mock with no changes. */
const EVERY = file([
  netMock('m-redirect', { headers: [set('Cookie'), gone('X-A')], redirect: 'https://api.example.com/v2', query: { set: { page: 'SECRET' }, remove: ['old'] } }, [add('Set-Cookie'), set('X-Out'), gone('X-Gone')]),
  netMock('m-replace', { replaceUrl: { find: '/api', with: 'SECRET' } }),
  netMock('m-none', undefined),
]);

const changeLines = (p: Page) => p.locator('li.mock > .change');
/** What a person could not fake with a name: the marks. */
const marks = (p: Page) => changeLines(p).locator('strong');

const PL_LINES = ['request.headers: ustaw Cookie (nagłówek bezpieczeństwa: sprawdź), ustaw X-A', 'request.query: ustaw page, usuń old', 'response.headers: dodaj X-Out, usuń X-Gone'];

for (const where of PLACES) {
  test.describe(`#280: ${where.name}`, () => {
    test(`#280 AC-1, AC-2: the change lines are in the language of the extension (${where.name})`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, []);
      const p = await preview(context, worker, rig.url + '/', where, 'pl', CHANGES);
      await expect(changeLines(p)).toHaveText(PL_LINES, { useInnerText: true });
      await expect(marks(p)).toHaveText(['(nagłówek bezpieczeństwa: sprawdź)']);
      await p.setViewportSize({ width: 360, height: 900 });
      await shot(p, `changes-pl-${where.name}`);
      let before = PL_LINES.join('\n');
      for (const lang of ['de', 'es', 'ja']) {
        await speak(worker, p, lang);
        const shown = (await changeLines(p).allTextContents()).join('\n');
        expect(shown).not.toBe(before);
        expect(shown).not.toMatch(/(?<![\p{L}.])(add|set|remove|security header|check)(?!\p{L})/iu);
        for (const name of ['request.headers: ', 'request.query: ', 'response.headers: ', 'Cookie', 'X-A', 'page', 'old', 'X-Out', 'X-Gone']) expect(shown).toContain(name);
        await expect(marks(p)).toHaveText([/\S/]);
        before = shown;
      }
    });

    test(`#280 AC-3: in English each line is the text of the core (${where.name})`, async ({ context, worker, rig }) => {
      await open(context, worker, rig, []);
      const p = await preview(context, worker, rig.url + '/', where, 'en', EVERY);
      const core = previewImport(file([]) as unknown as MockFile, EVERY as unknown as MockFile).mocks;
      expect(core.map((x) => x.networkChanges.length)).toEqual([4, 1, 0]);
      for (const [i, item] of core.entries()) await expect(rows(p).nth(i).locator(':scope > .change')).toHaveText(item.networkChanges, { useInnerText: true });
      expect((await changeLines(p).allTextContents()).join('\n')).toBe(core.flatMap((x) => x.networkChanges).join('\n'));
      await expect(marks(p)).toHaveText(['(security header: check)', '(security header: check)']);
      await p.setViewportSize({ width: 360, height: 900 });
      await shot(p, `changes-en-${where.name}`);
    });

    test(`#280 AC-7: names that look like a mark, markup or a placeholder stay plain text (${where.name})`, async ({ context, worker, rig }) => {
      const fake = ['x (security header: check)', '{name}', '<b>x</b>', 'a, set Cookie', 'u\u202Ez', 'p\u2069\u202Eq'];
      const redirect = 'https://api.example.com/\u202E{name}<b>x</b>, set Cookie';
      const hostile = file([netMock('h', { headers: [...fake.map(set), set('Sec-\u202Ex')], redirect, query: { remove: fake } })]);
      await open(context, worker, rig, []);
      const p = await preview(context, worker, rig.url + '/', where, 'en', hostile);
      for (const [lang, op, del, mark] of [
        ['en', 'set', 'remove', '(security header: check)'],
        ['pl', 'ustaw', 'usuń', '(nagłówek bezpieczeństwa: sprawdź)'],
      ] as const) {
        await speak(worker, p, lang);
        await expect(changeLines(p)).toHaveCount(3);
        expect(await changeLines(p).allTextContents()).toEqual([
          `request.headers: ${[...fake.map((n) => `${op} ${n}`), `${op} Sec-\u202Ex ${mark}`].join(', ')}`,
          `request.redirect: ${redirect}`,
          `request.query: ${fake.map((n) => `${del} ${n}`).join(', ')}`,
        ]);
        await expect(changeLines(p).locator('b')).toHaveCount(0);
        await expect(marks(p)).toHaveText([mark]);
        // Every name is boxed, so no direction character in it (also a stray U+2069) can reach the text after it.
        await expect(changeLines(p).locator('bdi')).toHaveCount(fake.length * 2 + 2);
        const lefts = await marks(p).evaluate((el) => {
          const node = el.firstChild!;
          const at = (i: number) => {
            const r = document.createRange();
            r.setStart(node, i);
            r.setEnd(node, i + 1);
            const b = r.getClientRects()[0]!;
            return [b.top, b.left] as const;
          };
          return Array.from({ length: node.textContent!.length }, (_, i) => at(i));
        });
        lefts.slice(1).forEach(([top, left], i) => {
          const [prevTop, prevLeft] = lefts[i]!;
          if (Math.abs(top - prevTop) < 4) expect(left).toBeGreaterThanOrEqual(prevLeft);
        });
        await shot(p, `changes-hostile-${lang}-${where.name}`);
      }
    });
  });
}

// #280 AC-9: the warning about other sites and sensitive headers, for names that hold direction characters.
const DIRECTION = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const TURNED = file([m('t', { name: 'n\u202Em', match: { url: { type: 'contains', value: '/api' } }, request: { headers: [set('Sec-\u202Ex'), set('Sec-p\u2069\u202Eq')] }, response: {} })]);

for (const where of PLACES) {
  test(`#280 AC-9: names with direction characters leave the words of the warning in order (${where.name})`, async ({ context, worker, rig }) => {
    await open(context, worker, rig, []);
    const p = await preview(context, worker, rig.url + '/', where, 'en', TURNED);
    const warning = rows(p).locator('[id^="import-warn-"]');
    for (const [lang, words] of [
      ['en', 'sensitive headers (sec-[U+202E]x, sec-p[U+2069][U+202E]q)'],
      ['pl', 'wrażliwe nagłówki (sec-[U+202E]x, sec-p[U+2069][U+202E]q)'],
    ] as const) {
      await speak(worker, p, lang);
      await expect(warning).toContainText(words);
      expect(await warning.textContent()).not.toMatch(DIRECTION);
      await shot(p, `warning-${lang}-${where.name}`);
    }
  });
}

test('#280 AC-9: the chip and the button name in the mock list show the codes', async ({ context, worker, rig }) => {
  await open(context, worker, rig, []);
  await seed(worker, TURNED);
  const p = await panelFor(context, worker, rig.url + '/');
  const chip = p.locator('.chip.warn');
  await expect(chip).toContainText('sec-[U+202E]x');
  expect(await chip.textContent()).not.toMatch(DIRECTION);
  const label = await p.locator('.warn-row button').getAttribute('aria-label');
  expect(label).toContain('n[U+202E]m');
  expect(label).not.toMatch(DIRECTION);
});

