import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkMock } from '@stubstage/core/check';
import { loadMockFile } from '@stubstage/core/format';
import { outputSchema, runScenarios, scenesFromPack, standInPayload, type AskRequest, type AskResult, type PendingPack } from '@stubstage/core/ai-scenarios';
import { answersOf, askResultOf, ENDPOINTS, loadFixtures, SCENARIO_DIR, type ScenarioFixture } from './ai-scenario-fixtures';
import { makeAdapters } from './ai';
import { checkText, scenarioWords } from './text/compose';

// #34 AC-7, AC-8, AC-16, AC-17: the generation fixtures replayed through the core run, with the real check words.

/** A fake provider (what the test-build port fake in 34b does): replies of a fixture in order; the last repeats. */
function replay(fx: ScenarioFixture) {
  const seen: AskRequest[] = [];
  const ask = async (req: AskRequest): Promise<AskResult> => {
    seen.push(req);
    return askResultOf(fx.replies[Math.min(seen.length - 1, fx.replies.length - 1)]!);
  };
  return { ask, seen };
}
async function play(fx: ScenarioFixture) {
  const endpoint = ENDPOINTS[fx.endpoint]!;
  const p = replay(fx);
  const result = await runScenarios(
    { endpoint, kinds: fx.kinds, count: fx.count, model: fx.model, provider: 'ollama', site: 'localhost', apiName: 'fixture', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
    { ask: p.ask, now: () => new Date('2026-12-09T12:00:00Z'), uuid: () => 'pack-fixture', seed: () => 7 },
  );
  return { ...result, seen: p.seen, endpoint };
}

const fixtures = loadFixtures();
const named = (file: string) => fixtures.find((f) => f.file === file)!.fixture;

describe('AC-17: fixtures', () => {
  it('each declares model, date and source; recorded ones hold no key or host path; made ones say so', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(8);
    for (const { file, fixture } of fixtures) {
      expect(['recorded', 'made'], file).toContain(fixture.source);
      expect(fixture.model, file).toBeTruthy();
      expect(fixture.date, file).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(fixture.replies.length, file).toBeGreaterThan(0);
      expect(ENDPOINTS[fixture.endpoint], file).toBeDefined();
      const raw = readFileSync(join(SCENARIO_DIR, file), 'utf8');
      for (const bad of ['sk-', 'Bearer ', '/Users/', '/home/', 'C:\\']) expect(raw, file).not.toContain(bad);
      if (fixture.source === 'recorded') expect(fixture.model, file).toBe('qwen3:30b-a3b');
      else expect(fixture.model).toBe('hand-written');
    }
  });
  it('real model replies are recorded for every kind; made ones cover the broken answers', () => {
    const recorded = fixtures.filter((f) => f.fixture.source === 'recorded');
    const kinds = new Set(recorded.flatMap((f) => answersOf(f.fixture).flatMap((r) => (r.scenarios as { kind: string }[]).map((s) => s.kind))));
    for (const k of ['normal', 'missing', 'edge', 'error', 'slow', 'goodBadGood', 'stream']) expect(kinds.has(k), k).toBe(true);
    expect(fixtures.filter((f) => f.fixture.source === 'made').map((f) => f.file)).toContain('made-missing-400.json');
  });
  it('every reply fits the output schema shape (keys and kinds of each scenario)', () => {
    const item = (outputSchema().properties as Record<string, { items: { required: string[] } }>)["scenarios"]!.items.required;
    for (const { file, fixture } of fixtures) for (const r of answersOf(fixture)) for (const s of r.scenarios as Record<string, unknown>[]) expect(Object.keys(s).sort(), file).toEqual([...item].sort());
  });
});

describe('AC-7: qwen3 pitfalls are retried then dropped', () => {
  it.each([
    ['made-missing-400.json', 'status 400 is not a 2xx the API file lists'],
    ['made-missing-210.json', 'status 210 is not a 2xx the API file lists'],
  ])('%s', async (file, message) => {
    const r = await play(named(file));
    expect(r.seen).toHaveLength(3);
    expect(r.pack.scenarios).toEqual([]);
    expect(r.pack.dropped).toHaveLength(1);
    expect(r.pack.dropped[0]).toMatchObject({ kind: 'missing', field: 'status', rule: 'status', message, tries: 3 });
    expect(r.seen[2]!.prompt).toContain('{"field":"status","rule":"status"}');
  });
  it('a 400 on the first try, a good scenario on the retry', async () => {
    const r = await play(named('made-missing-400-then-ok.json'));
    expect(r.seen).toHaveLength(2);
    expect(r.pack.scenarios).toHaveLength(1);
    expect(r.pack.scenarios[0]).toMatchObject({ tries: 2, breaks: { field: 'email', rule: 'required' } });
  });
  it('the replies of the real model for Missing data never reach the pack with a status outside 2xx', async () => {
    const r = await play(named('users-missing.json'));
    for (const s of r.pack.scenarios) for (const c of s.mock.sequence!.cues) expect((c as { status: number }).status).toBe(200);
  });
});

