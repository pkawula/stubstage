import { describe, expect, it } from 'vitest';
import { loadMockFile, parseImport, problem, regexProblem, type LoadError, type ProblemCode, type ProblemParams } from '@stubstage/core/format';
import { readOpenApi } from '@stubstage/core/openapi';
import { readAsyncApi } from '@stubstage/core/asyncapi';
import { readHar, readRecording } from '@stubstage/core/har';
import { detectImport } from '@stubstage/core/detect';
import { explain, explainDetected } from './openapi-view';
import { lineOf, panelText, wordsOf } from './problem-text';
import { text } from './text/text';

// AC-2: every problem code of core has words, and the words are filled in.
const SAMPLES: { [C in ProblemCode]: ProblemParams[C] } = {
  NOT_AN_OBJECT: {},
  NO_VERSION: {},
  BAD_VERSION: {},
  NEWER_VERSION: { version: 7, current: 1 },
  NOT_COPYABLE: {},
  NO_MIGRATION: { from: 2, to: 3 },
  MIGRATION_FAILED: { from: 2, to: 3, detail: 'boom' },
  UNKNOWN_FIELD: {},
  MISSING_FIELD: {},
  REPEATED_ID: { id: 'a' },
  MISSING_SCENE: { id: 's' },
  WRONG_TYPE: { expected: 'number', received: '"x"' },
  BAD_VALUE: { expected: '>=200', received: '99' },
  BAD_LENGTH: { expected: '>=1', received: '0' },
  NOT_INTEGER: { received: '200.5' },
  NOT_FINITE: { received: 'Infinity' },
  INVALID: { detail: 'Some other words' },
  NOT_PLAIN_JSON: {},
  MUST_NOT_BE_EMPTY: {},
  RANGE_NEEDS_END: {},
  RANGE_FROM_ABOVE_TO: {},
  NOT_HASH64: {},
  NOT_UTC_TIMESTAMP: {},
  NEEDS_CONDITION: {},
  PRESENT_AND_ABSENT: {},
  NEEDS_BODY_CONDITION: {},
  NEEDS_RECEIVE_MATCH: {},
  DELAY_MIN_ABOVE_MAX: {},
  ONE_BODY_AT_MOST: {},
  ONE_BODY_EXACT: {},
  ONE_PAYLOAD_EXACT: {},
  FETCH_ONLY_FIELDS: {},
  FETCH_NEEDS_FORMAT: {},
  WEBSOCKET_ONLY: {},
  EVENTSOURCE_ONLY: {},
  STATUS_NEEDS_BODY: {},
  HEADERS_NEED_BODY: {},
  NEEDS_ONE_CUE: {},
  HEADER_OP_VALUE: {},
  NEEDS_BEHAVIOUR: {},
  REGEX_TOO_LONG: { max: 1000 },
  REGEX_UNSUPPORTED: { detail: 'bad' },
  SYNTAX: { syntax: 'JSON', detail: 'Unexpected end' },
  SYNTAX_AT: { syntax: 'YAML', line: 3, col: 4, detail: 'Tabs' },
  TOO_DEEP: {},
  NOTHING_TO_IMPORT: {},
  TOO_BIG: { mb: 10 },
  PROTO_KEY: {},
  TOO_LARGE_TO_READ: {},
  YAML_LOOP: {},
  YAML_ALIASES: {},
  UNREADABLE: {},
  RECORDING_UNREADABLE: {},
  REF_MISSING: { ref: '#/a' },
  REF_LOOP: {},
  NOT_API_OBJECT: {},
  MISSING_OPENAPI: {},
  MISSING_PATHS: {},
  UNSUPPORTED_API_VERSION: { swagger: true, version: '1.2' },
  NO_ENDPOINTS: {},
  NOT_ASYNCAPI_OBJECT: {},
  MISSING_ASYNCAPI: {},
  UNSUPPORTED_ASYNCAPI_VERSION: { version: '4.0.0' },
  NO_WS_CHANNELS: { found: ['mqtt'] },
  NO_MESSAGES: {},
  NOT_HAR: {},
};
const codes = Object.keys(SAMPLES) as ProblemCode[];

