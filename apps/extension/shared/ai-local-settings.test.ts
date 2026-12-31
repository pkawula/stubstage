import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { AI_HOSTS, makeAdapters, type LanguageModelApi } from './ai';
import { hostFor, chromeAvailability, chromeState, detectOs, methodsFor, ollamaHelp, ollamaState, ownOrigin, PULL_COMMAND, startCommand, startDownload, stepsFor, troubleFor } from './ai-local-view';
import { serveAiPort, type AiPort, type AiPortDeps } from './ai-port';
import { afterAccess, connectionOf, errorText, modelView, parsePrefs, withModel, withProvider } from './ai-settings-view';
import { manifestFor } from './manifest';
import { text as ui } from './text/text';
import { aiErrors } from './text/compose';
import { AI_ORIGINS, hostOf, isAiHost, siteGrants, type AiProviderId } from './ai/types';

// #32b: settings for Ollama and Chrome's built-in model (AC-6..13). No test calls Ollama or the network.
const t = ui.ai;
const here = dirname(fileURLToPath(import.meta.url));
const tags = (name: string) => {
  const text = readFileSync(join(here, 'ai/fixtures/ollama', `${name}.http`), 'utf8');
  return text.slice(text.indexOf('\n---\n') + 5);
};
const ID = 'ext-id';
const OWN = { id: ID, url: `chrome-extension://${ID}/sidepanel.html` };
const tick = () => new Promise((r) => setTimeout(r, 0));

function port() {
  const onMessage: ((m: unknown) => void)[] = [];
  const posted: unknown[] = [];
  let open = true;
  const p: AiPort = {
    name: 'stubstage:ai',
    sender: OWN,
    postMessage: (m) => void posted.push(structuredClone(m)),
    disconnect: () => void (open = false),
    onMessage: { addListener: (cb) => void onMessage.push(cb) },
    onDisconnect: { addListener: () => {} },
  };
  return { p, posted, send: (m: unknown) => onMessage.forEach((cb) => cb(m)), get open() { return open; } };
}
function deps(opts: { fetch?: typeof fetch; languageModel?: LanguageModelApi; chosen?: AiProviderId } = {}) {
  const fetch = vi.fn(opts.fetch ?? (async () => new Response(tags('tags'), { status: 200 }))) as unknown as typeof globalThis.fetch;
  const keys = { getKey: vi.fn(async () => ({ ok: true as const, value: undefined as string | undefined })), status: vi.fn(async () => ({ ok: true as const, value: { providers: [], locked: false } })) };
  const hasAccess = vi.fn(async () => false);
  const d: AiPortDeps = { id: ID, base: `chrome-extension://${ID}/`, adapters: makeAdapters({ fetch, ...(opts.languageModel ? { languageModel: opts.languageModel } : {}) }), keys, hasAccess, chosen: async () => opts.chosen ?? 'ollama', keepAlive: () => {} };
  return { d, fetch, keys, hasAccess };
}
const chromeApi = (a: 'unavailable' | 'downloadable' | 'downloading' | 'available', create?: LanguageModelApi['create']): LanguageModelApi => ({
  availability: async () => a,
  create: create ?? (async () => ({ promptStreaming: () => new ReadableStream<string>({ start: (c) => (c.enqueue('{"a":1}'), c.close()) }), destroy: () => {} })),
});

describe('#32 AC-6: the Chrome model option follows availability()', () => {
  it('no LanguageModel, a throwing one, or unavailable: hidden, no error', async () => {
    expect(await chromeAvailability(undefined)).toBeUndefined();
    expect(await chromeAvailability({ availability: async () => Promise.reject(new Error('x')) } as unknown as LanguageModelApi)).toBeUndefined();
    expect(chromeState(undefined)).toBe('hidden');
    expect(chromeState(await chromeAvailability(chromeApi('unavailable')))).toBe('hidden');
  });
  it('available: ready, one fixed model (no picker): the list has exactly one model', async () => {
    expect(chromeState('available')).toBe('ready');
    const { d } = deps({ languageModel: chromeApi('available'), chosen: 'chrome' });
    const r = port();
    serveAiPort(r.p, d);
    r.send({ type: 'models', provider: 'chrome' });
    await vi.waitFor(() => expect(r.open).toBe(false));
    expect(r.posted).toEqual([{ type: 'models', models: [{ id: 'chrome-built-in', name: 'chrome-built-in' }], preselected: 'chrome-built-in' }]);
  });
  it('D-9: needing the download is told apart from an unusable browser', async () => {
    for (const [a, kind] of [['downloadable', 'download'], ['downloading', 'download'], ['unavailable', 'model']] as const) {
      const r = await makeAdapters({ fetch, languageModel: chromeApi(a) }).chrome.listModels('', new AbortController().signal);
      expect(r, a).toEqual({ ok: false, error: { kind } });
    }
    expect(errorText({ kind: 'download' }, 'Chrome').text).toBe(aiErrors.download('Chrome').text);
  });
});

