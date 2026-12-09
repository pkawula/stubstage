import { describe, expect, it } from 'vitest';
import { buildAiPayload, isTokenLike, stableJson, tokenEstimate, type AiBuild, type AiSource } from './ai-payload';
import type { ApiChannel, ApiEndpoint } from './check';
import type { MockDef } from './format';
import { MAX_DEPTH } from './json-text';

type Obj = Record<string, unknown>;
const mock = (over: Obj = {}, cues: unknown[] = [{ type: 'response', status: 200, json: { id: 1 } }]): MockDef =>
  ({
    id: 'mock-id-1',
    name: 'Secret project Falcon',
    enabled: true,
    match: { methods: ['get'], url: { type: 'param', value: '/api/orders/:id' } },
    sequence: { pick: 'order', cues },
    ...over,
  }) as unknown as MockDef;
const build = (source: MockDef | AiSource, examples = false, leftOut: string[] = []): AiBuild =>
  buildAiPayload('mock' in source ? source : { mock: source }, { examples, leftOut });

describe('AC-1: field names and types from JSON bodies, no values, no name', () => {
  const m = mock({}, [
    { type: 'response', status: 200, json: { id: 7, name: 'Ann', paid: true, note: null, items: [{ sku: 'A1', qty: 2 }, { sku: 'B', price: 1.5 }], tags: ['x'] } },
    { type: 'response', status: 201, text: '{"made": "yes"}' },
    { type: 'fault', kind: 'cut-body', bytes: 4, status: 502, json: [{ err: 'x' }] },
    { type: 'stream', kind: 'eventsource', steps: [{ do: 'send', text: '{"delta": "hi", "n": 1}', event: 'message' }], end: 'close' },
  ]);
  it('holds method, path and per cue type, status and field paths with JSON types', () => {
    const b = build(m);
    expect(b.payload).toEqual({
      method: 'GET',
      path: '/api/orders/:id',
      cues: [
        { type: 'response', status: 200, body: 'object', fields: { id: 'number', items: 'array', 'items[]': 'object', 'items[].price': 'number', 'items[].qty': 'number', 'items[].sku': 'string', name: 'string', note: 'null', paid: 'boolean', tags: 'array', 'tags[]': 'string' } },
        { type: 'response', status: 201, body: 'object', fields: { made: 'string' } },
        { type: 'fault', kind: 'cut-body', bytes: 4, status: 502, body: 'array', fields: { '[]': 'object', '[].err': 'string' } },
        { type: 'stream', kind: 'eventsource', end: 'close', steps: [{ do: 'send', event: 'message', body: 'object', fields: { delta: 'string', n: 'number' } }] },
      ],
    });
  });
  it('holds no values and never the mock name or id', () => {
    const t = build(m).text;
    for (const s of ['Ann', 'A1', '"x"', 'yes', 'hi', '1.5', 'Secret project Falcon', 'mock-id-1']) expect(t).not.toContain(s);
  });
  it('mixed types at one path are joined', () => {
    expect(build(mock({}, [{ type: 'response', status: 200, json: { a: [1, 'x', null] } }])).payload.cues[0]!.fields).toEqual({ a: 'array', 'a[]': 'null|number|string' });
  });
});

const order: Obj = {
  type: 'object',
  title: 'TITLE-PLANT',
  description: 'DESCRIPTION-PLANT',
  properties: {
    id: { type: 'integer', minimum: 1, maximum: 99, example: 4242, default: 4141 },
    status: { enum: ['ENUM-PLANT-A', 'ENUM-PLANT-B'] },
    kind: { const: 'CONST-PLANT' },
    email: { type: 'string', format: 'email', pattern: 'PATTERN-PLANT', examples: ['EXAMPLES-PLANT'] },
    lines: { type: 'array', items: { $ref: '#/$defs/Line' }, minItems: 1 },
    parent: { $ref: '#/$defs/Order' },
    nick: { type: ['string', 'null'] },
  },
  $defs: { Line: { type: 'object', properties: { sku: { type: 'string' } } }, Order: { type: 'object', properties: { id: { type: 'integer' }, parent: { $ref: '#/$defs/Order' } } } },
};
const endpoint: ApiEndpoint = { method: 'GET', path: '/api/orders/{id}', responses: [{ status: 200, schema: order, example: { id: 'SCHEMA-EXAMPLE-PLANT' } }] };

