import { describe, expect, it } from 'vitest';
import type { ProblemText } from './problem-text';
import { i18n, text, type Catalog, type Text } from './text/text';

// AC-2: the wrapper is typed from en.json. Each `@ts-expect-error` below must stay an error: when a wrong call starts to compile,
// `pnpm typecheck` fails on the unused directive. The function is never called; the checker is the test.
export function wrongCalls(): void {
  // a key that is not in en.json
  // @ts-expect-error no such key
  void text.common.notAKey;
  // @ts-expect-error no such group
  void text.nothing.save;
  // a name that is not a value of the message
  // @ts-expect-error the value is `n`
  void text.common.requests({ count: 2 });
  // @ts-expect-error a missing value
  void text.common.requests({});
  // a wrong type: plural and number take a number
  // @ts-expect-error `n` is a plural: a number
  void text.common.requests({ n: '2' });
  // @ts-expect-error `done` is a number
  void text.har.progress({ done: '1', total: 2 });
  // a select takes one of its options
  // @ts-expect-error `kind` is one of the options of the select
  void text.scenarioCheck.statusKind({ kind: 'nonsense', status: 200 });
  // @ts-expect-error `swagger` is true or false
  void text.importer.openApiName({ swagger: 'yes', version: '1' });
  // a message without values is a string, not a function
  // @ts-expect-error a plain message is not called
  void text.common.save();
  // a message with values is a function, not a string
  // @ts-expect-error a message with values is called with them
  const asString: string = text.common.requests;
  void asString;
  // a core problem code with no message in en.json fails the typecheck
  // @ts-expect-error NOT_HAR has no message here
  const noMessage: ProblemText = {} as Omit<Text['problem'], 'NOT_HAR'>;
  void noMessage;
}

describe('typed wrapper (AC-2)', () => {
  it('right calls type-check and render', () => {
    expect(text.common.save).toBe('Save');
    expect(text.common.requests({ n: 2 })).toBe('2 requests');
    expect(text.scenarioCheck.statusKind({ kind: 'error', status: 200 })).toBe('status 200 is not a 4xx or 5xx the API file lists');
    expect(text.importer.openApiName({ swagger: true, version: '2.0' })).toBe('Swagger 2.0');
    expect(text.common.idCannotChange({ what: 'scene' })).toBe('The id of a scene cannot change');
  });
  it.each(['en', 'de', 'es', 'ja', 'pl'])('#297 AC-2: the %s status sentences name the status themselves, so no field goes in front', async (tag) => {
    const catalog = (await import(`./text/compiled/${tag}.json`)) as { default: Catalog };
    i18n.switchTo(tag, catalog.default);
    try {
      for (const kind of ['error', 'stream', 'goodBadGood', 'other'] as const) expect(text.scenarioCheck.statusKind({ kind, status: 200 })).toMatch(/(status|estado|ステータス) 200/i);
    } finally {
      i18n.switchTo('en', catalog.default);
    }
  });
  it('every problem code of core has a message', () => {
    const table: ProblemText = text.problem;
    expect(typeof table.NOT_HAR).toBe('string');
    expect(typeof table.NEWER_VERSION).toBe('function');
  });
});
