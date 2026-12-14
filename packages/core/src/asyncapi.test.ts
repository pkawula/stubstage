import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { MockFileSchema, MAX_ERRORS } from './format-entry';
import { websocketReasons } from './match';
import { readAsyncApi, asyncToMockFile, type AsyncApiFile } from './asyncapi';
import { readOpenApi, cuesOf } from './openapi';

type Rec = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const v26 = fx('asyncapi-2.6.yaml');
const v30 = fx('asyncapi-3.0.yaml');
const read = (t: string, remote?: Record<string, string>): AsyncApiFile => {
  const r = readAsyncApi(t, remote ? { remote } : {});
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const errs = (t: string) => {
  const r = readAsyncApi(t);
  if (r.ok) throw new Error('expected an error');
  return r.errors;
};
const j = (o: unknown) => JSON.stringify(o);

describe('AC-1 channels and messages', () => {
  it('reads 2.6', () => {
    const f = read(v26);
    expect(f).toMatchObject({ title: 'Chat Gateway', version: '1.4.0', format: 'AsyncAPI 2.6.0', syntax: 'YAML' });
    const chat = f.channels.find((c) => c.id === '/chat/{room}')!;
    expect(chat).toMatchObject({ url: 'wss://eu.chat.example.test/ws/chat/{room}', mockPath: '/ws/chat/:room' });
    expect(chat.messages.map((m) => [m.name, m.direction, m.sample])).toEqual([
      ['ChatMessage', 'server-sends', false],
      ['Presence', 'server-sends', true],
      ['Send chat', 'page-sends', true],
    ]);
    expect(chat.messages[0]!.body).toEqual({ room: 'lobby', text: 'hello' });
    expect(chat.messages[1]!.body).toEqual({ user: 'string', state: 'online' });
    const schema = chat.messages[0]!.schema as Rec;
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.$ref).toBe('#/$defs/Chat');
    expect(schema.$defs.Chat.required).toEqual(['room', 'text']);
  });
  it('reads 3.0', () => {
    const f = read(v30);
    expect(f.format).toBe('AsyncAPI 3.0.0');
    const q = f.channels.find((c) => c.id === 'quotes')!;
    expect(q).toMatchObject({ title: 'Quotes', url: 'wss://feed.example.test/v2/quotes/{symbol}', mockPath: '/v2/quotes/:symbol' });
    expect(q.messages.map((m) => [m.name, m.direction])).toEqual([
      ['quote', 'server-sends'],
      ['subscribe', 'page-sends'],
    ]);
    expect(q.messages[0]!.body).toEqual({ symbol: 'ACME', price: 12.5 });
  });
  it('accepts 3.x minors like 3.0 and 2.x minors, JSON too', () => {
    const j3 = j({ asyncapi: '3.4.0', info: { title: 'T', version: '1' }, channels: { c: { address: '/c', messages: { m: { payload: { type: 'string' } } } } }, operations: { o: { action: 'send', channel: { $ref: '#/channels/c' } } } });
    const f = read(j3);
    expect(f).toMatchObject({ format: 'AsyncAPI 3.4.0', syntax: 'JSON' });
    expect(f.channels[0]!.messages[0]).toMatchObject({ name: 'm', body: 'string', sample: true });
    expect(read(j({ asyncapi: '2.0.0', info: {}, channels: { '/a': { subscribe: { message: { payload: { type: 'string' } } } } } })).format).toBe('AsyncAPI 2.0.0');
  });
});

describe('AC-2 servers', () => {
  it('lists only ws/wss channels, variables at default', () => {
    expect(read(v26).channels.map((c) => c.id)).toEqual(['/chat/{room}', '/orders']);
    expect(read(v30).channels.map((c) => c.id)).toEqual(['quotes', 'heartbeat']);
  });
  it('3.0 channel without servers belongs to all servers', () => {
    const hb = read(v30).channels.find((c) => c.id === 'heartbeat')!;
    expect(hb).toMatchObject({ url: 'wss://feed.example.test/v2/heartbeat', mockPath: '/v2/heartbeat' });
  });
  it('2.x channel servers limit the list, even when another server is ws', () => {
    const t = j({ asyncapi: '2.6.0', info: {}, servers: { a: { url: 'ws://a.test/x', protocol: 'ws' }, b: { url: 'kafka.test', protocol: 'kafka' } }, channels: { '/k': { servers: ['b'], subscribe: { message: { payload: {} } } }, '/w': { subscribe: { message: { payload: {} } } } } });
    expect(read(t).channels.map((c) => [c.id, c.url])).toEqual([['/w', 'ws://a.test/x/w']]);
  });
  it('no server at all: channels with path only', () => {
    const f = read(j({ asyncapi: '2.6.0', info: {}, channels: { 'room/{id}': { subscribe: { message: { payload: { type: 'string' } } } } } }));
    expect(f.channels[0]).toMatchObject({ url: '/room/{id}', mockPath: '/room/:id' });
  });
});

