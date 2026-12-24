import { describe, expect, it } from 'vitest';
import type { MockDef } from './format';
import { planNetwork } from './network';
import { changeHeaders, runNetwork } from './network-run';

// The rules of `planNetwork`, done without Chrome. That Chrome does the same is shown by the browser tests (parity.spec.ts).
const mock = (id: string, value: string, over: object, type = 'exact') => ({ id, name: id, enabled: true, match: { url: { type, value } }, ...over }) as MockDef;
const plan = (...mocks: MockDef[]) => planNetwork({ mocks, scenes: [] }, { origins: ['http://app.test/*'], off: [] }, new Set(), '.k');
const set = (name: string, value = '1') => ({ op: 'set', name, value });
const run = (p: ReturnType<typeof plan>, url: string, method = 'GET') => runNetwork(p, { method, url: `http://app.test${url}` });

describe('runNetwork', () => {
  it('leaves a request alone that no rule fits, and every preflight', () => {
    const p = plan(mock('a', '/a', { request: { headers: [set('x')] } }), mock('r', '/r', { request: { redirect: 'http://b.test/' } }));
    const none = { request: [], response: [] };
    expect([run(p, '/b'), run(p, '/a', 'OPTIONS'), run(p, '/r', 'OPTIONS')]).toEqual([none, none, none]);
  });
  it('redirects once, and gives the headers at the marked address only', () => {
    const p = plan(mock('r', '/r', { request: { redirect: 'http://b.test/to', headers: [set('x')] } }), mock('back', 'http://b.test/to', { request: { redirect: 'http://app.test/r' } }));
    const { redirect } = run(p, '/r');
    expect(redirect).toBe('http://b.test/to#~r0.k');
    expect(runNetwork(p, { method: 'GET', url: redirect! })).toEqual({ request: [{ header: 'x', operation: 'set', value: '1' }], response: [] });
    expect(runNetwork(p, { method: 'GET', url: 'http://b.test/to' }).request).toEqual([]);
  });
  it('replaces the first text only, in one step, with characters that are special in a pattern', () => {
    const p = plan(mock('t', '/old$1/', { request: { replaceUrl: { find: 'old$1', with: 'n\\1$&' } } }, 'contains'));
    expect(run(p, '/old$1/old$1/?q').redirect).toBe('http://app.test/n/1$&/old$1/?q#~r0.k');
  });
  it('changes the query as Chrome writes it', () => {
    const p = plan(mock('q', '/q', { request: { query: { set: { 'a b': "é'&" }, remove: ['z'] } } }), mock('d', '/d', { request: { query: { remove: ['z'] } } }));
    expect(run(p, '/q?z=1&flag&&b=%20&a+b=0').redirect).toBe("http://app.test/q?flag=&=&b=%20&a+b=%C3%A9%27%26#~q");
    expect(run(p, '/d?z').redirect).toBe('http://app.test/d#~q');
    expect(run(p, '/d?flag').redirect).toBe('http://app.test/d?flag#~q');
  });
});

describe('changeHeaders', () => {
  const old = [{ name: 'Accept', value: '*/*' }, { name: 'Cookie', value: 'a=1' }];
  it('joins an added request value to the old one, and adds a response header as one more', () => {
    const add = (header: string, value: string) => ({ header, operation: 'append' as const, value });
    expect(changeHeaders(old, [add('accept', 'x/y'), add('cookie', 'b=2'), add('via', 'v')], 'request')).toEqual([{ name: 'accept', value: '*/*, x/y' }, { name: 'cookie', value: 'a=1; b=2' }, { name: 'via', value: 'v' }]);
    expect(changeHeaders(old, [add('accept', 'x/y')], 'response')).toEqual([...old, { name: 'accept', value: 'x/y' }]);
  });
  it('sets and removes whatever the case', () => {
    expect(changeHeaders(old, [{ header: 'accept', operation: 'set', value: 'n' }, { header: 'cookie', operation: 'remove' }], 'request')).toEqual([{ name: 'accept', value: 'n' }]);
  });
});
