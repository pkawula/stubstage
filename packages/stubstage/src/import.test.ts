import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseImport, type MockFile } from '@stubstage/core/format';
import { readOpenApi, toMockFile } from '@stubstage/core/openapi';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createHarSession, type HarOut } from '../../../apps/extension/shared/har-session';
import { run } from './commands';

// Issue 197: `stubstage import`.
const root = mkdtempSync(join(tmpdir(), 'stubstage-import-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
/** A new folder, so each test can look at everything in it. */
const folder = () => {
  const dir = join(root, String(n++));
  mkdirSync(dir);
  return dir;
};
const put = (dir: string, name: string, data: unknown) => {
  const path = join(dir, name);
  writeFileSync(path, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  return path;
};
const fixture = (name: string) => fileURLToPath(new URL(`../../core/src/fixtures/${name}`, import.meta.url));

interface Item {
  code: string;
  message: string;
  count: number;
  mock?: string;
  ref?: string;
  mocks?: string[];
}
interface Line {
  ok: boolean;
  file: string;
  created: boolean;
  kind: string;
  on: boolean;
  scene: { id: string; name: string; enabled: boolean };
  site: string | null;
  added: { id: string; name: string; enabled: boolean; active: boolean; sceneId: string }[];
  skipped: Item[];
  removed: { mock: string; where: string; name: string }[];
  error: { code: string; message: string; problems?: { path: string; code: string; message: string }[] };
}
async function cli(...argv: string[]) {
  const lines: string[] = [];
  const code = await run(argv, { stubstage: () => Promise.reject(new Error('not used here')), version: '0.0.0', print: (line) => void lines.push(line) });
  const out = lines.join('\n');
  expect(out.split('\n')).toHaveLength(1);
  return { code, out, line: JSON.parse(out) as Line };
}
const load = (path: string): MockFile => {
  const r = parseImport(readFileSync(path, 'utf8'));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
/** Imports into a new file of a new folder. */
async function fresh(input: string, ...more: string[]) {
  const got = await cli('import', input, join(folder(), 'm.stubstage.json'), ...more);
  expect(got.code, got.out).toBe(0);
  return { ...got, file: load(got.line.file) };
}
const names = (f: MockFile) => f.mocks.map((m) => m.name);

// --- Inputs ---

interface E {
  url?: string;
  method?: string;
  status?: number;
  text?: string;
  mime?: string;
  headers?: [string, string][];
  reqHeaders?: [string, string][];
  post?: string;
}
const pairs = (list: [string, string][] = []) => list.map(([name, value]) => ({ name, value }));
const entry = (e: E, i: number) => ({
  startedDateTime: new Date(Date.UTC(2026, 11, 1, 10, 0, i)).toISOString(),
  request: { method: e.method ?? 'GET', url: e.url ?? 'https://shop.test/x', headers: pairs(e.reqHeaders), cookies: [], ...(e.post === undefined ? {} : { postData: { mimeType: 'application/json', text: e.post } }) },
  response: { status: e.status ?? 200, statusText: '', headers: pairs(e.headers), cookies: [], content: { size: 10, mimeType: e.mime ?? 'application/json', ...(e.text === undefined ? {} : { text: e.text }) } },
});
const har = (...entries: E[]) => JSON.stringify({ log: { version: '1.2', creator: { name: 'Test', version: '1' }, pages: [{ title: 'https://shop.test/cart' }], entries: entries.map(entry) } });
const gql = (operationName: string) => ({ url: 'https://shop.test/graphql', method: 'POST', post: JSON.stringify({ operationName }), text: `{"data":"${operationName}"}` });
const GRAPHQL = har({ url: 'https://shop.test/a', text: '1' }, { url: 'https://shop.test/graphql', method: 'POST', post: '{}', text: '0' }, gql('GetCart'), gql('AddItem'), gql('GetCart'));

const ok = (body: unknown) => ({ 200: { description: 'ok', content: { 'application/json': { example: body } } } });
const PETS = {
  openapi: '3.0.3',
  info: { title: 'Pets', version: '1' },
  servers: [{ url: 'https://x.test/api/v1' }],
  paths: {
    '/users': { get: { summary: 'List users', responses: { ...ok([]), 404: { description: 'none' } } }, post: { responses: ok({ id: 1 }) } },
    '/users/{id}': { get: { responses: ok({ id: 7 }) } },
  },
};
const YAML = `openapi: 3.1.0
info: { title: Shop, version: '1' }
paths:
  /cart:
    get:
      responses:
        '200': { description: ok, content: { application/json: { schema: { type: object, required: [n], properties: { n: { type: integer } } } } } }
  /events:
    get:
      responses: { '204': { description: none } }
`;
const SWAGGER = { swagger: '2.0', info: { title: 'Old', version: '1' }, basePath: '/v2', produces: ['application/json'], paths: { '/pets': { get: { responses: { 200: { description: 'ok', schema: { type: 'array', items: { type: 'string' } } } } } } } };
const MOCK = { id: 'old', name: 'Old', enabled: true, sceneId: 's', match: { url: { type: 'exact', value: '/a' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: { b: 1, a: 2 } }] } };
const OLD = { $schema: 'https://example.com/schema.json', version: 1, scenes: [{ id: 's', name: 'pets.json', enabled: false }], mocks: [MOCK, { ...MOCK, id: 'two', enabled: false, sceneId: undefined }] };

describe('the kind comes from the content (AC-1)', () => {
  it.each<[string, string, unknown, string]>([
    ['HAR', 'a.yaml', har({ text: '1' }), 'har'],
    ['OpenAPI 3.0 JSON', 'a.har', PETS, 'openapi'],
    ['OpenAPI 3.1 YAML', 'a.txt', YAML, 'openapi'],
    ['OpenAPI 3.2 YAML', 'a', readFileSync(fixture('openapi-3.2-streams.yaml'), 'utf8'), 'openapi'],
    ['Swagger 2.0 JSON', 'a.stubstage.json', SWAGGER, 'openapi'],
    ['Swagger 2.0 YAML', 'a.json', 'swagger: "2.0"\ninfo: {title: T}\npaths:\n  /x:\n    get: {responses: {200: {description: ok}}}\n', 'openapi'],
  ])('%s in a file named %s', async (_, name, data, kind) => {
    expect((await fresh(put(folder(), name, data))).line.kind).toBe(kind);
  });
});

/** Runs a command that must fail and change nothing: not the mock file, and nothing else in the folder. */
async function fails(dir: string, argv: string[], exit: number, code: string) {
  const look = () => readdirSync(dir).sort().map((f) => [f, lstatSync(join(dir, f)).isFile() && lstatSync(join(dir, f)).size < 20e6 ? readFileSync(join(dir, f), 'latin1') : '']);
  const before = look();
  const got = await cli(...argv);
  expect(got.line, got.out).toMatchObject({ ok: false, error: { code } });
  expect(got.code).toBe(exit);
  expect(look()).toEqual(before);
  return { ...got.line.error, out: got.out };
}

describe('bad input (AC-2, AC-14)', () => {
  it.each<[string, unknown, RegExp, { path: string; code: string; message: string }[] | undefined]>([
    ['AsyncAPI', 'asyncapi: 3.0.0\nchannels: {}\n', /AsyncAPI files are not supported by import/, undefined],
    ['a Stubstage file', { version: 1, mocks: [], scenes: [] }, /Stubstage mock file already/, undefined],
    ['a fragment', { type: 'object', properties: {} }, /2 problems/, [
      { path: '(file)', code: 'MISSING_OPENAPI', message: expect.stringContaining("Missing the 'openapi'") as string },
      { path: '(file)', code: 'MISSING_PATHS', message: "Missing the 'paths' field" },
    ]],
    ['a blank file', ' \n', /Nothing to import/, [{ path: '(file)', code: 'NOTHING_TO_IMPORT', message: 'Nothing to import' }]],
    ['a binary file', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]), /not a HAR or OpenAPI file/, undefined],
    ['another file', { hello: 1 }, /not a HAR or OpenAPI file/, undefined],
    ['broken JSON', '{"hello": 1,,}', /Not valid JSON at line 1/, [{ path: 'line 1, column 13', code: 'SYNTAX_AT', message: expect.stringContaining('Not valid JSON at line 1, column 13') as string }]],
    ['a HAR with no requests', har(), /Nothing to import/, [{ path: '(file)', code: 'NOTHING_TO_IMPORT', message: 'Nothing to import' }]],
    ['an unknown version', { openapi: '4.0.0', paths: {} }, /OpenAPI version 4\.0\.0 is not supported/, [{ path: 'openapi', code: 'UNSUPPORTED_API_VERSION', message: 'OpenAPI version 4.0.0 is not supported. Use OpenAPI 3.0, 3.1, 3.2 or Swagger 2.0' }]],
    ['only remote paths', { openapi: '3.0.0', paths: { '/a': { $ref: 'other.yaml#/a' } } }, /No endpoints/, [{ path: 'paths', code: 'NO_ENDPOINTS', message: 'No endpoints in this file' }]],
  ])('%s', async (_, data, message, problems) => {
    const dir = folder();
    const input = put(dir, 'input', data);
    for (const to of [join(dir, 'none.json'), put(dir, 'm.json', OLD)]) {
      const got = await fails(dir, ['import', input, to], 1, 'BAD_FILE');
      expect(got.message).toMatch(message);
      expect(got.message).toContain(input);
      expect(got.problems).toEqual(problems);
    }
  });
  it('a missing file or a folder is UNREADABLE_FILE', async () => {
    const dir = folder();
    for (const input of [join(dir, 'missing.har'), dir]) expect((await fails(dir, ['import', input, join(dir, 'm.json')], 1, 'UNREADABLE_FILE')).message).toContain(input);
  });
});

describe('big input (AC-3)', () => {
  const big = async (size: number, start = '') => {
    const dir = folder();
    const input = put(dir, 'big', start);
    truncateSync(input, size);
    const got = await fails(dir, ['import', input, join(dir, 'm.json')], 1, 'BAD_FILE');
    expect(got.problems).toMatchObject([{ path: '(file)', code: 'TOO_BIG' }]);
    return got.message;
  };
  // Read, this file would be over the 10 MB of a file that is no HAR.
  it('over 100 MB is refused before it is read', async () => expect(await big(100 * 1024 * 1024 + 1, '{"log":')).toContain('100 MB'));
  it.each([['OpenAPI', JSON.stringify(PETS)], ['an unknown file', 'x']])('%s over 10 MB is refused', async (_, start) => {
    const dir = folder();
    const got = await fails(dir, ['import', put(dir, 'big', start + ' '.repeat(10 * 1024 * 1024)), join(dir, 'm.json')], 1, 'BAD_FILE');
    expect(got.problems).toEqual([{ path: '(file)', code: 'TOO_BIG', message: 'The file is larger than 10 MB' }]);
  });
  it('a HAR over 10 MB is read', async () => {
    expect(names((await fresh(put(folder(), 'big.har', har({ text: '1' }) + ' '.repeat(10 * 1024 * 1024)))).file)).toEqual(['GET /x']);
  });
});

/** The file without its ids; the scene of a mock is its place in the list. */
const plain = (f: Pick<MockFile, 'mocks' | 'scenes'>) => ({
  scenes: f.scenes.map((s) => ({ ...s, id: undefined })),
  mocks: f.mocks.map((m) => ({ ...m, id: undefined, sceneId: undefined, scene: f.scenes.findIndex((s) => s.id === m.sceneId) })),
});
async function panelHar(path: string): Promise<MockFile> {
  const out: HarOut[] = [];
  const session = createHarSession((m) => out.push(m));
  await session.handle({ type: 'read', file: new File([readFileSync(path)], basename(path)) });
  const read = out.find((m) => m.type === 'read')!;
  await session.handle({ type: 'build', id: 1, picked: read.summary.groups.map((g) => g.id), keep: {}, merge: [], sceneName: basename(path) });
  return out.find((m) => m.type === 'built')!.file;
}

describe('the same mocks as the panel (AC-4, AC-5)', () => {
  const dir = folder();
  // The Firefox file does not name its site.
  it.each([[fixture('chrome.har'), 'shop.test'], [fixture('firefox.har'), null], [put(dir, 'graphql.har', GRAPHQL), 'shop.test']])('%s', async (path, site) => {
    const { file, line } = await fresh(path);
    expect(plain(file)).toEqual(plain(await panelHar(path)));
    expect(file.scenes).toEqual([{ id: line.scene.id, name: basename(path), enabled: true }]);
    expect(line).toMatchObject({ created: true, site });
  });
  it.each([[put(dir, 'pets.json', PETS), 'Pets'], [put(dir, 'shop.yaml', YAML), 'Shop'], [put(dir, 'old.json', SWAGGER), 'Old']])('%s', async (path, title) => {
    const read = readOpenApi(readFileSync(path, 'utf8'));
    if (!read.ok) throw new Error('not read');
    const { file, line } = await fresh(path);
    expect(plain(file)).toEqual(plain(toMockFile(read.file, read.file.endpoints.map((e) => e.id))));
    expect(file.scenes).toEqual([{ id: line.scene.id, name: title, enabled: true }]);
    expect(line).toMatchObject({ created: true, site: null });
  });
});

describe('an existing mock file (AC-6, AC-7)', () => {
  it('keeps what is there, adds the new last, and a second import makes a second scene', async () => {
    const dir = folder();
    const input = put(dir, 'pets.json', har({ text: '1' }));
    const to = put(dir, 'm.json', OLD);
    const first = await cli('import', input, to);
    expect(first.line).toMatchObject({ ok: true, created: false, scene: { name: 'pets.json (2)', enabled: true } });
    const second = await cli('import', input, to, '--on');
    expect(second.line.scene.name).toBe('pets.json (3)');
    const data = JSON.parse(readFileSync(to, 'utf8')) as typeof OLD;
    expect(data.$schema).toBe(OLD.$schema);
    expect(data.scenes.slice(0, 1)).toEqual(OLD.scenes);
    expect(data.mocks.slice(0, 2)).toEqual(JSON.parse(JSON.stringify(OLD.mocks)));
    expect(data.scenes.map((s) => s.name)).toEqual(['pets.json', 'pets.json (2)', 'pets.json (3)']);
    expect(data.mocks.slice(2).map((m) => [m.name, m.enabled, m.sceneId])).toEqual([['GET /x', false, first.line.scene.id], ['GET /x', true, second.line.scene.id]]);
    const ids = [...data.mocks, ...data.scenes].map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(readdirSync(dir).sort()).toEqual(['m.json', 'pets.json']);
  });
  it('a file with no mocks and no scenes is a valid one', async () => {
    const dir = folder();
    expect((await cli('import', put(dir, 'a.har', har({ text: '1' })), put(dir, 'm.json', { version: 1, mocks: [], scenes: [] }))).line).toMatchObject({ ok: true, created: false });
  });
  it.each([[[], false], [['--on'], true]])('with %j the new mocks have enabled %s; the scene is on', async (more, on) => {
    const { line, file } = await fresh(put(folder(), 'pets.json', PETS), ...more);
    expect(file.mocks.map((m) => m.enabled)).toEqual([on, on, on]);
    expect(line).toMatchObject({ on, scene: { enabled: true } });
    expect(line.added.map((m) => [m.enabled, m.active])).toEqual([[on, on], [on, on], [on, on]]);
  });
});

describe('--only (AC-8, AC-9)', () => {
  const dir = folder();
  const input = put(dir, 'graphql.har', GRAPHQL);
  const pets = put(dir, 'pets.json', PETS);
  it.each<[string, string[], string[]]>([
    [input, ['GET /a'], ['GET /a']],
    [input, ['post /graphql GetCart', 'get /a', 'GET /a'], ['POST /graphql GetCart', 'GET /a']],
    [input, ['POST  /graphql   GetCart '], ['POST /graphql GetCart']],
    [input, ['POST /graphql'], ['POST /graphql GetCart', 'POST /graphql AddItem', 'POST /graphql']],
    [pets, ['Get /users/{id}', 'GET /users'], ['List users', 'GET /users/{id}']],
  ])('%s %j', async (from, only, made) => {
    const { file, line } = await fresh(from, ...only.flatMap((o) => ['--only', o]));
    expect(names(file)).toEqual(made);
    expect(line.added.map((m) => m.name)).toEqual(made);
    const all = names((await fresh(from)).file).length;
    expect(line.skipped).toEqual(all === made.length ? [] : [{ code: 'NOT_NAMED', message: expect.any(String) as string, count: all - made.length }]);
  });
  it('one path on two hosts is one mock', async () => {
    const two = put(folder(), 'two.har', har({ url: 'https://a.test/x?q=1', text: '1' }, { url: 'https://b.test/x', text: '2' }));
    expect((await fresh(two, '--only', 'GET /x')).file.mocks[0]!.sequence!.cues).toHaveLength(2);
  });
  it('a value that fits nothing is BAD_ONLY and nothing is written', async () => {
    const bad = ['GET /A', 'POST /a', 'GET /a?x=1', 'POST /graphql getcart'];
    const got = await fails(dir, ['import', input, join(dir, 'm.json'), ...['GET /a', ...bad].flatMap((o) => ['--only', o])], 1, 'BAD_ONLY');
    for (const o of bad) expect(got.message).toContain(`"${o}"`);
    expect(got.message.split('Its requests: ')[1]).toBe('"GET /a", "POST /graphql", "POST /graphql GetCart", "POST /graphql AddItem"');
    for (const o of ['GET /users/42', 'GET /api/v1/users']) await fails(dir, ['import', pets, join(dir, 'm.json'), '--only', o], 1, 'BAD_ONLY');
  });
  it('lists at most 20 names', async () => {
    const many = put(folder(), 'many.har', har(...Array.from({ length: 25 }, (_, i) => ({ url: `https://shop.test/p${i}`, text: '1' }))));
    const { message } = await fails(dir, ['import', many, join(dir, 'm.json'), '--only', 'GET /no'], 1, 'BAD_ONLY');
    expect(message.match(/"GET \/p\d+"/g)).toHaveLength(20);
    expect(message).toContain('and 5 more');
  });
  it.each(['', 'GET', '/users', ' GET ', '/users GET'])('"%s" is USAGE', async (o) => void (await fails(dir, ['import', input, join(dir, 'm.json'), '--only', o], 2, 'USAGE')));
});

describe('the result (AC-10, AC-11)', () => {
  it('has the fields, the mocks as list gives them, and what was skipped', async () => {
    const dir = folder();
    const input = put(dir, 'a.har', har({ url: 'data:x' }, { url: 'https://shop.test/n', status: 304 }, { status: 101 }, { url: 'https://shop.test/n' }, { url: 'https://shop.test/n' }, { url: 'https://shop.test/y', text: '1' }));
    const { code, line } = await cli('import', input, relative(process.cwd(), join(dir, 'm.json')), '--only', 'GET /n');
    expect(code).toBe(0);
    expect(Object.keys(line)).toEqual(['ok', 'file', 'created', 'kind', 'on', 'scene', 'site', 'added', 'skipped', 'removed']);
    const listed = (await cli('list', join(dir, 'm.json'))).line as unknown as { mocks: unknown[]; scenes: unknown[] };
    expect(line).toMatchObject({ ok: true, file: join(dir, 'm.json'), created: true, kind: 'har', on: false, site: 'shop.test', removed: [] });
    expect(line.scene).toEqual(listed.scenes[0]);
    expect(line.added).toEqual(listed.mocks);
    expect(line.skipped.map(({ code, count, mock }) => ({ code, count, ...(mock ? { mock } : {}) }))).toEqual([
      { code: 'BAD_ENTRY', count: 1 },
      { code: 'NO_ANSWER', count: 2 },
      { code: 'NO_BODY', count: 2, mock: line.added[0]!.id },
      { code: 'NOT_NAMED', count: 1 },
    ]);
    for (const s of line.skipped) expect(s.message).not.toBe('');
  });
  it('adds only its own mocks to `added`, and lists are empty when there is nothing to say', async () => {
    const dir = folder();
    const { line } = await cli('import', put(dir, 'a.har', har({ text: '1' })), put(dir, 'm.json', OLD));
    expect(line.added.map((m) => m.name)).toEqual(['GET /x']);
    expect([line.skipped, line.removed]).toEqual([[], []]);
  });
});

describe('secrets of a HAR (AC-12)', () => {
  const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI3In0.ZmFrZS1zaWduYXR1cmU';
  const SECRETS = [JWT, 'leak-cookie', 'leak-auth', 'leak-set', 'leak-json', 'leak-form', 'leak-query', 'leak-location'];
  const input = put(folder(), 'secret.har', har(
    { url: 'https://shop.test/me?token=leak-query', text: '{"user":{"token":"leak-json"}}', headers: [['Set-Cookie', 'sid=leak-set'], ['Location', '/in?code=leak-location']], reqHeaders: [['Cookie', 'a=leak-cookie'], ['Authorization', 'Bearer leak-auth']] },
    { url: 'https://shop.test/oauth', text: 'access_token=leak-form&x=1', mime: 'application/x-www-form-urlencoded' },
    { url: 'https://shop.test/note', text: `see ${JWT}`, mime: 'text/plain' },
    { url: `https://shop.test/reset/${JWT}`, text: '1' },
  ));
  const clean = (text: string) => {
    for (const s of SECRETS) expect(text).not.toContain(s);
  };
  it('are in neither the file nor the output, and `removed` names them', async () => {
    const { line, out, file } = await fresh(input);
    clean(out);
    clean(readFileSync(line.file, 'utf8'));
    // Form text is kept as base64.
    clean(file.mocks.flatMap((m) => m.sequence!.cues).map((c) => ('base64' in c && c.base64 ? Buffer.from(c.base64, 'base64').toString() : '')).join());
    const id = (name: string) => line.added.find((m) => m.name === name)!.id;
    expect(line.removed).toEqual(expect.arrayContaining([
      { mock: id('GET /me'), where: 'response body at user.token', name: 'token' },
      { mock: id('GET /me'), where: 'response header', name: 'set-cookie' },
      { mock: id('GET /me'), where: 'request header', name: 'authorization' },
      { mock: id('GET /oauth'), where: 'response body', name: 'access_token' },
      { mock: id('GET /note'), where: 'response body', name: 'JWT' },
      { mock: id('GET /reset/:jwt'), where: 'request path', name: 'JWT' },
    ]));
  });
  it('`removed` is only about the mocks that were imported', async () => {
    const { line } = await fresh(input, '--only', 'GET /note');
    expect(line.removed).toEqual([{ mock: line.added[0]!.id, where: 'response body', name: 'JWT' }]);
  });
  it('are not in an error, also when they were in the --only value', async () => {
    const dir = folder();
    const to = join(dir, 'm.json');
    const got = await fails(dir, ['import', input, to, '--only', `GET /reset/${JWT}`, '--only', 'GET /me?token=leak-query', '--only', 'GET https://shop.test/me?token=leak-query'], 1, 'BAD_ONLY');
    clean(got.out);
    clean((await fails(dir, ['import', input, to, '--only', JWT], 2, 'USAGE')).out);
    // Broken in the middle of a secret.
    const broken = put(dir, 'broken.har', readFileSync(input, 'utf8').replace('leak-auth"', 'leak-auth""'));
    clean((await fails(dir, ['import', broken, to], 1, 'BAD_FILE')).out);
  });
  it.each<[string[]]>([
    [['--only', 'GET', '/me?token=leak-query']],
    [['--only=GET', `/reset/${JWT}`]],
    [['--only', 'GET /note', 'GET', 'https://shop.test/me?token=leak-query']],
    [[`--${JWT}`]],
    [['--token=leak-query']],
    [['--on=leak-query']],
  ])('are not in the error for wrong arguments: %j', async (more) => {
    const dir = dirname(input);
    clean((await fails(dir, ['import', input, join(dir, 'm.json'), ...more], 2, 'USAGE')).out);
  });
  it('are not in the error when the value takes the place of the command or of the input', async () => {
    const dir = dirname(input);
    clean((await fails(dir, ['--only', 'GET', `/reset/${JWT}?token=leak-query`, 'import', input], 2, 'USAGE')).out);
    clean((await fails(dir, ['import', 'https://shop.test/api.json?token=leak-query', join(dir, 'm.json')], 1, 'UNREADABLE_FILE')).out);
  });
  it('are not in a process warning or an error of the YAML parser, which also reads broken JSON', async () => {
    const dir = folder();
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const text = har({ url: 'https://shop.test/me', method: 'POST', post: 'password=leak-form', text: '1' });
    try {
      for (const [name, data] of [
        ['no-key.har', text.replace('"postData":', '')],
        ['block.har', `|${text}`],
        ['api.yaml', `openapi: 3.0.0\npaths:\n  ? { token: leak-form }\n  : {}\n`],
        ['fragment.yaml', `type: object\n? { token: leak-form }\n: {}\n`],
      ]) {
        const { line, out } = await cli('import', put(dir, name!, data), join(dir, 'm.json'));
        expect(line.ok, name).toBe(false);
        clean(out);
      }
      expect(warn).not.toHaveBeenCalled();
      expect(err).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      err.mockRestore();
    }
  });
  it.each(['--keep', '--keep-secrets', '--keep=token'])('%s is USAGE', async (option) => void (await fails(dirname(input), ['import', input, join(dirname(input), 'm.json'), option], 2, 'USAGE')));
});

describe('$refs to other files (AC-13)', () => {
  const use = (ref: string) => ({ get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: ref } } } } } } });
  it('are not loaded; each is an item of `skipped` with the mocks that use it', async () => {
    const dir = folder();
    put(dir, 'money.yaml', 'type: object\nrequired: [fromOtherFile]\nproperties: { fromOtherFile: { type: string } }\n');
    const web = 'https://user:pass@x.test/user.yaml?token=leak-ref';
    const input = put(dir, 'api.json', { openapi: '3.0.0', paths: { '/a': use(`${web}#/A`), '/b': use('./money.yaml'), '/c': use('./money.yaml'), '/d': { $ref: './paths.yaml#/d' } } });
    const net = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network'));
    const { line, out } = await fresh(input);
    expect(net).not.toHaveBeenCalled();
    net.mockRestore();
    const id = (name: string) => line.added.find((m) => m.name === name)!.id;
    expect(line.added).toHaveLength(3);
    expect(line.skipped).toMatchObject([
      { count: 1, ref: expect.stringMatching(/^https:\/\/x\.test\/user\.yaml\?token=/) as string, mocks: [id('GET /a')] },
      { count: 2, ref: './money.yaml', mocks: [id('GET /b'), id('GET /c')] },
      { count: 0, ref: './paths.yaml', mocks: [] },
    ]);
    expect(out).not.toMatch(/leak-ref|user:pass/);
    expect(readFileSync(line.file, 'utf8')).not.toContain('fromOtherFile');
  });
});

