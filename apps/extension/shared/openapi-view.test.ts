import { describe, expect, it } from 'vitest';
import { readOpenApi } from '@stubstage/core/openapi';
import { explain, extraName, fileNameOf, remoteUsers } from './openapi-view';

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
