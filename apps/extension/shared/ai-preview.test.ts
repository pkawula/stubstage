import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildAiPayload } from '@stubstage/core/ai-payload';
import type { MockDef } from '@stubstage/core/format';
import { exportText } from '@stubstage/core/format';
import { AI_LEFT_OUT_KEY } from './keys';
import type { LocalArea } from './off';
import { parseLeftOut, readLeftOut, setLeftOut } from './ai-left-out';
import { previewView, toggleLeftOut, type PreviewState } from './ai-preview-view';

function area(initial?: unknown, over: Partial<LocalArea> = {}) {
  const data = new Map<string, unknown>(initial === undefined ? [] : [[AI_LEFT_OUT_KEY, initial]]);
  const a: LocalArea = { get: async (k) => (data.has(k) ? { [k]: data.get(k) } : {}), set: async (items) => void Object.entries(items).forEach(([k, v]) => data.set(k, v)), ...over };
  return { a, data };
}
const A = 'http://a.test/*';
const B = 'https://b.test/*';

const mock = { id: 'm', name: 'Orders', enabled: true, match: { methods: ['GET'], url: { type: 'exact', value: '/api/orders' } }, sequence: { pick: 'order', cues: [{ type: 'response', status: 200, headers: { 'set-cookie': 'x' }, json: { id: 1, user: { email: 'a@b.test' } } }] } } as unknown as MockDef;
const build = (leftOut: string[] = [], examples = false) => buildAiPayload({ mock }, { examples, leftOut });

describe('AC-15: left-out fields are kept per site', () => {
  it('a field left out on site A stays out on A, not on B', async () => {
    const { a, data } = area();
    expect(await setLeftOut(a, A, 'user.email', true)).toEqual({ ok: true });
    expect(await readLeftOut(a, A)).toEqual({ ok: true, paths: ['user.email'] });
    expect(await readLeftOut(a, B)).toEqual({ ok: true, paths: [] });
    expect([...data.keys()]).toEqual([AI_LEFT_OUT_KEY]);
    expect(data.get(AI_LEFT_OUT_KEY)).toEqual({ [A]: ['user.email'] });
    expect(await setLeftOut(a, A, 'id', true)).toEqual({ ok: true });
    expect(await setLeftOut(a, A, 'user.email', false)).toEqual({ ok: true });
    expect(data.get(AI_LEFT_OUT_KEY)).toEqual({ [A]: ['id'] });
    expect(await setLeftOut(a, A, 'id', false)).toEqual({ ok: true });
    expect(data.get(AI_LEFT_OUT_KEY)).toEqual({});
  });
  it('missing or broken counts as nothing left out', async () => {
    for (const bad of [undefined, null, 'x', 5, [], [A], { 'not a site': ['a'] }, { [A]: 'a' }, { [A]: [1, null, ''] }]) expect(parseLeftOut(bad), JSON.stringify(bad)).toEqual({});
    expect(parseLeftOut({ [A]: ['a', 'a', 7, 'b'], [B]: [] })).toEqual({ [A]: ['a', 'b'] });
    expect(await readLeftOut(area('garbage').a, A)).toEqual({ ok: true, paths: [] });
    const { a, data } = area('garbage');
    expect(await setLeftOut(a, A, 'x', true)).toEqual({ ok: true });
    expect(data.get(AI_LEFT_OUT_KEY)).toEqual({ [A]: ['x'] });
  });
  it('is changed under a Web Lock', async () => {
    const names: string[] = [];
    const real = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (name: string, fn: () => Promise<unknown>) => (names.push(name), fn()) } } });
    try {
      await setLeftOut(area().a, A, 'x', true);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: real });
    }
    expect(names).toEqual(['stubstage-ai-left-out']);
  });
  it('gh-121 AC-8: without Web Locks, paths left out at once (same and other sites) are all kept', async () => {
    const real = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    try {
      const { a, data } = area();
      const out = await Promise.all([setLeftOut(a, A, 'id', true), setLeftOut(a, A, 'user.email', true), setLeftOut(a, B, 'token', true), setLeftOut(a, B, 'id', true)]);
      expect(out.every((r) => r.ok)).toBe(true);
      expect(data.get(AI_LEFT_OUT_KEY)).toEqual({ [A]: ['id', 'user.email'], [B]: ['id', 'token'] });
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: real });
    }
  });
  it('is never exported, never in the page copy, never read by the bridge or the page script', () => {
    expect(exportText({ version: 1, mocks: [mock], scenes: [] })).not.toContain('ai-left-out');
    const src = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
    for (const f of ['../entrypoints/bridge.content.ts', '../entrypoints/page.content.ts', '../entrypoints/background.ts', './store.ts', './net-sync.ts']) {
      expect(src(f), f).not.toMatch(/AI_LEFT_OUT_KEY|ai-left-out|ai-payload/);
    }
  });
});