describe('errors of the mock file (AC-14)', () => {
  const setup = () => {
    const dir = folder();
    return { dir, input: put(dir, 'a.har', har({ text: '1' })) };
  };
  it.each([['invalid', '{"version":1,"mocks":[{}],"scenes":[]}'], ['blank', ''], ['not JSON', '{ nope']])('an %s mock file is BAD_FILE', async (_, text) => {
    const { dir, input } = setup();
    const to = put(dir, 'm.json', text);
    const got = await fails(dir, ['import', input, to], 1, 'BAD_FILE');
    expect(got.message).toContain(to);
    expect(got.problems).not.toHaveLength(0);
  });
  it('a link to a missing file is UNREADABLE_FILE', async () => {
    const { dir, input } = setup();
    symlinkSync(join(dir, 'gone.json'), join(dir, 'm.json'));
    await fails(dir, ['import', input, join(dir, 'm.json')], 1, 'UNREADABLE_FILE');
  });
  it('a result over 10 MB is BAD_FILE with TOO_BIG', async () => {
    const { dir } = setup();
    const input = put(dir, 'big.har', har({ text: JSON.stringify('x'.repeat(6e6)) }, { url: 'https://shop.test/y', text: JSON.stringify('y'.repeat(6e6)) }));
    for (const to of [join(dir, 'none.json'), put(dir, 'm.json', OLD)]) {
      const got = await fails(dir, ['import', input, to], 1, 'BAD_FILE');
      expect(got.problems).toMatchObject([{ code: 'TOO_BIG' }]);
      expect(got.message).toBe(`Cannot add the mocks to ${to}: 1 problem`);
    }
  });
  it('a missing folder is WRITE_FAILED', async () => {
    const { dir, input } = setup();
    await fails(dir, ['import', input, join(dir, 'no', 'm.json')], 3, 'WRITE_FAILED');
    expect(existsSync(join(dir, 'no'))).toBe(false);
  });
  // Root may write to any file.
  it.skipIf(process.getuid?.() === 0)('a write-protected file is WRITE_FAILED', async () => {
    const { dir, input } = setup();
    const to = put(dir, 'm.json', OLD);
    chmodSync(to, 0o444);
    await fails(dir, ['import', input, to], 3, 'WRITE_FAILED');
  });
  it('a link stays a link and its target is updated', async () => {
    const { dir, input } = setup();
    const target = put(dir, 'target.json', OLD);
    const link = join(dir, 'm.json');
    symlinkSync(target, link);
    expect((await cli('import', input, link)).line).toMatchObject({ ok: true, file: link, created: false });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(load(target).mocks).toHaveLength(3);
  });
});

describe('usage (AC-15)', () => {
  const dir = folder();
  const input = put(dir, 'a.har', har({ text: '1' }));
  const to = put(dir, 'm.json', OLD);
  it.each<[string[], RegExp]>([
    [['import'], /import needs <input> <mock file>/],
    [['import', input], /import needs <mock file>/],
    [['import', input, to, 'more'], /^Extra argument for import\. Put an --only value in quotes/],
    [['import', input, to, '--wat'], /--wat/],
    [['import', input, to, '--scene', 'x'], /import has no option --scene/],
    [['import', input, to, '--only'], /--only/],
    ...['validate', 'list', 'mcp'].flatMap((c): [string[], RegExp][] => [[[c, to, '--on'], /has no option --on$/], [[c, to, '--only', 'GET /x'], /has no option --only/]]),
    [['open', to, 'http://a.test', '--log', 'x', '--on'], /open has no option --on$/],
    [['open', to, 'http://a.test', '--log', 'x', '--only', 'GET /x'], /open has no option --only/],
  ])('%j', async (argv, message) => {
    expect((await fails(dir, argv, 2, 'USAGE')).message).toMatch(message);
  });
});
