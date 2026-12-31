import type { SseEvent } from '@stubstage/core';
import { asObject, Call, modelList, streamCall, type Decoder } from './call';
import { streamError } from './errors';
import { AI_ORIGINS, SUGGESTED_MODELS, type AiAdapter, type AiDeps, type AiModel, type GenerateRequest } from './types';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const MAX_PAGES = 10;
const MAX_TOKENS = 16_000;

const headers = (key: string): Record<string, string> => ({
  'content-type': 'application/json',
  'x-api-key': key,
  'anthropic-version': '2023-06-01',
  'anthropic-dangerous-direct-browser-access': 'true',
});

/** Reads the forced tool's input only (`input_json_delta` of the tool block named `schemaName`); text blocks are ignored. */
function decoder(schemaName: string): Decoder {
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
        const b = obj(d.content_block);
        if (b.type === 'tool_use' && b.name === schemaName && block === -1) block = Number(d.index);
      } else if (d.type === 'content_block_delta') {
        const delta = obj(d.delta);
        if (Number(d.index) === block && delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          json += delta.partial_json;
          return json.length;
        }
        // Thinking and text are not the answer, but the model is writing.
        if (delta.partial_json || delta.text || delta.thinking) return 'wrote';
      } else if (d.type === 'message_delta') stop = obj(d.delta).stop_reason;
      else if (d.type === 'message_stop') ended = true;
      return undefined;
    },
    ended: () => ended,
    end() {
      if (!ended || block === -1 || (stop !== 'tool_use' && stop !== 'end_turn' && stop !== 'stop_sequence')) return { type: 'error', error: { kind: 'output' } };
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
        tools: [{ name: req.schemaName, description: 'Return the answer. Call this exactly once.', input_schema: req.schema, eager_input_streaming: true }],
        tool_choice: { type: 'tool', name: req.schemaName },
        stream: true,
      };
      return streamCall(deps, 'anthropic', signal, '/v1/messages', { method: 'POST', headers: headers(key), body: JSON.stringify(body) }, decoder(req.schemaName));
    },
  };
}