describe('AC-3 references', () => {
  it('splits oneOf, 3.0 operation messages and components into rows; each its own id', () => {
    const f = read(v26);
    const ids = f.channels.flatMap((c) => c.messages.map((m) => m.id));
    expect(new Set(ids).size).toBe(ids.length);
    const both = read(j({ asyncapi: '2.6.0', info: {}, channels: { '/a': { subscribe: { message: { $ref: '#/components/messages/M' } }, publish: { message: { $ref: '#/components/messages/M' } } } }, components: { messages: { M: { payload: { type: 'string' } } } } }));
    expect(both.channels[0]!.messages.map((m) => [m.name, m.direction])).toEqual([['M', 'server-sends'], ['M', 'page-sends']]);
    expect(new Set(both.channels[0]!.messages.map((m) => m.id)).size).toBe(2);
  });
  it('merges name, title, payload and examples of traits', () => {
    const f = read(j({ asyncapi: '2.6.0', info: {}, channels: { '/a': { subscribe: { message: { traits: [{ name: 'FromTrait', payload: { type: 'integer' }, examples: [{ payload: 5 }] }] } } } } }));
    expect(f.channels[0]!.messages[0]).toMatchObject({ name: 'FromTrait', body: 5, sample: false });
  });
  it('names a missing ref', () => {
    const e = errs(j({ asyncapi: '2.6.0', info: {}, channels: { '/a': { subscribe: { message: { $ref: '#/components/messages/Nope' } } } } }));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ code: 'REF_MISSING', params: { ref: '#/components/messages/Nope' } });
    const e2 = errs(j({ asyncapi: '2.6.0', info: {}, channels: { '/a': { subscribe: { message: { payload: { $ref: '#/components/schemas/Nope' } } } } } }));
    expect(e2[0]).toMatchObject({ code: 'REF_MISSING', params: { ref: '#/components/schemas/Nope' } });
  });
  it('lists remote refs and does not fetch; a given remote text is read', () => {
    const t = j({ asyncapi: '2.6.0', info: {}, channels: { '/a': { subscribe: { message: { payload: { $ref: 'other.json#/Thing' } } } } } });
    const f = read(t);
    expect(f.remoteRefs).toEqual(['other.json']);
    expect(f.channels[0]!.remoteRefs).toEqual(['other.json']);
    const g = read(t, { 'other.json': j({ Thing: { type: 'object', required: ['x'], properties: { x: { type: 'integer' } } } }) });
    expect(g.remoteRefs).toEqual([]);
    expect(g.channels[0]!.messages[0]!.body).toEqual({ x: 0 });
  });
});

describe('2.x message ref', () => {
  it('a $ref message whose target has oneOf is split', () => {
    const f = read(j({ asyncapi: '2.6.0', info: {}, channels: { '/a': { subscribe: { message: { $ref: '#/components/messages/Any' } } } }, components: { messages: {
      Any: { oneOf: [{ $ref: '#/components/messages/A' }, { $ref: '#/components/messages/B' }] }, A: { payload: { type: 'string' } }, B: { payload: { type: 'integer' } } } } }));
    expect(f.channels[0]!.messages.map((m) => m.name)).toEqual(['A', 'B']);
  });
});

describe('AC-4 other schema formats', () => {
  it('keeps the message, drops the schema, marks not-read', () => {
    const o = read(v26).channels.find((c) => c.id === '/orders')!.messages[0]!;
    expect(o).toMatchObject({ name: 'OrderEvent', shape: 'not-read', schemaFormat: 'Avro', body: {}, sample: true });
    expect(o.schema).toBeUndefined();
  });
  it('3.0 multi format schema object and the example are used', () => {
    const t = j({ asyncapi: '3.0.0', info: {}, channels: { c: { address: '/c', messages: { m: { payload: { schemaFormat: 'application/vnd.google.protobuf;version=3', schema: 'message X {}' }, examples: [{ payload: { a: 1 } }] } } } }, operations: { o: { action: 'send', channel: { $ref: '#/channels/c' } } } });
    expect(read(t).channels[0]!.messages[0]).toMatchObject({ shape: 'not-read', schemaFormat: 'Protobuf', body: { a: 1 }, sample: false });
  });
  it('3.0 JSON Schema multi format is read', () => {
    const t = j({ asyncapi: '3.0.0', info: {}, channels: { c: { address: '/c', messages: { m: { payload: { schemaFormat: 'application/schema+json;version=draft-07', schema: { type: 'integer' } } } } } }, operations: { o: { action: 'send', channel: { $ref: '#/channels/c' } } } });
    const m = read(t).channels[0]!.messages[0]!;
    expect(m.shape).toBeUndefined();
    expect(m.schema).toMatchObject({ type: 'integer' });
  });
});