describe('AC-16: read and save failures block Send; no site means this run only', () => {
  it('a read that fails is an error, not an empty list', async () => {
    const r = await readLeftOut(area(undefined, { get: () => Promise.reject(new Error('x')) }).a, A);
    expect(r.ok).toBe(false);
    const v = previewView(build(), { kind: 'read-error' }, { host: 'a.test' });
    expect(v.error).toBe('Could not read the fields you left out, so nothing can be sent. Cancel and try again.');
    expect(v.canSend).toBe(false);
    expect(v.showPayload).toBe(false);
  });
  it('a save that fails keeps the old list and gives an error; Send is disabled', async () => {
    const { a, data } = area({ [A]: ['id'] }, { set: () => Promise.reject(new Error('quota')) });
    const r = await setLeftOut(a, A, 'user', true);
    expect(r).toEqual({ ok: false, error: 'Could not save the fields you left out: quota. Nothing can be sent. Cancel and try again.' });
    expect(data.get(AI_LEFT_OUT_KEY)).toEqual({ [A]: ['id'] });
    const v = previewView(build(['id', 'user']), { kind: 'save-error', error: r.ok ? '' : r.error }, { host: 'a.test' });
    expect(v.error).toContain('Could not save');
    expect(v.canSend).toBe(false);
    expect(v.showPayload).toBe(true);
  });
  it('loading cannot send; ready can', () => {
    expect(previewView(build(), { kind: 'loading' }, { host: 'a.test' })).toMatchObject({ canSend: false, showPayload: false, loading: 'Reading the fields you left out…' });
    expect(previewView(build(), { kind: 'ready' }, { host: 'a.test' })).toMatchObject({ canSend: true, showPayload: true });
  });
  it('no site: says choices last this run only', () => {
    const v = previewView(build(['id']), { kind: 'ready' }, undefined);
    expect(v.note).toBe('Stubstage cannot run on this page, so fields you leave out apply to this run only.');
    expect(v.fields.find((f) => f.path === 'id')!.chip).toBe('Left out for this run');
    expect(v.canSend).toBe(true);
  });
});

describe('AC-11, AC-12: what the preview shows', () => {
  it('payload text, field rows, counts, token estimate, Send label', () => {
    const b = build(['user']);
    const v = previewView(b, { kind: 'ready' } as PreviewState, { host: 'a.test' }, 'Anthropic');
    expect(v.heading).toBe('Check what will be sent');
    expect(v.forLine).toBe('To Anthropic for GET /api/orders');
    expect(v.text).toBe(b.text);
    expect(v.fields).toEqual([
      { path: 'id', type: 'number', checked: true, disabled: false },
      { path: 'user', type: 'object', checked: false, disabled: false, chip: 'Left out on a.test' },
      { path: 'user.email', type: 'text', checked: false, disabled: true },
    ]);
    expect([v.removed, v.leftOut, v.tokens]).toEqual(['1 removed (headers, cookies, tokens)', '1 field left out', `About ${b.tokenEstimate} tokens`]);
    expect(v.sendLabel).toBe('Send to Anthropic');
    expect(previewView(b, { kind: 'ready' }, undefined).sendLabel).toBe('Send');
  });
  it('toggling changes the payload, counts and estimate', () => {
    const before = build();
    const list = toggleLeftOut([], 'user', true);
    const after = build(list);
    expect(list).toEqual(['user']);
    expect(after.text).not.toBe(before.text);
    expect(after.tokenEstimate).toBeLessThan(before.tokenEstimate);
    expect(toggleLeftOut(list, 'user', false)).toEqual([]);
    expect(build([], true).text).not.toBe(before.text);
  });
});
