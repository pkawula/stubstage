import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApiEndpoint } from '@stubstage/core/check';
import type { Kind } from '@stubstage/core/ai-scenarios';

// Test helpers for the generation fixtures in `ai/fixtures/scenarios/` (#34). Not shipped: only tests and the recorder import it.

export const SCENARIO_DIR = join(dirname(fileURLToPath(import.meta.url)), 'ai/fixtures/scenarios');
export const ENDPOINTS = JSON.parse(readFileSync(join(SCENARIO_DIR, 'endpoints.json'), 'utf8')) as Record<string, ApiEndpoint>;

/** One recorded (or made) run: the replies of each AI call in order. */
export interface ScenarioFixture {
  source: 'recorded' | 'made';
  model: string;
  date: string;
  /** What this fixture shows. */
  note: string;
  endpoint: keyof typeof ENDPOINTS | string;
  kinds: Kind[];
  count: number;
  /** The answer value of each call: the first call, then one per retry. */
  replies: Record<string, unknown>[];
  /** What the run ended with when it was recorded (information; tests recompute it). */
  outcome?: { kept: string[]; dropped: { kind: string; field: string; rule: string }[] };
}

export function loadFixtures(): { file: string; fixture: ScenarioFixture }[] {
  return readdirSync(SCENARIO_DIR)
    .filter((f) => f.endsWith('.json') && f !== 'endpoints.json')
    .sort()
    .map((file) => ({ file, fixture: JSON.parse(readFileSync(join(SCENARIO_DIR, file), 'utf8')) as ScenarioFixture }));
}
