import type { SseEvent } from '@stubstage/core';
import { asObject, Call, LOCAL_LIMITS, modelList, streamCall, type Decoder } from './call';
import { OLLAMA_ORIGIN, ollamaAddress, type AiAdapter, type AiDeps, type GenerateRequest } from './types';

// Ollama's native API (#32): `/api/chat` with `format` = the schema, streamed as NDJSON; `/api/tags` for the local models. No key.

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const HEADERS = { 'content-type': 'application/json' };
/** Most tokens one answer may have. */
export const NUM_PREDICT = 8192;

/** Reads `message.content` of each line (`message.thinking` is never part of the answer, only a sign that the model writes). Ends with `done: true` and `done_reason: "stop"`; anything else is `output`. */
function decoder(): Decoder {
  let text = '';
  let done = false;
  let reason: unknown;
  return {
    push(e: SseEvent) {
      let d: Obj;
      try {
        d = obj(JSON.parse(e.data));
      } catch {
        return undefined;
      }
      // A failure in the middle of the stream: the text is never kept.
      if (d.error !== undefined) return { kind: 'provider' };
      const { content, thinking } = obj(d.message);
      if (d.done === true) {
        done = true;
        reason = d.done_reason;
      }
      if (typeof content === 'string' && content) {
        text += content;
        return text.length;
      }
      return typeof thinking === 'string' && thinking ? 'wrote' : undefined;
    },
    ended: () => done,
    end() {
      return !done || (reason !== undefined && reason !== 'stop') ? { type: 'error', error: { kind: 'output' } } : asObject(text);
    },
  };
}

/** Whether anything answers at `origin`: a no-cors GET (no Origin header, so Ollama's origin check does not apply) settles when a server is there. */
async function answers(deps: AiDeps, origin: string, signal: AbortSignal): Promise<boolean> {
  try {
    await deps.fetch(`${origin}/`, { method: 'GET', mode: 'no-cors', credentials: 'omit', redirect: 'manual', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
    return true;
  } catch {
    return false;
  }
}

export function ollama(deps: AiDeps): AiAdapter {
  const suggestedModel = 'qwen3:30b-a3b';
  /** The address to call, checked now: nothing stored is the default; a stored address that is not loopback is refused before any fetch. */
  const where = async (): Promise<string | undefined> => {
    if (!deps.ollamaAddress) return OLLAMA_ORIGIN;
    let raw: unknown;
    try {
      raw = await deps.ollamaAddress();
    } catch {
      return undefined;
    }
    return raw === undefined ? OLLAMA_ORIGIN : ollamaAddress(raw);
  };
  return {
    id: 'ollama',
    origin: OLLAMA_ORIGIN,
    needsKey: false,
    suggestedModel,
    async listModels(_key, signal) {
      const origin = await where();
      if (!origin) return { ok: false, error: { kind: 'addressInvalid' } };
      const call = new Call(deps, origin, signal, LOCAL_LIMITS);
      try {
        const got = await call.getJson(`${origin}/api/tags`, {}, 'ollama');
        if (!got.ok) {
          // The browser hides a refused origin (403 without CORS headers) as a network failure: if something answers, it is the origin.
          if (got.error?.kind === 'offline' && !signal.aborted && (await answers(deps, origin, signal))) return { ok: false, error: { kind: 'noAccess' } };
          return { ok: false, error: got.error ?? { kind: 'offline' } };
        }
        const models = obj(got.value).models;
        return modelList(
          (Array.isArray(models) ? models : []).flatMap((m) => {
            const { name, model } = obj(m);
            const id = typeof name === 'string' && name ? name : model;
            return typeof id === 'string' && id ? [{ id, name: id }] : [];
          }),
          suggestedModel,
        );
      } finally {
        call.done();
      }
    },
    async *generate(req: GenerateRequest, _key, signal) {
      const origin = await where();
      if (!origin) {
        yield { type: 'error', error: { kind: 'addressInvalid' } };
        return;
      }
      const body = {
        model: req.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.prompt },
        ],
        format: req.schema,
        think: false,
        stream: true,
        // A cap on the answer: with grammar-constrained output a local model can loop (whitespace, digits) and Ollama keeps going
        // without end (34c eval: a call ran for 13 minutes). Twelve scenarios need about 3000 tokens; a capped answer ends as `output`.
        options: { num_predict: NUM_PREDICT, ...(req.seed === undefined ? {} : { seed: req.seed }) },
      };
      yield* streamCall(deps, 'ollama', signal, '/api/chat', { method: 'POST', headers: HEADERS, body: JSON.stringify(body) }, decoder(), { ndjson: true, limits: LOCAL_LIMITS, origin });
    },
  };
}
