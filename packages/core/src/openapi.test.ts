import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { MAX_ERRORS, MockFileSchema } from './format-entry';
import * as v from 'valibot';
import { readOpenApi, toMockFile, type OpenApiFile } from './openapi';

type Rec = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const read = (text: string, remote?: Record<string, string>): OpenApiFile => {
  const r = readOpenApi(text, remote ? { remote } : {});
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const errs = (text: string) => {
  const r = readOpenApi(text);
  if (r.ok) throw new Error('expected an error');
  return r.errors;
};

// The same small API in the three versions.
const user = { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' }, nick: { type: 'string', nullable: true } } };
const v30 = JSON.stringify({
  openapi: '3.0.3',
  info: { title: 'Pets', version: '1.2' },
  servers: [{ url: 'https://{host}/api/{v}', variables: { host: { default: 'x.test' }, v: { default: 'v1' } } }],
  paths: {
    '/users': { get: { summary: 'List users', tags: ['users'], responses: { '200': { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/User' } } } } }, '404': { description: 'none' } } } },
    '/users/{id}': {
      get: { operationId: 'getUser', responses: { '200': { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/User' }, example: { id: 7, name: 'Ann' } } } }, default: { description: 'err' } } },
      delete: { responses: { '204': { description: 'gone' } } },
    },
  },
  components: { schemas: { User: user } },
});
const v31 = `openapi: 3.1.0
info: { title: Pets, version: '1.2' }
servers:
  - url: https://x.test/api/v1
paths:
  /users:
    get:
      summary: List users
      tags: [users]
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                type: array
                items: { $ref: '#/components/schemas/User' }
        '404': { description: none }
  /users/{id}:
    get:
      operationId: getUser
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema: { $ref: '#/components/schemas/User' }
              example: { id: 7, name: Ann }
        default: { description: err }
    delete:
      responses:
        '204': { description: gone }
components:
  schemas:
    User:
      type: object
      required: [id, name]
      properties:
        id: { type: integer }
        name: { type: string }
        nick: { type: [string, 'null'] }
`;
const sw2 = JSON.stringify({
  swagger: '2.0',
  info: { title: 'Pets', version: '1.2' },
  basePath: '/api/v1',
  produces: ['application/json'],
  paths: {
    '/users': { get: { summary: 'List users', tags: ['users'], responses: { '200': { description: 'ok', schema: { type: 'array', items: { $ref: '#/definitions/User' } } }, '404': { description: 'none' } } } },
    '/users/{id}': {
      get: { operationId: 'getUser', responses: { '200': { description: 'ok', schema: { $ref: '#/definitions/User' }, examples: { 'application/json': { id: 7, name: 'Ann' } } }, default: { description: 'err' } } },
      delete: { responses: { '204': { description: 'gone' } } },
    },
  },
  definitions: { User: user },
});

describe('AC-1 endpoint list', () => {
  const shape = (f: OpenApiFile) => f.endpoints.map((e) => ({ id: e.id, method: e.method, path: e.path, tags: e.tags, name: e.name, statuses: e.statuses }));
  it('lists operations with name, tags and statuses', () => {
    expect(shape(read(v30))).toEqual([
      { id: 'GET /users', method: 'GET', path: '/users', tags: ['users'], name: 'List users', statuses: [200, 404] },
      { id: 'GET /users/{id}', method: 'GET', path: '/users/{id}', tags: [], name: 'getUser', statuses: [200] },
      { id: 'DELETE /users/{id}', method: 'DELETE', path: '/users/{id}', tags: [], name: 'DELETE /users/{id}', statuses: [204] },
    ]);
  });
  it('gives the same list for the three versions, in JSON or YAML', () => {
    const a = read(v30);
    expect(shape(read(v31))).toEqual(shape(a));
    expect(shape(read(sw2))).toEqual(shape(a));
    expect([a.format, read(v31).format, read(sw2).format]).toEqual(['OpenAPI 3.0', 'OpenAPI 3.1', 'Swagger 2.0']);
    expect([a.syntax, read(v31).syntax]).toEqual(['JSON', 'YAML']);
    expect([a.title, a.version]).toEqual(['Pets', '1.2']);
  });
  it('accepts a BOM and CRLF', () => {
    expect(read('﻿' + v31.replace(/\n/g, '\r\n')).endpoints).toHaveLength(3);
    expect(read('﻿' + JSON.stringify(JSON.parse(v30), null, 2).replace(/\n/g, '\r\n')).endpoints).toHaveLength(3);
  });
});

describe('AC-2 schemas', () => {
  it('moves local refs to $defs and converts 3.0 nullable', () => {
    const r = read(v30).endpoints[0]!.responses[0]!;
    expect(r.schema).toMatchObject({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { $ref: '#/$defs/User' } });
    const def = (r.schema!.$defs as Record<string, Rec>).User;
    expect(def.properties.nick.type).toEqual(['string', 'null']);
  });
  it('keeps 3.1 schemas as they are', () => {
    const def = (read(v31).endpoints[0]!.responses[0]!.schema!.$defs as Record<string, Rec>).User;
    expect(def.properties.nick).toEqual({ type: ['string', 'null'] });
  });
  it('converts Swagger 2 definitions, produces and body schema', () => {
    const r = read(sw2).endpoints[0]!.responses[0]!;
    expect(r.mediaType).toBe('application/json');
    expect(r.schema).toMatchObject({ type: 'array', items: { $ref: '#/$defs/User' } });
  });
  it('converts example, exclusive bounds and nullable without type (3.0)', () => {
    const f = read(JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/a': { get: { responses: { '200': { description: '', content: { 'application/json': { schema: { type: 'object', properties: { n: { type: 'number', minimum: 1, exclusiveMinimum: true, example: 3 }, m: { nullable: true, enum: ['a'] } } } } } } } } } } }));
    const s = f.endpoints[0]!.responses[0]!.schema as Rec;
    expect(s.properties.n).toEqual({ type: 'number', exclusiveMinimum: 1, examples: [3] });
    expect(s.properties.m).toEqual({ anyOf: [{ enum: ['a'] }, { type: 'null' }] });
  });
  it('finishes on recursive schemas and keeps the cycle in $defs', () => {
    const f = read(JSON.stringify({ openapi: '3.1.0', info: {}, paths: { '/t': { get: { responses: { '200': { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } } } } } }, components: { schemas: { Node: { type: 'object', required: ['next'], properties: { next: { $ref: '#/components/schemas/Node' } } } } } }));
    const r = f.endpoints[0]!.responses[0]!;
    expect(r.schema!.$ref).toBe('#/$defs/Node');
    expect((r.schema!.$defs as Rec).Node.properties.next.$ref).toBe('#/$defs/Node');
    expect(r.sample).toBe(true);
    expect(JSON.stringify(r.body).length).toBeLessThan(5000);
  });
  it('follows refs to responses', () => {
    const f = read(JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/a': { get: { responses: { '200': { $ref: '#/components/responses/Ok' } } } } }, components: { responses: { Ok: { description: '', content: { 'text/plain': { example: 'hi' } } } } } }));
    expect(f.endpoints[0]!.responses[0]).toMatchObject({ mediaType: 'text/plain', body: 'hi', sample: false });
  });
});

describe('AC-3 bodies', () => {
  const body = (media: unknown, extra: Record<string, unknown> = {}) =>
    read(JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/a': { get: { responses: { '200': { description: '', content: { 'application/json': media }, ...extra } } } } } })).endpoints[0]!.responses[0]!;
  it('prefers media example, then examples, then schema example', () => {
    const schema = { type: 'string', example: 'S' };
    expect(body({ schema, example: 'M', examples: { a: { value: 'E' } } }).body).toBe('M');
    expect(body({ schema, examples: { x: { externalValue: 'http://x' }, a: { value: 'E' } } }).body).toBe('E');
    expect(body({ schema })).toMatchObject({ body: 'S', sample: false });
    expect(body({ schema: { type: 'string', examples: ['T'] } }).body).toBe('T');
  });
  it('uses Swagger 2 examples[mime] after the schema example', () => {
    expect(read(sw2).endpoints[1]!.responses[0]!).toMatchObject({ body: { id: 7, name: 'Ann' }, sample: false });
  });
  it('builds a sample from the generator (valid, seed 1): required and optional props, enum', () => {
    const r = body({
      schema: {
        type: 'object',
        required: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
        properties: { a: { type: 'string' }, b: { type: 'integer' }, c: { type: 'boolean' }, d: { enum: ['x', 'y'] }, e: { type: 'string', default: 'dflt' }, f: { type: 'array', items: { type: 'number' } }, g: { type: 'object' }, skip: { type: 'string' } },
      },
    });
    const b = r.body as Rec;
    expect(r.sample).toBe(true);
    expect(typeof b.a).toBe('string');
    expect(Number.isInteger(b.b)).toBe(true);
    expect(typeof b.c).toBe('boolean');
    expect(['x', 'y']).toContain(b.d);
    expect(typeof b.e).toBe('string');
    expect(b.f.length).toBeGreaterThan(0);
    expect(b.f.every((n: unknown) => typeof n === 'number')).toBe(true);
    expect(b.g).toEqual({});
    expect(typeof b.skip).toBe('string');
  });
});

describe('AC-4 statuses', () => {
  const statuses = (responses: Record<string, unknown>) =>
    read(JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/a': { get: { responses } } } })).endpoints[0]!;
  it('maps 2XX to 200 and drops default when others exist', () => {
    expect(statuses({ '2XX': { description: '' }, '5xx': { description: '' }, default: { description: '' } }).statuses).toEqual([200, 500]);
  });
  it('lets an explicit status win over a range', () => {
    const e = statuses({ '2XX': { description: 'r', content: { 'text/plain': { example: 'range' } } }, '200': { description: 'e', content: { 'text/plain': { example: 'exact' } } } });
    expect(e.responses).toHaveLength(1);
    expect(e.responses[0]!.body).toBe('exact');
  });
  it('uses default as 200 when it is the only response', () => {
    expect(statuses({ default: { description: '' } }).statuses).toEqual([200]);
  });
  it('gives a status without content no body', () => {
    expect(statuses({ '204': { description: '' } }).responses[0]).toEqual({ status: 204, sample: false });
  });
});

describe('AC-5 remote refs', () => {
  const doc = JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/a': { get: { responses: { '200': { description: '', content: { 'application/json': { schema: { type: 'object', required: ['p'], properties: { p: { $ref: 'https://x.test/p.json#/Pet' } } } } } } } } }, '/b': { get: { responses: { '200': { description: '', content: { 'application/json': { schema: { $ref: './other.yaml#/Thing' } } } } } } } } });
  it('lists distinct targets, does no network access and samples the gaps', () => {
    const real = globalThis.fetch;
    globalThis.fetch = (() => { throw new Error('network'); }) as typeof fetch;
    try {
      const f = read(doc);
      expect(f.remoteRefs.sort()).toEqual(['./other.yaml', 'https://x.test/p.json']);
      const a = f.endpoints[0]!.responses[0]!;
      expect(a.schema!.properties).toEqual({ p: {} });
      expect(a).toMatchObject({ sample: true, body: { p: {} } });
      expect(f.endpoints[1]!.responses[0]).toMatchObject({ sample: true, body: {} });
    } finally {
      globalThis.fetch = real;
    }
  });
  it('uses given remote text and skips refs inside it', () => {
    const f = read(doc, { 'https://x.test/p.json': JSON.stringify({ Pet: { type: 'string', example: 'rex' } }) });
    expect(f.remoteRefs).toEqual(['./other.yaml']);
    expect(f.endpoints[0]!.responses[0]!.body).toEqual({ p: expect.any(String) });
    const g = read(doc, { 'https://x.test/p.json': JSON.stringify({ Pet: { $ref: 'https://y.test/q.json#/Z' } }) });
    expect(g.skippedRemote).toEqual(['https://y.test/q.json']);
  });
  it('names the remote targets each endpoint uses, also through a shared local part', () => {
    const shared = JSON.stringify({ openapi: '3.0.0', info: {}, components: { schemas: { M: { $ref: 'https://x.test/m.json#/M' } } }, paths: { '/a': { get: { responses: { '200': { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/M' } } } } } } }, '/b': { get: { responses: { '200': { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/M' } } } } } }, post: { responses: { '204': { description: '' } } } } } });
    expect(read(shared).endpoints.map((e) => [e.id, e.remoteRefs])).toEqual([['GET /a', ['https://x.test/m.json']], ['GET /b', ['https://x.test/m.json']], ['POST /b', []]]);
    expect(read(doc).endpoints.map((e) => e.remoteRefs)).toEqual([['https://x.test/p.json'], ['./other.yaml']]);
    expect(read(doc, { 'https://x.test/p.json': '{"Pet":{"type":"string"}}' }).endpoints.map((e) => e.remoteRefs)).toEqual([[], ['./other.yaml']]);
  });
});

describe('AC-6 errors', () => {
  it('words invalid JSON and YAML with where', () => {
    const j = errs('{\n  "openapi": "3.0.0",\n  "paths": }');
    expect(j[0]).toMatchObject({ code: 'SYNTAX_AT', params: { syntax: 'JSON', line: 3, col: expect.any(Number) } });
    const y = errs('openapi: 3.0.0\npaths:\n  - a\n b: [');
    expect(y[0]).toMatchObject({ code: 'SYNTAX_AT', params: { syntax: 'YAML', line: expect.any(Number), col: expect.any(Number), detail: expect.any(String) } });
  });
  it('words V8 cut snippets of invalid JSON with line and column and a short reason', () => {
    // V8: `Unexpected token 'x', ..."aaaaaaa": xbbbbbbbbb"... is not valid JSON` (cut on both sides).
    expect(errs('{\n  "openapi": "3.0.0",\n  "aaaaaaaaaaaa": xbbbbbbbbbbbbbbbbbbbbbbbbb}')[0]).toEqual({ path: 'line 3, column 19', code: 'SYNTAX_AT', params: { syntax: 'JSON', line: 3, col: 19, detail: "Unexpected token 'x'" } });
    // Cut on the left only: `..."aaaaaaa": x}" is not valid JSON`.
    expect(errs('{"aaaaaaaaaaaaaaaaaaa": x}')[0]).toEqual({ path: 'line 1, column 25', code: 'SYNTAX_AT', params: { syntax: 'JSON', line: 1, col: 25, detail: "Unexpected token 'x'" } });
  });
  it('says empty, too big', () => {
    expect(errs('  \n')).toEqual([{ path: '(file)', code: 'NOTHING_TO_IMPORT', params: {} }]);
    expect(errs('﻿')[0]!.code).toBe('NOTHING_TO_IMPORT');
    expect(errs('x'.repeat(10 * 1024 * 1024 + 1))[0]).toEqual({ path: '(file)', code: 'TOO_BIG', params: { mb: 10 } });
  });
  it('says which field is missing', () => {
    expect(errs('{"type":"object","properties":{}}').map((e) => e.code)).toEqual(['MISSING_OPENAPI', 'MISSING_PATHS']);
    expect(errs('{"openapi":"3.0.0"}').map((e) => e.code)).toEqual(['MISSING_PATHS']);
    expect(errs('{"paths":{}}')[0]!.code).toBe('MISSING_OPENAPI');
    expect(errs('[1]')[0]!.code).toBe('NOT_API_OBJECT');
  });
  it('names unsupported versions', () => {
    expect(errs('{"openapi":"3.3.0","paths":{}}')[0]).toEqual({ path: 'openapi', code: 'UNSUPPORTED_API_VERSION', params: { swagger: false, version: '3.3.0' } });
    expect(errs('{"swagger":"1.2","paths":{}}')[0]).toEqual({ path: 'swagger', code: 'UNSUPPORTED_API_VERSION', params: { swagger: true, version: '1.2' } });
    expect(errs('{"openapi":"1.0","paths":{}}')[0]).toEqual({ path: 'openapi', code: 'UNSUPPORTED_API_VERSION', params: { swagger: false, version: '1.0' } });
  });
  it('accepts unquoted YAML 3.0 and 3.1 versions', () => {
    const body = '\ninfo: {}\npaths:\n  /a:\n    get:\n      responses:\n        "200": {description: ok}\n';
    expect(read('openapi: 3.0' + body).format).toBe('OpenAPI 3.0');
    expect(read('openapi: 3.1' + body).format).toBe('OpenAPI 3.1');
    expect(read('swagger: 2.0' + body).format).toBe('Swagger 2.0');
  });
  it('applies YAML merge keys', () => {
    const f = read('openapi: 3.0.0\ninfo: {}\npaths:\n  /a:\n    get:\n      responses:\n        "200": &ok {description: ok, content: {text/plain: {example: hi}}}\n        "201":\n          <<: *ok\n');
    expect(f.endpoints[0]!.responses.map((r) => r.body)).toEqual(['hi', 'hi']);
  });
  it('names a missing local $ref and where it sits', () => {
    const e = errs(JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/users': { get: { responses: { '200': { $ref: '#/components/responses/Nope' } } } } } }));
    expect(e).toEqual([{ path: 'paths./users.get.responses.200', code: 'REF_MISSING', params: { ref: '#/components/responses/Nope' } }]);
    const s = errs(JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/u': { get: { responses: { '200': { description: '', content: { 'application/json': { schema: { properties: { a: { $ref: '#/components/schemas/Gone' } } } } } } } } } } }));
    expect(s[0]!.path).toBe('paths./u.get.responses.200.content.application/json.schema.properties.a');
    expect(s[0]).toMatchObject({ code: 'REF_MISSING', params: { ref: '#/components/schemas/Gone' } });
  });
  it('says when there are no endpoints', () => {
    expect(errs('{"openapi":"3.0.0","info":{},"paths":{}}')[0]).toEqual({ path: 'paths', code: 'NO_ENDPOINTS', params: {} });
    expect(errs('{"openapi":"3.0.0","info":{},"paths":{"/a":{"parameters":[]}}}')[0]!.code).toBe('NO_ENDPOINTS');
  });
  it('never throws', () => {
    for (const x of ['null', '"s"', '{', ':::', '{"openapi":3,"paths":1}', '\u0000', '{"swagger":2,"paths":{"/a":{"get":{"responses":{"200":{"schema":{"$ref":5}}}}}}}'])
      expect(() => readOpenApi(x)).not.toThrow();
  });
});

describe('AC-7 hostile input', () => {
  it('stops YAML alias bombs', () => {
    const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x]'];
    for (let i = 1; i < 9; i++) lines.push(`a${i}: &a${i} [${Array(9).fill(`*a${i - 1}`).join(', ')}]`);
    const t = Date.now();
    const e = errs(`openapi: 3.0.0\n${lines.join('\n')}\npaths: {}\n`);
    expect(e[0]!.code).toBe('YAML_ALIASES');
    expect(Date.now() - t).toBeLessThan(3000);
  });
  it('rejects __proto__ keys and does not pollute', () => {
    const json = errs('{"openapi":"3.0.0","paths":{},"__proto__":{"polluted":true}}');
    expect(json[0]).toEqual({ path: '__proto__', code: 'PROTO_KEY', params: {} });
    const yaml = errs('openapi: 3.0.0\npaths: {}\n__proto__:\n  polluted: true\n');
    expect(yaml[0]!.code).toBe('PROTO_KEY');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('stops very deep nesting, in JSON and YAML', () => {
    expect(errs('{"openapi":"3.0.0","paths":' + '['.repeat(5000) + ']'.repeat(5000) + '}')[0]!.code).toBe('TOO_DEEP');
    expect(errs('{"openapi":"3.0.0","paths":' + '['.repeat(500000) + '}')[0]!.code).toBeTruthy();
    expect(errs('openapi: 3.0.0\npaths: ' + '['.repeat(5000) + ']'.repeat(5000) + '\n')[0]!.code).toBe('TOO_DEEP');
  });
  it('stops a ref loop between non-schema objects', () => {
    const e = errs(JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/a': { get: { responses: { '200': { $ref: '#/components/responses/A' } } } } }, components: { responses: { A: { $ref: '#/components/responses/A' } } } }));
    expect(e).toHaveLength(1);
  });
});

describe('AC-8 mocks', () => {
  let n = 0;
  const newId = () => `id-${++n}`;
  const mocks = (text: string, picked?: string[]) => {
    const f = read(text);
    const file = toMockFile(f, picked ?? f.endpoints.map((e) => e.id), { newId });
    expect(v.safeParse(MockFileSchema, file).success).toBe(true);
    return file;
  };
  it('makes one valid mock per picked endpoint, switched off, in one scene', () => {
    const file = mocks(v30, ['GET /users/{id}', 'DELETE /users/{id}']);
    expect(file.mocks).toHaveLength(2);
    expect(file.scenes).toHaveLength(1);
    expect(file.scenes[0]).toMatchObject({ name: 'Pets', enabled: true });
    expect(file.mocks.every((m) => !m.enabled && m.sceneId === file.scenes[0]!.id)).toBe(true);
    expect(file.mocks[0]).toMatchObject({ name: 'getUser', match: { methods: ['GET'], url: { type: 'param', value: '/api/v1/users/:id' } } });
  });
  it('takes the base path from basePath or the first server, variables at default, origin ignored', () => {
    const paths = (t: string) => mocks(t).mocks.map((m) => (m.match.url as { value: string }).value);
    const want = ['/api/v1/users', '/api/v1/users/:id', '/api/v1/users/:id'];
    expect(paths(v30)).toEqual(want);
    expect(paths(v31)).toEqual(want);
    expect(paths(sw2)).toEqual(want);
    const none = JSON.stringify({ openapi: '3.0.0', info: {}, servers: [{ url: 'https://h.test' }], paths: { '/a/{b}': { get: { responses: { '200': { description: '' } } } } } });
    expect((mocks(none).mocks[0]!.match.url as { value: string }).value).toBe('/a/:b');
  });
  it('puts the lowest 2xx first with pick call and no range, then spare cues', () => {
    const f = JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/a': { get: { responses: { '404': { description: '' }, '201': { description: '', content: { 'application/json': { example: { ok: 1 } } } }, '200': { description: '', content: { 'text/plain': { example: 'hi' } } }, '500': { description: '' } } } } } });
    const m = mocks(f).mocks[0]!;
    expect(m.sequence!.pick).toBe('call');
    expect(m.sequence!.cues).toEqual([
      { type: 'response', status: 200, text: 'hi', headers: { 'content-type': 'text/plain' } },
      { type: 'response', status: 201, json: { ok: 1 }, headers: { 'content-type': 'application/json' } },
      { type: 'response', status: 404 },
      { type: 'response', status: 500 },
    ]);
  });
  it('gives other media no body, and an endpoint with no response a 200 cue', () => {
    const f = JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/a': { get: { responses: { '200': { description: '', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } } } } }, '/b': { get: { responses: {} } } } });
    const file = mocks(f);
    expect(file.mocks[0]!.sequence!.cues).toEqual([{ type: 'response', status: 200 }]);
    expect(file.mocks[1]!.sequence!.cues).toEqual([{ type: 'response', status: 200 }]);
  });
  it('limits errors to MAX_ERRORS', () => {
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < 80; i++) paths[`/p${i}`] = { get: { responses: { '200': { $ref: `#/x/${i}` } } } };
    const r = readOpenApi(JSON.stringify({ openapi: '3.0.0', info: {}, paths }));
    expect(r.ok === false && r.errors.length).toBe(MAX_ERRORS);
  });
});

describe('AC-14 yaml library (source check)', () => {
  // Same rule as the library check in format.test.ts: no global eval, no new Function, in every file of the package.
  const evalCall = /(?<![.\w$])eval\s*\(|new\s+Function\b|(?<![.\w$])Function\s*\(/;
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : /\.(c|m)?js$/.test(n) ? [join(dir, n)] : []));
  it('yaml has no eval or new Function, and core entry stays out of the main entry', () => {
    const root = dirname(createRequire(import.meta.url).resolve('yaml/package.json'));
    const all = files(join(root, 'dist'));
    expect(all.length).toBeGreaterThan(10);
    for (const f of all) expect(evalCall.exec(readFileSync(f, 'utf8'))?.[0] ?? null, f).toBeNull();
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(index).not.toMatch(/openapi|yaml/);
    expect(existsSync(join(root, 'dist', 'index.js'))).toBe(true);
  });
});

describe('remoteRefs stay as before (default and range responses are read apart)', () => {
  it('a remote ref only in `default` or a shadowed range is not added to the endpoint or the file', () => {
    const doc = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'T', version: '1' },
      paths: { '/a': { get: { responses: { '200': { description: 'ok' }, '2XX': { $ref: 'https://x.test/e.json#/E' }, default: { $ref: './d.yaml#/D' } } } } },
    });
    const r = readOpenApi(doc);
    if (!r.ok) throw new Error('read');
    expect(r.file.remoteRefs).toEqual([]);
    expect(r.file.endpoints[0]!.remoteRefs).toEqual([]);
    expect(r.file.endpoints[0]!.statuses).toEqual([200]);
  });
});

describe('issue 25: contentSchema is walked for OpenAPI 3.2 only', () => {
  const doc = (version: string) =>
    JSON.stringify({
      openapi: version,
      info: { title: 'T', version: '1' },
      paths: { '/a': { get: { responses: { '200': { description: 'ok', content: { 'application/json': { schema: { type: 'string', contentMediaType: 'application/json', contentSchema: { $ref: '#/components/schemas/Nope' } } } } } } } } },
    });
  it('3.0 and 3.1 keep contentSchema as written: a missing $ref there still imports', () => {
    for (const v of ['3.0.3', '3.1.0']) {
      const s = read(doc(v)).endpoints[0]!.responses[0]!.schema as Rec;
      expect(s.contentSchema).toEqual({ $ref: '#/components/schemas/Nope' });
    }
  });
  it('3.2 walks it: a missing $ref there is an error', () => {
    expect(errs(doc('3.2.0'))).toEqual([expect.objectContaining({ code: 'REF_MISSING', params: { ref: '#/components/schemas/Nope' } })]);
  });
});
