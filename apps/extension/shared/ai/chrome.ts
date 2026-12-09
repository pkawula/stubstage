import { asObject } from './call';
import type { AiAdapter, AiDeps, AiEvent, GenerateRequest } from './types';

// Chrome's built-in model (#32) through the Prompt API (`LanguageModel`). No origin, no key, no network call from here.

/** The one fixed model: there is nothing to pick. */
export const CHROME_MODEL = { id: 'chrome-built-in', name: 'chrome-built-in' };
const STOP = Symbol('stop');

export function chrome(deps: AiDeps): AiAdapter {
  return {
    id: 'chrome',
    needsKey: false,
    suggestedModel: CHROME_MODEL.id,
    async listModels(_key, signal) {
      if (signal.aborted) return { ok: false, error: { kind: 'offline' } };
      try {
        const state = await deps.languageModel?.availability();
        if (signal.aborted) return { ok: false, error: { kind: 'offline' } };
        if (state === 'available') return { ok: true, models: [CHROME_MODEL], preselected: CHROME_MODEL.id };
        // Tell "needs the one-time download" (the user can fix it in settings) from "this browser cannot" (D-9).
        return { ok: false, error: { kind: state === 'downloadable' || state === 'downloading' ? 'download' : 'model' } };
      } catch {
        return { ok: false, error: { kind: 'model' } };
      }
    },
    async *generate(req: GenerateRequest, _key, signal): AsyncGenerator<AiEvent> {
      const lm = deps.languageModel;
      if (signal.aborted) return;
      if (!lm) {
        yield { type: 'error', error: { kind: 'model' } };
        return;
      }
      let session: Awaited<ReturnType<typeof lm.create>> | undefined;
      let reader: ReadableStreamDefaultReader<string> | undefined;
      try {
        session = await lm.create({ signal, initialPrompts: [{ role: 'system', content: req.system }] });
        if (signal.aborted) return;
        reader = session.promptStreaming(req.prompt, { signal, responseConstraint: req.schema }).getReader();
        const aborted = new Promise<typeof STOP>((resolve) => signal.addEventListener('abort', () => resolve(STOP), { once: true }));
        let text = '';
        for (;;) {
          const r = await Promise.race([reader.read(), aborted]);
          if (r === STOP || signal.aborted) return;
          if (r.done) break;
          if (!r.value) continue;
          text += r.value;
          yield { type: 'progress', chars: text.length };
          if (signal.aborted) return;
        }
        yield asObject(text);
      } catch {
        if (!signal.aborted) yield { type: 'error', error: { kind: 'provider' } };
      } finally {
        reader?.cancel().catch(() => {});
        try {
          session?.destroy();
        } catch {
          // already gone
        }
      }
    },
  };
}
