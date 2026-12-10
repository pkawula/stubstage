import type { AiAdapter, AiError, AiEvent, AiProviderId, GenerateRequest } from './types';

// A fake provider for tests (#34 AC-17): replays recorded answers, makes no network request. Unit tests use `fakeAdapter`; the
// test build's worker uses `scripted` (`storage.local` `testAiScript`) behind the same port. Never part of a production build.

/** What one `generate` call does: answer, fail, or never finish (until cancelled). `waitMs`: pause first. */
export type FakeStep = { reply: Record<string, unknown>; waitMs?: number } | { error: AiError; waitMs?: number } | { hang: true };

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/** Plays one step as the events of `generate`. After an abort nothing more is sent. */
export async function* play(step: FakeStep | undefined, signal: AbortSignal): AsyncGenerator<AiEvent> {
  if (!step) return yield { type: 'error', error: { kind: 'provider' } };
  if ('hang' in step) {
    await new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true })));
    return;
  }
  if (step.waitMs) await sleep(step.waitMs, signal);
  if (signal.aborted) return;
  yield { type: 'progress', chars: 1 };
  yield 'reply' in step ? { type: 'result', value: step.reply } : { type: 'error', error: step.error };
}

/** An adapter that plays `next()` for each call and tells `seen` what it was asked. */
export function fakeAdapter(id: AiProviderId, next: (req: GenerateRequest) => FakeStep | undefined, seen?: (req: GenerateRequest) => void): AiAdapter {
  return {
    id,
    needsKey: false,
    suggestedModel: 'fake',
    listModels: async () => ({ ok: true, models: [{ id: 'fake', name: 'fake' }] }),
    generate: (req, _key, signal) => {
      seen?.(req);
      return play(next(req), signal);
    },
  };
}

/** The part of `storage.local` the scripted fake uses. */
interface ScriptArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}
export const SCRIPT_KEY = 'testAiScript';
export const CALLS_KEY = 'testAiCalls';
export const ABORTED_KEY = 'testAiAborted';

/**
 * Test build only: when `storage.local` holds `testAiScript` (`FakeStep[]`), `generate` plays the next step of it instead of calling
 * the real provider (the last step repeats), and every request is appended to `testAiCalls`. Without a script the real adapter runs.
 */
export function scripted(real: AiAdapter, area: ScriptArea): AiAdapter {
  return {
    ...real,
    generate: async function* (req, key, signal) {
      const script = (await area.get(SCRIPT_KEY))[SCRIPT_KEY] as { steps: FakeStep[]; next?: number } | undefined;
      if (!script) return yield* real.generate(req, key, signal);
      const calls = ((await area.get(CALLS_KEY))[CALLS_KEY] as unknown[] | undefined) ?? [];
      const i = script.next ?? 0;
      await area.set({ [CALLS_KEY]: [...calls, { model: req.model, seed: req.seed, system: req.system, prompt: req.prompt }], [SCRIPT_KEY]: { ...script, next: i + 1 } });
      yield* play(script.steps[Math.min(i, script.steps.length - 1)], signal);
      // The call was cancelled (Stop, or the panel closed): a test can see the cancel reached the provider.
      if (signal.aborted) await area.set({ [ABORTED_KEY]: (((await area.get(ABORTED_KEY))[ABORTED_KEY] as number | undefined) ?? 0) + 1 });
    },
  };
}
