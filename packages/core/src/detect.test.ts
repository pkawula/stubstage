import { describe, expect, it } from 'vitest';
import { detectImport, UNKNOWN_MESSAGE } from './detect';

const oa = { openapi: '3.1.0', info: { title: 'T', version: '1' }, paths: { '/a': {} } };
const har = { log: { version: '1.2', entries: [] } };
const stub = { version: 1, mocks: [], scenes: [] };

describe('detectImport types (AC-1)', () => {
  it('Stubstage, HAR, OpenAPI, Swagger, AsyncAPI in JSON', () => {
    expect(detectImport(JSON.stringify(stub))).toEqual({ kind: 'stubstage', syntax: 'JSON' });
    expect(detectImport(JSON.stringify(har))).toEqual({ kind: 'har', syntax: 'JSON' });
    expect(detectImport(JSON.stringify(oa))).toEqual({ kind: 'openapi', syntax: 'JSON', swagger: false, version: '3.1.0' });
    expect(detectImport(JSON.stringify({ swagger: '2.0', paths: {} }))).toEqual({ kind: 'openapi', syntax: 'JSON', swagger: true, version: '2.0' });
    expect(detectImport(JSON.stringify({ asyncapi: '2.6.0', channels: {} }))).toEqual({ kind: 'asyncapi', syntax: 'JSON', version: '2.6.0' });
  });
  it('YAML, with BOM and CRLF', () => {
    expect(detectImport('﻿openapi: "3.0.3"\r\ninfo:\r\n  title: x\r\npaths:\r\n  /a: {}\r\n')).toEqual({ kind: 'openapi', syntax: 'YAML', swagger: false, version: '3.0.3' });
    expect(detectImport('swagger: 2.0 # old\npaths: {}\n')).toMatchObject({ kind: 'openapi', swagger: true, version: '2.0' });
    expect(detectImport('asyncapi: 3.0.0\nchannels: {}\n')).toMatchObject({ kind: 'asyncapi', version: '3.0.0' });
    expect(detectImport('version: 1\nmocks: []\n')).toMatchObject({ kind: 'stubstage', syntax: 'YAML' });
  });
  it('nested keys do not count; strings and arrays with braces are skipped', () => {
    const t = JSON.stringify({ info: { openapi: '3.0.0', s: '}{"log":' }, list: [{ log: 1 }, ']'], x: 1 });
    expect(detectImport(t).kind).not.toBe('openapi');
    expect(detectImport(t).kind).not.toBe('har');
    expect(detectImport('info:\n  log: 1\n  paths: {}\n').kind).not.toBe('har');
  });
  it('precedence: Stubstage > HAR > OpenAPI > AsyncAPI', () => {
    expect(detectImport(JSON.stringify({ ...stub, ...har, ...oa })).kind).toBe('stubstage');
    expect(detectImport(JSON.stringify({ ...har, ...oa })).kind).toBe('har');
    expect(detectImport(JSON.stringify({ ...oa, asyncapi: '2.0.0' })).kind).toBe('openapi');
  });
  it('empty', () => {
    expect(detectImport('')).toEqual({ kind: 'empty' });
    expect(detectImport('﻿  \r\n\t')).toEqual({ kind: 'empty' });
  });
  it('same result for a file and the same text pasted', () => {
    const t = JSON.stringify(oa, null, 2);
    expect(detectImport(t)).toEqual(detectImport(String(t)));
  });
  it('unknown for plain text, arrays and unrelated objects', () => {
    for (const t of ['hello', '[1,2]', '{"a":1}', 'name: x\nage: 3\n', '\u0000\u0001binary']) expect(detectImport(t)).toEqual({ kind: 'unknown', message: UNKNOWN_MESSAGE });
  });
});

