import { readFileSync } from 'node:fs';
import { Validator } from '@cfworker/json-schema';
import { describe, expect, it } from 'vitest';
import { loadMockFile, type MockFile } from './format-entry';
import { exportText, planImport, parseImport } from './share';

// #34 AC-15: the optional `generated` field of a scene.
const GEN = { packId: 'p-1', model: 'qwen3:30b-a3b', promptHash: 'a'.repeat(64), seed: 123456, at: '2026-12-09T12:00:00.000Z' };
const file = (generated?: unknown): unknown => ({
  version: 1,
  scenes: [{ id: 's1', name: 'GET /users · Empty', enabled: true, ...(generated === undefined ? {} : { generated }) }],
  mocks: [{ id: 'm1', name: 'm', enabled: true, sceneId: 's1', match: { methods: ['GET'], url: { type: 'param', value: '/users' } }, response: { status: 200 } }],
});
const schema = () => new Validator(JSON.parse(readFileSync(new URL('../schema/mock-file.v1.schema.json', import.meta.url), 'utf8')) as object, '7', false);
const load = (x: unknown): MockFile => {
  const r = loadMockFile(x);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};

describe('AC-15 generated on a scene', () => {
  it('loads with and without it', () => {
    expect(load(file(GEN)).scenes[0]!.generated).toEqual(GEN);
    expect(load(file()).scenes[0]).toEqual({ id: 's1', name: 'GET /users · Empty', enabled: true });
  });

  const bad: [string, unknown][] = [
    ['unknown key', { ...GEN, extra: 1 }],
    ['short hash', { ...GEN, promptHash: 'a'.repeat(63) }],
    ['upper-case hash', { ...GEN, promptHash: 'A'.repeat(64) }],
    ['non-hex hash', { ...GEN, promptHash: 'g'.repeat(64) }],
    ['negative seed', { ...GEN, seed: -1 }],
    ['fractional seed', { ...GEN, seed: 1.5 }],
    ['not a timestamp', { ...GEN, at: 'yesterday' }],
    ['date only', { ...GEN, at: '2026-12-09' }],
    ['local time', { ...GEN, at: '2026-12-09T12:00:00' }],
    ['missing model', { ...GEN, model: undefined }],
    ['empty pack id', { ...GEN, packId: '' }],
  ];
  it.each(bad)('the loader and the JSON Schema both refuse %s', (_name, generated) => {
    const data = file(JSON.parse(JSON.stringify(generated)) as unknown);
    expect(loadMockFile(data).ok).toBe(false);
    expect(schema().validate(data as object).valid).toBe(false);
  });

  it('the loader refuses a timestamp with an impossible month (a pattern cannot say it)', () => {
    expect(loadMockFile(file({ ...GEN, at: '2026-13-09T12:00:00Z' })).ok).toBe(false);
  });

  it('the JSON Schema accepts the good one', () => {
    expect(schema().validate(file(GEN) as object).valid).toBe(true);
    expect(schema().validate(file() as object).valid).toBe(true);
  });

  it('docs/FORMAT.md names the field and its parts', () => {
    const md = readFileSync(new URL('../../../docs/FORMAT.md', import.meta.url), 'utf8');
    const line = md.split('\n').find((l) => l.startsWith('- **Scene**'))!;
    for (const k of ['generated', 'packId', 'model', 'promptHash', 'seed', 'at']) expect(line).toContain(k);
  });

  it('export writes it after enabled, in order, and import keeps it', () => {
    const f = load(file({ at: GEN.at, seed: GEN.seed, promptHash: GEN.promptHash, model: GEN.model, packId: GEN.packId }));
    const text = exportText(f)!;
    const out = JSON.parse(text) as { scenes: { generated: object }[] };
    expect(Object.keys(out.scenes[0]!)).toEqual(['id', 'name', 'enabled', 'generated']);
    expect(Object.keys(out.scenes[0]!.generated)).toEqual(['packId', 'model', 'promptHash', 'seed', 'at']);
    const parsed = parseImport(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.file.scenes[0]!.generated).toEqual(GEN);
    const empty: MockFile = { version: 1, mocks: [], scenes: [] };
    const plan = planImport(empty, parsed.file, {});
    expect(plan.file.scenes[0]!.generated).toEqual(GEN);
  });

  it('rename, on/off and move (spread of the scene) keep it', () => {
    const [s] = load(file(GEN)).scenes;
    expect({ ...s!, name: 'Other' }.generated).toEqual(GEN);
    expect({ ...s!, enabled: false }.generated).toEqual(GEN);
  });
});
