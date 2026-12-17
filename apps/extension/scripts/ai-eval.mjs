// Dev only (#34): measures AI scenario generation on real providers. Never run in CI; no test imports it.
// Runs the real `runScenarios` through the real adapters for every endpoint fixture x every kind available for it, and prints
// per case and per kind: kept, dropped by rule, retries, tries per kept scenario, tokens, latency and (OpenRouter) real cost.
//
//   pnpm ai:eval                                   Ollama, qwen3:30b-a3b
//   pnpm ai:eval --runs 2 --label baseline         two runs, saved under that label
//   OPENROUTER_API_KEY="$(cat ~/.config/stubstage/openrouter.key)" pnpm ai:eval --provider openrouter --model openai/gpt-5-mini
//
// Options: --provider ollama|openrouter  --model <id>  --count <slots per case, 3>  --runs <n, 1>  --endpoints users,feed,events
//          --kinds normal,stream  --mix (adds one all-kinds run per endpoint)  --label <name>  --out <dir, .ai/ai-eval of the main checkout>
//          --granularity batch|kind|slot (first calls: all slots / per kind / per slot)
//          --ollama-options '<json>' (merged into Ollama `options`, for experiments)  --max-cost <USD per call of this script, 0.30>
// OpenRouter spend is added to <out>/spend.json; the script refuses to start once that total reaches 4.80 USD (AI_EVAL_SPEND_STOP).
// The key is read from the environment only; it is never printed, and every saved file is scrubbed of it.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createViteServer } from 'vitest/node';
import { compileAll } from './i18n.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Results go to `.ai/ai-eval` of the main checkout (git-ignored), also when run from a worktree.
const MAIN = resolve(execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: APP, encoding: 'utf8' }).trim(), '..');
const { values: opt } = parseArgs({
  options: {
    provider: { type: 'string', default: 'ollama' },
    model: { type: 'string' },
    count: { type: 'string', default: '3' },
    runs: { type: 'string', default: '1' },
    endpoints: { type: 'string' },
    kinds: { type: 'string' },
    mix: { type: 'boolean', default: false },
    label: { type: 'string', default: 'run' },
    out: { type: 'string', default: join(MAIN, '.ai/ai-eval') },
    'ollama-options': { type: 'string' },
    'max-cost': { type: 'string', default: '0.30' },
    granularity: { type: 'string', default: 'batch' },
  },
});
const PROVIDER = opt.provider;
if (PROVIDER !== 'ollama' && PROVIDER !== 'openrouter') throw new Error('--provider must be ollama or openrouter');
const MODEL = opt.model ?? (PROVIDER === 'ollama' ? 'qwen3:30b-a3b' : 'openai/gpt-5-mini');
const KEY = PROVIDER === 'openrouter' ? (process.env.OPENROUTER_API_KEY ?? '').trim() : '';
if (PROVIDER === 'openrouter' && !KEY) throw new Error('OPENROUTER_API_KEY is not set');
const OLLAMA_OPTIONS = opt['ollama-options'] ? JSON.parse(opt['ollama-options']) : undefined;
const MAX_COST = Number(opt['max-cost']);
const SPEND_FILE = join(opt.out, 'spend.json');
const SPEND_STOP = Number(process.env.AI_EVAL_SPEND_STOP ?? '4.80');

