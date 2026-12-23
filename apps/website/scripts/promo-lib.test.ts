import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BAND_H,
  buildTimeline,
  CAPTION_KEYS,
  captionProblems,
  cardSegmentArgs,
  ffmpegCheck,
  finalArgs,
  fitProblems,
  fitSegment,
  framePage,
  INSTALL_URL,
  LOCALES,
  messageRegExp,
  outputNames,
  parseArgs,
  recordedSegmentArgs,
  SCENES,
  tempName,
  thumbArgs,
  thumbProblems,
  timelineDiffs,
  topBoxes,
  videoProblems,
} from './promo-lib.mjs';
import { CLIPS, parseArgs as clipsParse } from './clips-lib.mjs';

// #170: the pure parts of `pnpm promo`.
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const captions = (lang: string) => JSON.parse(readFileSync(here(`./promo/captions/${lang}.json`), 'utf8')) as Record<string, unknown>;

describe('promo: the storyboard and its timeline (AC-2)', () => {
  const tl = buildTimeline(SCENES);

  it('has the seven scenes of the storyboard, 45 s in all, on the cuts 4, 9, 18, 26, 33, 40', () => {
    expect(SCENES.map((s) => s.id)).toEqual(['title', 'fail', 'mock', 'switch', 'log', 'ai', 'end']);
    expect(tl.total).toBe(45);
    expect(tl.scenes.map((s) => s.start)).toEqual([0, 4, 9, 18, 26, 33, 40]);
  });

  it('puts each crossfade just before the cut and makes each segment fade-long longer (but the first)', () => {
    expect(tl.scenes.map((s) => s.offset)).toEqual([null, 3.7, 8.7, 17.7, 25.7, 32.7, 39.7]);
    expect(tl.scenes.map((s) => s.segLen)).toEqual([4, 5.3, 9.3, 8.3, 7.3, 7.3, 5.3]);
  });

  it('is the same for every language: it does not read a language', () => {
    expect(buildTimeline(SCENES)).toEqual(buildTimeline([...SCENES]));
  });

  it('pads a short recording with its last frame and trims a long one', () => {
    expect(fitSegment(3, 5.3)).toEqual({ pad: 2.3, trim: 0 });
    expect(fitSegment(7, 5.3)).toEqual({ pad: 0, trim: 1.7 });
    expect(fitSegment(5.3, 5.3)).toEqual({ pad: 0, trim: 0 });
  });

  it('accepts equal scene starts and lengths across languages to one frame, and names a scene that moved', () => {
    const same = tl.scenes.map(({ id, start, dur }) => ({ id, start, dur }));
    expect(timelineDiffs({ en: same, pl: same.map((s) => ({ ...s, start: s.start + 0.03 })) })).toEqual([]);
    expect(timelineDiffs({ en: same, ja: same.map((s) => (s.id === 'log' ? { ...s, start: s.start + 0.2 } : s)) })).toEqual(['ja: scene log differs from en']);
  });

  it('chains the segments with xfade at the offsets, 30 fps, +faststart, no audio, exactly 45 s', () => {
    const segs = tl.scenes.map((_, i) => `/w/seg${i}.mkv`);
    const args = finalArgs({ segments: segs, timeline: tl, out: '/o/x.part' });
    const filter = args[args.indexOf('-filter_complex') + 1] ?? '';
    expect([...filter.matchAll(/offset=([\d.]+)/g)].map((m) => m[1])).toEqual(['3.7', '8.7', '17.7', '25.7', '32.7', '39.7']);
    expect(filter).toContain('[v0][v1]xfade=transition=fade:duration=0.3');
    expect(filter).toContain('[x5][v6]xfade');
    expect(args).toContain('-an');
    expect(args.slice(args.indexOf('-movflags'), args.indexOf('-movflags') + 2)).toEqual(['-movflags', '+faststart']);
    expect(args[args.indexOf('-t') + 1]).toBe('45.000');
    expect(args.slice(args.indexOf('-f'))).toEqual(['-f', 'mp4', '/o/x.part']);
    expect(args.filter((a) => a === '-i')).toHaveLength(7);
  });

  it('builds a recorded segment (side by side above the band, held and cut to its length) and a card segment', () => {
    const rec = recordedSegmentArgs({ page: 'p.ffconcat', panel: 's.ffconcat', caption: 'c.png', segLen: 5.3, out: 'o.mkv' });
    const filter = rec[rec.indexOf('-filter_complex') + 1] ?? '';
    expect(filter).toContain('hstack=inputs=2');
    expect(filter).toContain('tpad=stop_mode=clone');
    expect(filter).toContain('trim=duration=5.300');
    expect(filter).toContain('vstack=inputs=2');
    expect(filter).toContain(`scale=1920:${BAND_H}`);
    expect(rec).toContain('-an');
    const card = cardSegmentArgs({ frame: 'f.png', segLen: 4, out: 'o.mkv' });
    expect(card).toContain('-loop');
    expect(card[card.indexOf('-t') + 1]).toBe('4.000');
  });

  it('takes the thumbnail from the video at 16.5 s, 1280x720', () => {
    const args = thumbArgs('v.mp4', 't.png');
    expect(args[args.indexOf('-ss') + 1]).toBe('16.500');
    expect(args.join(' ')).toContain('scale=1280:720');
  });
});