describe('AC-2: names and types from the kept API schema', () => {
  it('fields come from the schema, never its enum, const, format, pattern, examples, default, description, title or limits', () => {
    const b = build({ mock: mock({}, [{ type: 'response', status: 200, json: { id: 1, extra: 'only-in-mock' } }]), endpoints: [endpoint] });
    const f = b.payload.cues[0]!.fields!;
    expect(f).toMatchObject({ id: 'number', status: 'string', kind: 'string', email: 'string', lines: 'array', 'lines[]': 'object', 'lines[].sku': 'string', nick: 'null|string', parent: 'object', 'parent.id': 'number' });
    expect(f.extra).toBeUndefined();
    for (const s of ['PLANT', '4242', '4141', '99', 'minimum', 'format', 'pattern', 'enum', 'only-in-mock']) expect(b.text).not.toContain(s);
    for (const on of [false, true]) expect(build({ mock: mock({}, [{ type: 'response', status: 200, json: { id: 1 } }]), endpoints: [endpoint] }, on).text).not.toContain('PLANT');
  });
  it('stops at a schema that refers to itself', () => {
    const f = build({ mock: mock(), endpoints: [endpoint] }).payload.cues[0]!.fields!;
    expect(Object.keys(f).filter((k) => k.startsWith('parent')).length).toBeLessThan(MAX_DEPTH + 2);
  });
  it('a stream uses the item schema, a WebSocket mock its channel', () => {
    const sse: ApiEndpoint = { method: 'GET', path: '/api/feed', responses: [{ status: 200, stream: { format: 'sse', itemSchema: { type: 'object', properties: { word: { type: 'string', enum: ['ENUM-PLANT'] } } } } }] };
    const s = build({ mock: mock({ match: { methods: ['GET'], url: { type: 'exact', value: '/api/feed' } } }, [{ type: 'stream', kind: 'eventsource', steps: [{ do: 'send', text: '{"x":1}' }], end: 'close' }]), endpoints: [sse] });
    expect(s.payload.cues[0]!.steps![0]!.fields).toEqual({ word: 'string' });
    // An SSE item with event and data fields: the step text is the data, so the fields are those of data's contentSchema.
    const envelope = { type: 'object', properties: { event: { type: 'string' }, data: { type: 'string', contentMediaType: 'application/json', contentSchema: { type: 'object', properties: { word: { type: 'string' }, n: { type: 'integer' } } } } } };
    const sse2: ApiEndpoint = { method: 'GET', path: '/api/feed', responses: [{ status: 200, stream: { format: 'sse', itemSchema: envelope } }] };
    for (const cue of [{ type: 'stream', kind: 'eventsource', steps: [{ do: 'send', text: '{}' }], end: 'close' }, { type: 'stream', kind: 'fetch', format: 'sse', steps: [{ do: 'send', text: '{}' }], end: 'close' }] as const)
      expect(build({ mock: mock({ match: { methods: ['GET'], url: { type: 'exact', value: '/api/feed' } } }, [cue]), endpoints: [sse2] }).payload.cues[0]!.steps![0]!.fields).toEqual({ n: 'number', word: 'string' });
    // NDJSON keeps the item schema as is.
    const nd: ApiEndpoint = { method: 'GET', path: '/api/feed', responses: [{ status: 200, stream: { format: 'ndjson', itemSchema: envelope } }] };
    expect(build({ mock: mock({ match: { methods: ['GET'], url: { type: 'exact', value: '/api/feed' } } }, [{ type: 'stream', kind: 'fetch', format: 'ndjson', steps: [{ do: 'send', text: '{}' }], end: 'close' }]), endpoints: [nd] }).payload.cues[0]!.steps![0]!.fields).toEqual({ data: 'string', event: 'string' });
    const ch: ApiChannel = { path: '/ws/chat', messages: [{ name: 'Msg', schema: { type: 'object', properties: { text: { type: 'string' } } } }] };
    const w = build({ mock: mock({ match: { url: { type: 'exact', value: '/ws/chat' } } }, [{ type: 'stream', kind: 'websocket', steps: [{ do: 'send', text: '{"y":1}' }], end: 'never' }]), channels: [ch] });
    expect(w.payload.cues[0]!.steps![0]!.fields).toEqual({ text: 'string' });
  });
});

