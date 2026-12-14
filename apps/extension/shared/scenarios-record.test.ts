import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { runScenarios, standInPayload, type AskResult, type Kind } from '@stubstage/core/ai-scenarios';
import { makeAdapters } from './ai';
import { ENDPOINTS, SCENARIO_DIR, type ScenarioFixture } from './ai-scenario-fixtures';
import { checkText, scenarioWords } from './text/compose';

// Dev only (#34 AC-17): records real generation replies from the local Ollama as fixtures. Skipped unless AI_RECORD_SCENARIOS=1:
//   pnpm record:scenarios        (Ollama on http://localhost:11434; model AI_RECORD_OLLAMA_MODEL, default qwen3:30b-a3b)
// Each reply is written with `source: recorded`, model and date, scrubbed of paths and key-like text. CI never runs this.
const RUN = process.env['AI_RECORD_SCENARIOS'] === '1';
const MODEL = process.env['AI_RECORD_OLLAMA_MODEL'] ?? 'qwen3:30b-a3b';
const ONLY = process.env['AI_RECORD_ONLY']?.split(',');
const CASES: { name: string; note: string; endpoint: string; kinds: Kind[]; count: number }[] = [
  { name: 'users-default', note: 'Default kinds on a plain endpoint.', endpoint: 'users', kinds: ['normal', 'missing', 'edge', 'error'], count: 6 },
  { name: 'users-missing', note: 'Missing data only: the model may answer with a 4xx or a status the file does not list.', endpoint: 'users', kinds: ['missing'], count: 4 },
  { name: 'users-slow-gbg', note: 'Slow reply and good, bad, good.', endpoint: 'users', kinds: ['slow', 'goodBadGood'], count: 2 },
  { name: 'feed-sse', note: 'Stream on an SSE endpoint.', endpoint: 'feed', kinds: ['stream'], count: 2 },
  { name: 'events-ndjson', note: 'Stream on an NDJSON endpoint.', endpoint: 'events', kinds: ['stream', 'error'], count: 2 },
];
const scrub = (s: string): string => s.replace(/sk-[A-Za-z0-9_-]+/g, 'scrubbed-key').replace(/(\/Users\/|\/home\/)[^\s"',]*/g, 'scrubbed-path');

describe.skipIf(!RUN)('record scenario fixtures', () => {
  for (const c of CASES) {
    if (ONLY && !ONLY.includes(c.name)) continue;
    it(c.name, { timeout: 900_000 }, async () => {
      const ollama = makeAdapters({ fetch: globalThis.fetch.bind(globalThis) }).ollama;
      const endpoint = ENDPOINTS[c.endpoint]!;
      const replies: Record<string, unknown>[] = [];
      const ask = async (req: Parameters<Parameters<typeof runScenarios>[1]['ask']>[0]): Promise<AskResult> => {
        for await (const e of ollama.generate(req, '', new AbortController().signal)) {
          if (e.type === 'result') {
            replies.push(e.value);
            return { ok: true, value: e.value };
          }
          if (e.type === 'error') return { ok: false, error: e.error };
        }
        return { ok: false, error: 'no result' };
      };
      const res = await runScenarios(
        { endpoint, kinds: c.kinds, count: c.count, model: MODEL, provider: 'ollama', site: 'localhost', apiName: 'fixture', payloadText: standInPayload(endpoint).text, text: checkText, words: scenarioWords },
        { ask },
      );
      if (res.error) throw new Error(`call failed: ${JSON.stringify(res.error)}`);
      const fixture: ScenarioFixture = {
        source: 'recorded',
        model: MODEL,
        date: new Date().toISOString().slice(0, 10),
        note: c.note,
        endpoint: c.endpoint,
        kinds: c.kinds,
        count: c.count,
        replies,
        outcome: { kept: res.pack.scenarios.map((s) => `${s.kind}:${s.name}`), dropped: res.pack.dropped.map((d) => ({ kind: d.kind, field: d.field, rule: d.rule })) },
      };
      mkdirSync(SCENARIO_DIR, { recursive: true });
      writeFileSync(join(SCENARIO_DIR, `${c.name}.json`), scrub(JSON.stringify(fixture, null, 2)) + '\n');
    });
  }
});
