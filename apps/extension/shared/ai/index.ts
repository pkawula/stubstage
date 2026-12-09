import { anthropic } from './anthropic';
import { openai, openrouter } from './chat';
import type { AiAdapter, AiDeps, AiProviderId } from './types';

export * from './types';
export { Call, IDLE_MS } from './call';
export { keyFor, type KeySource } from './keys';

/** One adapter per provider, all using the given `fetch`. Worker only. */
export function makeAdapters(deps: AiDeps): Record<AiProviderId, AiAdapter> {
  return { anthropic: anthropic(deps), openai: openai(deps), openrouter: openrouter(deps) };
}
