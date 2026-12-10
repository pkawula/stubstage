import { LM_PORT, serveLm, type LmPort } from '../../shared/ai/chrome-bridge';
import type { LanguageModelApi } from '../../shared/ai/types';

// The offscreen document (#32 D-1): a window, where Chrome's `LanguageModel` (Prompt API) exists, so the worker can use the
// built-in model. It only answers the worker over the `stubstage:lm` port; it shows nothing and reads no key.
const lm = (globalThis as unknown as { LanguageModel?: LanguageModelApi }).LanguageModel;
browser.runtime.onConnect.addListener((port) => {
  if (port.name === LM_PORT) serveLm(port as unknown as LmPort, lm, { id: browser.runtime.id, base: browser.runtime.getURL('/') });
});
