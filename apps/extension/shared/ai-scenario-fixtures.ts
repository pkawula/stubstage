import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApiEndpoint } from '@stubstage/core/check';
import type { AskResult, Kind } from '@stubstage/core/ai-scenarios';
import type { FakeStep } from './ai/fake';
import type { AiError } from './ai/types';

// Test helpers for the generation fixtures in `ai/fixtures/scenarios/` (#34). Not shipped: only tests and the recorder import it.

export const SCENARIO_DIR = join(dirname(fileURLToPath(import.meta.url)), 'ai/fixtures/scenarios');
export const ENDPOINTS = JSON.parse(readFileSync(join(SCENARIO_DIR, 'endpoints.json'), 'utf8')) as Record<string, ApiEndpoint>;

export type FixtureReply = Record<string, unknown> | { error: AiError };
export const isErrorReply = (r: FixtureReply): r is { error: AiError } => 'error' in r && !('scenarios' in r);
/** The answers that hold scenarios (error entries left out). */
export const answersOf = (fx: ScenarioFixture): Record<string, unknown>[] => fx.replies.filter((r): r is Record<string, unknown> => !isErrorReply(r));
/** The fake provider's steps for a fixture: one per call, the last repeats. */
export const stepsOf = (fx: ScenarioFixture): FakeStep[] => fx.replies.map((r) => (isErrorReply(r) ? { error: r.error } : { reply: r }));
/** A call's result for the core run (tests without the port). */
export const askResultOf = (r: FixtureReply): AskResult => (isErrorReply(r) ? { ok: false, error: r.error } : { ok: true, value: r });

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
  /** What each call answers: the first call, then one per retry. A `{ error }` entry is a call that fails (#109, `made` fixtures only). */
  replies: FixtureReply[];
  /** What the run ended with when it was recorded (information; tests recompute it). */
  outcome?: { kept: string[]; dropped: { kind: string; field: string; rule: string }[] };
}

export function loadFixtures(): { file: string; fixture: ScenarioFixture }[] {
  return readdirSync(SCENARIO_DIR)
    .filter((f) => f.endsWith('.json') && f !== 'endpoints.json')
    .sort()
    .map((file) => ({ file, fixture: JSON.parse(readFileSync(join(SCENARIO_DIR, file), 'utf8')) as ScenarioFixture }));
}