describe('AC-5 errors', () => {
  it('names unsupported versions', () => {
    expect(errs(j({ asyncapi: '1.2.0', channels: {} }))[0]).toEqual({ path: 'asyncapi', code: 'UNSUPPORTED_ASYNCAPI_VERSION', params: { version: '1.2.0' } });
    expect(errs(j({ asyncapi: '4.0.0', channels: {} }))[0]).toEqual({ path: 'asyncapi', code: 'UNSUPPORTED_ASYNCAPI_VERSION', params: { version: '4.0.0' } });
  });
  it('lists the protocols found when no WebSocket channel', () => {
    const t = j({ asyncapi: '2.6.0', info: {}, servers: { a: { url: 'a.test', protocol: 'mqtt' }, b: { url: 'b.test', protocol: 'kafka' } }, channels: { x: { subscribe: { message: { payload: {} } } } } });
    expect(errs(t)[0]).toEqual({ path: 'channels', code: 'NO_WS_CHANNELS', params: { found: ['mqtt', 'kafka'] } });
  });
  it('no messages', () => {
    expect(errs(j({ asyncapi: '2.6.0', info: {}, channels: { '/a': {} } }))[0]).toEqual({ path: 'channels', code: 'NO_MESSAGES', params: {} });
  });
  it('invalid, empty, too big, deep, __proto__, not an object', () => {
    expect(errs('{"asyncapi": ')[0]).toMatchObject({ code: 'SYNTAX_AT', params: { syntax: 'JSON' } });
    expect(errs('a: [b')[0]).toMatchObject({ code: expect.stringMatching(/^SYNTAX/), params: { syntax: 'YAML' } });
    expect(errs('   ')[0]).toEqual({ path: '(file)', code: 'NOTHING_TO_IMPORT', params: {} });
    expect(errs('x'.repeat(11 * 1024 * 1024))[0]).toEqual({ path: '(file)', code: 'TOO_BIG', params: { mb: 10 } });
    expect(errs('{"asyncapi":"2.6.0","channels":' + '['.repeat(5000) + ']'.repeat(5000) + '}')[0]!.code).toMatch(/^(TOO_DEEP|SYNTAX|UNREADABLE)/);
    expect(errs('{"asyncapi":"2.6.0","channels":{"__proto__":{}}}')[0]).toMatchObject({ code: 'PROTO_KEY' });
    expect(errs('[1]')[0]!.code).toBe('NOT_ASYNCAPI_OBJECT');
    expect(errs(j({ info: {} }))[0]).toEqual({ path: 'asyncapi', code: 'MISSING_ASYNCAPI', params: {} });
  });
  it('never throws and limits errors', () => {
    const subs: Record<string, unknown> = {};
    for (let i = 0; i < 80; i++) subs[`/p${i}`] = { subscribe: { message: { $ref: `#/x/${i}` } } };
    const r = readAsyncApi(j({ asyncapi: '2.6.0', info: {}, channels: subs }));
    expect(r.ok === false && r.errors.length).toBe(MAX_ERRORS);
    for (const bad of ['null', '"x"', '{"asyncapi":null}', '{"asyncapi":"2.6.0","channels":{"/a":5}}']) expect(() => readAsyncApi(bad)).not.toThrow();
  });
});