/** Everything written or printed goes through here: the key and key-like text never leave. */
const scrub = (s) => {
  let t = KEY ? s.split(KEY).join('scrubbed') : s;
  return t.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'scrubbed-key').replace(/Bearer [^\s"']+/g, 'Bearer scrubbed');
};
const log = (...a) => console.log(scrub(a.join(' ')));

const spendSoFar = () => (existsSync(SPEND_FILE) ? JSON.parse(readFileSync(SPEND_FILE, 'utf8')).total : 0);
if (PROVIDER === 'openrouter' && spendSoFar() >= SPEND_STOP) throw new Error(`OpenRouter spend so far ${spendSoFar().toFixed(4)} >= ${SPEND_STOP}: stopped`);

// TypeScript modules through Vite's SSR loader (no build, no extra dependency). It needs WXT's generated tsconfig.
if (!existsSync(join(APP, '.wxt/tsconfig.json'))) throw new Error('run `pnpm typecheck` (or `wxt prepare` in apps/extension) first');
const server = await createViteServer({ root: APP, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
compileAll(); // the words are compiled assets (shared/text/compiled)
const stop = new AbortController();
process.on('SIGINT', () => stop.abort());
try {
  const core = await server.ssrLoadModule('@stubstage/core/ai-scenarios');
  const { stableJson } = await server.ssrLoadModule('@stubstage/core/ai-payload');
  const { makeAdapters } = await server.ssrLoadModule('/shared/ai/index.ts');
  const { checkText, scenarioWords } = await server.ssrLoadModule('/shared/text/compose.ts');
  const ENDPOINTS = JSON.parse(readFileSync(join(APP, 'shared/ai/fixtures/scenarios/endpoints.json'), 'utf8'));

  // --- Metering fetch: latency, tokens, cost of each call; eval-only body changes (usage accounting, Ollama options) ---
  let meter;
  const meteredFetch = async (url, init) => {
    const t0 = performance.now();
    let body = init?.body;
    if (typeof body === 'string' && init.method === 'POST') {
      const b = JSON.parse(body);
      if (PROVIDER === 'openrouter') b.usage = { include: true };
      if (PROVIDER === 'ollama' && OLLAMA_OPTIONS) b.options = { ...b.options, ...OLLAMA_OPTIONS };
      body = JSON.stringify(b);
    }
    const res = await fetch(url, { ...init, body });
    const m = meter;
    if (!m || !res.body || init?.method !== 'POST') return res;
    m.status = res.status;
    const [a, b] = res.body.tee();
    m.reading = (async () => {
      const reader = b.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const line = (l) => {
        const s = l.startsWith('data:') ? l.slice(5).trim() : l.trim();
        if (!s || s === '[DONE]') return;
        let d;
        try {
          d = JSON.parse(s);
        } catch {
          return;
        }
        if (PROVIDER === 'ollama' && d.error !== undefined) m.streamError = String(d.error).slice(0, 200);
        if (PROVIDER === 'ollama' && d.done) {
          m.inTokens = d.prompt_eval_count;
          m.outTokens = d.eval_count;
          m.doneReason = d.done_reason;
        }
        if (PROVIDER === 'openrouter') {
          if (d.provider) m.upstream = d.provider;
          const fr = d.choices?.[0]?.finish_reason;
          if (fr) m.doneReason = fr;
          if (d.usage) {
            m.inTokens = d.usage.prompt_tokens;
            m.outTokens = d.usage.completion_tokens;
            m.reasoningTokens = d.usage.completion_tokens_details?.reasoning_tokens;
            if (typeof d.usage.cost === 'number') m.cost = d.usage.cost;
          }
          if (d.error) m.streamError = d.error.code ?? 'error';
        }
      };
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ done: true }));
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split('\n');
        buf = parts.pop() ?? '';
        parts.forEach(line);
      }
      line(buf);
      m.ms = Math.round(performance.now() - t0);
    })();
    return new Response(a, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  const adapter = makeAdapters({ fetch: meteredFetch })[PROVIDER];

  // OpenRouter prices, for a cost when `usage.cost` is missing.
  let price;
  if (PROVIDER === 'openrouter') {
    const list = await (await fetch('https://openrouter.ai/api/v1/models')).json();
    const m = list.data.find((x) => x.id === MODEL);
    if (!m) throw new Error(`model ${MODEL} not on OpenRouter`);
    if (!m.supported_parameters?.includes('structured_outputs')) log(`warning: ${MODEL} does not list structured_outputs; the adapter requires it (expect err 404)`);
    price = { in: Number(m.pricing.prompt), out: Number(m.pricing.completion) };
    log(`price ${MODEL}: $${(price.in * 1e6).toFixed(3)}/M in, $${(price.out * 1e6).toFixed(3)}/M out`);
  }

  // --- Cases ---
  const epNames = opt.endpoints ? opt.endpoints.split(',') : Object.keys(ENDPOINTS);
  const onlyKinds = opt.kinds?.split(',');
  const count = Number(opt.count);
  const cases = [];
  for (const ep of epNames) {
    const endpoint = ENDPOINTS[ep];
    const avail = core.KINDS.filter((k) => core.kindAvailable(k, endpoint) && (!onlyKinds || onlyKinds.includes(k)));
    for (const k of avail) cases.push({ ep, kinds: [k], count });
    if (opt.mix && avail.length > 1) cases.push({ ep, kinds: avail, count: avail.length, mix: true });
  }

  // --- Quality heuristics (rough; read the names too) ---
  const schemaOf = (endpoint, status) => endpoint.responses.find((r) => r.status === status)?.schema ?? endpoint.ranges?.find((r) => r.status === Math.floor(status / 100) * 100)?.schema;
  /** missing: does the 2xx body actually lack a field of the schema, or hold an empty one? */
  const reallyMissing = (endpoint, cue) => {
    const s = schemaOf(endpoint, cue.status);
    if (!cue.json || typeof cue.json !== 'object') return false;
    return Object.keys(s.properties).some((f) => !(f in cue.json) || cue.json[f] === '' || cue.json[f] === null || (Array.isArray(cue.json[f]) && cue.json[f].length === 0));
  };
  const quality = (endpoint, pack) => {
    const kept = pack.scenarios;
    const bodies = new Set(kept.map((s) => stableJson(s.mock.sequence.cues)));
    const lower = new Set(core.KINDS.map((k) => k.toLowerCase()));
    const q = { distinct: bodies.size, kept: kept.length, kindLabelNames: kept.filter((s) => lower.has(s.name.toLowerCase())).length, missingOk: 0, missingN: 0, errorOk: 0, errorN: 0, broken: kept.filter((s) => s.breaks).length };
    for (const s of kept) {
      const cue = s.mock.sequence.cues[0];
      if (s.kind === 'missing' && schemaOf(endpoint, cue.status ?? 200)?.properties) {
        q.missingN++;
        if (cue.type === 'response' && cue.status < 300 && reallyMissing(endpoint, cue)) q.missingOk++;
      }
      if (s.kind === 'error') {
        q.errorN++;
        if (cue.type === 'response' && cue.status >= 400) q.errorOk++;
      }
    }
    return q;
  };

  // --- Run ---
  const all = [];
  let spent = 0;
  const started = new Date().toISOString();
  mkdirSync(opt.out, { recursive: true });
  const file = join(opt.out, `${opt.label}-${PROVIDER}-${MODEL.replace(/[^A-Za-z0-9.-]+/g, '_')}-${started.replace(/[:.]/g, '-')}.json`);
  const save = (table) => writeFileSync(file, scrub(JSON.stringify({ label: opt.label, provider: PROVIDER, model: MODEL, granularity: opt.granularity, count, runs: Number(opt.runs), ollamaOptions: OLLAMA_OPTIONS, started, table, cases: all }, null, 2)) + '\n');
  outer: for (let run = 1; run <= Number(opt.runs); run++) {
    for (const c of cases) {
      if (stop.signal.aborted) break outer;
      if (PROVIDER === 'openrouter' && spent >= MAX_COST) {
        log(`stopping: spent ${spent.toFixed(4)} >= --max-cost ${MAX_COST}`);
        break outer;
      }
      const endpoint = ENDPOINTS[c.ep];
      const calls = [];
      const fails = [];
      const onSlot = (st) => {
        if (st.state === 'checking' && st.failure) fails.push({ slot: st.slot, kind: st.kind, try: st.tries - 1, field: st.failure.field, rule: st.failure.rule, message: st.failure.message });
      };
      const ask = async (req) => {
        meter = { ms: 0 };
        calls.push(meter);
        const t0 = performance.now();
        let out = { ok: false, error: 'no result' };
        for await (const e of adapter.generate(req, KEY, stop.signal)) {
          if (e.type === 'result') out = { ok: true, value: e.value };
          if (e.type === 'error') out = { ok: false, error: e.error };
        }
        const m = meter;
        await m.reading;
        delete m.reading;
        m.ms ||= Math.round(performance.now() - t0);
        m.ok = out.ok;
        if (!out.ok) m.error = out.error;
        else m.reply = out.value;
        if (price && m.cost === undefined && m.inTokens !== undefined) m.costEstimated = m.inTokens * price.in + (m.outTokens ?? 0) * price.out;
        spent += m.cost ?? m.costEstimated ?? 0;
        return out;
      };
      const res = await core.runScenarios(
        { endpoint, kinds: c.kinds, count: c.count, model: MODEL, provider: PROVIDER, site: 'eval', apiName: 'eval', payloadText: core.standInPayload(endpoint).text, text: checkText, words: scenarioWords, granularity: opt.granularity },
        { ask, signal: stop.signal, onSlot },
      );
      const p = res.pack;
      const row = {
        run,
        ep: c.ep,
        kinds: c.kinds,
        mix: !!c.mix,
        slots: c.count,
        kept: p.scenarios.map((s) => ({ kind: s.kind, name: s.name, tries: s.tries, broken: s.breaks ? `${s.breaks.field}:${s.breaks.rule}` : undefined, cues: s.mock.sequence.cues })),
        dropped: p.dropped.map((d) => ({ kind: d.kind, name: d.name, field: d.field, rule: d.rule, message: d.message })),
        error: res.error,
        fails,
        calls: calls.map((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'reply'))),
        replies: calls.map((m) => m.reply ?? null),
        quality: quality(endpoint, p),
      };
      all.push(row);
      save();
      const tok = calls.reduce((a, m) => [a[0] + (m.inTokens ?? 0), a[1] + (m.outTokens ?? 0)], [0, 0]);
      const cost = calls.reduce((a, m) => a + (m.cost ?? m.costEstimated ?? 0), 0);
      log(
        `run ${run} ${c.ep} ${c.mix ? 'mix' : c.kinds[0]}: kept ${row.kept.length}/${c.count}, calls ${calls.length}, ${tok[0]}+${tok[1]} tok, ${(calls.reduce((a, m) => a + m.ms, 0) / 1000).toFixed(1)}s` +
          (PROVIDER === 'openrouter' ? `, $${cost.toFixed(5)}` : '') +
          (res.error ? `, ERROR ${JSON.stringify(res.error)}` : '') +
          (fails.length ? `, retried for ${fails.map((f) => `${f.kind}:${f.field}/${f.rule}`).join(' ')}` : '') +
          (row.dropped.length ? `, dropped ${row.dropped.map((d) => `${d.kind}:${d.field}/${d.rule}`).join(' ')}` : '') +
          `\n    kept: ${row.kept.map((s) => `${s.name}${s.broken ? ` [breaks ${s.broken}]` : ''} (t${s.tries})`).join(' | ')}`,
      );
    }
  }

  // --- Summary ---
  const by = new Map();
  const bump = (key, r, slots) => {
    const a = by.get(key) ?? { slots: 0, kept: 0, drops: {}, calls: 0, retries: 0, tries: 0, inTok: 0, outTok: 0, ms: 0, cost: 0, errors: 0, distinct: 0, missingOk: 0, missingN: 0, errorOk: 0, errorN: 0 };
    a.slots += slots;
    a.kept += r.kept.length;
    for (const d of r.dropped) a.drops[`${d.field}/${d.rule}`] = (a.drops[`${d.field}/${d.rule}`] ?? 0) + 1;
    if (r.error) a.drops[`callError:${r.error.kind ?? r.error}`] = (a.drops[`callError:${r.error.kind ?? r.error}`] ?? 0) + slots - r.kept.length - r.dropped.length;
    a.calls += r.calls.length;
    a.retries += Math.max(0, r.calls.length - 1);
    a.tries += r.kept.reduce((x, s) => x + s.tries, 0);
    a.errors += r.error ? 1 : 0;
    for (const m of r.calls) {
      a.inTok += m.inTokens ?? 0;
      a.outTok += m.outTokens ?? 0;
      a.ms += m.ms;
      a.cost += m.cost ?? m.costEstimated ?? 0;
    }
    a.distinct += r.quality.distinct;
    for (const k of ['missingOk', 'missingN', 'errorOk', 'errorN']) a[k] += r.quality[k];
    by.set(key, a);
  };
  for (const r of all) {
    bump(r.mix ? 'mix' : r.kinds[0], r, r.slots);
    bump('TOTAL', r, r.slots);
  }
  const lines = [
    `### ${opt.label} · ${PROVIDER} ${MODEL} · ${opt.granularity} · count ${count} · runs ${opt.runs}${OLLAMA_OPTIONS ? ` · options ${JSON.stringify(OLLAMA_OPTIONS)}` : ''} · ${started}`,
    '',
    '| kind | kept | kept % | drops (field/rule) | calls | retries | tries/kept | in tok | out tok | s | s/kept | $ | $/kept | distinct/kept |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  const order = [...core.KINDS, 'mix', 'TOTAL'];
  for (const k of order) {
    const a = by.get(k);
    if (!a) continue;
    const drops = Object.entries(a.drops).map(([x, n]) => `${x} ${n}`).join(', ') || '-';
    lines.push(`| ${k} | ${a.kept}/${a.slots} | ${Math.round((100 * a.kept) / a.slots)} | ${drops} | ${a.calls} | ${a.retries} | ${a.kept ? (a.tries / a.kept).toFixed(2) : '-'} | ${a.inTok} | ${a.outTok} | ${(a.ms / 1000).toFixed(0)} | ${a.kept ? (a.ms / 1000 / a.kept).toFixed(1) : '-'} | ${a.cost.toFixed(4)} | ${a.kept ? (a.cost / a.kept).toFixed(5) : '-'} | ${a.distinct}/${a.kept} |`);
  }
  const t = by.get('TOTAL');
  if (t) lines.push('', `missing really missing/empty: ${t.missingOk}/${t.missingN} · error is 4xx/5xx: ${t.errorOk}/${t.errorN} · call errors: ${t.errors}`);
  const table = lines.join('\n');
  log('\n' + table);

  save(table);
  log(`saved ${file}`);
  if (PROVIDER === 'openrouter') {
    const prev = existsSync(SPEND_FILE) ? JSON.parse(readFileSync(SPEND_FILE, 'utf8')) : { total: 0, runs: [] };
    prev.total = +(prev.total + spent).toFixed(6);
    prev.runs.push({ label: opt.label, model: MODEL, spent: +spent.toFixed(6), at: started });
    writeFileSync(SPEND_FILE, JSON.stringify(prev, null, 2) + '\n');
    log(`OpenRouter spend this run $${spent.toFixed(4)}, total $${prev.total.toFixed(4)}`);
  }
} finally {
  await server.close();
}
