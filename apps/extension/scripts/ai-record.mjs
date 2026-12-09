// Dev only (#30 AC-3, AC-20): records real provider answers as test fixtures. Never run in CI; no test imports it.
// Usage: ANTHROPIC_API_KEY=… OPENAI_API_KEY=… OPENROUTER_API_KEY=… pnpm ai:record
// Providers without a key in the environment are skipped. Ollama (#32) needs no key: it is recorded when it answers on
// http://localhost:11434 (model: AI_RECORD_OLLAMA_MODEL, else qwen3:30b-a3b when pulled, else the first one), else skipped. Each fixture is written with `source: recorded`, only a few
// headers kept, and the body scrubbed of keys, account and org ids; a fixture that still holds one is not written.
// Fixtures for answers that cannot be asked for on demand (no credit, rate limit, 5xx, refusal, mid-stream error) are
// listed at the end: they stay `source: docs` (AC-20 lists them for the user). 403 has no fixture: tests derive it from the
// recorded err-401 with the status changed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '../shared/ai/fixtures');
const ORIGIN = { anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com', openrouter: 'https://openrouter.ai' };
const ENV = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
const OLLAMA = 'http://localhost:11434';
const MODEL = { ollama: process.env.AI_RECORD_OLLAMA_MODEL, anthropic: process.env.AI_RECORD_ANTHROPIC_MODEL ?? 'claude-sonnet-5-5', openai: process.env.AI_RECORD_OPENAI_MODEL ?? 'gpt-5-mini', openrouter: process.env.AI_RECORD_OPENROUTER_MODEL ?? 'openai/gpt-5-mini' };
// A real OpenRouter model without `structured_outputs`: with `require_parameters` it has no endpoint -> 404 (err-404).
const NO_STRUCTURED = process.env.AI_RECORD_OPENROUTER_NO_SO_MODEL ?? 'openai/gpt-3.5-turbo-instruct';
const KEEP = /^(content-type|retry-after|anthropic-ratelimit-[a-z-]+-reset|x-ratelimit-reset(-[a-z]+)?)$/i;
const FORBIDDEN = ['sk-', 'Bearer ', 'x-api-key', 'openai-organization', 'org-', 'user_id', 'anthropic-organization-id', '/Users/', '/home/', 'C:\\'];
const ONLY = process.env.AI_RECORD_ONLY?.split(',').map((s) => s.trim());

// The same answer the contract tests expect (ai.test.ts ANSWER), and the same schema shape.
const ANSWER = '{"mocks":[{"path":"/users","status":200}]}';
const SCHEMA = {
  type: 'object',
  properties: { mocks: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, status: { type: 'integer' } }, required: ['path', 'status'], additionalProperties: false } } },
  required: ['mocks'],
  additionalProperties: false,
};
const SYSTEM = 'You write API mocks. Follow the instructions exactly.';
const PROMPT = `Return exactly this JSON and nothing else: ${ANSWER}`;

const anthropicHeaders = (key) => ({ 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' });
const bearer = (key) => ({ 'content-type': 'application/json', authorization: `Bearer ${key}` });
const chatBody = (model, extra = {}) => ({
  model,
  messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: PROMPT }],
  response_format: { type: 'json_schema', json_schema: { name: 'mock_list', strict: true, schema: SCHEMA } },
  stream: true,
  ...extra,
});
const anthropicBody = (model, tools = true) => ({
  model,
  max_tokens: 1024,
  system: SYSTEM,
  messages: [{ role: 'user', content: PROMPT }],
  ...(tools ? { tools: [{ name: 'mock_list', description: 'Return the answer. Call this exactly once.', input_schema: SCHEMA }], tool_choice: { type: 'tool', name: 'mock_list' } } : {}),
  stream: true,
});