describe('AC-6 mocks', () => {
  let n = 0;
  const newId = () => `id-${++n}`;
  const mocks = (f: AsyncApiFile, picked: string[]) => {
    const file = asyncToMockFile(f, picked, { newId });
    expect(v.safeParse(MockFileSchema, file).success).toBe(true);
    for (const m of file.mocks) expect(websocketReasons(m)).toEqual([]);
    return file;
  };
  it('makes one mock per channel with picks: param url, off, one scene, ws cue in file order', () => {
    const f = read(v26);
    const chat = f.channels[0]!;
    const file = mocks(f, [chat.messages[0]!.id, chat.messages[1]!.id, chat.messages[2]!.id]);
    expect(file.mocks).toHaveLength(1);
    expect(file.scenes).toEqual([{ id: expect.any(String), name: 'Chat Gateway', enabled: true }]);
    const m = file.mocks[0]!;
    expect(m).toMatchObject({ name: '/chat/{room}', enabled: false, sceneId: file.scenes[0]!.id, match: { url: { type: 'param', value: '/ws/chat/:room' } } });
    expect(m.match.methods).toBeUndefined();
    expect(m.sequence).toEqual({
      pick: 'call',
      cues: [
        {
          type: 'stream',
          kind: 'websocket',
          end: 'never',
          steps: [
            { do: 'send', text: '{"room":"lobby","text":"hello"}' },
            { do: 'send', text: '{"user":"string","state":"online"}' },
            { do: 'receive', match: { regex: '[\\s\\S]*' } },
          ],
        },
      ],
    });
  });
  it('3.0 reply becomes receive.reply; unpicked channels and messages are left out', () => {
    const f = read(v30);
    const q = f.channels[0]!;
    const file = mocks(f, [q.messages[1]!.id]);
    expect(file.mocks).toHaveLength(1);
    expect(file.mocks[0]!.name).toBe('Quotes');
    expect((file.mocks[0]!.sequence!.cues[0] as Rec).steps).toEqual([{ do: 'receive', match: { regex: '[\\s\\S]*' }, reply: { text: '{"ok":false}' } }]);
    expect(mocks(f, []).mocks).toEqual([]);
  });
  it('a string example is sent as is; not-read uses example or {}', () => {
    const f = read(v30);
    const hb = f.channels[1]!;
    expect((mocks(f, [hb.messages[0]!.id]).mocks[0]!.sequence!.cues[0] as Rec).steps).toEqual([{ do: 'send', text: 'ping' }]);
    const o = read(v26).channels[1]!;
    expect((mocks(read(v26), [o.messages[0]!.id]).mocks[0]!.sequence!.cues[0] as Rec).steps).toEqual([{ do: 'send', text: '{}' }]);
  });
});

describe('AC-7 OpenAPI 3.2 streams', () => {
  const yaml = fx('openapi-3.2-streams.yaml');
  const file = () => {
    const r = readOpenApi(yaml);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return r.file;
  };
  it('accepts 3.2, names it, and still rejects others listing 3.2', () => {
    expect(file().format).toBe('OpenAPI 3.2');
    const r = readOpenApi('{"openapi":"3.3.0","paths":{}}');
    expect(r.ok === false && r.errors[0]).toEqual({ path: 'openapi', code: 'UNSUPPORTED_API_VERSION', params: { swagger: false, version: '3.3.0' } });
  });
  it('reads stream responses', () => {
    const e = file().endpoints;
    const sse = e.find((x) => x.id === 'GET /events')!.responses[0]!;
    expect(sse).toMatchObject({ status: 200, mediaType: 'text/event-stream', sample: false });
    expect(sse.stream!.format).toBe('sse');
    expect(sse.stream!.items).toHaveLength(2);
    expect((sse.stream!.itemSchema as Rec).required).toEqual(['data']);
    expect(sse.schema).toBeUndefined();
    const sample = e.find((x) => x.id === 'POST /events/replay')!.responses[0]!;
    expect(sample.stream).toMatchObject({ format: 'sse', items: [{ data: 'string' }], sample: true });
    expect(e.find((x) => x.id === 'GET /rows')!.responses[0]!.stream).toMatchObject({ format: 'ndjson', items: [{ id: 1, name: 'Ann' }, { id: 2, name: 'Bo' }] });
  });
  it('cues: SSE GET eventsource, SSE POST fetch sse, jsonl fetch ndjson', () => {
    const cue = (id: string) => cuesOf(file().endpoints.find((x) => x.id === id)!)[0];
    expect(cue('GET /events')).toEqual({
      type: 'stream',
      kind: 'eventsource',
      end: 'never',
      steps: [
        { do: 'send', text: '{"n":1}', event: 'tick', id: '1', retry: 3000 },
        { do: 'send', text: '{"n":2}', event: 'tick', id: '2' },
      ],
    });
    expect(cue('POST /events/replay')).toEqual({ type: 'stream', kind: 'fetch', status: 200, headers: { 'content-type': 'text/event-stream' }, format: 'sse', end: 'never', steps: [{ do: 'send', text: 'string' }] });
    expect(cue('GET /rows')).toEqual({
      type: 'stream',
      kind: 'fetch',
      status: 200,
      headers: { 'content-type': 'application/jsonl' },
      format: 'ndjson',
      end: 'close',
      steps: [{ do: 'send', text: '{"id":1,"name":"Ann"}' }, { do: 'send', text: '{"id":2,"name":"Bo"}' }],
    });
  });
  it('item schema behind $ref that is an array keeps an array example as one item', () => {
    const doc = (ref: string) => JSON.stringify({ openapi: '3.2.0', info: { title: 't', version: '1' }, paths: { '/s': { get: { responses: { '200': { description: 'x', content: { 'application/jsonl': { itemSchema: { $ref: ref }, examples: { a: { value: [1, 2] } } } } } } } } },
      components: { schemas: { L: { type: 'array', items: { type: 'integer' } }, W: { $ref: '#/components/schemas/L' }, I: { type: 'integer' } } } });
    const items = (ref: string) => {
      const r = readOpenApi(doc(ref));
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      return r.file.endpoints[0]!.responses[0]!.stream!.items;
    };
    expect(items('#/components/schemas/L')).toEqual([[1, 2]]);
    expect(items('#/components/schemas/W')).toEqual([[1, 2]]);
    expect(items('#/components/schemas/I')).toEqual([1, 2]);
  });
  it('SSE GET with a non-200 success status uses a fetch cue', () => {
    const r = readOpenApi(JSON.stringify({ openapi: '3.2.0', info: { title: 't', version: '1' }, paths: { '/s': { get: { responses: { '401': { description: 'x', content: { 'text/event-stream': { itemSchema: { type: 'string' }, examples: { a: { value: 'hi' } } } } } } } } } }));
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(cuesOf(r.file.endpoints[0]!)[0]).toMatchObject({ type: 'stream', kind: 'fetch', status: 401, format: 'sse' });
  });
  it('3.1 file with itemSchema is not a stream (stays as before)', () => {
    const r = readOpenApi(yaml.replace('openapi: 3.2.0', 'openapi: 3.1.0'));
    expect(r.ok && r.file.endpoints.every((e) => e.responses.every((x) => x.stream === undefined))).toBe(true);
  });
});

