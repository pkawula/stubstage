import { describe, expect, it } from 'vitest';
import { readOpenApi } from '@stubstage/core/openapi';
import { detectImport } from '@stubstage/core/detect';
import { parseImport } from '@stubstage/core/format';
import { readHar } from '@stubstage/core/har';
import { explain, explainDetected, extraName, fileNameOf, remoteUsers } from './openapi-view';

const harErrors = (text: string) => {
  const r = readHar(text);
  if (r.ok) throw new Error('expected errors');
  return r.errors;
};
const stubErrors = (text: string) => {
  const r = parseImport(text);
  if (r.ok) throw new Error('expected errors');
  return r.errors;
};

const errorsOf = (text: string) => {
  const r = readOpenApi(text);
  if (r.ok) throw new Error('expected errors');
  return r.errors;
};

describe('explain (plain errors)', () => {
  it('a schema fragment says it is only part of a file, what is missing and what to copy', () => {
    const e = explain(errorsOf('Order:\n  type: object\n'), true);
    expect(e.title).toBe('This is only part of an API file');
    expect(e.lines).toEqual(['It has no openapi line and no paths, so there are no endpoints to mock.']);
    expect(e.fix).toBe('Copy the whole file. On docs pages, look for a Download or Copy OpenAPI button.');
    expect(explain(errorsOf('openapi: 3.0.0\ninfo: {}\n'), true).lines).toEqual(['It has no paths, so there are no endpoints to mock.']);
  });
  it('a parse error is a sentence with its line, and no (file) prefix', () => {
    const e = explain(errorsOf('{"openapi": "3.0.0", '), false);
    expect(e.title).toBe('This file could not be read');
    expect(e.lines[0]).toMatch(/^Line \d+, column \d+ is not valid JSON: .+\.$/);
    expect(e.where).toBeUndefined();
    expect(JSON.stringify(e)).not.toContain('(file)');
  });
  it('a problem with a known place names it', () => {
    const e = explain(errorsOf('openapi: 3.0.0\ninfo: {}\npaths:\n  /a:\n    get:\n      responses:\n        "200": { $ref: "#/nope" }\n'), true);
    expect(e.where).toBe('paths./a.get.responses.200');
    expect(e.lines[0]).toContain('#/nope');
  });
  it('several problems get a count title and a list', () => {
    const e = explain([{ path: 'a', message: 'x' }, { path: '(file)', message: 'y' }], false);
    expect(e.title).toBe('This file has 2 problems');
    expect(e.list).toEqual([{ message: 'x', where: 'a' }, { message: 'y', where: undefined }]);
  });
});

describe('rows and remote users', () => {
  it('shows the name only when it differs from METHOD path', () => {
    expect(extraName({ method: 'GET', path: '/a', name: 'GET /a' })).toBeUndefined();
    expect(extraName({ method: 'GET', path: '/a', name: 'List' })).toBe('List');
  });
  it('names the remote files each endpoint uses', () => {
    expect(fileNameOf('https://s.dev/x/money.yaml')).toBe('money.yaml');
    expect(fileNameOf('./other.yaml')).toBe('other.yaml');
    const r = readOpenApi('openapi: 3.0.0\ninfo: {}\npaths:\n  /a:\n    get:\n      responses:\n        "200": { description: ok, content: { application/json: { schema: { $ref: "https://s.dev/money.yaml#/M" } } } }\n  /b:\n    get:\n      responses: {}\n');
    if (!r.ok) throw new Error('read');
    expect(remoteUsers(r.file.endpoints).map((u) => [u.endpoint.id, u.files])).toEqual([['GET /a', ['money.yaml']]]);
  });
});

