import { anthropic } from './anthropic';
import { chrome } from './chrome';
import { openai, openrouter } from './chat';
import { ollama } from './ollama';
import type { AiAdapter, AiDeps, AiProviderId } from './types';

export * from './types';
export { ANSWER_MS, Call, IDLE_MS, LOCAL_LIMITS } from './call';
export { keyFor, type KeySource } from './keys';

/** One adapter per provider, all using the given `fetch`. Worker only. */
export function makeAdapters(deps: AiDeps): Record<AiProviderId, AiAdapter> {
  return { anthropic: anthropic(deps), openai: openai(deps), openrouter: openrouter(deps), ollama: ollama(deps), chrome: chrome(deps) };
}