// Every place of AC-3, with one value each. The count is what AC-3 says `removed` must equal.
const SECRET = {
  matchHeader: 'mh-PLANT-hunter2',
  matchCookie: 'session=mc-PLANT-cookie',
  matchQuery: 'mq-PLANT-query',
  cueHeader: 'ch-PLANT-header',
  setCookie: 'sid=sc-PLANT-setcookie',
  streamHeader: 'sh-PLANT-stream',
  cutHeader: 'cut-PLANT-header',
  reqOp: 'ro-PLANT-reqop',
  resOp: 'rso-PLANT-resop',
  reqQuery: 'rq-PLANT-reqquery',
  user: 'loginPLANTuser',
  pass: 'loginPLANTpass',
  urlQuery: 'uq-PLANT-urlquery',
  fragment: 'frag-PLANT-fragment',
  redirect: 'https://redirect.test/rd-PLANT-redirect',
  replace: 'rp-PLANT-replace',
  pageUrl: 'https://page.test/?pu=pu-PLANT-page',
};
const everyPlace = (cues: unknown[]) =>
  mock(
    {
      match: {
        methods: ['POST'],
        url: { type: 'exact', value: `https://${SECRET.user}:${SECRET.pass}@shop.test/api/orders?q=${SECRET.urlQuery}&page=2#${SECRET.fragment}` },
        headers: { 'x-api': { equals: SECRET.matchHeader }, cookie: { contains: SECRET.matchCookie } },
        query: { q: { equals: SECRET.matchQuery } },
        pageUrl: { type: 'exact', value: SECRET.pageUrl },
        body: { contains: 'mb-PLANT-matchbody' },
      },
      request: {
        headers: [{ op: 'set', name: 'Authorization', value: SECRET.reqOp }],
        redirect: SECRET.redirect,
        replaceUrl: { find: 'x', with: SECRET.replace },
        query: { set: { t: SECRET.reqQuery } },
        body: { type: 'replace', text: 'rb-PLANT-reqbody' },
      },
      response: { headers: [{ op: 'add', name: 'Set-Cookie', value: SECRET.resOp }], body: { type: 'merge-patch', patch: { p: 'rpb-PLANT-patch' } } },
    },
    cues,
  );
const PLACES = 16; // 2 match headers, 1 match query, 2 response cue headers, 1 stream header, 1 cut-body header, 1+1 header ops, 1 request query, login, 2 URL query values, fragment, redirect, replaceUrl
const placeCues = [
  { type: 'response', status: 200, headers: { 'x-token': SECRET.cueHeader, 'set-cookie': SECRET.setCookie }, json: { ok: true } },
  { type: 'stream', kind: 'fetch', format: 'ndjson', headers: { 'x-s': SECRET.streamHeader }, steps: [], end: 'close' },
  { type: 'fault', kind: 'cut-body', bytes: 1, headers: { cookie: SECRET.cutHeader }, text: 'x' },
];