/** [file name, path, init (key) => RequestInit, use a wrong key] */
const SCENARIOS = {
  anthropic: [
    ['stream-ok', '/v1/messages', (k) => ({ method: 'POST', headers: anthropicHeaders(k), body: JSON.stringify(anthropicBody(MODEL.anthropic)) })],
    ['stream-text-only', '/v1/messages', (k) => ({ method: 'POST', headers: anthropicHeaders(k), body: JSON.stringify(anthropicBody(MODEL.anthropic, false)) })],
    ['models-1', '/v1/models?limit=2', (k) => ({ method: 'GET', headers: anthropicHeaders(k) })],
    ['models-2', (prev) => `/v1/models?limit=2&after_id=${encodeURIComponent(JSON.parse(prev['models-1']).last_id)}`, (k) => ({ method: 'GET', headers: anthropicHeaders(k) })],
    ['err-401', '/v1/messages', (k) => ({ method: 'POST', headers: anthropicHeaders(k), body: JSON.stringify(anthropicBody(MODEL.anthropic)) }), true],
    ['err-404', '/v1/messages', (k) => ({ method: 'POST', headers: anthropicHeaders(k), body: JSON.stringify(anthropicBody('claude-removed-model')) })],
  ],
  openai: [
    ['stream-ok', '/v1/chat/completions', (k) => ({ method: 'POST', headers: bearer(k), body: JSON.stringify(chatBody(MODEL.openai)) })],
    ['models', '/v1/models', (k) => ({ method: 'GET', headers: bearer(k) })],
    ['err-401', '/v1/chat/completions', (k) => ({ method: 'POST', headers: bearer(k), body: JSON.stringify(chatBody(MODEL.openai)) }), true],
    ['err-404', '/v1/chat/completions', (k) => ({ method: 'POST', headers: bearer(k), body: JSON.stringify(chatBody('gpt-removed')) })],
  ],
  openrouter: [
    ['stream-ok', '/api/v1/chat/completions', (k) => ({ method: 'POST', headers: bearer(k), body: JSON.stringify(chatBody(MODEL.openrouter, { provider: { require_parameters: true } })) })],
    ['models', '/api/v1/models', (k) => ({ method: 'GET', headers: bearer(k) })],
    ['key-ok', '/api/v1/key', (k) => ({ method: 'GET', headers: bearer(k) })],
    ['err-401', '/api/v1/key', (k) => ({ method: 'GET', headers: bearer(k) }), true],
    ['err-400-model', '/api/v1/chat/completions', (k) => ({ method: 'POST', headers: bearer(k), body: JSON.stringify(chatBody('removed/model', { provider: { require_parameters: true } })) })],
    ['err-404', '/api/v1/chat/completions', (k) => ({ method: 'POST', headers: bearer(k), body: JSON.stringify(chatBody(NO_STRUCTURED, { provider: { require_parameters: true } })) })],
  ],
};
// Ollama: native /api/chat, schema as `format`, NDJSON; no key, no auth header.
const ollamaBody = (model) => ({ model, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: PROMPT }], format: SCHEMA, think: false, stream: true });
const json = { 'content-type': 'application/json' };
const OLLAMA_SCENARIOS = [
  ['tags', '/api/tags', () => ({ method: 'GET' })],
  ['stream-ok', '/api/chat', (m) => ({ method: 'POST', headers: json, body: JSON.stringify(ollamaBody(m)) })],
  ['err-404', '/api/chat', () => ({ method: 'POST', headers: json, body: JSON.stringify(ollamaBody('removed-model')) })],
];
const NOT_ON_DEMAND = {
  ollama: ['stream-thinking', 'stream-length', 'stream-error', 'tags-no-preferred', 'tags-empty', 'err-403 (needs a wrong OLLAMA_ORIGINS)', 'err-500'],
  anthropic: ['stream-refusal', 'stream-error', 'err-credit', 'err-429', 'err-429-reset', 'err-529', 'err-500'],
  openai: ['stream-refusal', 'err-quota', 'err-429', 'err-429-reset', 'err-500', 'err-503'],
  openrouter: ['stream-refusal', 'stream-error', 'err-402', 'err-429', 'err-429-reset', 'err-502'],
};