describe('every problem code has words (AC-2)', () => {
  it('the text table has exactly the codes of core', () => {
    // `NO_WS_CHANNELS` has a second message for the case that names the channels found.
    expect(Object.keys(text.problem).filter((k) => k !== 'NO_WS_CHANNELS_FOUND').sort()).toEqual([...codes].sort());
  });
  it.each(codes)('%s renders to a filled sentence', (code) => {
    const words = wordsOf({ path: 'p', code, params: SAMPLES[code] } as LoadError);
    expect(words.length).toBeGreaterThan(0);
    expect(words).not.toMatch(/[{}]|undefined|NaN|\[object/);
  });
  it('a panel problem is shown as its own text', () => {
    expect(wordsOf(panelText('Nope'))).toBe('Nope');
    expect(lineOf(panelText('Nope', '(import)'))).toEqual({ path: '(import)', message: 'Nope' });
  });
});

// AC-3: a code with its values gives the same English as before.
describe('the words match what the app said before (AC-3)', () => {
  const rows: [LoadError, string][] = [
    [problem('(file)', 'NOT_AN_OBJECT'), 'Must be a JSON object'],
    [problem('version', 'NO_VERSION'), 'Missing version'],
    [problem('version', 'BAD_VERSION'), 'Version must be a whole number, 1 or higher'],
    [problem('version', 'NEWER_VERSION', { version: 7, current: 1 }), 'This file is version 7, but this Stubstage reads up to version 1. Update Stubstage to open it.'],
    [problem('(file)', 'NOT_COPYABLE'), 'File cannot be copied for migration'],
    [problem('version', 'NO_MIGRATION', { from: 2, to: 3 }), 'No migration from version 2 to 3'],
    [problem('version', 'MIGRATION_FAILED', { from: 2, to: 3, detail: 'boom' }), 'Migration from version 2 to 3 failed: boom'],
    [problem('a', 'UNKNOWN_FIELD'), 'Unknown field'],
    [problem('a', 'MISSING_FIELD'), 'Missing required field'],
    [problem('a', 'REPEATED_ID', { id: 'a' }), 'Repeated id "a"'],
    [problem('a', 'MISSING_SCENE', { id: 'nope' }), 'Scene "nope" does not exist'],
    [problem('a', 'WRONG_TYPE', { expected: 'number', received: '"200"' }), 'Invalid type: Expected number but received "200"'],
    [problem('a', 'BAD_VALUE', { expected: '>=200', received: '99' }), 'Invalid value: Expected >=200 but received 99'],
    [problem('a', 'BAD_LENGTH', { expected: '>=1', received: '0' }), 'Invalid length: Expected >=1 but received 0'],
    [problem('a', 'NOT_INTEGER', { received: '200.5' }), 'Invalid integer: Received 200.5'],
    [problem('a', 'NOT_FINITE', { received: 'Infinity' }), 'Invalid finite: Received Infinity'],
    [problem('a', 'NOT_PLAIN_JSON'), 'Must be plain JSON data'],
    [problem('a', 'MUST_NOT_BE_EMPTY'), 'Must not be empty'],
    [problem('a', 'RANGE_NEEDS_END'), 'Needs from or to'],
    [problem('a', 'RANGE_FROM_ABOVE_TO'), 'from must not be above to'],
    [problem('a', 'NOT_HASH64'), 'Must be 64 lowercase hex characters'],
    [problem('a', 'NOT_UTC_TIMESTAMP'), 'Must be an ISO 8601 UTC timestamp'],
    [problem('a', 'NEEDS_CONDITION'), 'Needs at least one of equals, contains, regex, present, absent'],
    [problem('a', 'PRESENT_AND_ABSENT'), 'present and absent cannot both be set'],
    [problem('a', 'NEEDS_BODY_CONDITION'), 'Needs at least one of equals, contains, regex, json'],
    [problem('a', 'NEEDS_RECEIVE_MATCH'), 'Needs at least one of equals, contains, regex'],
    [problem('a', 'DELAY_MIN_ABOVE_MAX'), 'min must not be above max'],
    [problem('a', 'ONE_BODY_AT_MOST'), 'Use only one of json, text, base64'],
    [problem('a', 'ONE_BODY_EXACT'), 'Use exactly one of json, text, base64'],
    [problem('a', 'ONE_PAYLOAD_EXACT'), 'Use exactly one of text, base64'],
    [problem('a', 'FETCH_ONLY_FIELDS'), 'status, headers and format apply only to kind fetch'],
    [problem('a', 'FETCH_NEEDS_FORMAT'), 'kind fetch needs format'],
    [problem('a', 'WEBSOCKET_ONLY'), 'real and receive apply only to kind websocket'],
    [problem('a', 'EVENTSOURCE_ONLY'), 'reconnect applies only to kind eventsource'],
    [problem('a', 'STATUS_NEEDS_BODY'), 'status needs a body (json, text or base64)'],
    [problem('a', 'HEADERS_NEED_BODY'), 'headers need a body (json, text or base64)'],
    [problem('a', 'NEEDS_ONE_CUE'), 'Needs at least one cue'],
    [problem('a', 'HEADER_OP_VALUE'), 'remove takes no value; add and set need a value'],
    [problem('a', 'NEEDS_BEHAVIOUR'), 'Needs at least one of sequence, request, response'],
    [problem('a', 'REGEX_TOO_LONG', { max: 1000 }), 'Regex is longer than 1000 characters'],
    [problem('a', 'REGEX_UNSUPPORTED', { detail: 'x' }), 'Invalid or unsupported regex (no lookaround or backreferences): x'],
    [problem('(file)', 'SYNTAX', { syntax: 'JSON', detail: 'Unexpected end' }), 'Not valid JSON: Unexpected end'],
    [problem('line 3, column 17', 'SYNTAX_AT', { syntax: 'JSON', line: 3, col: 17, detail: "Unexpected token ','" }), "Not valid JSON at line 3, column 17: Unexpected token ','"],
    [problem('line 4, column 1', 'SYNTAX_AT', { syntax: 'YAML', line: 4, col: 1, detail: 'Tabs' }), 'Not valid YAML at line 4, column 1: Tabs'],
    [problem('(file)', 'TOO_DEEP'), 'The file is nested too deeply to read'],
    [problem('(file)', 'NOTHING_TO_IMPORT'), 'Nothing to import'],
    [problem('(file)', 'TOO_BIG', { mb: 10 }), 'The file is larger than 10 MB'],
    [problem('(file)', 'TOO_BIG', { mb: 100 }), 'The file is larger than 100 MB'],
    [problem('a', 'PROTO_KEY'), 'A __proto__ key is not allowed'],
    [problem('(file)', 'TOO_LARGE_TO_READ'), 'The file is too large to read'],
    [problem('(file)', 'YAML_LOOP'), 'The file refers to itself in a loop (YAML anchors)'],
    [problem('(file)', 'YAML_ALIASES'), 'The file uses too many YAML aliases (anchors) to read safely'],
    [problem('(file)', 'UNREADABLE'), 'The file cannot be read'],
    [problem('(file)', 'RECORDING_UNREADABLE'), 'The recording cannot be read'],
    [problem('a', 'REF_MISSING', { ref: '#/components/responses/Nope' }), 'The reference #/components/responses/Nope points to something that does not exist'],
    [problem('a', 'REF_LOOP'), 'The references loop and never reach a value'],
    [problem('(file)', 'NOT_API_OBJECT'), 'Expected an API description (an object), found something else'],
    [problem('(file)', 'MISSING_OPENAPI'), "Missing the 'openapi' (or 'swagger') field. This may be a schema fragment, not a whole API file"],
    [problem('(file)', 'MISSING_PATHS'), "Missing the 'paths' field"],
    [problem('openapi', 'UNSUPPORTED_API_VERSION', { swagger: false, version: '3.3.0' }), 'OpenAPI version 3.3.0 is not supported. Use OpenAPI 3.0, 3.1, 3.2 or Swagger 2.0'],
    [problem('swagger', 'UNSUPPORTED_API_VERSION', { swagger: true, version: '1.2' }), 'Swagger version 1.2 is not supported. Use OpenAPI 3.0, 3.1, 3.2 or Swagger 2.0'],
    [problem('paths', 'NO_ENDPOINTS'), 'No endpoints in this file'],
    [problem('(file)', 'NOT_ASYNCAPI_OBJECT'), 'Expected an AsyncAPI file (an object), found something else'],
    [problem('asyncapi', 'MISSING_ASYNCAPI'), "Missing the 'asyncapi' field. This may not be an AsyncAPI file"],
    [problem('asyncapi', 'UNSUPPORTED_ASYNCAPI_VERSION', { version: '1.2.0' }), 'AsyncAPI 1.2.0 is not supported. Use 2.x or 3.x'],
    [problem('channels', 'NO_WS_CHANNELS', { found: [] }), 'No WebSocket channels in this file'],
    [problem('channels', 'NO_WS_CHANNELS', { found: ['mqtt', 'kafka'] }), 'No WebSocket channels in this file. Found: mqtt, kafka'],
    [problem('channels', 'NO_MESSAGES'), 'No messages in this file'],
    [problem('(file)', 'NOT_HAR'), 'This is not a HAR file: no log.entries'],
  ];
  it.each(rows)('%j', (p, sentence) => {
    expect(wordsOf(p)).toBe(sentence);
  });
  it('the table covers every code', () => {
    expect(new Set(rows.map(([p]) => p.code))).toEqual(new Set(codes.filter((c) => c !== 'INVALID')));
  });
});

const first = (r: { ok: boolean; errors?: LoadError[] }): LoadError => {
  if (r.ok) throw new Error('expected a refusal');
  return r.errors![0]!;
};
const withMock = (mock: Record<string, unknown>) => ({ version: 1, scenes: [], mocks: [{ id: 'a', name: 'a', enabled: true, match: {}, ...mock }] });
const resp = (c: Record<string, unknown>) => withMock({ sequence: { pick: 'order', cues: [{ type: 'response', status: 200, ...c }] } });

// The same inputs as the core tests, from the core call to the words shown.
describe('from the input to the words (AC-3)', () => {
  const stub: [string, unknown, string][] = [
    ['wrong type', resp({ status: '200' }), 'Invalid type: Expected number but received "200"'],
    ['status out of range', resp({ status: 99 }), 'Invalid value: Expected >=200 but received 99'],
    ['missing field', withMock({ name: undefined }), 'Missing required field'],
    ['unknown field', resp({ colour: 'red' }), 'Unknown field'],
    ['bad enum', withMock({ sequence: { pick: 'sometimes', cues: [{ type: 'real' }] } }), 'Invalid type: Expected ("order" | "random" | "call" | "time") but received "sometimes"'],
    ['no cues', withMock({ sequence: { pick: 'order', cues: [] } }), 'Needs at least one cue'],
    ['no behaviour', withMock({}), 'Needs at least one of sequence, request, response'],
    ['two body kinds', resp({ json: {}, text: 'x' }), 'Use only one of json, text, base64'],
    ['regex too long', withMock({ match: { headers: { h: { regex: 'a'.repeat(1001) } } }, response: {} }), 'Regex is longer than 1000 characters'],
    ['missing scene', withMock({ sceneId: 'nope', response: {} }), 'Scene "nope" does not exist'],
    ['empty condition', withMock({ match: { query: { q: {} } }, response: {} }), 'Needs at least one of equals, contains, regex, present, absent'],
    ['cut-body status without body', withMock({ sequence: { pick: 'order', cues: [{ type: 'fault', kind: 'cut-body', bytes: 1, status: 200 }] } }), 'status needs a body (json, text or base64)'],
    ['fetch without format', withMock({ sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'fetch', steps: [], end: 'close' }] } }), 'kind fetch needs format'],
    ['delay min above max', resp({ delay: { min: 5, max: 1 } }), 'min must not be above max'],
    ['mocks not array', { version: 1, mocks: {}, scenes: [] }, 'Invalid type: Expected Array but received Object'],
    ['array as file', [], 'Must be a JSON object'],
    ['newer version', { version: 7, mocks: [], scenes: [] }, 'This file is version 7, but this Stubstage reads up to version 1. Update Stubstage to open it.'],
    ['no version', { mocks: [], scenes: [] }, 'Missing version'],
    ['not an integer', resp({ status: 200.5 }), 'Invalid integer: Received 200.5'],
  ];
  it.each(stub)('mock file: %s', (_n, input, sentence) => {
    expect(wordsOf(first(loadMockFile(input) as never))).toBe(sentence);
  });
  it('the editor shows the same words for a field', () => {
    const r = loadMockFile(withMock({ sequence: { pick: 'order', cues: [{ type: 'response', status: 'abc' }] } }));
    if (r.ok) throw new Error('expected a refusal');
    expect(r.errors.map(lineOf)).toEqual([{ path: 'mocks[0].sequence.cues[0].status', message: 'Invalid type: Expected number but received "abc"' }]);
    const s = loadMockFile(withMock({ sceneId: 'nope', response: {} }));
    if (s.ok) throw new Error('expected a refusal');
    expect(s.errors.map(lineOf)).toEqual([{ path: 'mocks[0].sceneId', message: 'Scene "nope" does not exist' }]);
  });
  it('import of a mock file (Share)', () => {
    const w = (t: string) => parseImport(t).ok === false && (parseImport(t) as { errors: LoadError[] }).errors.map(wordsOf);
    expect(w('')).toEqual(['Nothing to import']);
    expect(w('{"version":1,"mocks":[],"scenes":[]}')).toEqual(['Nothing to import']);
    expect(w('{"version":2,"mocks":[],"scenes":[]}')).toEqual(['This file is version 2, but this Stubstage reads up to version 1. Update Stubstage to open it.']);
    expect(w(' '.repeat(10 * 1024 * 1024) + 'x')).toEqual(['The file is larger than 10 MB']);
    expect(w('{"__proto__":{},"version":1,"mocks":[],"scenes":[]}')).toEqual(['A __proto__ key is not allowed']);
  });
  it('API files', () => {
    const o = (t: string) => first(readOpenApi(t));
    expect(wordsOf(o('{"openapi":"3.3.0","paths":{}}'))).toBe('OpenAPI version 3.3.0 is not supported. Use OpenAPI 3.0, 3.1, 3.2 or Swagger 2.0');
    expect(wordsOf(o('{"swagger":"1.2","paths":{}}'))).toBe('Swagger version 1.2 is not supported. Use OpenAPI 3.0, 3.1, 3.2 or Swagger 2.0');
    expect(wordsOf(o('{"openapi":"3.0.0","info":{},"paths":{}}'))).toBe('No endpoints in this file');
    expect(wordsOf(o('[1]'))).toBe('Expected an API description (an object), found something else');
    expect(wordsOf(o('{"paths":{}}'))).toBe("Missing the 'openapi' (or 'swagger') field. This may be a schema fragment, not a whole API file");
    expect(wordsOf(o('{"openapi":"3.0.0"}'))).toBe("Missing the 'paths' field");
    expect(wordsOf(o('{"openapi":"3.0.0","paths":{},"__proto__":{"polluted":true}}'))).toBe('A __proto__ key is not allowed');
    expect(wordsOf(o('{\n  "openapi": "3.0.0",\n  "aaaaaaaaaaaa": xbbbbbbbbbbbbbbbbbbbbbbbbb}'))).toBe("Not valid JSON at line 3, column 19: Unexpected token 'x'");
    expect(wordsOf(o('  \n'))).toBe('Nothing to import');
    const ref = first(readOpenApi(JSON.stringify({ openapi: '3.0.0', info: {}, paths: { '/users': { get: { responses: { '200': { $ref: '#/components/responses/Nope' } } } } } })));
    expect(lineOf(ref)).toEqual({ path: 'paths./users.get.responses.200', message: 'The reference #/components/responses/Nope points to something that does not exist' });
    const a = (t: string) => first(readAsyncApi(t));
    expect(wordsOf(a('{"asyncapi":"4.0.0","channels":{}}'))).toBe('AsyncAPI 4.0.0 is not supported. Use 2.x or 3.x');
    expect(wordsOf(a('{"info":{}}'))).toBe("Missing the 'asyncapi' field. This may not be an AsyncAPI file");
    expect(wordsOf(a('{"asyncapi":"2.6.0","info":{},"channels":{"/a":{}}}'))).toBe('No messages in this file');
    expect(wordsOf(a('{"asyncapi":"2.6.0","info":{},"servers":{"a":{"url":"a.test","protocol":"mqtt"},"b":{"url":"b.test","protocol":"kafka"}},"channels":{"x":{"subscribe":{"message":{"payload":{}}}}}}'))).toBe('No WebSocket channels in this file. Found: mqtt, kafka');
  });
  it('HAR import and recordings', () => {
    expect(wordsOf(first(readHar('{"log":{}}')))).toBe('This is not a HAR file: no log.entries');
    expect(wordsOf(first(readHar('{"log":{"entries":[]}}')))).toBe('Nothing to import');
    expect(wordsOf(first(readHar('{\n  "log": {\n    "entries": [,]\n  }\n}')))).toBe("Not valid JSON at line 3, column 17: Unexpected token ','");
    expect(wordsOf(first(readRecording(null as never)))).toBe('The recording cannot be read');
  });
  it('detect result', () => {
    expect(explainDetected(detectImport('hello'), false)!.lines).toEqual(['Not a file Stubstage knows: no openapi, swagger, asyncapi or log key at the top']);
    expect(explainDetected(detectImport('Order:\n  type: object\n  properties:\n    id: { type: integer }\n'), true)!.lines).toEqual(['It has a schema called Order, but no openapi line and no paths, so there are no endpoints to mock.']);
    expect(explainDetected(detectImport('openapi: 3.0.0\ninfo:\n  title: x\n'), true)!.lines).toEqual(['It has openapi and info at the top, but no paths, so there are no endpoints to mock.']);
    expect(explainDetected(detectImport('paths:\n  /a: {}\n'), true)!.lines).toEqual(['It has paths at the top, but no openapi line, so there are no endpoints to mock.']);
    expect(explainDetected(detectImport('{"a": 1,\n "b": }'), true)!.lines[0]).toMatch(/^Line 2, column \d+ is not valid JSON: .+\.$/);
  });
});

