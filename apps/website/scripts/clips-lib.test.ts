import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  aiHostsOf,
  buildManifest,
  CLIPS,
  concatList,
  entryOf,
  ffmpegCheck,
  ffmpegMajor,
  isAiRequest,
  manifestProblems,
  masterArgs,
  mp4Args,
  parseArgs,
  posterArgs,
  resolverRules,
  SLUGS,
  webmArgs,
} from './clips-lib.mjs';

// gh-37b AC-6: the pure parts of `pnpm clips`.
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('clips: the clip list (AC-5, D-13, D-14)', () => {
  it('has the six slugs in tab order with the lab cases', () => {
    expect(SLUGS).toEqual(['sequences', 'streams', 'record', 'api-checks', 'log', 'ai']);
    expect(CLIPS.map((c) => [c.slug, c.path, c.build])).toEqual([
      ['sequences', '/cases/sequences/time-polling', 'prod'],
      ['streams', '/cases/streams/error-after-n', 'prod'],
      ['record', '/cases/basics/fetch-json', 'prod'],
      ['api-checks', '/lab/api', 'prod'],
      ['log', '/cases/sequences/order-after-real', 'prod'],
      ['ai', '/cases/basics/fetch-json', 'e2e'],
    ]);
    expect(CLIPS[0]).toMatchObject({ shows: 'Polling gets pending, pending, then done', caption: 'Each poll gets the next cue: pending, pending, then done.' });
    expect(CLIPS[1]).toMatchObject({ shows: 'A streamed reply that breaks halfway', caption: 'Three chunks arrive, then the stream fails.' });
  });
});

describe('clips: arguments (AC-1)', () => {
  it('defaults to all clips on the hosted lab', () => expect(parseArgs([])).toEqual({ ok: true, local: false, slugs: SLUGS }));
  it('--local and one slug', () => expect(parseArgs(['--local', 'log'])).toEqual({ ok: true, local: true, slugs: ['log'] }));
  it('keeps tab order and drops repeats', () => expect(parseArgs(['ai', 'streams', 'ai'])).toEqual({ ok: true, local: false, slugs: ['streams', 'ai'] }));
  it('refuses unknown slugs and flags', () => {
    expect(parseArgs(['nope'])).toMatchObject({ ok: false, error: expect.stringContaining('unknown clip "nope"') });
    expect(parseArgs(['--fast'])).toMatchObject({ ok: false, error: expect.stringContaining('unknown option --fast') });
  });
});

describe('clips: ffmpeg check (AC-6)', () => {
  it('reads the major version', () => {
    expect(ffmpegMajor('ffmpeg version 9.0.2 Copyright (c) 2000-2026')).toBe(9);
    expect(ffmpegMajor('ffmpeg version n6.1.1-static')).toBe(6);
    expect(ffmpegMajor('something else')).toBeNull();
  });
  it('a missing ffmpeg fails with an install hint', () => {
    const r = ffmpegCheck({ error: new Error('ENOENT'), status: null, stdout: '' });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/ffmpeg not found.*brew install ffmpeg.*apt install ffmpeg.*FFMPEG_PATH/) });
  });
  it('an old ffmpeg fails, 6 and up pass', () => {
    expect(ffmpegCheck({ status: 0, stdout: 'ffmpeg version 5.1.4' })).toMatchObject({ ok: false, error: expect.stringContaining('too old') });
    expect(ffmpegCheck({ status: 0, stdout: 'ffmpeg version 6.0' })).toEqual({ ok: true, major: 6 });
  });
});

describe('clips: AI host guard (AC-2)', () => {
  const manifest = { optional_host_permissions: ['http://*/*', 'https://*/*', 'https://api.anthropic.com/*', 'https://api.openai.com/*', 'https://openrouter.ai/*'] };
  const hosts = aiHostsOf(manifest);
  it('takes the provider hosts from the manifest', () => expect(hosts).toEqual(['api.anthropic.com', 'api.openai.com', 'openrouter.ai']));
  it('maps every provider host, its subdomains and Ollama to the catch-all', () => {
    const rules = resolverRules(hosts, 4321);
    for (const h of ['api.anthropic.com', '*.api.openai.com', 'openrouter.ai', '*.openrouter.ai', 'localhost:11434', '127.0.0.1:11434']) expect(rules).toContain(`MAP ${h} 127.0.0.1:4321`);
  });
  it('flags provider and Ollama requests only', () => {
    for (const u of ['https://api.openai.com/v1/chat', 'https://openrouter.ai/api/v1/models', 'https://eu.openrouter.ai/x', 'http://localhost:11434/api/tags', 'http://127.0.0.1:11434/api/chat']) expect(isAiRequest(u, hosts), u).toBe(true);
    for (const u of ['https://lab.stubstage.com/api/echo', 'http://127.0.0.1:8787/', 'chrome-extension://abc/sidepanel.html', 'not a url', 'https://notopenrouter.ai/']) expect(isAiRequest(u, hosts), u).toBe(false);
  });
});

describe('clips: frame lists', () => {
  it('starts with the frame shown at t0 and holds the last frame until t1', () => {
    const list = concatList([{ file: '/f/2.jpg', ts: 11 }, { file: '/f/1.jpg', ts: 9 }, { file: '/f/3.jpg', ts: 13.5 }, { file: '/f/4.jpg', ts: 30 }], 10, 15);
    expect(list).toBe("ffconcat version 1.0\nfile '/f/1.jpg'\nduration 1.000\nfile '/f/2.jpg'\nduration 2.500\nfile '/f/3.jpg'\nduration 1.500\nfile '/f/3.jpg'\n");
  });
  it('fails with no frame', () => expect(() => concatList([], 0, 1)).toThrow('no frames'));
});