describe('AC-3: headers, cookies, query, login, fragment, redirect never go, and each counts', () => {
  for (const on of [false, true]) {
    it(`examples ${on ? 'on' : 'off'}`, () => {
      const b = build(everyPlace(placeCues), on);
      for (const v of [...Object.values(SECRET), 'PLANT']) expect(b.text).not.toContain(v);
      expect(b.payload.path).toBe('/api/orders');
      expect(b.removed).toBe(PLACES);
    });
  }
  it('a mock with none of them removes nothing', () => {
    expect(build(mock()).removed).toBe(0);
  });
  // #34 AC-4: the count by kind
  it('splits by kind (headers, cookies, tokens, other) and adds up to removed', () => {
    const b = build(everyPlace(placeCues));
    // headers: 1 match header + 1 cue header + 1 stream + 1 request op; cookies: match `cookie`, `set-cookie`, cut-body `cookie`, response op `Set-Cookie`
    expect(b.removedBy).toEqual({ headers: 4, cookies: 4, tokens: 0, other: 8 });
    expect(b.removedBy.headers + b.removedBy.cookies + b.removedBy.tokens + b.removedBy.other).toBe(b.removed);
    const t = build(mock({}, [{ type: 'response', status: 200, headers: { a: '1', b: '2', c: '3', 'Set-Cookie': 'x=1' }, json: { ref: 'sk-live-0123456789abcdef' } }]), true);
    expect(t.removedBy).toEqual({ headers: 3, cookies: 1, tokens: 1, other: 0 });
    expect(build(mock()).removedBy).toEqual({ headers: 0, cookies: 0, tokens: 0, other: 0 });
  });
  // R-1: values with no `scheme://` (contains / wildcard / param) drop the host and login too, and count login once.
  const hostCases: [string, string, string, number][] = [
    ['contains', `${SECRET.user}:${SECRET.pass}@api.corp.internal/v1/users`, '/v1/users', 1],
    ['wildcard', `*://${SECRET.user}:${SECRET.pass}@api.corp.internal/*`, '/*', 1],
    ['wildcard', `*.corp.internal/api/*`, '/api/*', 0],
    ['param', `//${SECRET.user}@api.corp.internal/v1/:id`, '/v1/:id', 1],
    ['contains', `${SECRET.user}:${SECRET.pass}@api.corp.internal`, '*', 1],
    ['contains', 'orders', 'orders', 0],
    ['wildcard', '*', '*', 0],
  ];
  for (const on of [false, true]) {
    for (const [type, value, path, removed] of hostCases) {
      it(`${type} ${value}: path ${path}, ${removed} removed, examples ${on ? 'on' : 'off'}`, () => {
        const b = build(mock({ match: { methods: ['GET'], url: { type, value } } }), on);
        expect(b.payload.path).toBe(path);
        for (const v of [SECRET.user, SECRET.pass, 'corp.internal', 'PLANT']) expect(b.text).not.toContain(v);
        expect(b.removed).toBe(removed);
      });
    }
  }
});

const TOKENS = ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl', 'Bearer abc.def', 'sk-live-0123', 'ghp_abcDEF123', 'xoxb-1-2', 'AKIAIOSFODNN7EXAMPLE', 'a1b2c3d4e5f6g7h8i9j0k1'];