describe('promo: captions (AC-4, AC-5)', () => {
  const en = captions('en');

  it.each(LOCALES)('%s has every caption key, none empty, the placeholders of en and the install URL', (lang) => {
    expect(Object.keys(captions(lang)).sort()).toEqual([...CAPTION_KEYS].sort());
    expect(captionProblems(en, captions(lang), lang)).toEqual([]);
    expect(String(captions(lang)['s7'])).toContain(INSTALL_URL);
  });

  it('names a missing key, an empty one, an extra one, other placeholders and a translated URL', () => {
    const missing: Record<string, unknown> = { ...en };
    delete missing['s2'];
    expect(captionProblems(en, missing, 'xx')).toEqual(['xx.json: "s2" is missing or empty']);
    expect(captionProblems(en, { ...en, s3: '  ' }, 'xx')).toEqual(['xx.json: "s3" is missing or empty']);
    expect(captionProblems(en, { ...en, extra: 'x' }, 'xx')).toEqual(['xx.json: "extra" is not a caption key']);
    expect(captionProblems({ ...en, s4: 'Hi {name}' }, { ...en, s4: 'Hi {who}' }, 'xx')).toEqual(['xx.json: "s4" has other placeholders than en.json']);
    expect(captionProblems(en, { ...en, s7: 'Instalar gratis: stubstage.es' }, 'xx')).toEqual([`xx.json: "s7" must contain ${INSTALL_URL}`]);
  });

  it('fails a caption of three lines, under 48 px, clipped, empty or with a glyph missing, naming the key', () => {
    const ok = { lines: 2, fontPx: 52, clipped: false, width: 900, missing: [] };
    expect(fitProblems('s1', ok)).toEqual([]);
    expect(fitProblems('s2', { ...ok, lines: 3 })).toEqual(['caption "s2": 3 lines, at most 2']);
    expect(fitProblems('s3', { ...ok, fontPx: 44 })).toEqual(['caption "s3": font 44 px, at least 48']);
    expect(fitProblems('s4', { ...ok, clipped: true })).toEqual(['caption "s4": the text is clipped by the caption band']);
    expect(fitProblems('s5', { ...ok, width: 0 })).toEqual(['caption "s5": rendered width is 0']);
    expect(fitProblems('s6', { ...ok, missing: ['語'] })).toEqual(['caption "s6": no glyph for 語']);
  });

  it('keeps ja in Japanese script and the captions short enough for two lines of about 40 characters', () => {
    expect(Object.values(captions('ja')).join('')).toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
    for (const lang of LOCALES) for (const [k, v] of Object.entries(captions(lang))) expect([lang, k, String(v).length <= 80]).toEqual([lang, k, true]);
  });

  it('renders the frame page with the language, the caption escaped, the band under the hero', () => {
    const html = framePage({ lang: 'pl', caption: 'A <b> & "c"', hero: 'end', logo: '<svg></svg>', fonts: ['file:///f.css'], url: INSTALL_URL, free: 'Za darmo' });
    expect(html).toContain('<html lang="pl">');
    expect(html).toContain('A &lt;b&gt; &amp; &quot;c&quot;');
    expect(html).toContain(INSTALL_URL);
    expect(html).toContain('id="band"');
  });
});