describe('clips: ffmpeg arguments (AC-3, AC-6)', () => {
  it('master: page 880 and panel 400 side by side, cut to length, fading into the first frame, no audio', () => {
    const a = masterArgs({ page: 'p.txt', panel: 's.txt', seconds: 9, out: 'm.mkv' });
    const f = after(a, '-filter_complex')!;
    expect(f).toContain('scale=880:720');
    expect(f).toContain('scale=400:720');
    expect(f).toContain('hstack=inputs=2');
    expect(f).toContain('trim=duration=9.000');
    expect(f).toContain('xfade=transition=fade:duration=0.5:offset=8.500');
    expect(a).toContain('-an');
    expect(a.at(-1)).toBe('m.mkv');
  });
  it('WebM: VP9, scaled to 1280x720, trimmed, muted', () => {
    const a = webmArgs('m.mkv', 'o.webm', { start: 0.5, duration: 8 });
    expect(after(a, '-c:v')).toBe('libvpx-vp9');
    expect(after(a, '-vf')).toContain('scale=1280:720');
    expect([after(a, '-ss'), after(a, '-t')]).toEqual(['0.500', '8.000']);
    expect(a).toContain('-an');
    expect(after(a, '-pix_fmt')).toBe('yuv420p');
  });
  it('MP4: H.264 yuv420p, +faststart, scaled, trimmed, muted', () => {
    const a = mp4Args('m.mkv', 'o.mp4', { duration: 8 });
    expect(after(a, '-c:v')).toBe('libx264');
    expect(after(a, '-pix_fmt')).toBe('yuv420p');
    expect(after(a, '-movflags')).toBe('+faststart');
    expect(after(a, '-vf')).toContain('scale=1280:720');
    expect([after(a, '-ss'), after(a, '-t')]).toEqual(['0.000', '8.000']);
    expect(a).toContain('-an');
  });
  it('poster frame: one PNG frame at the given time, 1280x720 (Chromium makes the WebP)', () => {
    const a = posterArgs('m.mkv', 'o.png', 6.4);
    expect(after(a, '-ss')).toBe('6.400');
    expect(after(a, '-frames:v')).toBe('1');
    expect(after(a, '-c:v')).toBe('png');
    expect(after(a, '-vf')).toContain('scale=1280:720');
  });
});

describe('clips: manifest (AC-1, AC-3)', () => {
  const full = CLIPS.map((c) => entryOf(c, 8));
  it('an entry has slug, name, shows, caption, whole seconds and the lab path', () => {
    expect(entryOf(CLIPS[4]!, 9.4)).toEqual({ slug: 'log', name: 'Log', shows: 'Who answered: mock, cue or real server', caption: 'The log names the mock and cue behind each response.', seconds: 9, path: '/cases/sequences/order-after-real' });
  });
  it('re-making one clip keeps the others and takes text and paths from the clip list', () => {
    const old = full.map((e) => ({ ...e, seconds: 7, path: '/old' }));
    const next = buildManifest(old, new Map([['streams', 10.6]]));
    expect(next.map((e) => e.seconds)).toEqual([7, 11, 7, 7, 7, 7]);
    expect(next.map((e) => e.path)).toEqual(CLIPS.map((c) => c.path));
  });
  it('accepts a full manifest', () => expect(manifestProblems(full)).toEqual([]));
  it('flags order, missing fields and lengths outside 5 to 12 s', () => {
    expect(manifestProblems([...full].reverse())[0]).toMatch(/^clips.json lists ai/);
    expect(manifestProblems(full.map((e, i) => (i === 0 ? { ...e, caption: '' } : e)))).toEqual(['clips.json sequences: no caption']);
    expect(manifestProblems(full.map((e, i) => (i === 1 ? { ...e, seconds: 4 } : i === 2 ? { ...e, seconds: 13 } : e)))).toEqual(['clips.json streams: 4 s, want 5 to 12', 'clips.json record: 13 s, want 5 to 12']);
    expect(manifestProblems(full.map((e, i) => (i === 3 ? { ...e, path: 'cases/x' } : e)))).toEqual(['clips.json api-checks: no lab path']);
  });
});

describe('clips: the script (AC-6)', () => {
  const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
  it('a missing ffmpeg exits non-zero with the install hint, before any build or browser', () => {
    const r = spawnSync(process.execPath, [here('./clips.mjs'), 'log'], { encoding: 'utf8', env: { ...process.env, FFMPEG_PATH: '/nonexistent/ffmpeg' }, timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/ffmpeg not found.*brew install ffmpeg/);
    expect(r.stdout).not.toContain('building');
  });
  it('an unknown clip exits non-zero', () => {
    const r = spawnSync(process.execPath, [here('./clips.mjs'), 'nope'], { encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('unknown clip "nope"');
  });
  it('is a root script and stays outside the Playwright test folder', () => {
    expect(JSON.parse(readFileSync(here('../../../package.json'), 'utf8')).scripts.clips).toBe('node apps/website/scripts/clips.mjs');
    expect(readFileSync(here('../../extension/playwright.config.ts'), 'utf8')).toContain("testDir: 'e2e'");
    expect(here('./clips.mjs')).not.toContain('/apps/extension/e2e/');
  });
});