describe('AC-4: planted secrets are never in the payload, examples off or on', () => {
  const body = {
    token: 'not-token-like-but-named',
    password: 'pw-plain-value',
    deep: { apiKey: 'plain-key-value', list: [{ session: 'plain-session' }] },
    jwt: TOKENS[0],
    bearer: TOKENS[1],
    stripe: TOKENS[2],
    github: TOKENS[3],
    slack: TOKENS[4],
    aws: TOKENS[5],
    long: TOKENS[6],
    nested: [{ inner: `prefix ${TOKENS[6]} suffix` }],
    [TOKENS[6]!]: { keyed: 'by-token' },
  };
  const secretValues = ['not-token-like-but-named', 'pw-plain-value', 'plain-key-value', 'plain-session', ...TOKENS];
  const m = everyPlace([
    ...placeCues,
    { type: 'response', status: 200, json: body },
    { type: 'response', status: 201, text: `not json ${TOKENS[0]} TEXT-PLANT` },
    { type: 'response', status: 202, base64: btoa(`BASE64-PLANT ${TOKENS[2]}`) },
    {
      type: 'stream',
      kind: 'websocket',
      steps: [
        { do: 'send', text: JSON.stringify({ token: TOKENS[5] }), id: 'id-PLANT-step', event: TOKENS[6] },
        { do: 'send', text: `plain STEP-PLANT ${TOKENS[3]}` },
        { do: 'receive', match: { contains: 'RECEIVE-PLANT' }, reply: { text: JSON.stringify({ secret: TOKENS[4] }) } },
        { do: 'close', code: 1000, reason: 'CLOSE-PLANT' },
      ],
      end: 'close',
    },
  ]);
  const tokenPath = mock({ match: { methods: ['GET'], url: { type: 'exact', value: `/api/users/${TOKENS[6]}/files/AKIAIOSFODNN7EXAMPLE/x` } } });
  const schemaPlants = { mock: mock({}, [{ type: 'response', status: 200, json: { id: 1 } }]), endpoints: [endpoint] };
  for (const on of [false, true]) {
    it(`examples ${on ? 'on' : 'off'}`, () => {
      const t = build(m, on).text;
      for (const s of [...Object.values(SECRET), ...secretValues, 'PLANT', btoa(`BASE64-PLANT ${TOKENS[2]}`)]) expect(t, s).not.toContain(s);
      expect(build(tokenPath, on).text).not.toMatch(/a1b2c3d4|AKIA/);
      expect(build(schemaPlants, on).text).not.toContain('PLANT');
    });
  }
  it('token-like path segments become {param} and count', () => {
    const b = build(tokenPath);
    expect(b.payload.path).toBe('/api/users/{param}/files/{param}/x');
    expect(b.removed).toBe(2);
  });
  it('email-like path segments become {param} and count', () => {
    const b = build(mock({ match: { methods: ['GET'], url: { type: 'wildcard', value: '*://api.test/users/ann@corp.test/orders/ann%40corp.test' } } }));
    expect(b.payload.path).toBe('/users/{param}/orders/{param}');
    expect(b.removed).toBe(2);
  });
  for (const on of [false, true]) {
    it(`planted login in contains and wildcard values never goes, examples ${on ? 'on' : 'off'}`, () => {
      for (const [type, value] of [
        ['contains', `${SECRET.user}:${SECRET.pass}@api.corp.internal/v1/${TOKENS[6]}?k=${SECRET.urlQuery}`],
        ['wildcard', `*://${SECRET.user}:${SECRET.pass}@api.corp.internal/*/ann@corp.test#${SECRET.fragment}`],
      ]) {
        const b = build(mock({ match: { methods: ['GET'], url: { type, value } } }), on);
        for (const v of [SECRET.user, SECRET.pass, SECRET.urlQuery, SECRET.fragment, TOKENS[6]!, 'corp.internal', 'ann@', 'PLANT']) expect(b.text, `${type} ${v}`).not.toContain(v);
        expect(b.removed, type).toBe(3); // login, query value or fragment, {param}
      }
    });
  }
  it('token-like keys become {key} and count', () => {
    const b = build(mock({}, [{ type: 'response', status: 200, json: { [TOKENS[6]!]: { a: 1 } } }]));
    expect(b.payload.cues[0]!.fields).toEqual({ '{key}': 'object', '{key}.a': 'number' });
    expect(b.removed).toBe(1);
  });
  it('the token-like rule', () => {
    for (const t of TOKENS) expect(isTokenLike(t), t).toBe(true);
    for (const t of ['orders', ':id', 'hello world', 'abcdefghijklmnopqrstuvwxyz', '12345678901234567890123', 'Ann', 'desk-lamp', '2024-01-01']) expect(isTokenLike(t), t).toBe(false);
  });
});

