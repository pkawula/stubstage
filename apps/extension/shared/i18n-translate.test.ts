import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { checkLanguage, checkManifestTexts, checkPlurals, flatten, languageTags, readStatus } from '../scripts/i18n.mjs';
import { adopt, apply, checkInput, formatPrepare, rejectReason, defaultPaths, dntIn, formatReport, hashOf, main, markReviewed, maxLengthOf, prepare, type Paths, UsageError } from '../scripts/i18n-translate.mjs';

// 58e-1: the translation tooling (prepare, apply, check-input), offline, on a fixture en.json and hand-written translator outputs.
const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const temp: string[] = [];
afterAll(() => temp.forEach((d) => rmSync(d, { recursive: true, force: true })));

const EN = {
  common: {
    save: 'Save',
    cancel: 'Cancel',
    requests: '{n, plural, one {{n, number, ::group-off} request} other {{n, number, ::group-off} requests}}',
    importHar: 'Import a HAR file',
    send: 'Send a GET request to Stubstage',
  },
  manifest: { name: 'Stubstage', description: 'Decide what your API says next.', actionTitle: 'Stubstage' },
  popup: { host: 'Mocking {host}', back: '‹ Back' },
};

const write = (file: string, value: unknown) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

let paths: Paths;
let en: Record<string, string>;
beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'stubstage-translate-'));
  temp.push(root);
  paths = { locales: join(root, 'locales'), data: join(root, 'data'), work: join(root, 'work'), src: join(root, 'src') };
  write(join(paths.locales, 'en.json'), EN);
  write(join(paths.data, 'limits.json'), { keys: ['common.save', 'common.cancel'] });
  write(join(paths.data, 'glossary.json'), json(join(defaultPaths.data, 'glossary.json')));
  write(join(paths.src, 'entrypoints', 'popup.tsx'), "import { text } from './t';\nexport const a = text.popup.host({ host: 'x' }) + text.common.save + text.common.requests({ n: 1 });\n");
  write(join(paths.src, 'shared', 'other.ts'), 'export const b = text.common.save;\n');
  write(join(paths.src, 'shared', 'manifest.ts'), "export const n = '__MSG_manifest_name__';\n");
  write(join(paths.src, 'e2e', 'skipped.ts'), 'text.common.cancel');
  en = flatten(EN);
});

const batchFile = (lang: string, id: string) => join(paths.work, lang, `${id}.json`);
type Batch = { id: string; lang: string; pluralCategories: string[]; glossary: { term: string }[]; dnt: string[]; termChoices: Record<string, string>; notes: string[]; messages: Record<string, unknown>[] };
const batches = (lang: string) =>
  readdirSync(join(paths.work, lang))
    .filter((f) => f.startsWith('batch-'))
    .sort()
    .map((f) => json(join(paths.work, lang, f)) as unknown as Batch);
const outFile = (name: string, body: unknown) => {
  const file = join(paths.work, `${name}.out.json`);
  write(file, body);
  return file;
};
/** A translator output for every message of a batch, by `fn(key, source)`. */
const answer = (lang: string, batch: string, translations: Record<string, string>, terms?: Record<string, string>) => outFile(`${lang}-${batch}`, { lang, batch, translations, ...(terms ? { terms } : {}) });
const PL: Record<string, string> = {
  'common.save': 'Zapisz',
  'common.cancel': 'Anuluj',
  'common.requests': '{n, plural, one {{n, number, ::group-off} zapytanie} few {{n, number, ::group-off} zapytania} many {{n, number, ::group-off} zapytań} other {{n, number, ::group-off} zapytania}}',
  'common.importHar': 'Importuj plik HAR',
  'common.send': 'Wyślij żądanie GET do Stubstage',
  'manifest.name': 'Stubstage',
  'manifest.description': 'Zdecyduj, co twoje API powie dalej.',
  'manifest.actionTitle': 'Stubstage',
  'popup.host': 'Mockowanie {host}',
  'popup.back': '‹ Wstecz',
};
const only = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, PL[k]!]));
const applyAll = (lang = 'pl') => {
  prepare(lang, { paths });
  for (const b of batches(lang)) apply(lang, answer(lang, b.id, only(b.messages.map((m) => m.key as string))), { paths });
};

// --- AC-1 ---

