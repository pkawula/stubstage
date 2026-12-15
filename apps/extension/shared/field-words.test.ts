import { describe, expect, it } from 'vitest';
import { fieldAt, fieldParts } from './field-words';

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