describe('promo: the options (AC-6)', () => {
  it('makes all five languages with no args, only the ones listed otherwise, in the fixed order', () => {
    expect(parseArgs([])).toEqual({ ok: true, local: false, langs: ['en', 'pl', 'de', 'es', 'ja'] });
    expect(parseArgs(['ja', '--local', 'pl', 'ja'])).toEqual({ ok: true, local: true, langs: ['pl', 'ja'] });
  });

  it('rejects an unknown language, pseudo-locales and unknown options with the usage', () => {
    for (const bad of ['fr', 'ar-XB', 'en-XA', 'en-XL', 'pt-BR']) {
      const r = parseArgs([bad]);
      expect(r.ok).toBe(false);
      expect(r.ok ? '' : r.error).toContain('Usage: pnpm promo [--local] [en|pl|de|es|ja...]');
    }
    const o = parseArgs(['--fast']);
    expect(o.ok ? '' : o.error).toContain('unknown option --fast');
  });
});

describe('promo: names from the language file (selectors without English)', () => {
  it('turns ICU messages into patterns with the values put in', () => {
    expect(messageRegExp('Scene {name} on', { name: 'Happy path' }).test('Scene Happy path on')).toBe(true);
    expect(messageRegExp('Scene {name} on', { name: 'A+B' }).test('Scene AAB on')).toBe(false);
    expect(messageRegExp('Szene {name} an', { name: 'X' }).test('Szene X an')).toBe(true);
    const title = messageRegExp('{n, plural, =0 {No scenarios to add} other {{n, plural, one {{n, number} scenario} other {{n, number} scenarios}} for {endpoint}}}');
    expect(title.test('3 scenarios for GET /api/users')).toBe(true);
    expect(title.test('Writing 3 scenarios')).toBe(false);
    expect(messageRegExp('Confirm import{n, plural, =0 {} other { ({n} mocks)}}', {}, { prefix: true }).test('Confirm import (2 mocks)')).toBe(true);
  });
});