// AC-5: the words of another library are shown as they are, and are never a code.
describe('words from other libraries (AC-5)', () => {
  it('a V8 JSON error in a mock file', () => {
    let v8 = '';
    try {
      JSON.parse('{nope');
    } catch (e) {
      v8 = (e as Error).message;
    }
    const e = first(loadMockFile('{nope') as never);
    expect(e).toEqual({ path: '(file)', code: 'SYNTAX', params: { syntax: 'JSON', detail: v8 } });
    expect(wordsOf(e)).toBe(`Not valid JSON: ${v8}`);
  });
  it('a regex engine error', () => {
    const why = regexProblem('a(?=b)')!;
    if (why.code !== 'REGEX_UNSUPPORTED') throw new Error('expected an unsupported regex');
    const e = first(loadMockFile(withMock({ match: { body: { regex: 'a(?=b)' } }, response: {} })) as never);
    expect(e).toMatchObject({ code: 'REGEX_UNSUPPORTED', params: { detail: why.params.detail } });
    expect(wordsOf(e)).toBe(`Invalid or unsupported regex (no lookaround or backreferences): ${why.params.detail}`);
  });
  it('a YAML error', () => {
    const e = first(readOpenApi('openapi: 3.0.0\npaths:\n  - a\n b: ['));
    expect(e.code).toBe('SYNTAX_AT');
    expect(wordsOf(e)).toMatch(/^Not valid YAML at line \d+, column \d+: ./);
    expect(JSON.stringify(e)).not.toContain('message');
  });
  it('a thrown migration error', () => {
    const r = loadMockFile({ version: 2 }, { currentVersion: 3, migrations: { 2: () => { throw new Error('boom: it broke'); } } });
    expect(wordsOf(first(r as never))).toBe('Migration from version 2 to 3 failed: boom: it broke');
  });
  it('a valibot issue core has no code for gets the fallback with its own words', () => {
    const r = loadMockFile({ version: 1, mocks: [], scenes: [] }, { schema: { kind: 'schema', type: 'custom', reference: () => ({}), expects: 'x', async: false, '~standard': {} as never, '~run': () => ({ typed: false, issues: [{ kind: 'validation', type: 'email', input: 'q', expected: null, received: '"q"', message: 'Invalid email: Received "q"', path: undefined }] }) } as never });
    const e = first(r as never);
    expect(e).toMatchObject({ code: 'INVALID', params: { detail: 'Invalid email: Received "q"' } });
    expect(wordsOf(e)).toBe('Invalid email: Received "q"');
  });
});