function scrub(text, key) {
  let t = key ? text.split(key).join('scrubbed') : text;
  t = t.replace(/sk-[A-Za-z0-9_-]+/g, 'scrubbed-key').replace(/Bearer /g, 'Bearer-scrubbed ').replace(/x-api-key/gi, 'api key');
  t = t.replace(/org-[A-Za-z0-9]+/g, 'scrubbed-org').replace(/"(user_id|organization|organization_id|org_id|account_id|account)"\s*:\s*"[^"]*"/g, '"scrubbed":"scrubbed"');
  return t.replace(/(\/Users\/|\/home\/)[^\s"',]*/g, 'scrubbed-path').replace(/[A-Za-z]:\\\\[^\s"',]*/g, 'scrubbed-path');
}

/** Ollama: no key. Skipped when it does not answer. */
async function recordOllama() {
  let tags;
  try {
    tags = await (await fetch(`${OLLAMA}/api/tags`, { redirect: 'error', signal: AbortSignal.timeout(3000) })).json();
  } catch {
    console.log(`ollama: skipped (not answering on ${OLLAMA})`);
    return;
  }
  const names = (tags.models ?? []).map((m) => m.name);
  const model = MODEL.ollama ?? (names.includes('qwen3:30b-a3b') ? 'qwen3:30b-a3b' : names[0]);
  if (!model) {
    console.log('ollama: skipped (no model pulled)');
    return;
  }
  mkdirSync(join(DIR, 'ollama'), { recursive: true });
  for (const [name, path, init] of OLLAMA_SCENARIOS) {
    if (ONLY && !ONLY.includes(name)) continue;
    const res = await fetch(OLLAMA + path, { ...init(model), redirect: 'error' });
    const body = await res.text();
    const headers = [...res.headers].filter(([h]) => KEEP.test(h)).map(([h, v]) => `${h}: ${v}`);
    const text = scrub(['source: recorded', `doc: recorded ${new Date().toISOString().slice(0, 10)} ${init(model).method} ${path}`, `status: ${res.status}`, ...headers, '---', body].join('\n'), '');
    const bad = FORBIDDEN.filter((f) => text.includes(f));
    if (bad.length) {
      console.error(`ollama/${name}: not written, still holds ${bad.join(', ')}`);
      continue;
    }
    writeFileSync(join(DIR, 'ollama', `${name}.http`), text);
    console.log(`ollama/${name}: ${res.status}`);
  }
  console.log(`ollama: cannot be asked for on demand, still docs unless seen: ${NOT_ON_DEMAND.ollama.join(', ')}`);
}

async function record(provider, key) {
  const prev = {};
  for (const [name, path, init, wrongKey] of SCENARIOS[provider]) {
    if (ONLY && !ONLY.includes(name)) continue;
    const url = ORIGIN[provider] + (typeof path === 'function' ? path(prev) : path);
    const used = wrongKey ? 'invalid-key-for-recording' : key;
    const res = await fetch(url, { ...init(used), redirect: 'error' });
    const body = await res.text();
    prev[name] = body;
    const headers = [...res.headers].filter(([h]) => KEEP.test(h)).map(([h, v]) => `${h}: ${v}`);
    const text = scrub(['source: recorded', `doc: recorded ${new Date().toISOString().slice(0, 10)} ${init(used).method} ${new URL(url).pathname}`, `status: ${res.status}`, ...headers, '---', body].join('\n'), key);
    const bad = FORBIDDEN.filter((f) => text.includes(f));
    if (bad.length) {
      console.error(`${provider}/${name}: not written, still holds ${bad.join(', ')}`);
      continue;
    }
    mkdirSync(join(DIR, provider), { recursive: true });
    writeFileSync(join(DIR, provider, `${name}.http`), text);
    console.log(`${provider}/${name}: ${res.status}`);
  }
}

await recordOllama();
for (const provider of Object.keys(ORIGIN)) {
  const key = process.env[ENV[provider]]?.trim();
  if (!key) {
    console.log(`${provider}: skipped (no ${ENV[provider]})`);
    continue;
  }
  await record(provider, key);
  console.log(`${provider}: cannot be asked for on demand, still docs unless seen: ${NOT_ON_DEMAND[provider].join(', ')}`);
}
