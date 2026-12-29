import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { MockFile } from '@stubstage/core/format';
import { loadStage } from './load';
import { absolute, checked, loadedOf, notInCypress } from './stage-file';

// Issue 233: what `stubstage/cypress` does with the text of a file, without Cypress.
const dir = mkdtempSync(join(tmpdir(), 'stubstage-stage-file-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const mock = (id: string, over: object = {}) => ({
  id,
  name: id,
  enabled: true,
  match: { url: { type: 'contains', value: `/${id}` } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200, text: id }] },
  ...over,
});
const text = (mocks: unknown[], scenes: unknown[] = []) => JSON.stringify({ version: 1, mocks, scenes });
const scened = text([mock('a', { sceneId: 's1' }), mock('b', { sceneId: 's2' })], [{ id: 's1', name: 'One', enabled: false }, { id: 's2', name: 'Two', enabled: true }]);
const inCypress = (path: string, source: string, scene?: string) => loadedOf(checked(path, source), scene, path);
const message = (run: () => unknown) => {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  return expect.fail('did not throw');
};

describe('scenes', () => {
  it('#233 AC-3: a scene by id or exact name is on and all others off; without one the file plays as saved', () => {
    expect(inCypress('/f', scened).mocks.map((m) => m.id)).toEqual(['b']);
    for (const scene of ['s1', 'One']) expect(inCypress('/f', scened, scene).mocks.map((m) => m.id)).toEqual(['a']);
  });
});

describe('errors', () => {
  it('#233 AC-4: mistakes and scenes give the text Playwright users get', async () => {
    const cases: [string, string | undefined][] = [
      [text([mock('a', { extra: 1 }), mock('a', { sceneId: 'no' })]), undefined],
      ['{', undefined],
      ['', undefined],
      [scened, 'nope'],
      [text([mock('a')], [{ id: 's1', name: 'Same', enabled: true }, { id: 's2', name: 'Same', enabled: true }]), 'Same'],
    ];
    for (const [i, [source, scene]] of cases.entries()) {
      const path = join(dir, `${i}.stubstage.json`);
      writeFileSync(path, source);
      const node = await loadStage(path, scene).then(() => expect.fail('did not reject'), (e: Error) => e.message);
      expect(node).toContain(path);
      expect(message(() => inCypress(path, source, scene))).toBe(node);
    }
  });
});

describe('a relative path', () => {
  it('#233 AC-4: starts at the project folder, as in Node', () => {
    for (const file of ['m.json', './a/../m.json', '../m.json', '/x/./m.json', 'a//b.json']) expect(absolute('/work/app', file), file).toBe(resolve('/work/app', file));
    expect(absolute('C:\\work\\app', 'mocks/m.json')).toBe('C:\\work\\app\\mocks\\m.json');
    expect(absolute('C:\\work\\app', 'D:\\m.json')).toBe('D:\\m.json');
    expect(absolute('\\\\server\\share\\app', 'm.json')).toBe('\\\\server\\share\\app\\m.json');
  });
});

describe('network changes', () => {
  const headers = [{ op: 'set', name: 'x-a', value: 'secret-value' }];
  const line = (name: string) => `Mock "${name}": its redirect, address, query and header changes are not applied in Cypress`;
  const source = text(
    [
      mock('rh', { request: { headers } }),
      mock('rd', { sequence: undefined, request: { redirect: 'http://other.test/x' } }),
      mock('ru', { sequence: undefined, request: { replaceUrl: { find: '/ru', with: '/b' } } }),
      mock('rq', { request: { query: { set: { a: '1' } } } }),
      mock('res', { response: { headers, status: 201 } }),
      mock('plain'),
      mock('skipped', { request: { headers }, match: { body: { contains: 'x' } } }),
      mock('off', { request: { headers }, enabled: false }),
      mock('off-scene', { request: { headers }, sceneId: 's' }),
    ],
    [{ id: 's', name: 'S', enabled: false }],
  );
  it('#233 AC-8: one line for each active mock with a change, one for a skipped mock, none for mocks that are off', () => {
    const { file, warnings, mocks } = inCypress('/f', source);
    expect([...warnings, ...notInCypress(file as MockFile)]).toEqual([
      'Mock "skipped": skipped as a whole, as in the panel: match.body: network changes can only use methods, url and page URL conditions',
      ...['rh', 'rd', 'ru', 'rq', 'res'].map(line),
    ]);
    // The other parts still play.
    expect(mocks.find((m) => m.id === 'rh')?.sequence?.cues).toHaveLength(1);
    expect(mocks.find((m) => m.id === 'res')?.response).toBeDefined();
  });
});
