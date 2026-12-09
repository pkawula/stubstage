import type { SseEvent } from '@stubstage/core';
import { asObject, Call, LOCAL_LIMITS, modelList, streamCall, type Decoder } from './call';
import { OLLAMA_ORIGIN, type AiAdapter, type AiDeps, type GenerateRequest } from './types';

// Ollama's native API (#32): `/api/chat` with `format` = the schema, streamed as NDJSON; `/api/tags` for the local models. No key.

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const HEADERS = { 'content-type': 'application/json' };
/** Most tokens one answer may have. */
export const NUM_PREDICT = 8192;

/** Reads `message.content` of each line (never `message.thinking`). Ends with `done: true` and `done_reason: "stop"`; anything else is `output`. */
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
      const content = obj(d.message).content;
      if (d.done === true) {
        done = true;
        reason = d.done_reason;
      }
      if (typeof content === 'string' && content) {
        text += content;
        return text.length;
      }
      return undefined;
    },
    end() {
      return !done || (reason !== undefined && reason !== 'stop') ? { type: 'error', error: { kind: 'output' } } : asObject(text);
    },
  };
}

export function ollama(deps: AiDeps): AiAdapter {
  const suggestedModel = 'qwen3:30b-a3b';
  return {
    id: 'ollama',
    origin: OLLAMA_ORIGIN,
    needsKey: false,
    suggestedModel,
    async listModels(_key, signal) {
      const call = new Call(deps, OLLAMA_ORIGIN, signal, LOCAL_LIMITS);
      try {
        const got = await call.getJson(`${OLLAMA_ORIGIN}/api/tags`, {}, 'ollama');
        if (!got.ok) return { ok: false, error: got.error ?? { kind: 'offline' } };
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
    generate(req: GenerateRequest, _key, signal) {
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
      return streamCall(deps, 'ollama', signal, '/api/chat', { method: 'POST', headers: HEADERS, body: JSON.stringify(body) }, decoder(), { ndjson: true, limits: LOCAL_LIMITS });
    },
  };
}