describe('AC-8: kept scenarios of every fixture re-check the same', () => {
  it.each(fixtures.map((f) => f.file))('%s', async (file) => {
    const r = await play(named(file));
    expect(r.calls).toBeLessThanOrEqual(1 + 2 * named(file).count);
    expect(r.pack.scenarios.length + r.pack.dropped.length + (r.pack.failed?.length ?? 0)).toBe(named(file).count);
    for (const s of r.pack.scenarios) {
      const c = checkMock({ ...s.mock, id: 'x' }, [r.endpoint], checkText);
      expect(c.state, s.name).toBe('checked');
      expect(c.problems.map((p) => ({ field: p.field, rule: p.rule })), s.name).toEqual(s.breaks ? [s.breaks] : []);
    }
    for (const d of r.pack.dropped) {
      expect(d.tries).toBe(3);
      expect(d.message.length).toBeGreaterThan(0);
    }
  });
  it('the recorded runs end as they did when recorded', async () => {
    for (const { file, fixture } of fixtures.filter((f) => f.fixture.source === 'recorded')) {
      const r = await play(fixture);
      expect(r.pack.scenarios.map((s) => `${s.kind}:${s.name}`), file).toEqual(fixture.outcome!.kept);
      expect(r.pack.dropped.map((d) => ({ kind: d.kind, field: d.field, rule: d.rule })), file).toEqual(fixture.outcome!.dropped);
    }
  });
  it('#288 AC-1: the made broken-two-problems answer is kept on try 1, the accidental enum repaired', async () => {
    const r = await play(named('made-broken-two-problems.json'));
    expect(r.seen).toHaveLength(1);
    expect(r.pack.scenarios[0]).toMatchObject({ tries: 1, breaks: { field: 'name', rule: 'required' } });
  });
  it('two problems that cannot be repaired are refused, then the one-problem retry is kept', async () => {
    const fx = structuredClone(named('made-broken-two-problems.json'));
    const scenario = (fx.replies[0] as { scenarios: { cues: { body: string }[] }[] }).scenarios[0]!;
    scenario.cues[0]!.body = '{"id":"one","email":"a@b.test","role":"admin"}';
    const r = await play(fx);
    expect(r.pack.scenarios).toHaveLength(1);
    expect(r.pack.scenarios[0]!.tries).toBe(2);
    expect(r.seen[1]!.prompt).toContain('"field":"id"');
  });
  it('bad text: not JSON, empty name, then a good scenario with a trimmed name', async () => {
    const r = await play(named('made-bad-text.json'));
    expect(r.pack.scenarios[0]).toMatchObject({ name: 'Plain user', tries: 3 });
  });
  it('stream fixtures: SSE becomes an eventsource cue, NDJSON a fetch ndjson cue', async () => {
    const sse = await play(named('made-sse-ok.json'));
    expect(sse.pack.scenarios[0]!.mock.sequence!.cues[0]).toMatchObject({ type: 'stream', kind: 'eventsource', end: 'close' });
    const nd = await play(named('events-ndjson.json'));
    const stream = nd.pack.scenarios.find((s) => s.kind === 'stream')!;
    expect(stream.mock.sequence!.cues[0]).toMatchObject({ type: 'stream', kind: 'fetch', format: 'ndjson', end: 'close' });
  });
});

describe('AC-16: pack -> scenes with the real fixtures', () => {
  async function pack(): Promise<PendingPack> {
    return (await play(named('users-default.json'))).pack;
  }
  it('scenes pass loadMockFile, only the first is on, each holds one mock and generated', async () => {
    const p = await pack();
    const file = scenesFromPack(p, p.scenarios.map((s) => s.id));
    expect(file.scenes).toHaveLength(p.scenarios.length);
    expect(file.scenes.map((s) => s.enabled)).toEqual(file.scenes.map((_, i) => i === 0));
    expect(file.scenes.every((s) => s.name.startsWith('GET /api/users/:id · ') && s.generated?.packId === 'pack-fixture' && s.generated.seed === 7)).toBe(true);
    expect(new Set(file.mocks.map((m) => m.sceneId)).size).toBe(file.scenes.length);
    const loaded = loadMockFile(JSON.parse(JSON.stringify(file)));
    expect(loaded.ok, JSON.stringify(loaded)).toBe(true);
  });
});

describe('AC-14: seed on the request', () => {
  const REQ = { model: 'm', system: 's', prompt: 'p', schema: { type: 'object' }, schemaName: 'x' };
  async function body(seed?: number): Promise<Record<string, unknown>> {
    let sent = '';
    const fetch = (async (_u: unknown, init: RequestInit) => {
      sent = String(init.body);
      return new Response('{"message":{"content":"{}"},"done":true}\n', { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
    }) as typeof globalThis.fetch;
    for await (const e of makeAdapters({ fetch }).ollama.generate({ ...REQ, ...(seed === undefined ? {} : { seed }) }, '', new AbortController().signal)) void e;
    return JSON.parse(sent) as Record<string, unknown>;
  }
  it('Ollama gets options.seed, always with the answer cap', async () => {
    expect((await body(99)).options).toEqual({ num_predict: 8192, seed: 99 });
    expect((await body()).options).toEqual({ num_predict: 8192 });
  });
});

describe('#288 docs', () => {
  it('#288 AC-15: the review section says a fixed value is put in on your computer', () => {
    const doc = readFileSync(join(SCENARIO_DIR, '../../../../../website/src/content/docs/ai-scenarios.mdx'), 'utf8');
    const review = doc.slice(doc.indexOf('## Review, then approve'));
    expect(review).toMatch(/only fixed values[^\n]*another value or left it out[^\n]*puts an allowed value in, on your computer[^\n]*check it in the review/);
  });
});