describe('AC-8 entries', () => {
  it('the main entry does not import the readers', () => {
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(index).not.toMatch(/asyncapi|openapi|spec-read/);
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(pkg.exports['./asyncapi']).toBe('./src/asyncapi.ts');
    expect(pkg.exports['.']).toBe('./src/index.ts');
  });
});

describe('#92 AC-2: contentSchema refs in a payload resolve, as for OpenAPI 3.2', () => {
  const X = { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } };
  const payload = (target: string) => ({ type: 'object', properties: { body: { type: 'string', contentMediaType: 'application/json', contentSchema: { $ref: `#/components/schemas/${target}` } }, other: { $ref: `#/components/schemas/${target}` } } });
  const v2 = (target: string, prop = payload(target)) => j({ asyncapi: '2.6.0', info: {}, channels: { '/a': { subscribe: { message: { payload: prop } } } }, components: { schemas: { X } } });
  const v3 = (target: string, prop = payload(target)) =>
    j({ asyncapi: '3.0.0', info: {}, channels: { c: { address: '/c', messages: { m: { payload: prop } } } }, operations: { o: { action: 'send', channel: { $ref: '#/channels/c' } } }, components: { schemas: { X } } });
  it('2.x and 3.x: the ref points into $defs, like any other ref of the payload', () => {
    for (const doc of [v2('X'), v3('X')]) {
      const s = read(doc).channels[0]!.messages[0]!.schema as Rec;
      expect(s.properties.body.contentSchema).toEqual(s.properties.other);
      expect(s.properties.body.contentSchema.$ref).toMatch(/^#\/\$defs\//);
      expect(s.$defs[s.properties.body.contentSchema.$ref.slice('#/$defs/'.length)]).toEqual(X);
    }
  });
  it('a missing target is reported like a missing $ref elsewhere in the payload', () => {
    const only = (prop: unknown) => prop as ReturnType<typeof payload>;
    for (const make of [v2, v3]) {
      const viaContent = errs(make('Nope', only({ type: 'object', properties: { body: { type: 'string', contentSchema: { $ref: '#/components/schemas/Nope' } } } })));
      const viaProp = errs(make('Nope', only({ type: 'object', properties: { body: { $ref: '#/components/schemas/Nope' } } })));
      expect(viaContent.map((e) => [e.code, e.params])).toEqual(viaProp.map((e) => [e.code, e.params]));
      expect(viaContent[0]).toMatchObject({ code: 'REF_MISSING', params: { ref: '#/components/schemas/Nope' } });
    }
  });
});