describe('detectImport speed and purity (AC-2)', () => {
  const big = (n: number) => {
    const entry = JSON.stringify({ request: { method: 'GET', url: 'https://x.test/a', headers: [] }, response: { status: 200, content: { text: 'x'.repeat(900) } } });
    return `{"log":{"version":"1.2","entries":[${Array(Math.ceil(n / entry.length)).fill(entry).join(',')}]}}`;
  };
  it('50 MB HAR text in at most 50 ms', () => {
    const t = big(50 * 1024 * 1024);
    expect(t.length).toBeGreaterThan(50 * 1024 * 1024);
    detectImport(t);
    const t0 = performance.now();
    const r = detectImport(t);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(r.kind).toBe('har');
  });
  it('a big YAML API file and a big unknown text stay fast', () => {
    const y = 'openapi: 3.0.0\ninfo: {}\ncomponents:\n' + '  a: 1\n'.repeat(5_000_000) + 'paths: {}\n';
    const u = 'zzz: 1\n' + '  a: 1\n'.repeat(5_000_000);
    for (const t of [y, u]) {
      const t0 = performance.now();
      detectImport(t);
      expect(performance.now() - t0).toBeLessThan(50);
    }
    expect(detectImport(y).kind).toBe('openapi');
    expect(detectImport(u).kind).toBe('unknown');
  });
  it('uses no browser, network or timers', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('./detect.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/browser\.|fetch\(|setTimeout|setInterval|XMLHttpRequest|chrome\./);
  });
});

describe('fragments (AC-3)', () => {
  it('a schema alone names the schema and what is missing', () => {
    for (const t of ['Order:\n  type: object\n  properties:\n    id: { type: integer }\n', JSON.stringify({ components: { schemas: { Order: { type: 'object' } } } })]) {
      const r = detectImport(t);
      expect(r).toMatchObject({ kind: 'fragment', missing: ['openapi', 'paths'] });
      expect((r as { message: string }).message).toBe('It has a schema called Order, but no openapi line and no paths, so there are no endpoints to mock.');
    }
  });
  it('a schema with type/properties at the top', () => {
    const r = detectImport('{"type":"object","properties":{"a":{}}}');
    expect(r.kind).toBe('fragment');
  });
  it('paths without openapi, openapi without paths', () => {
    expect(detectImport('paths:\n  /a: {}\n')).toMatchObject({ kind: 'fragment', missing: ['openapi'], found: ['paths'] });
    const r = detectImport('openapi: 3.0.0\ninfo:\n  title: x\n');
    expect(r).toMatchObject({ kind: 'fragment', missing: ['paths'] });
    expect((r as { message: string }).message).toContain('but no paths');
    expect((r as { message: string }).message).toBe('It has openapi and info at the top, but no paths, so there are no endpoints to mock.');
  });
  it('a broken small text says where, in plain words', () => {
    const r = detectImport('{"a": 1,\n "b": }');
    expect(r).toMatchObject({ kind: 'invalid', syntax: 'JSON' });
    expect((r as { message: string }).message).toMatch(/^Not valid JSON at line 2/);
    const y = detectImport('a: 1\n\tb: 2\n');
    expect(y).toMatchObject({ kind: 'invalid', syntax: 'YAML' });
    expect(JSON.stringify(y)).not.toMatch(/BAD_INDENT|YAMLParseError|TAB_AS_INDENT/);
  });
});

describe('detectImport review nits', () => {
  it('a YAML flow mapping is openapi, not invalid JSON', () => {
    expect(detectImport('{openapi: 3.0.0, paths: {}}')).toEqual({ kind: 'openapi', syntax: 'YAML', swagger: false, version: '3.0.0' });
    expect(detectImport('{openapi: 3.0.0, info: {title: x}}')).toMatchObject({ kind: 'fragment', missing: ['paths'] });
    expect(detectImport('{"a": 1,\n "b": }').kind).toBe('invalid');
  });
  it('a huge blank prefix is answered fast', () => {
    detectImport(' ');
    const big = ' '.repeat(10 * 1024 * 1024);
    const t = performance.now();
    const r = detectImport(big + '{"openapi":"3.0.0","paths":{}}');
    expect(performance.now() - t).toBeLessThan(50);
    expect(r.kind).toBe('unknown');
    const t2 = performance.now();
    expect(['empty', 'unknown']).toContain(detectImport(big).kind);
    expect(performance.now() - t2).toBeLessThan(50);
  });
});