describe('AC-5: example values from the mock only, never token-like or sensitive ones', () => {
  const m = mock({}, [{ type: 'response', status: 200, json: { name: 'Ann', age: 30, ok: true, none: null, auth: { user: 'bob' }, items: [{ sku: 'A1' }, { sku: 'B2' }], token: 'plain', ref: TOKENS[6], code: 7 } }]);
  it('includes the first plain value of each field, drops and counts the rest', () => {
    const b = build(m, true);
    expect(b.payload.cues[0]!.examples).toEqual({ name: 'Ann', age: 30, ok: true, none: null, 'items[].sku': 'A1' });
    expect(b.removed).toBe(4); // auth.user, token, ref, code
    expect(build(m, false).payload.cues[0]!.examples).toBeUndefined();
    expect(build(m, false).removed).toBe(0);
  });
  it('drops and counts 13-19 digit numbers and strings', () => {
    const m2 = mock({}, [{ type: 'response', status: 200, json: { card: 4111111111111111, phone: '+48 600-100-200-300-1', acct: '1234567890123', short: 123456789012, long: 98765432109876543210, at: 1.5 } }]);
    const b = build(m2, true);
    expect(b.payload.cues[0]!.examples).toEqual({ short: 123456789012, long: 98765432109876540000, at: 1.5 });
    expect(b.removed).toBe(3); // card, phone, acct
    for (const v of ['4111111111111111', '1234567890123', '600-100']) expect(b.text).not.toContain(v);
  });
  it('never includes schema example values', () => {
    const b = build({ mock: mock({}, [{ type: 'response', status: 200, json: { id: 5 } }]), endpoints: [endpoint] }, true);
    expect(b.payload.cues[0]!.examples).toEqual({ id: 5 });
    expect(b.text).not.toContain('4242');
  });
});

describe('AC-6: non-JSON text and binary bodies say only text or binary', () => {
  for (const on of [false, true]) {
    it(`examples ${on ? 'on' : 'off'}`, () => {
      const b = build(mock({}, [{ type: 'response', status: 200, text: '<p>Hello TEXTBODY</p>' }, { type: 'response', status: 200, base64: btoa('BINBODY') }, { type: 'stream', kind: 'fetch', format: 'plain', steps: [{ do: 'send', base64: btoa('STEPBIN') }, { do: 'send', text: 'chunk STEPTEXT' }], end: 'close' }]), on);
      expect(b.payload.cues.map((c) => c.body)).toEqual(['text', 'binary', undefined]);
      expect(b.payload.cues[2]!.steps!.map((s) => s.body)).toEqual(['binary', 'text']);
      for (const s of ['TEXTBODY', 'Hello', btoa('BINBODY'), 'STEPTEXT', btoa('STEPBIN')]) expect(b.text).not.toContain(s);
      expect(b.payload.cues[0]).toEqual({ type: 'response', status: 200, body: 'text' });
    });
  }
});

describe('AC-7: left-out fields', () => {
  const m = mock({}, [{ type: 'response', status: 200, json: { user: { email: 'a@b.test', name: 'Ann' }, items: [{ sku: 'A' }], id: 1 } }, { type: 'response', status: 200, json: [{ email: 'c@d.test' }] }]);
  it('are absent with everything under them, counted apart from removed', () => {
    const b = build(m, true, ['user.email', 'items', '[]', 'not.here']);
    expect(b.payload.cues[0]!.fields).toEqual({ id: 'number', user: 'object', 'user.name': 'string' });
    expect(b.payload.cues[0]!.examples).toEqual({ id: 1, 'user.name': 'Ann' });
    expect(b.payload.cues[1]!.fields).toBeUndefined();
    expect(b.text).not.toMatch(/email|items|sku|a@b|c@d/);
    expect(b.leftOut).toBe(3);
    expect(b.removed).toBe(0);
  });
  it('the field list keeps them, marked', () => {
    const f = build(m, false, ['user']).fields;
    expect(f.find((x) => x.path === 'user')).toEqual({ path: 'user', type: 'object', leftOut: true, chosen: true });
    expect(f.find((x) => x.path === 'user.email')).toEqual({ path: 'user.email', type: 'string', leftOut: true, chosen: false });
    expect(f.find((x) => x.path === 'id')).toEqual({ path: 'id', type: 'number', leftOut: false, chosen: false });
    expect(f.map((x) => x.path)).toEqual([...f.map((x) => x.path)].sort());
  });
});

