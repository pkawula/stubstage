import type { SseEvent } from '@stubstage/core';
import { asObject, Call, modelList, streamCall, type Decoder } from './call';
import { streamError } from './errors';
import { AI_ORIGINS, SUGGESTED_MODELS, type AiAdapter, type AiDeps, type AiModel } from './types';

// OpenAI and OpenRouter: both speak Chat Completions with `response_format: json_schema`.

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const headers = (key: string): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${key}` });

/** Reads `choices[0].delta.content` (the structured part); a refusal, a finish other than `stop`, or no finish is `output`. */
function decoder(provider: 'openai' | 'openrouter'): Decoder {
  let text = '';
  let refused = false;
  let finish: unknown;
  let ended = false;
  return {
    push(e: SseEvent) {
      if (e.data === '[DONE]') {
        ended = true;
        return undefined;
      }
      let d: Obj;
      try {
        d = obj(JSON.parse(e.data));
      } catch {
        return undefined;
      }
      if (d.error !== undefined) return streamError(provider, d.error);
      const choice = obj(Array.isArray(d.choices) ? d.choices[0] : undefined);
      const delta = obj(choice.delta);
      if (typeof delta.refusal === 'string' && delta.refusal) refused = true;
      if (typeof choice.finish_reason === 'string') finish = choice.finish_reason;
      if (finish === 'error') return { kind: 'provider' };
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        return text.length;
      }
      const other = [delta.refusal, delta.reasoning, delta.reasoning_content].some((v) => typeof v === 'string' && v !== '');
      return other || (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length > 0) ? 'wrote' : undefined;
    },
    ended: () => ended,
    end() {
      return refused || finish !== 'stop' ? { type: 'error', error: { kind: 'output' } } : asObject(text);
    },
  };
}

/** OpenAI models usable from Chat Completions with structured outputs: text chat models only. */
const OPENAI_IN = /^(gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4)([-.]|$)/;
const OPENAI_OUT = /(audio|realtime|transcribe|tts|search|image|embedding|moderation|instruct|codex|-pro(-|$)|^o1-mini|^o1-preview|^gpt-4o-2024-05-13$|chat-latest)/;
export const openAiUsable = (id: string): boolean => OPENAI_IN.test(id) && !OPENAI_OUT.test(id);

function chat(deps: AiDeps, provider: 'openai' | 'openrouter', path: string, modelsPath: string, suggestedModel: string, pick: (m: Obj) => AiModel | undefined): AiAdapter {
  const origin = AI_ORIGINS[provider];
  return {
    id: provider,
    origin,
    needsKey: true,
    suggestedModel,
    async listModels(key, signal) {
      const call = new Call(deps, origin, signal);
      try {
        const got = await call.getJson(origin + modelsPath, headers(key), provider);
        if (!got.ok) return { ok: false, error: got.error ?? { kind: 'offline' } };
        const data = obj(got.value).data;
        return modelList((Array.isArray(data) ? data : []).flatMap((m) => pick(obj(m)) ?? []), suggestedModel);
      } finally {
        call.done();
      }
    },
    generate(req, key, signal) {
      const body = {
        model: req.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.prompt },
        ],
        response_format: { type: 'json_schema', json_schema: { name: req.schemaName, strict: true, schema: req.schema } },
        stream: true,
        ...(provider === 'openrouter' ? { provider: { require_parameters: true } } : {}),
      };
      return streamCall(deps, provider, signal, path, { method: 'POST', headers: headers(key), body: JSON.stringify(body) }, decoder(provider));
    },
  };
}

export const openai = (deps: AiDeps): AiAdapter =>
  chat(deps, 'openai', '/v1/chat/completions', '/v1/models', SUGGESTED_MODELS.openai, (m) => (typeof m.id === 'string' && openAiUsable(m.id) ? { id: m.id, name: m.id } : undefined));

export function openrouter(deps: AiDeps): AiAdapter {
  const origin = AI_ORIGINS.openrouter;
  const adapter = chat(deps, 'openrouter', '/api/v1/chat/completions', '/api/v1/models?supported_parameters=structured_outputs', SUGGESTED_MODELS.openrouter, (m) =>
    typeof m.id === 'string' && Array.isArray(m.supported_parameters) && m.supported_parameters.includes('structured_outputs') ? { id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id } : undefined,
  );
  return {
    ...adapter,
    /** `GET /api/v1/key`: 200 ok, 401/403 `key`, else the usual mapping. */
    async checkKey(key, signal) {
      const call = new Call(deps, origin, signal);
      try {
        const got = await call.getJson(`${origin}/api/v1/key`, { authorization: `Bearer ${key}` }, 'openrouter');
        return got.ok ? { ok: true } : { ok: false, error: got.error ?? { kind: 'offline' } };
      } finally {
        call.done();
      }
    },
  };
}
