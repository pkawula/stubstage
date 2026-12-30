import type { BrowserContext } from '@playwright/test';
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