describe('#32 AC-7: download from the click, with progress', () => {
  it('downloadable / downloading: shown as needs download / downloading', () => {
    expect(chromeState('downloadable')).toBe('needsDownload');
    expect(chromeState('downloading')).toBe('downloading');
  });
  it('create runs synchronously from the call (nothing awaited first), progress comes from downloadprogress, then ready', async () => {
    const bus = new EventTarget();
    let monitorSeen = false;
    const destroyed = vi.fn();
    const create = vi.fn((o?: { monitor?: (m: EventTarget) => void }) => {
      o?.monitor?.(bus);
      monitorSeen = true;
      return Promise.resolve({ promptStreaming: () => new ReadableStream<string>(), destroy: destroyed });
    });
    const seen: number[] = [];
    const done = startDownload({ availability: async () => 'downloadable', create } as unknown as LanguageModelApi, (f) => seen.push(f));
    expect(create).toHaveBeenCalledTimes(1);
    expect(monitorSeen).toBe(true);
    for (const loaded of [0.25, 2, -1, 'x']) bus.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
    expect(seen).toEqual([0.25, 1, 0]);
    expect(await done).toBe('ready');
    expect(destroyed).toHaveBeenCalled();
  });
  it('a failed download (rejected or thrown) is failed, never a rejection', async () => {
    expect(await startDownload({ availability: async () => 'downloadable', create: () => Promise.reject(new Error('x')) } as unknown as LanguageModelApi, () => {})).toBe('failed');
    expect(await startDownload({ availability: async () => 'downloadable', create: () => { throw new Error('x'); } } as unknown as LanguageModelApi, () => {})).toBe('failed');
  });
  it('the download is started from the side panel screen only: the worker adapter never calls create for a list', async () => {
    const create = vi.fn(chromeApi('downloadable').create);
    await makeAdapters({ fetch, languageModel: { ...chromeApi('downloadable'), create } }).chrome.listModels('', new AbortController().signal);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('#32 AC-8: no key, no passphrase, no grant for local providers', () => {
  it.each(['ollama', 'chrome'] as const)('%s: models and generate never read the key store or the host grant, never noKey / locked / noAccess', async (provider) => {
    const { d, keys, hasAccess } = deps({ languageModel: chromeApi('available'), chosen: provider });
    for (const ask of [{ type: 'models', provider }, { type: 'generate', provider, request: { model: 'm', system: '', prompt: 'p', schema: { type: 'object' }, schemaName: 's' } }]) {
      const r = port();
      serveAiPort(r.p, d);
      r.send(ask);
      await vi.waitFor(() => expect(r.open).toBe(false));
      expect(JSON.stringify(r.posted)).not.toMatch(/noKey|locked|noAccess/);
    }
    expect(keys.getKey).not.toHaveBeenCalled();
    expect(keys.status).not.toHaveBeenCalled();
    expect(hasAccess).not.toHaveBeenCalled();
  });
  it.each(['ollama', 'chrome'] as const)('%s not chosen: refused with noAccess before anything is read or fetched', async (provider) => {
    const { d, fetch, keys, hasAccess } = deps({ languageModel: chromeApi('available'), chosen: provider === 'ollama' ? 'chrome' : 'ollama' });
    const r = port();
    serveAiPort(r.p, d);
    r.send({ type: 'models', provider });
    await vi.waitFor(() => expect(r.open).toBe(false));
    expect(r.posted).toEqual([{ type: 'error', error: { kind: 'noAccess' } }]);
    expect(fetch).not.toHaveBeenCalled();
    expect(keys.getKey).not.toHaveBeenCalled();
    expect(hasAccess).not.toHaveBeenCalled();
  });
  it('the AiHome row of a local provider is ready with no key and no grant', () => {
    const none = { providers: [], locked: true, hasVault: true };
    expect(connectionOf(none, 'ollama', false)).toBe('ready');
    expect(connectionOf(none, 'chrome', false)).toBe('ready');
    expect(connectionOf(none, 'openai', true)).toBe('needsKey');
  });
  it('choosing it makes it the only active provider; remote picks and keys stay', () => {
    const p = withProvider(withModel({ provider: 'openai', models: { openai: 'gpt-5' } }, 'ollama', 'qwen3:30b-a3b'), 'chrome');
    expect(p).toEqual({ provider: 'chrome', models: { openai: 'gpt-5', ollama: 'qwen3:30b-a3b' } });
    expect(parsePrefs(p)).toEqual(p);
    expect(afterAccess).toBeTypeOf('function');
  });
});

describe('#32 AC-9: Ollama models are offered, the pick is remembered per provider', () => {
  const list = async () => {
    const r = port();
    serveAiPort(r.p, deps().d);
    r.send({ type: 'models', provider: 'ollama' });
    await vi.waitFor(() => expect(r.open).toBe(false));
    return r.posted[0] as { type: 'models'; models: { id: string; name: string }[]; preselected?: string };
  };
  it('models come from /api/tags through the port, qwen3:30b-a3b preselected when listed', async () => {
    const got = await list();
    expect(got.type).toBe('models');
    expect(got.models.length).toBeGreaterThan(0);
    expect(got.preselected).toBe('qwen3:30b-a3b');
  });
  it('kept on reopen; kept and marked unavailable when missing', async () => {
    const got = await list();
    const ok = { ok: true as const, models: got.models, preselected: got.preselected! };
    expect(modelView('ollama', got.models[0]!.id, ok)).toMatchObject({ selected: got.models[0]!.id, unavailable: false });
    const gone = modelView('ollama', 'llama-gone:1b', ok);
    expect(gone).toMatchObject({ selected: 'llama-gone:1b', unavailable: true });
    expect(gone.options.at(-1)!.label).toContain(t.unavailable);
    expect(modelView('ollama', undefined, ok).selected).toBe('qwen3:30b-a3b');
  });
});

describe('#32 AC-10 / AC-11: help with the exact commands', () => {
  const off = { ok: false as const, error: { kind: 'offline' as const } };
  it('offline and refused are told apart; the run-yourself command has the origin (Chrome id, Firefox uuid)', () => {
    expect(ollamaHelp(off)).toBe('offline');
    expect(ollamaHelp({ ok: false, error: { kind: 'noAccess', status: 403 } })).toBe('blocked');
    expect(ollamaState(off)).toBe('offline');
    expect(ollamaState({ ok: false, error: { kind: 'noAccess' } })).toBe('blocked');
    expect(startCommand(ownOrigin(() => 'chrome-extension://lcbebgocohhmkefplkbcjjfaghdekncp/'))).toBe('OLLAMA_ORIGINS="chrome-extension://lcbebgocohhmkefplkbcjjfaghdekncp" ollama serve');
    expect(startCommand(ownOrigin(() => 'moz-extension://8f1c2d3e-aaaa-bbbb-cccc-0123456789ab/'))).toBe('OLLAMA_ORIGINS="moz-extension://8f1c2d3e-aaaa-bbbb-cccc-0123456789ab" ollama serve');
  });
  it('Check again: a later good list hides the help', () => {
    expect(ollamaHelp({ ok: true, models: [{ id: 'a', name: 'a' }] })).toBeUndefined();
    expect(ollamaHelp('loading')).toBeUndefined();
    expect(ollamaState({ ok: true, models: [{ id: 'a', name: 'a' }] })).toBe('ready');
  });
  it('reachable, no models: pull help with `ollama pull qwen3:30b-a3b`; after a pull the model is listed and preselected', async () => {
    const empty = await makeAdapters({ fetch: async () => new Response(tags('tags-empty'), { status: 200 }) }).ollama.listModels('', new AbortController().signal);
    expect(empty).toEqual({ ok: true, models: [] });
    expect(ollamaHelp(empty)).toBe('pull');
    expect(ollamaState(empty)).toBe('noModel');
    expect(PULL_COMMAND).toBe('ollama pull qwen3:30b-a3b');
    const pulled = await makeAdapters({ fetch: async () => new Response(tags('tags'), { status: 200 }) }).ollama.listModels('', new AbortController().signal);
    expect(ollamaHelp(pulled)).toBeUndefined();
    expect(pulled).toMatchObject({ ok: true, preselected: 'qwen3:30b-a3b' });
  });
  it('other errors (model, provider) show their error box, not the start help', () => {
    expect(ollamaHelp({ ok: false, error: { kind: 'provider', status: 500 } })).toBeUndefined();
    expect(ollamaState({ ok: false, error: { kind: 'provider', status: 500 } })).toBe('error');
  });
});

describe('#32 AC-12: error words come from en.ts only, Ollama offline is not "you are offline"', () => {
  it('every error kind for a local provider is our text; the provider text never appears', () => {
    for (const kind of ['offline', 'noAccess', 'model', 'output', 'provider', 'download', 'addressInvalid'] as const) {
      const { title, text } = errorText({ kind, status: 500 }, 'Ollama', true);
      expect(title + text).not.toMatch(/SENTINEL/);
    }
    const off = errorText({ kind: 'offline' }, 'Ollama', true);
    expect(off).toEqual(aiErrors.localOffline('Ollama'));
    expect(off.title).toBe('Ollama is not reachable.');
    expect(JSON.stringify(off)).not.toMatch(/connection|offline/i);
    expect(errorText({ kind: 'noAccess' }, 'Ollama', true)).toEqual(aiErrors.localNoAccess('Ollama'));
    expect(errorText({ kind: 'noAccess' }, 'Ollama', true).title).toBe('Something answers at this address but refuses Stubstage.');
    expect(errorText({ kind: 'noAccess' }, 'OpenAI')).toEqual(aiErrors.noAccess('OpenAI'));
    expect(errorText({ kind: 'addressInvalid' }, 'Ollama', true)).toEqual(aiErrors.addressInvalid('Ollama'));
    expect(errorText({ kind: 'offline' }, 'OpenAI')).toEqual(aiErrors.offline('OpenAI'));
  });
});

describe('#32 AC-20: status texts', () => {
  it('offline and noAccess read as the spec says', () => {
    expect(t.local.ollamaState.offline).toBe('Ollama is not running at this address');
    expect(t.local.ollamaState.blocked).toBe('Something answers at this address but refuses Stubstage');
  });
});

describe('#32 AC-13: no localhost grant, no permissions.request', () => {
  for (const browser of ['chrome', 'firefox'])
    for (const mode of ['production', 'e2e'])
      it(`${browser} ${mode}: no localhost:11434 pattern in either host list; the remote origins are unchanged`, () => {
        const m = manifestFor({ mode, browser }) as { host_permissions?: string[]; optional_host_permissions: string[] };
        for (const h of [...(m.host_permissions ?? []), ...m.optional_host_permissions]) expect(h).not.toMatch(/localhost:11434|11434/);
        expect(m.optional_host_permissions.filter((h) => h.includes('localhost'))).toEqual([]);
        expect(AI_HOSTS).toEqual(Object.values(AI_ORIGINS).map((o) => `${o}/*`));
      });
  it('Ollama is not an AI host and has no host pattern; site grants (http://localhost/*) are untouched', () => {
    expect(isAiHost('http://localhost:11434/*')).toBe(false);
    expect(siteGrants(['http://localhost/*', hostOf('openai')])).toEqual(['http://localhost/*']);
    expect(Object.keys(AI_ORIGINS)).not.toContain('ollama');
  });
  it('the port asks for no permission for Ollama and Chrome: hasAccess (permissions.contains) is not called', async () => {
    const { d, hasAccess } = deps({ languageModel: chromeApi('available') });
    for (const provider of ['ollama', 'chrome']) {
      const r = port();
      serveAiPort(r.p, d);
      r.send({ type: 'models', provider });
      await vi.waitFor(() => expect(r.open).toBe(false));
    }
    await tick();
    expect(hasAccess).not.toHaveBeenCalled();
  });
  it('the AiLocal screen source never calls permissions.request or reads a key', () => {
    const src = readFileSync(join(here, '../entrypoints/sidepanel/AiLocal.tsx'), 'utf8');
    expect(src).not.toMatch(/permissions|requestAccess|keyStore|getKey/);
  });
});

describe('#32 fix: per-OS setup, address, troubleshooting', () => {
  const O = 'chrome-extension://abc';
  it('detectOs: userAgentData first, then platform', () => {
    expect(detectOs({ userAgentData: { platform: 'macOS' }, platform: 'Win32' })).toBe('mac');
    expect(detectOs({ platform: 'MacIntel' })).toBe('mac');
    expect(detectOs({ platform: 'Win32' })).toBe('windows');
    expect(detectOs({ userAgentData: { platform: 'Linux' } })).toBe('linux');
    expect(detectOs({ platform: 'Linux x86_64' })).toBe('linux');
    expect(detectOs({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe('linux');
    expect(detectOs({ platform: 'iPhone' })).toBe('other');
    expect(detectOs({})).toBe('other');
  });
  it('the user own system first; unknown: by hand first', () => {
    expect(methodsFor('windows')).toEqual(['windows', 'mac', 'linux', 'manual']);
    expect(methodsFor('mac')[0]).toBe('mac');
    expect(methodsFor('other')).toEqual(['manual', 'mac', 'windows', 'linux']);
  });
  it('command texts carry the real origin (Chrome and Firefox)', () => {
    const cmds = (m: Parameters<typeof stepsFor>[0], o = O, a?: string) => stepsFor(m, o, a).flatMap((s) => (s.command ? [s.command] : []));
    expect(cmds('mac')).toEqual([`launchctl setenv OLLAMA_ORIGINS "${O}"`]);
    expect(cmds('windows')).toEqual(['OLLAMA_ORIGINS', O]);
    expect(cmds('linux')).toEqual(['sudo systemctl edit ollama.service', `[Service]\nEnvironment="OLLAMA_ORIGINS=${O}"`, 'sudo systemctl daemon-reload && sudo systemctl restart ollama']);
    expect(cmds('manual')).toEqual([`OLLAMA_ORIGINS="${O}" ollama serve`]);
    expect(stepsFor('manual', O, undefined, 'windows').flatMap((s) => (s.command ? [s.command] : []))).toEqual([`$env:OLLAMA_ORIGINS="${O}"; ollama serve`, `set "OLLAMA_ORIGINS=${O}" && ollama serve`]);
    expect(stepsFor('manual', O, undefined, 'mac').map((s) => s.id)).toEqual(['manQuit', 'manRun']);
    expect(cmds('mac', 'moz-extension://u-u-i-d')[0]).toContain('moz-extension://u-u-i-d');
  });
  it('a non-default address adds OLLAMA_HOST everywhere', () => {
    const A = 'http://localhost:12345';
    expect(stepsFor('mac', O, A).map((s) => s.command)).toContain('launchctl setenv OLLAMA_HOST "127.0.0.1:12345"');
    expect(stepsFor('windows', O, A).map((s) => s.command)).toEqual(expect.arrayContaining(['OLLAMA_HOST', '127.0.0.1:12345']));
    expect(stepsFor('linux', O, A)[1]!.command).toBe(`[Service]\nEnvironment="OLLAMA_ORIGINS=${O}"\nEnvironment="OLLAMA_HOST=127.0.0.1:12345"`);
    expect(startCommand(O, A)).toBe(`OLLAMA_HOST=127.0.0.1:12345 OLLAMA_ORIGINS="${O}" ollama serve`);
    expect(startCommand(O, A, 'powershell')).toBe(`$env:OLLAMA_HOST="127.0.0.1:12345"; $env:OLLAMA_ORIGINS="${O}"; ollama serve`);
    expect(startCommand(O, A, 'cmd')).toBe(`set "OLLAMA_HOST=127.0.0.1:12345" && set "OLLAMA_ORIGINS=${O}" && ollama serve`);
    expect(hostFor('http://127.0.0.1:11434')).toBeUndefined();
    expect(stepsFor('mac', O, 'http://127.0.0.1:11434').map((s) => s.id)).not.toContain('macHost');
    expect(startCommand(O, 'http://[::1]:99')).toBe(`OLLAMA_HOST=[::1]:99 OLLAMA_ORIGINS="${O}" ollama serve`);
  });
  it('troubleshooting: the user system first, with stop commands, start again and pull', () => {
    const t1 = troubleFor('windows', O);
    expect(t1.map((x) => x.id)).toEqual(['offline', 'blocked', 'inUse', 'addressBad', 'port', 'origin', 'models']);
    expect(t1.map((x) => t.local.troubleHeadings[x.id])).toEqual(['Not running', 'Not allowed', t.local.troubleHeadings.inUse, 'Address invalid: fix or Reset', t.local.troubleHeadings.port, t.local.troubleHeadings.origin, t.local.troubleHeadings.models]);
    expect(t1[2]!.items.flatMap((i) => (i.command ? [i.command] : []))).toEqual(['taskkill /IM "ollama app.exe" /F', 'taskkill /IM ollama.exe /F', 'pkill -x Ollama; pkill -x ollama', 'sudo systemctl stop ollama', `$env:OLLAMA_ORIGINS="${O}"; ollama serve`, `set "OLLAMA_ORIGINS=${O}" && ollama serve`]);
    expect(troubleFor('mac', O)[2]!.items.at(-1)!.command).toBe(`OLLAMA_ORIGINS="${O}" ollama serve`);
    expect(troubleFor('linux', O)[2]!.items[1]!.command).toBe('sudo systemctl stop ollama');
    expect(t1[6]!.items[0]!.command).toBe(PULL_COMMAND);
  });
});
