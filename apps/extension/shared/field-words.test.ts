import { afterEach, describe, expect, it } from 'vitest';
import { buildRetryPrompt, tryCheck, type Failure, type Kind, type PendingPack, type Slot } from '@stubstage/core/ai-scenarios';
import { checkMock } from '@stubstage/core/check';
import { ENDPOINTS } from './ai-scenario-fixtures';
import { reviewView } from './ai-review-view';
import { progressView } from './ai-run-view';
import { fieldAt, fieldParts } from './field-words';
import de from './text/compiled/de.json' with { type: 'json' };
import es from './text/compiled/es.json' with { type: 'json' };
import ja from './text/compiled/ja.json' with { type: 'json' };
import pl from './text/compiled/pl.json' with { type: 'json' };
import { checkText, scenarioWords } from './text/compose';
import { i18n, text, type Catalog } from './text/text';

describe('the field inside a check sentence (gh-58e2 D-5)', () => {
  it('English: the field leads, the words follow', () => {
    expect(fieldParts('total', 'total must be a number', true)).toEqual({ before: '', after: ' must be a number' });
    expect(fieldParts('steps[1].price', 'steps[1].price is missing', true)).toEqual({ before: '', after: ' is missing' });
    expect(fieldParts('status', 'status 404 is not in the API file', true)).toEqual({ before: '', after: ' 404 is not in the API file' });
  });
  it('another word order: the field stands wherever the language puts it (verb last, particle after, text before)', () => {
    expect(fieldParts('price', 'priceは3以上である必要があります', true)).toEqual({ before: '', after: 'は3以上である必要があります' });
    expect(fieldParts('price', 'Das Feld price muss mindestens 3 sein', true)).toEqual({ before: 'Das Feld ', after: ' muss mindestens 3 sein' });
    expect(fieldParts('a', 'Das Feld a muss eine Zahl sein', true)).toEqual({ before: 'Das Feld ', after: ' muss eine Zahl sein' }); // not the "a" of "Das"
  });
  it('a path is found whole: not inside a longer path or word', () => {
    expect(fieldAt('items.id must be a number', 'id')).toBe(-1);
    expect(fieldAt('id must be a number', 'id')).toBe(0);
    expect(fieldAt('the identity is missing', 'id')).toBe(-1);
    expect(fieldAt('x.y is missing', 'x')).toBe(-1);
    expect(fieldAt('x is missing', '')).toBe(-1);
  });
  it('words that follow the field (a scenario shape, a text kept earlier) get the field in front, as before', () => {
    expect(fieldParts('body', 'the body is not JSON text', false)).toEqual({ before: '', after: ' the body is not JSON text' });
    expect(fieldParts('status', 'status 400 does not fit this step', false)).toEqual({ before: '', after: ' 400 does not fit this step' });
    expect(fieldParts('total', 'must be a number', true)).toEqual({ before: '', after: ' must be a number' }); // a sentence that lost its field: same as before
  });
});

const catalogs = { en: {}, de, es, ja, pl } as unknown as Record<'en' | 'de' | 'es' | 'ja' | 'pl', Catalog>;
const languages = Object.keys(catalogs) as (keyof typeof catalogs)[];
const use = (tag: keyof typeof catalogs) => i18n.switchTo(tag, catalogs[tag]);

const slotOf = (kind: Kind): Slot => ({ slot: 0, kind });
const ctx = (key: 'users' | 'feed') => ({ endpoint: ENDPOINTS[key]!, text: checkText, words: scenarioWords });
/** A try with a status its kind may not use. */
function statusFailure(kind: Kind, status: number): Failure {
  const slot = slotOf(kind);
  const cue = { status, body: null, delayMs: null };
  const answer = { slot: 0, kind, name: 'A try', intent: '', marked: 'valid', breaksField: null, breaksRule: null, steps: [], streamStatus: kind === 'stream' ? status : null, cues: kind === 'stream' ? [] : kind === 'goodBadGood' ? [cue, cue, cue] : [cue] };
  const r = tryCheck(answer, slot, ctx(kind === 'stream' ? 'feed' : 'users'));
  if (r.ok) throw new Error('expected a failure');
  return r.failure;
}
/** The progress row's note while the slot is tried again. */
const noteOf = (kind: Kind, failure: Failure): string => progressView(1, [{ ...slotOf(kind), state: 'checking', tries: 2, failure }], 'm').rows[0]!.note!;
/** The words of the "dropped" box, as the page writes them. */
function boxOf(failure: Omit<Failure, 'sentence'> & { sentence?: true }): string {
  const pack = { endpoint: 'GET /x', provider: 'ollama', scenarios: [], dropped: [{ ...failure, slot: 0, name: 'A try', kind: 'error', tries: 3 }] } as unknown as PendingPack;
  const d = reviewView(pack, undefined).dropped[0]!;
  return `${d.before}${d.field}${d.after}`;
}