describe('AC-8: the same input gives the same payload and text', () => {
  it('deep-equal and same text, whatever the key order', () => {
    const a = build(mock({}, [{ type: 'response', status: 200, json: { b: 1, a: { d: 1, c: 2 } } }]), true);
    const b = build(mock({}, [{ type: 'response', status: 200, json: { a: { c: 2, d: 1 }, b: 1 } }]), true);
    expect(a.payload).toEqual(b.payload);
    expect(a.text).toBe(b.text);
    expect(build(everyPlace(placeCues), true)).toEqual(build(everyPlace(placeCues), true));
    expect(JSON.parse(a.text)).toEqual(a.payload);
  });
  it('stableJson sorts keys at every level', () => {
    expect(stableJson({ b: [{ z: 1, y: 2 }], a: 1 })).toBe('{\n  "a": 1,\n  "b": [\n    {\n      "y": 2,\n      "z": 1\n    }\n  ]\n}');
  });
});

describe('AC-9: token estimate', () => {
  it('is ceil(UTF-8 length / 4) and follows the payload', () => {
    const a = build(mock({}, [{ type: 'response', status: 200, json: { naïve: 'ż' } }]), true);
    expect(a.tokenEstimate).toBe(Math.ceil(new TextEncoder().encode(a.text).length / 4));
    expect(tokenEstimate('abcde')).toBe(2);
    expect(tokenEstimate('żż')).toBe(1);
    expect(build(mock({}, [{ type: 'response', status: 200, json: { naïve: 'ż' } }]), false).tokenEstimate).not.toBe(a.tokenEstimate);
  });
});

describe('AC-10: no body and too deep do not throw', () => {
  it('no-body cues give type and status only', () => {
    const b = build(mock({}, [{ type: 'fault', kind: 'timeout' }, { type: 'real' }, { type: 'response', status: 204 }, { type: 'fault', kind: 'cut-body', bytes: 3 }]), true);
    expect(b.payload.cues).toEqual([{ type: 'fault', kind: 'timeout' }, { type: 'real' }, { type: 'response', status: 204 }, { type: 'fault', kind: 'cut-body', bytes: 3 }]);
    expect(build(mock({ sequence: undefined, response: { status: 500 } })).payload.cues).toEqual([]);
  });
  it('cuts past MAX_DEPTH and marks it', () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < MAX_DEPTH + 20; i++) deep = { n: deep };
    const b = build(mock({}, [{ type: 'response', status: 200, json: deep }, { type: 'response', status: 200, text: JSON.stringify(deep) }]), true);
    const f = b.payload.cues[0]!.fields!;
    const cut = Object.entries(f).filter(([, t]) => t === '…');
    expect(cut).toHaveLength(1);
    expect(cut[0]![0].split('.').length).toBe(MAX_DEPTH + 1);
    expect(b.payload.cues[1]!.fields).toEqual(f);
    expect(b.text).not.toContain('leaf');
    const tooDeepText = '['.repeat(20000) + ']'.repeat(20000);
    expect(() => build(mock({}, [{ type: 'response', status: 200, text: tooDeepText }]))).not.toThrow();
  });
});