describe('prepare: batches with full context (AC-1)', () => {
  it('splits pending messages by en.json group, each message with its context', () => {
    const r = prepare('pl', { paths });
    expect(r).toMatchObject({ new: 10, changed: 0, flagged: 0, total: 10, batches: 3 });
    const all = batches('pl');
    expect(all.map((b) => b.id)).toEqual(['batch-common-1', 'batch-manifest-1', 'batch-popup-1']);
    const common = all[0]!;
    expect(common.messages.map((m) => m.key)).toEqual(['common.save', 'common.cancel', 'common.requests', 'common.importHar', 'common.send']);
    const save = common.messages[0]!;
    expect(save).toMatchObject({ key: 'common.save', source: 'Save', usedIn: ['entrypoints/popup.tsx', 'shared/other.ts'], args: {}, pluralCategories: [] });
    expect(save.maxLength).toMatchObject({ chars: 14, hard: true });
    const requests = common.messages[2]!;
    expect(requests.args).toEqual({ n: { kind: 'plural' } });
    expect(requests.pluralCategories).toEqual(['one', 'few', 'many', 'other']);
    expect(requests.maxLength).toMatchObject({ hard: false }); // a soft hint: not in the committed list
    expect(common.messages[3]).toMatchObject({ dnt: ['HAR'] });
    expect(common.messages[4]).toMatchObject({ dnt: ['Stubstage', 'GET'] });
    const popupHost = all[2]!.messages[0]!;
    expect(popupHost.args).toEqual({ host: { kind: 'plain' } });
    expect(popupHost.usedIn).toEqual(['entrypoints/popup.tsx']);
  });
  it('lists the files that use a message: text.* reads, the manifest by its __MSG_ name; tests and e2e do not count', () => {
    prepare('pl', { paths });
    const used = Object.fromEntries(batches('pl').flatMap((b) => b.messages.map((m) => [m.key as string, m.usedIn])));
    expect(used['common.save']).toEqual(['entrypoints/popup.tsx', 'shared/other.ts']);
    expect(used['common.cancel']).toEqual([]); // only e2e reads it
    expect(used['manifest.name']).toEqual(['shared/manifest.ts']);
  });
  it('manifest keys have hard maximums 75 and 132; the rest of a language has its plural categories (ja: other only)', () => {
    prepare('ja', { paths });
    const manifest = batches('ja')[1]!.messages;
    expect(manifest.map((m) => (m.maxLength as { chars: number; hard: boolean }))).toEqual([
      { chars: 75, hard: true, rule: expect.any(String) },
      { chars: 132, hard: true, rule: expect.any(String) },
      { chars: 75, hard: true, rule: expect.any(String) },
    ]);
    expect(manifest[0]!.usedIn).toEqual(['shared/manifest.ts']);
    expect(batches('ja')[0]!.messages[2]!.pluralCategories).toEqual(['other']);
    expect(batches('ja')[0]!.pluralCategories).toEqual(['other']);
  });
  it('each batch carries the glossary, the DNT list, the stored term choices and the translator notes', () => {
    const b = (prepare('pl', { paths }), batches('pl')[0]!);
    expect(b.glossary.map((g) => g.term)).toEqual(expect.arrayContaining(['mock', 'cue', 'scene']));
    expect(b.dnt).toEqual(expect.arrayContaining(['Stubstage', 'HAR', 'SSE', 'OpenAPI', 'AsyncAPI', 'JSON', 'WebSocket', 'EventSource', 'Base64', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']));
    expect(b.termChoices).toEqual({});
    expect(b.notes.join(' ')).toMatch(/arrow/i);
    expect(b.notes.join(' ')).toMatch(/placeholder/i);
  });
  it('splits a big group by batch size', () => {
    const r = prepare('pl', { paths, batchSize: 2 });
    expect(batches('pl').map((b) => b.id)).toEqual(['batch-common-1', 'batch-common-2', 'batch-common-3', 'batch-manifest-1', 'batch-manifest-2', 'batch-popup-1']);
    expect(r.batches).toBe(6);
  });
  it('maxLengthOf: hard for the committed list and manifest, a 1.5x hint otherwise', () => {
    const keys = new Set(['a.b']);
    expect(maxLengthOf('a.b', 'Save', keys)).toEqual({ chars: 14, hard: true });
    expect(maxLengthOf('a.b', 'Add', keys).chars).toBe(13);
    expect(maxLengthOf('a.b', 'Up', keys).chars).toBe(12);
    expect(maxLengthOf('a.b', 'A long button label', keys).chars).toBe(38);
    expect(maxLengthOf('a.c', 'A sentence of some length here', keys)).toEqual({ chars: 45, hard: false });
    expect(maxLengthOf('manifest.description', 'x', keys)).toEqual({ chars: 132, hard: true });
  });
});

// --- AC-3 ---

describe('prepare: work dir and counts (AC-3)', () => {
  it('writes under the work dir, which is gitignored by default', () => {
    prepare('pl', { paths });
    expect(existsSync(batchFile('pl', 'batch-common-1'))).toBe(true);
    expect(defaultPaths.work.endsWith('apps/extension/.i18n-work')).toBe(true);
    const ignore = readFileSync(fileURLToPath(new URL('../../../.gitignore', import.meta.url)), 'utf8');
    expect(ignore).toContain('apps/extension/.i18n-work/');
  });
  it('prints the pending counts; with nothing pending it prints 0 and writes no batch', () => {
    applyAll();
    const r = prepare('pl', { paths });
    expect(r).toMatchObject({ new: 0, changed: 0, flagged: 0, total: 0, batches: 0, files: [] });
    expect(readdirSync(join(paths.work, 'pl')).filter((f) => f.startsWith('batch-'))).toEqual([]);
  });
  it('the CLI line has new, changed, flagged, total and batches', () => {
    const r = prepare('pl', { paths });
    const line = `${r.lang}: pending ${r.total} (new ${r.new}, changed ${r.changed}, flagged for retranslation ${r.flagged}), ${r.batches} batches`;
    expect(line).toBe('pl: pending 10 (new 10, changed 0, flagged for retranslation 0), 3 batches');
  });
  it('refuses English and a bad tag', () => {
    expect(() => prepare('en', { paths })).toThrow(UsageError);
    expect(() => prepare('PL!', { paths })).toThrow(UsageError);
  });
});

// --- AC-4, AC-6 ---

describe('apply: the gate and the report (AC-4, AC-6)', () => {
  it('writes passing messages in en.json order, and a file it writes passes the validity test', () => {
    prepare('pl', { paths });
    const reverse = Object.fromEntries(Object.entries(only(batches('pl')[0]!.messages.map((m) => m.key as string))).reverse());
    const r = apply('pl', answer('pl', 'batch-common-1', reverse), { paths });
    expect(r).toMatchObject({ kind: 'translations', written: expect.any(Array), rejected: [], status: 'machine' });
    const file = join(paths.locales, 'pl.json');
    expect(Object.keys(flatten(json(file)))).toEqual(['common.save', 'common.cancel', 'common.requests', 'common.importHar', 'common.send']);
    const flat = flatten(json(file));
    expect(checkLanguage(en, flat).problems).toEqual([]);
    expect(checkPlurals('pl', flat)).toEqual([]);
    expect(checkManifestTexts(flat)).toEqual([]);
  });

  it('rejects, with a reason each: invalid ICU, other arguments, a manifest text too long, a dropped DNT term, a hard max, a missing plural category; they stay missing', () => {
    prepare('pl', { paths });
    const bad = {
      'common.save': 'Zapisz teraz i jeszcze więcej', // hard max (Save: 10)
      'common.cancel': 'Anuluj {', // invalid ICU
      'common.requests': '{n, plural, one {# zapytanie} other {# zapytania}}', // lacks few, many
      'common.importHar': 'Importuj plik z sieci', // drops HAR
      'common.send': 'Wyślij żądanie GET do Stubstage',
    };
    const r = apply('pl', answer('pl', 'batch-common-1', bad), { paths });
    if (r.kind !== 'translations') throw new Error('kind');
    expect(r.written).toEqual(['common.send']);
    const reasons = Object.fromEntries(r.rejected.map((x) => [x.key, x.reason]));
    expect(reasons['common.save']).toMatch(/longer than 14 characters/);
    expect(reasons['common.cancel']).toMatch(/^invalid ICU/);
    expect(reasons['common.requests']).toMatch(/plural lacks few, many/);
    expect(reasons['common.importHar']).toMatch(/drops or alters "HAR"/);
    expect(Object.keys(flatten(json(join(paths.locales, 'pl.json'))))).toEqual(['common.send']);
    expect(formatReport(r)).toContain('rejected common.cancel: invalid ICU');
    // the key stays pending
    expect(prepare('pl', { paths })).toMatchObject({ new: 9 });
  });

  it('rejects other argument names and kinds, and manifest limits and the product name', () => {
    prepare('pl', { paths });
    const r1 = apply('pl', answer('pl', 'batch-popup-1', { 'popup.host': 'Mockowanie {site}', 'popup.back': '‹ Wstecz' }), { paths });
    if (r1.kind !== 'translations') throw new Error('kind');
    expect(r1.rejected.map((x) => x.reason)).toEqual([expect.stringMatching(/arguments differ from English/)]);
    const r2 = apply('pl', answer('pl', 'batch-manifest-1', { 'manifest.name': 'Stubstejdż', 'manifest.description': 'x'.repeat(133), 'manifest.actionTitle': 'Stubstage {x}' }), { paths });
    if (r2.kind !== 'translations') throw new Error('kind');
    expect(r2.written).toEqual([]);
    expect(r2.rejected.map((x) => x.key)).toEqual(['manifest.name', 'manifest.description', 'manifest.actionTitle']);
    expect(r2.rejected[0]!.reason).toMatch(/must be "Stubstage"|do not translate/);
    expect(r2.rejected[1]!.reason).toMatch(/longer than 132/);
  });

  it('a DNT term present in English must stay as it is (also inside a message with other words); inflected or translated is rejected', () => {
    expect(dntIn('Import a HAR file via SSE or GET', ['HAR', 'SSE', 'GET', 'JSON'])).toEqual(['HAR', 'SSE', 'GET']);
    expect(dntIn('Wharf and GETTING', ['HAR', 'GET'])).toEqual([]);
    prepare('pl', { paths });
    const r = apply('pl', answer('pl', 'batch-common-1', { 'common.importHar': 'Importuj plik HARu', 'common.send': 'Wyślij żądanie pobrania do Stubstage' }), { paths });
    if (r.kind !== 'translations') throw new Error('kind');
    expect(r.written).toEqual([]);
    expect(r.rejected.map((x) => x.reason)).toEqual(['drops or alters "HAR" (do not translate)', 'drops or alters "GET" (do not translate)']);
  });

  it('stores term choices per language, and later batches carry them (AC-2)', () => {
    prepare('pl', { paths });
    apply('pl', answer('pl', 'batch-common-1', only(['common.save']), { mock: 'mock', scene: 'scena' }), { paths });
    expect(json(join(paths.data, 'state', 'pl.json')).terms).toEqual({ mock: 'mock', scene: 'scena' });
    prepare('pl', { paths });
    expect(batches('pl')[0]!.termChoices).toEqual({ mock: 'mock', scene: 'scena' });
    expect(() => prepare('de', { paths })).not.toThrow();
    expect(batches('de')[0]!.termChoices).toEqual({}); // per language
    // a later run: the stored choice wins, the other offer is reported
    const r = apply('pl', answer('pl', 'batch-common-1', only(['common.cancel']), { scene: 'scenariusz', cue: 'sygnał' }), { paths });
    if (r.kind !== 'translations') throw new Error('kind');
    expect(r.termsStored).toEqual(['cue']);
    expect(r.termsKept).toEqual([{ term: 'scene', kept: 'scena', offered: 'scenariusz' }]);
    expect(formatReport(r)).toContain('term choice kept: "scene" stays "scena"');
    expect((json(join(paths.data, 'state', 'pl.json')).terms as Record<string, string>).scene).toBe('scena');
  });

  it('rejects an unusable file with a message and writes nothing: malformed JSON, schema, unknown keys, keys not in the batch, wrong language, missing batch', () => {
    prepare('pl', { paths });
    const bad = (body: unknown, message: RegExp) => {
      const file = typeof body === 'string' ? (write(join(paths.work, 'x.json'), body), join(paths.work, 'x.json')) : outFile('x', body);
      expect(() => apply('pl', file, { paths })).toThrow(message);
    };
    bad('{ nope', /x\.json/);
    bad([], /must be a JSON object/);
    bad({ hello: 1 }, /neither a translator output/);
    bad({ lang: 'pl', batch: 'batch-common-1', translations: {}, extra: 1 }, /unknown field extra/);
    bad({ lang: 'de', batch: 'batch-common-1', translations: {} }, /"lang" is "de", expected "pl"/);
    bad({ lang: 'pl', batch: 'batch-common-1', translations: { 'common.save': 5 } }, /must be a string/);
    bad({ lang: 'pl', batch: 'batch-common-1', translations: { 'common.nope': 'x' } }, /not in en\.json: common\.nope/);
    bad({ lang: 'pl', batch: 'batch-common-1', translations: { 'popup.back': 'x' } }, /not in batch batch-common-1: popup\.back/);
    bad({ lang: 'pl', batch: 'batch-nope-1', translations: {} }, /batch batch-nope-1 not found/);
    bad({ lang: 'pl', batch: '../x', translations: {} }, /"batch" must be the id of a batch/);
    bad({ lang: 'pl', batch: 'batch-common-1', translations: {}, terms: { a: '' } }, /term "a"/);
    expect(existsSync(join(paths.locales, 'pl.json'))).toBe(false);
    expect(existsSync(join(paths.locales, 'status.json'))).toBe(false);
  });

  it('exit code: 1 on an unusable file, 0 when only messages are rejected', () => {
    prepare('pl', { paths });
    expect(() => main(['apply', 'pl', join(paths.work, 'missing.json'), '--work', paths.work])).toThrow(UsageError);
    const file = answer('pl', 'batch-common-1', { 'common.cancel': 'Anuluj {' });
    expect(() => apply('pl', file, { paths })).not.toThrow();
  });

  it('refuses to write when the file would not pass the validity test (a person-edited entry that is broken)', () => {
    prepare('pl', { paths });
    apply('pl', answer('pl', 'batch-common-1', only(['common.save'])), { paths });
    const file = join(paths.locales, 'pl.json');
    write(file, { common: { save: 'Zapisz', cancel: 'Anuluj {' } });
    prepare('pl', { paths });
    expect(() => apply('pl', answer('pl', 'batch-common-1', only(['common.importHar'])), { paths })).toThrow(/would not pass the validity test/);
    expect(json(file)).toEqual({ common: { save: 'Zapisz', cancel: 'Anuluj {' } });
  });
});

// --- AC-5 ---

describe('state and incremental work (AC-5)', () => {
  it('only new keys or keys whose English changed are pending; the state holds key to hash', () => {
    applyAll();
    const state = json(join(paths.data, 'state', 'pl.json')) as { hashes: Record<string, string> };
    expect(Object.keys(state.hashes)).toEqual(Object.keys(en));
    expect(state.hashes['common.save']).toBe(hashOf('Save'));
    expect(prepare('pl', { paths }).total).toBe(0);
    write(join(paths.locales, 'en.json'), { ...EN, common: { ...EN.common, save: 'Save it', added: 'Added' } });
    const r = prepare('pl', { paths });
    expect(r).toMatchObject({ new: 1, changed: 1, total: 2 });
    const msgs = batches('pl')[0]!.messages;
    expect(msgs.map((m) => [m.key, m.kind])).toEqual([['common.save', 'changed'], ['common.added', 'new']]);
    expect(msgs[0]!.previousTranslation).toBe('Zapisz');
  });

  it('never overwrites a person-edited translation; apply rejects a stale output for it', () => {
    applyAll();
    const file = join(paths.locales, 'pl.json');
    const tree = json(file) as { common: Record<string, string> };
    tree.common.cancel = 'Rezygnuję';
    write(file, tree);
    // a stale batch (made before) tries to overwrite it
    prepare('pl', { paths });
    write(join(paths.locales, 'en.json'), { ...EN, popup: { ...EN.popup, host: 'Mocking {host} now' } });
    prepare('pl', { paths });
    const stale = outFile('stale', { lang: 'pl', batch: 'batch-popup-1', translations: { 'popup.host': 'Mockowanie {host} teraz' } });
    apply('pl', stale, { paths });
    expect(json(file)).toMatchObject({ common: { cancel: 'Rezygnuję' }, popup: { host: 'Mockowanie {host} teraz' } });
    // the batch list does not name the edited key, and re-sending it is rejected
    const resend = outFile('resend', { lang: 'pl', batch: 'batch-popup-1', translations: { 'popup.host': 'Znowu' } });
    const r = apply('pl', resend, { paths });
    if (r.kind !== 'translations') throw new Error('kind');
    expect(r.rejected).toEqual([{ key: 'popup.host', reason: expect.stringMatching(/not pending/) }]);
    expect((json(file) as { popup: { host: string } }).popup.host).toBe('Mockowanie {host} teraz');
  });

  it('a translation with no hash (made by hand) is left alone, never pending', () => {
    write(join(paths.locales, 'pl.json'), { common: { save: 'Zapisz!' } });
    expect(prepare('pl', { paths })).toMatchObject({ new: 9 });
    write(join(paths.locales, 'en.json'), { ...EN, common: { ...EN.common, save: 'Save now' } });
    expect(prepare('pl', { paths }).new).toBe(9);
  });

  it('removal happens when apply runs', () => {
    applyAll();
    write(join(paths.locales, 'en.json'), { ...EN, common: { ...EN.common, extra: 'Extra' }, popup: { back: EN.popup.back } });
    prepare('pl', { paths });
    const r = apply('pl', answer('pl', 'batch-common-1', { 'common.extra': 'Dodatek' }), { paths });
    if (r.kind !== 'translations') throw new Error('kind');
    expect(r.removed).toEqual(['popup.host']);
    expect(Object.keys(flatten(json(join(paths.locales, 'pl.json'))))).not.toContain('popup.host');
    expect(Object.keys((json(join(paths.data, 'state', 'pl.json')) as { hashes: object }).hashes)).not.toContain('popup.host');
  });

  it('removal alone needs no batch: apply with no file drops what left en.json', () => {
    applyAll();
    write(join(paths.locales, 'en.json'), { ...EN, common: { save: EN.common.save } });
    expect(prepare('pl', { paths })).toMatchObject({ total: 0, removed: 4, batches: 0 });
    const r = apply('pl', undefined, { paths });
    if (r.kind !== 'translations') throw new Error('kind');
    expect(r.removed).toHaveLength(4);
    const kept = Object.keys(flatten(json(join(paths.locales, 'pl.json'))));
    expect(kept).toEqual(['common.save', 'manifest.name', 'manifest.description', 'manifest.actionTitle', 'popup.host', 'popup.back']);
    expect(Object.keys((json(join(paths.data, 'state', 'pl.json')) as { hashes: object }).hashes)).toEqual(kept);
  });

  it('interrupted work resumes: prepare lists only what is not applied, and applied batches are not redone', () => {
    prepare('pl', { paths });
    apply('pl', answer('pl', 'batch-common-1', only(['common.save', 'common.cancel', 'common.requests', 'common.importHar', 'common.send'])), { paths });
    const r = prepare('pl', { paths });
    expect(r).toMatchObject({ total: 5, batches: 2 });
    expect(batches('pl').map((b) => b.id)).toEqual(['batch-manifest-1', 'batch-popup-1']);
    expect(existsSync(batchFile('pl', 'batch-common-1'))).toBe(false);
  });

  it('an empty translation is accepted when the English message is empty, and rejected when it is not (D-4)', () => {
    const en2 = { 'sample.modes.enum.hint': '', 'common.add': 'Add' };
    const base = { lang: 'de', en: en2, dnt: [] as string[], limitKeys: new Set<string>() };
    expect(rejectReason({ ...base, key: 'sample.modes.enum.hint', source: '', message: '' })).toBeUndefined();
    expect(rejectReason({ ...base, key: 'sample.modes.enum.hint', source: '', message: '  ' })).toBeUndefined();
    expect(rejectReason({ ...base, key: 'common.add', source: 'Add', message: '' })).toBe('empty message');
    expect(rejectReason({ ...base, key: 'sample.modes.enum.hint', source: '', message: undefined as unknown as string })).toBe('empty message');
  });

  it('hard maximum lets normal short-button translations pass (de Add, Up)', () => {
    const keys = new Set(['common.add', 'common.up']);
    const en2 = { 'common.add': 'Add', 'common.up': 'Up' };
    const base = { source: '', lang: 'de', en: en2, dnt: [] as string[], limitKeys: keys };
    expect(rejectReason({ ...base, key: 'common.add', source: 'Add', message: 'Hinzufügen' })).toBeUndefined();
    expect(rejectReason({ ...base, key: 'common.up', source: 'Up', message: 'Nach oben' })).toBeUndefined();
    expect(rejectReason({ ...base, key: 'common.up', source: 'Up', message: 'Ganz weit nach oben' })).toMatch(/longer than 12/);
  });

  it('untracked keys: prepare counts them, adopt records hashes so English changes re-queue them', () => {
    write(join(paths.locales, 'pl.json'), { common: { save: 'Zapisz' } });
    const r = prepare('pl', { paths });
    expect(r.untracked).toBe(1);
    expect(formatPrepare(r)).toMatch(/1 key untracked.*adopt pl/);
    expect(formatPrepare(r)).toMatch(/apply ALL outputs/);
    expect(adopt('pl', { paths }).adopted).toEqual(['common.save']);
    expect(prepare('pl', { paths }).untracked).toBe(0);
    expect(adopt('pl', { paths }).adopted).toEqual([]);
    write(join(paths.locales, 'en.json'), { ...EN, common: { ...EN.common, save: 'Save it' } });
    expect(prepare('pl', { paths })).toMatchObject({ changed: 1 });
  });

  it('the language file keeps en.json order and nesting', () => {
    prepare('pl', { paths });
    apply('pl', answer('pl', 'batch-popup-1', only(['popup.back', 'popup.host'])), { paths });
    apply('pl', answer('pl', 'batch-common-1', only(['common.send', 'common.save'])), { paths });
    expect(json(join(paths.locales, 'pl.json'))).toEqual({ common: { save: 'Zapisz', send: PL['common.send'] }, popup: { host: 'Mockowanie {host}', back: '‹ Wstecz' } });
    expect(Object.keys(flatten(json(join(paths.locales, 'pl.json'))))).toEqual(['common.save', 'common.send', 'popup.host', 'popup.back']);
  });
});

// --- AC-7 ---

describe('check-input and the checker verdict (AC-7)', () => {
  const verdict = (flagged: { key: string; reason: string }[], packet?: string) => outFile('verdict', { lang: 'pl', ...(packet ? { packet } : {}), flagged });

  it('writes review packets: source, translation and the context of AC-1 per key', () => {
    applyAll();
    const r = checkInput('pl', { paths });
    expect(r).toMatchObject({ total: 10, packets: 3 });
    const packet = json(join(paths.work, 'pl', 'review-common-1.json')) as unknown as Batch;
    expect(packet.messages[0]).toMatchObject({ key: 'common.save', source: 'Save', translation: 'Zapisz', usedIn: expect.any(Array), maxLength: expect.any(Object), args: {}, pluralCategories: [] });
    expect(packet.glossary.length).toBeGreaterThan(0);
    expect(packet.dnt).toContain('HAR');
  });

  it('flags a key for one retranslation round: prepare emits it with the reason and the previous translation', () => {
    applyAll();
    checkInput('pl', { paths });
    const r = apply('pl', verdict([{ key: 'common.cancel', reason: 'wrong term' }], 'review-common-1'), { paths });
    expect(r).toMatchObject({ kind: 'verdict', queued: [{ key: 'common.cancel', reason: 'wrong term' }], stillFlagged: [] });
    expect(prepare('pl', { paths })).toMatchObject({ flagged: 1, new: 0, changed: 0, total: 1, batches: 1 });
    const message = batches('pl')[0]!.messages[0]!;
    expect(message).toMatchObject({ key: 'common.cancel', kind: 'flagged', checkerReason: 'wrong term', previousTranslation: 'Anuluj' });
    // the retranslation is applied; the checker flags it again: it stays written and is listed as still flagged, not queued again
    apply('pl', answer('pl', 'batch-common-1', { 'common.cancel': 'Przerwij' }), { paths });
    expect(flatten(json(join(paths.locales, 'pl.json')))['common.cancel']).toBe('Przerwij');
    const again = apply('pl', verdict([{ key: 'common.cancel', reason: 'still wrong' }]), { paths });
    expect(again).toMatchObject({ queued: [], stillFlagged: [{ key: 'common.cancel', reason: 'still wrong' }] });
    expect(formatReport(again)).toContain('still flagged (kept, not queued again) common.cancel: still wrong');
    expect(prepare('pl', { paths })).toMatchObject({ flagged: 0, total: 0, batches: 0 });
    expect(flatten(json(join(paths.locales, 'pl.json')))['common.cancel']).toBe('Przerwij');
    // a second round is never started, even after another verdict
    apply('pl', verdict([{ key: 'common.cancel', reason: 'again' }]), { paths });
    expect(prepare('pl', { paths }).total).toBe(0);
  });

  it('a rejected retranslation keeps the previous translation and stays queued; a changed English resets the round', () => {
    applyAll();
    apply('pl', verdict([{ key: 'common.save', reason: 'meh' }]), { paths });
    prepare('pl', { paths });
    const r = apply('pl', answer('pl', 'batch-common-1', { 'common.save': 'Zapisz {' }), { paths });
    if (r.kind !== 'translations') throw new Error('kind');
    expect(r.rejected).toHaveLength(1);
    expect(flatten(json(join(paths.locales, 'pl.json')))['common.save']).toBe('Zapisz');
    expect(prepare('pl', { paths }).flagged).toBe(1);
    // English changes: it is a changed message now, the flag is gone after apply
    write(join(paths.locales, 'en.json'), { ...EN, common: { ...EN.common, save: 'Save it' } });
    expect(prepare('pl', { paths })).toMatchObject({ changed: 1, flagged: 0 });
    apply('pl', answer('pl', 'batch-common-1', { 'common.save': 'Zapisz to' }), { paths });
    expect(prepare('pl', { paths }).total).toBe(0);
  });

  it('a verdict with an unknown key, a bad shape or a packet that does not hold the key is unusable', () => {
    applyAll();
    checkInput('pl', { paths });
    expect(() => apply('pl', verdict([{ key: 'common.nope', reason: 'x' }]), { paths })).toThrow(/not in en\.json/);
    expect(() => apply('pl', outFile('v2', { lang: 'pl', flagged: [{ key: 'common.save' }] }), { paths })).toThrow(/flagged\[0\]/);
    expect(() => apply('pl', outFile('v3', { lang: 'pl', flagged: 'x' }), { paths })).toThrow(/list of/);
    expect(() => apply('pl', verdict([{ key: 'popup.back', reason: 'x' }], 'review-common-1'), { paths })).toThrow(/not in packet review-common-1/);
    expect(() => apply('pl', verdict([], 'review-nope-1'), { paths })).toThrow(/packet review-nope-1 not found/);
  });

  it('a verdict with a packet marks every key of the packet as checked: check-input does not list it again', () => {
    applyAll();
    checkInput('pl', { paths });
    apply('pl', verdict([], 'review-common-1'), { paths });
    expect(checkInput('pl', { paths })).toMatchObject({ total: 5, packets: 2 });
  });
});

// --- AC-11 ---

describe('status: machine until a person reviews (AC-11)', () => {
  it('apply adds `machine` for a new language and never takes the status file for a language', () => {
    applyAll();
    expect(readStatus(paths.locales)).toEqual({ pl: 'machine' });
    expect(languageTags(paths.locales)).toEqual(['en', 'pl']);
    expect(Object.keys(json(join(paths.locales, 'status.json')))).toEqual(['pl']);
  });

  it('a reviewed language stays reviewed when English changes; the report lists keys machine-translated since review', () => {
    applyAll();
    markReviewed('pl', { paths });
    expect(readStatus(paths.locales)).toEqual({ pl: 'reviewed' });
    write(join(paths.locales, 'en.json'), { ...EN, common: { ...EN.common, save: 'Save it' } });
    prepare('pl', { paths });
    const r = apply('pl', answer('pl', 'batch-common-1', { 'common.save': 'Zapisz to' }), { paths });
    if (r.kind !== 'translations') throw new Error('kind');
    expect(r.status).toBe('reviewed');
    expect(readStatus(paths.locales)).toEqual({ pl: 'reviewed' });
    expect(r.machineSinceReview).toEqual(['common.save']);
    expect(formatReport(r)).toContain('machine-translated since review (1): common.save');
    markReviewed('pl', { paths });
    expect((json(join(paths.data, 'state', 'pl.json')) as { machineSince: string[] }).machineSince).toEqual([]);
  });

  it('mark-reviewed needs a language file', () => {
    expect(() => markReviewed('pl', { paths })).toThrow(/no pl\.json/);
  });
});

// --- AC-9 ---

describe('offline (AC-9)', () => {
  it('no script of the tooling makes a network call or reads a key', () => {
    for (const file of ['i18n-translate.mjs', 'i18n-prompts/translator.md', 'i18n-prompts/checker.md']) {
      const body = readFileSync(join(scripts, file), 'utf8');
      if (file.endsWith('.mjs')) {
        expect(body, file).not.toMatch(/\bfetch\s*\(|node:https?|node:net|\bhttps?:\/\/|XMLHttpRequest|WebSocket\(|process\.env/);
      }
      expect(body, file).not.toMatch(/OPENROUTER|API_KEY|apiKey/i);
    }
  });
});