describe('#297: a status problem says "status" once', () => {
  afterEach(() => use('en'));
  const cases: [Kind, number][] = [['error', 200], ['stream', 201], ['goodBadGood', 201], ['missing', 400]];

  it.each(cases)('#297 AC-1: %s, the row and the box show the sentence alone', (kind, status) => {
    const failure = statusFailure(kind, status);
    const sentence = scenarioWords.statusKind(kind, status);
    expect(noteOf(kind, failure)).toBe(text.ai.gen.tryOf({ n: 2, why: sentence }));
    expect(boxOf(failure)).toBe(`${sentence}.`);
  });

  it.each(languages.filter((l) => l !== 'en').flatMap((l) => cases.map(([k, s]) => [l, k, s] as const)))('#297 AC-2: %s %s, the sentence alone', (lang, kind, status) => {
    use(lang);
    const failure = statusFailure(kind, status);
    const sentence = scenarioWords.statusKind(kind, status);
    expect(noteOf(kind, failure)).toBe(text.ai.gen.tryOf({ n: 2, why: sentence }));
    expect(boxOf(failure)).toBe(`${sentence}.`);
  });

  it.each(languages)('#297 AC-3: %s, an API-check `status` problem does not double the word', (lang) => {
    use(lang);
    const mock = { id: 'm', sceneId: 's', name: 'n', enabled: true, match: { methods: ['GET'], url: { type: 'param' as const, value: '/api/users/:id' } }, sequence: { pick: 'order' as const, after: 'last' as const, cues: [{ type: 'response' as const, status: 418 }] } };
    const checked = checkMock(mock, [ENDPOINTS.users!], checkText);
    if (checked.state !== 'checked') throw new Error(checked.state);
    const p = checked.problems[0]!;
    expect(p.rule).toBe('status');
    // The check box (CheckBox) writes before, the field unless the parts are bare, after.
    const parts = fieldParts(p.field, p.message, true);
    expect(`${parts.before}${parts.bare ? '' : p.field}${parts.after}`).toBe(p.message);
    // The AI tab: the row and the box.
    const failure: Failure = { field: p.field, rule: p.rule, message: p.message, sentence: true };
    expect(noteOf('error', failure)).toBe(text.ai.gen.tryOf({ n: 2, why: p.message }));
    expect(boxOf(failure)).toBe(`${p.message}.`);
  });

  it('#297 AC-4: shape words still follow the field, and a dropped entry kept without the flag stays readable', () => {
    const shape: Failure = { field: 'body', rule: 'other', message: 'the body is not JSON text', reason: 'body' };
    expect(noteOf('error', shape)).toBe(text.ai.gen.tryOf({ n: 2, why: 'body the body is not JSON text' }));
    expect(boxOf(shape)).toBe('body the body is not JSON text.');
    expect(boxOf({ field: 'status', rule: 'status', message: 'status 200 is not a 4xx or 5xx the API file lists' })).toBe('status 200 is not a 4xx or 5xx the API file lists.');
  });

  it('#297 AC-5: the retry prompt does not change with the flag and holds no message', () => {
    const failure = statusFailure('error', 200);
    const old = { field: failure.field, rule: failure.rule };
    const prompt = buildRetryPrompt('{}', slotOf('error'), failure);
    expect(prompt).toBe(buildRetryPrompt('{}', slotOf('error'), old));
    expect(prompt).not.toContain(failure.message);
  });
});