// AC-4: the error box decides by code, not by the words.
describe('explain decides by code (AC-4)', () => {
  it('the same words in a different code do not change the box', () => {
    const look = explain([problem('(file)', 'INVALID', { detail: 'Nothing to import' })], false);
    expect(look.title).toBe('This file could not be read');
    expect(look.lines).toEqual(['Nothing to import']);
    expect(explain([problem('(file)', 'NOTHING_TO_IMPORT')], false).title).toBe('There is nothing to read');
    expect(explain([problem('(file)', 'INVALID', { detail: 'The file is larger than 10 MB' })], false).title).toBe('This file could not be read');
    expect(explain([problem('(file)', 'INVALID', { detail: "Missing the 'paths' field" })], false).title).toBe('This file could not be read');
  });
  it('by code: syntax, big, not a HAR, no endpoints, a piece of an API file', () => {
    expect(explain([problem('line 2, column 3', 'SYNTAX_AT', { syntax: 'JSON', line: 2, col: 3, detail: 'Bad token' })], false).lines).toEqual(['Line 2, column 3 is not valid JSON: Bad token.']);
    expect(explain([problem('(file)', 'SYNTAX', { syntax: 'JSON', detail: 'Bad token' })], false).lines).toEqual(['Not valid JSON: Bad token']);
    expect(explain([problem('(file)', 'TOO_BIG', { mb: 100 })], false).lines).toEqual(['It is larger than 100 MB, the most Stubstage reads for a network log.']);
    expect(explain([problem('(file)', 'TOO_BIG', { mb: 10 })], true).title).toBe('This text is too big');
    expect(explain([problem('(file)', 'NOT_HAR')], false).title).toBe('This is not a HAR file');
    expect(explain([problem('paths', 'NO_ENDPOINTS')], false).title).toBe('There are no endpoints in this file');
    expect(explain([problem('(file)', 'MISSING_OPENAPI'), problem('(file)', 'MISSING_PATHS')], true).lines).toEqual(['It has no openapi line and no paths, so there are no endpoints to mock.']);
  });
});
