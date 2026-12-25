import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { parseLogExport } from '@stubstage/core';
import { createStubstage } from './install';

// The Node side with a fake target: what is installed, refusals, the log limits (AC-10, AC-13, AC-15 to AC-17).
const dir = mkdtempSync(join(tmpdir(), 'stubstage-install-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, 'm.json');
writeFileSync(file, JSON.stringify({ version: 1, scenes: [], mocks: [{ id: 't', name: 'T', enabled: true, match: {}, sequence: { pick: 'order', count: 'tab', cues: [{ type: 'real' }] } }] }));

type Binding = (source: { page: unknown }, ...args: unknown[]) => unknown;
function fakes() {
  let binding: Binding | undefined;
  const context = { pages: () => [page], exposeBinding: vi.fn(async (_: string, fn: Binding) => void (binding = fn)), addInitScript: vi.fn(async () => {}) };
  const page = { context: () => context, url: () => 'http://app.test/', exposeBinding: vi.fn(async (_: string, fn: Binding) => void (binding = fn)), addInitScript: vi.fn(async () => {}) };
  const call = (...args: unknown[]) => binding!({ page }, ...args);
  return { page: page as never, context: context as never, raw: { page, context }, call };
}
const stubstage = createStubstage('/* page */', '1.2.3');
const item = (n: number, over: object = {}) => JSON.stringify({ n, time: 1_000, method: 'GET', url: `http://app.test/${n}`, kind: 'fetch', who: 'real', ...over });

describe('install', () => {
  it('rejects a bad file before anything is installed, and allows a new try', async () => {
    const { page, raw } = fakes();
    await expect(stubstage(page, { file: join(dir, 'gone') })).rejects.toThrow('gone');
    expect(raw.page.exposeBinding).not.toHaveBeenCalled();
    expect(raw.page.addInitScript).not.toHaveBeenCalled();
    await expect(stubstage(page, { file })).resolves.toBeDefined();
  });
  it('refuses a second call on the same page or context, also started at the same time (AC-13)', async () => {
    for (const [first, second] of [['page', 'page'], ['page', 'context'], ['context', 'page'], ['context', 'context']] as const) {
      const f = fakes();
      const a = stubstage(f[first], { file });
      const b = stubstage(f[second], { file });
      await expect(b, `${first} then ${second}`).rejects.toThrow(/already/);
      await expect(a).resolves.toBeDefined();
      expect(f.raw.page.addInitScript.mock.calls.length + f.raw.context.addInitScript.mock.calls.length).toBe(1);
    }
  });
  it('refuses a target that is not a page or a context', async () => {
    await expect(stubstage({} as never, { file })).rejects.toThrow(/Page or a BrowserContext/);
  });
});

describe('network changes', () => {
  const net = join(dir, 'net.json');
  writeFileSync(net, JSON.stringify({ version: 1, scenes: [], mocks: [{ id: 'n', name: 'N', enabled: true, match: {}, request: { headers: [{ op: 'set', name: 'x-a', value: 'v' }] } }] }));
  it('a browser that cannot make them gives a warning, the rest is installed', async () => {
    const browser = { newBrowserCDPSession: () => Promise.reject(new Error('CDP session is only available in Chromium')) };
    for (const got of [browser, null]) {
      const { context, raw } = fakes();
      Object.assign(raw.context, { browser: () => got });
      expect((await stubstage(context, { file: net })).warnings).toEqual([expect.stringMatching(/^Mock "N": .*not applied.*Chromium/)]);
      expect(raw.context.addInitScript).toHaveBeenCalled();
    }
  });
});

describe('log', () => {
  const setup = async () => {
    const f = fakes();
    return { ...f, stage: await stubstage(f.page, { file }) };
  };
  it('starts empty and has the export shape', async () => {
    const log = await (await setup()).stage.log();
    expect(parseLogExport(log).success).toBe(true);
    expect(log).toMatchObject({ source: { tool: 'cli', version: '1.2.3', page: 'http://app.test/' }, filter: null, seen: 0, dropped: 0, entries: [] });
  });
  it('keeps the newest 1,000 entries of a page, each once, with notes', async () => {
    const { call, stage } = await setup();
    for (let n = 1; n <= 1005; n++) call('log', 'doc', 'http://app.test', item(n));
    call('log', 'doc', 'http://app.test', item(1005));
    call('log', 'doc', 'http://app.test', JSON.stringify({ n: 1005, note: 'Step 1: send' }));
    call('log', 'other-doc', 'http://app.test', item(1005));
    const log = await stage.log();
    expect([log.seen, log.dropped, log.entries.length]).toEqual([1006, 6, 1000]);
    expect(log.entries[0]!.url).toBe('http://app.test/7');
    expect(log.entries.at(-2)!.notes).toEqual(['Step 1: send']);
    expect(log.entries.at(-1)!.notes).toBeUndefined();
  });
  it('ignores malformed items without throwing, and masks addresses again (AC-17)', async () => {
    const { call, stage } = await setup();
    const bad: unknown[][] = [[], ['log'], ['log', 1, 2, 3], ['log', 'd', 'o', '{'], ['log', 'd', 'o', 'null'], ['log', 'd', 'o', item(1, { body: 'x' })], ['log', 'd', 'o', item(1, { url: 'nonsense' })], ['log', 'd', 'o', 'x'.repeat(100_000)], ['other'], [null], ['tick'], ['tick', {}, []], ['tick', 'no-such-mock', '']];
    for (const args of bad) expect(() => call(...args)).not.toThrow();
    expect((await stage.log()).entries).toEqual([]);
    call('log', 'd', 'http://app.test', item(1, { url: 'http://app.test/?token=abc' }));
    expect((await stage.log()).entries.map((e) => e.url)).toEqual(['http://app.test/?token=***']);
  });
  it('hands out tab counter numbers only for a mock that counts per tab', async () => {
    const { call } = await setup();
    expect([call('tick', 't', ''), call('tick', 't', ''), call('tick', 't', 'k'), call('tick', 'x', '')]).toMatchObject([{ calls: 0 }, { calls: 1 }, { calls: 0 }, null]);
  });
  it('two mocks of one name give a line each', async () => {
    const twins = join(dir, 'twins.json');
    const twin = (id: string) => ({ id, name: 'N', enabled: true, match: {}, request: { headers: [{ op: 'set', name: 'host', value: 'v' }] } });
    writeFileSync(twins, JSON.stringify({ version: 1, scenes: [], mocks: [twin('a'), twin('b')] }));
    const { context, raw } = fakes();
    Object.assign(raw.context, { browser: () => null });
    expect((await stubstage(context, { file: twins })).warnings).toHaveLength(2);
  });
});