describe('every error has a title, a plain sentence and what to do (AC-4)', () => {
  const big = (n: number) => ({ path: '(file)', message: `The file is larger than ${n} MB` });
  const cases: [string, ReturnType<typeof explain>][] = [
    ['invalid JSON', explain(errorsOf('{"openapi": "3.0.0", '), false)],
    ['invalid YAML tab', explain(errorsOf('openapi: 3.0.0\npaths:\n\t/a: 1\n'), false)],
    ['invalid YAML indent', explain(errorsOf('openapi: 3.0.0\ninfo:\n  a: 1\n b: 2\n'), false)],
    ['invalid YAML duplicate key', explain(errorsOf('openapi: 3.0.0\na: 1\na: 2\n'), true)],
    ['empty', explain(errorsOf('  '), false)],
    ['too big api', explain([big(10)], false)],
    ['too big har', explain([big(100)], false)],
    ['fragment', explain(errorsOf('Order:\n  type: object\n'), true)],
    ['unsupported version', explain(errorsOf('openapi: 4.0.0\ninfo: {}\npaths: {a: 1}\n'), false)],
    ['missing ref', explain(errorsOf('openapi: 3.0.0\ninfo: {}\npaths:\n  /a:\n    get:\n      responses:\n        "200": { $ref: "#/nope" }\n'), true)],
    ['no endpoints', explain(errorsOf('openapi: 3.0.0\ninfo: {}\npaths: {}\n'), false)],
    ['not a har', explain([{ path: '(file)', message: 'This is not a HAR file: no log.entries' }], false)],
    ['stubstage schema', explain([{ path: 'mocks[0].sequence.cues[0].status', message: 'Expected a number' }], false)],
    ['proto', explain(errorsOf('openapi: 3.0.0\n__proto__: {}\npaths: {}\n'), false)],
    ['too deep', explain(errorsOf('{"a":'.repeat(150) + '1' + '}'.repeat(150)), false)],
    ['unknown', explainDetected(detectImport('hello'), false)!],
    ['fragment (detect)', explainDetected(detectImport('Order:\n  type: object\n'), true)!],
    ['asyncapi', explainDetected(detectImport('asyncapi: 2.6.0\n'), false)!],
    ['broken paste', explainDetected(detectImport('a: 1\n\tb: 2\n'), true)!],
    ['empty (detect)', explainDetected(detectImport(''), true)!],
    ['har with no usable requests', explain(harErrors('{"log":{"entries":[]}}'), false, 'har')],
    ['stubstage file with no mocks', explain(stubErrors('{"version":1,"mocks":[],"scenes":[]}'), false, 'stubstage')],
  ];
  it.each(cases)('%s', (_n, e) => {
    expect(e.title.length).toBeGreaterThan(0);
    expect(e.lines.length + e.list.length).toBeGreaterThan(0);
    expect(e.fix.length).toBeGreaterThan(0);
    const all = JSON.stringify(e);
    expect(all).not.toMatch(/BAD_INDENT|YAMLParseError|TAB_AS_INDENT|DUPLICATE_KEY|at line \d+, col|\(file\)|\n\s+at /);
  });
  it('wording of the new cases', () => {
    expect(explain([big(10)], false).lines[0]).toBe('It is larger than 10 MB, the most Stubstage reads for an API or Stubstage file.');
    expect(explainDetected(detectImport('hello'), false)!.lines[0]).toBe('Not a file Stubstage knows: no openapi, swagger, asyncapi or log key at the top');
    expect(explainDetected(detectImport('Order:\n  type: object\n'), true)!.lines[0]).toBe('It has a schema called Order, but no openapi line and no paths, so there are no endpoints to mock.');
    expect(explainDetected(detectImport('asyncapi: 2.6.0\n'), false)!.title).toBe("AsyncAPI 2.6.0 files can't be imported yet");
    expect(explainDetected(detectImport('openapi: 3.0.0\npaths: {}\n'), false)).toBeUndefined();
  });
  it('only blank text is called empty (R-1)', () => {
    const har = explain(harErrors('{"log":{"entries":[]}}'), false, 'har');
    expect(har.title).toBe('There are no requests to mock');
    expect(har.lines).toEqual(['It has no requests Stubstage can mock (only failed or non-HTTP calls, or none at all).']);
    const stub = explain(stubErrors('{"version":1,"mocks":[],"scenes":[]}'), true, 'stubstage');
    expect(stub.title).toBe('There are no mocks in this file');
    expect(stub.lines).toEqual(['It is a Stubstage file, but it has no mocks and no scenes.']);
    expect(JSON.stringify([har, stub])).not.toMatch(/empty|nothing to read/i);
    expect(explain(harErrors('  '), false).lines).toEqual(['The file is empty.']);
  });
  it('fragment fix follows the text/file flag', () => {
    const d = detectImport('openapi: 3.0.0\ninfo:\n  title: x\n');
    expect(explainDetected(d, true)!.fix).toMatch(/^Copy the whole file/);
    const f = explainDetected(d, false)!.fix;
    expect(f).not.toMatch(/Copy the whole file/);
    expect(f).toMatch(/^Choose the whole file/);
    expect(explainDetected(d, false)!.lines[0]).toBe('It has openapi and info at the top, but no paths, so there are no endpoints to mock.');
  });
  it('syntax errors name the line', () => {
    expect(explain(errorsOf('openapi: 3.0.0\npaths:\n\t/a: 1\n'), false).lines[0]).toMatch(/^Line 3, column \d+ is not valid YAML/);
    expect(explainDetected(detectImport('{"a": 1,\n "b": }'), true)!.lines[0]).toMatch(/^Line 2, column \d+ is not valid JSON/);
  });
});
