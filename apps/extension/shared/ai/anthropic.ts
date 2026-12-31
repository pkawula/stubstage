import type { SseEvent } from '@stubstage/core';
import { asObject, Call, modelList, streamCall, type Decoder } from './call';
import { streamError } from './errors';
import { AI_ORIGINS, SUGGESTED_MODELS, type AiAdapter, type AiDeps, type AiModel, type GenerateRequest } from './types';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const MAX_PAGES = 10;
const MAX_TOKENS = 32_000;

const headers = (key: string): Record<string, string> => ({
  'content-type': 'application/json',
  'x-api-key': key,
  'anthropic-version': '2023-06-01',
  'anthropic-dangerous-direct-browser-access': 'true',
});

/** Reads the last text block only (the schema-bound answer); thinking and other blocks are ignored. */
function decoder(): Decoder {
  let json = '';
  let block = -1;
  let stop: unknown;
  let ended = false;
  return {
    push(e: SseEvent) {
      let d: Obj;
      try {
        d = obj(JSON.parse(e.data));
      } catch {
        return undefined;
      }
      if (d.type === 'error') return streamError('anthropic', d.error);
      if (d.type === 'content_block_start') {
        if (obj(d.content_block).type === 'text') {
          block = Number(d.index);
          json = '';
        }
        // A new block means the model is writing, also one whose thinking is not shown.
        return 'wrote';
      } else if (d.type === 'content_block_delta') {
        const delta = obj(d.delta);
        // Thinking is not the answer, but the model is writing.
        if (delta.type === 'thinking_delta' && delta.thinking) return 'wrote';
        if (Number(d.index) === block && delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
          json += delta.text;
          return json.length;
        }
      } else if (d.type === 'message_delta') stop = obj(d.delta).stop_reason;
      else if (d.type === 'message_stop') ended = true;
      return undefined;
    },
    ended: () => ended,
    end() {
      if (!ended || block === -1 || stop !== 'end_turn') return { type: 'error', error: { kind: 'output' } };
      return asObject(json);
    },
  };
}

export function anthropic(deps: AiDeps): AiAdapter {
  const origin = AI_ORIGINS.anthropic;
  const suggestedModel = SUGGESTED_MODELS.anthropic;
  return {
    id: 'anthropic',
    origin,
    needsKey: true,
    suggestedModel,
    async listModels(key, signal) {
      const call = new Call(deps, origin, signal);
      try {
        const models: AiModel[] = [];
        let after: string | undefined;
        for (let page = 0; page < MAX_PAGES; page++) {
          const got = await call.getJson(`${origin}/v1/models?limit=1000${after === undefined ? '' : `&after_id=${encodeURIComponent(after)}`}`, headers(key), 'anthropic');
          if (!got.ok) return { ok: false, error: got.error ?? { kind: 'offline' } };
          const body = obj(got.value);
          for (const m of Array.isArray(body.data) ? body.data : []) {
            const { id, display_name: name } = obj(m);
            // Left out only when the API says so: an absent field keeps the model.
            if (obj(obj(obj(m).capabilities).structured_outputs).supported === false) continue;
            if (typeof id === 'string') models.push({ id, name: typeof name === 'string' && name ? name : id });
          }
          if (body.has_more !== true || typeof body.last_id !== 'string') break;
          after = body.last_id;
        }
        return modelList(models, suggestedModel);
      } finally {
        call.done();
      }
    },
    generate(req: GenerateRequest, key, signal) {
      const body = {
        model: req.model,
        max_tokens: MAX_TOKENS,
        system: req.system,
        messages: [{ role: 'user', content: req.prompt }],
        output_config: { format: { type: 'json_schema', schema: req.schema } },
        stream: true,
      };
      return streamCall(deps, 'anthropic', signal, '/v1/messages', { method: 'POST', headers: headers(key), body: JSON.stringify(body) }, decoder());
    },
  };
}