describe('promo: the finished files (AC-1, AC-8)', () => {
  const box = (type: string, size: number) => {
    const b = new Uint8Array(size);
    new DataView(b.buffer).setUint32(0, size);
    b.set([...type].map((c) => c.charCodeAt(0)), 4);
    return b;
  };
  const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
  const good = {
    streams: [{ codec_type: 'video', width: 1920, height: 1080, codec_name: 'h264', pix_fmt: 'yuv420p', r_frame_rate: '30/1' }],
    format: { duration: '45.000000' },
  };
  const fast = join(box('ftyp', 24), box('moov', 40), box('mdat', 64));

  it('accepts a 1920x1080 H.264 yuv420p 30 fps 45 s file with moov first', () => {
    expect(topBoxes(fast).map(([t]) => t)).toEqual(['ftyp', 'moov', 'mdat']);
    expect(videoProblems(good, fast)).toEqual([]);
  });

  it('names every property that is off', () => {
    const bad = { streams: [{ codec_type: 'video', width: 1280, height: 720, codec_name: 'vp9', pix_fmt: 'yuv444p', r_frame_rate: '25/1' }, { codec_type: 'audio' }], format: { duration: '47.2' } };
    expect(videoProblems(bad, join(box('ftyp', 24), box('mdat', 64), box('moov', 40)))).toEqual([
      'size 1280x720, want 1920x1080',
      'codec vp9, want h264',
      'pixel format yuv444p, want yuv420p',
      'frame rate 25/1, want 30',
      'has an audio track',
      'duration 47.2 s, want 45 +- 0.5',
      'moov is not before mdat (no +faststart)',
    ]);
    expect(videoProblems({ ...good, format: { duration: '20' } }, fast)).toEqual(['duration 20 s, want 30 to 60']);
  });

  it('checks the thumbnail size and weight', () => {
    const png = (w: number, h: number, extra = 0) => {
      const b = new Uint8Array(33 + extra);
      b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      new DataView(b.buffer).setUint32(16, w);
      new DataView(b.buffer).setUint32(20, h);
      return b;
    };
    expect(thumbProblems(png(1280, 720))).toEqual([]);
    expect(thumbProblems(png(1920, 1080))).toEqual(['thumbnail 1920x1080, want 1280x720']);
    expect(thumbProblems(png(1280, 720, 2 * 1024 * 1024))).toEqual([expect.stringContaining('want under 2 MB')]);
    expect(thumbProblems(new Uint8Array(40))).toEqual(['not a PNG']);
  });

  it('writes to a temp name that is never the final name (nothing partial under a final name)', () => {
    const names = outputNames('pl');
    expect(names).toEqual({ video: 'promo-pl.mp4', thumb: 'promo-pl-thumb.png' });
    expect(tempName('/o/promo-pl.mp4')).not.toBe('/o/promo-pl.mp4');
    expect(tempName('/o/promo-pl.mp4').endsWith('.part')).toBe(true);
  });
});

describe('promo: ffmpeg, scenes, repo (AC-7, AC-10, AC-11)', () => {
  it('needs ffmpeg 6 or newer', () => {
    expect(ffmpegCheck({ status: 0, stdout: 'ffmpeg version 9.0.2 Copyright' })).toEqual({ ok: true, major: 9 });
    expect(ffmpegCheck({ status: 0, stdout: 'ffmpeg version 5.1 Copyright' }).ok).toBe(false);
    expect(ffmpegCheck({ status: null, stdout: '', error: new Error('ENOENT') }).ok).toBe(false);
  });

  it('records only the AI scene on the test build (the scripted fake, no key)', () => {
    expect(SCENES.filter((s) => s.build === 'e2e').map((s) => s.id)).toEqual(['ai']);
    expect(SCENES.filter((s) => s.kind === 'rec' && s.build === 'prod')).toHaveLength(4);
  });

  it('gitignores the outputs folder', () => {
    const ignore = readFileSync(here('../../../.gitignore'), 'utf8').split('\n');
    expect(ignore).toContain('apps/website/.promo/');
  });

  it('leaves the landing clips as they were', () => {
    expect(CLIPS.map((c) => c.slug)).toEqual(['sequences', 'streams', 'record', 'api-checks', 'log', 'ai']);
    expect(clipsParse([]).ok).toBe(true);
    expect(readFileSync(here('../../../package.json'), 'utf8')).toContain('"clips": "node apps/website/scripts/clips.mjs"');
  });

  it('has a demo mock file with two scenes, one on and one off, that the import accepts', () => {
    const file = JSON.parse(readFileSync(here('./promo/demo-mocks.json'), 'utf8')) as { version: number; scenes: { id: string; name: string; enabled: boolean }[]; mocks: { sceneId: string; enabled: boolean }[] };
    expect(file.version).toBe(1);
    expect(file.scenes.map((s) => s.enabled)).toEqual([true, false]);
    expect(file.mocks.map((m) => m.sceneId)).toEqual(file.scenes.map((s) => s.id));
  });
});
