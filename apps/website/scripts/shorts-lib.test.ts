import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  allCaptionProblems,
  captionKeys,
  captionProblems,
  cardSegmentArgs,
  COVER_MAX_BYTES,
  coverArgs,
  coverProblems,
  discoveryProblems,
  FRAME,
  fitProblems,
  framePage,
  HEIGHT,
  INSTALL_URL,
  lengthOf,
  loadShorts,
  LOCALES,
  missingCasePaths,
  outputNames,
  parseArgs,
  recordedSegmentArgs,
  SAFE,
  STAGE_LAYOUT,
  summary,
  TOP_H,
  uploadText,
  videoProblems,
  WIDTH,
} from './shorts-lib.mjs';
import { topBoxes } from './promo-lib.mjs';

// #171: the pure parts of `pnpm shorts`, and the shorts that are committed.
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const ROOT = here('./shorts');
const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => rmSync(d, { recursive: true, force: true })));

const scenes = (...d: number[]) => d.map((dur, i) => ({ id: `s${i}`, dur, kind: i === d.length - 1 ? 'end' : 'rec', caption: `c${i}` }));
const good = () => ({ nn: '07', slug: 'x', casePath: '/cases/a/b', build: 'prod', coverAt: 5, scenes: scenes(8, 10, 3), flows: () => ({}) });
const enOf = (keys = ['c0', 'c1', 'c2']) => ({ ...Object.fromEntries(keys.map((k) => [k, `text ${k}`])), c2: `Install: ${INSTALL_URL}`, endFree: 'Free', title: 'A title', hashtags: ['#a', '#b', '#c'] });
const entry = (over: Record<string, unknown> = {}, name = '07-x') => ({ name, short: { ...good(), ...over } as never, captions: { en: enOf() } });

describe('AC-1: outputs', () => {
  it('names the three files of a short and language', () => {
    expect(outputNames('01', 'pl')).toEqual({ video: 'short-01-pl.mp4', cover: 'short-01-pl-cover.png', text: 'short-01-pl.txt' });
  });
  it('writes the upload text: title, three hashtags, install link', () => {
    expect(uploadText({ title: 'T', hashtags: ['#a', '#b', '#c'] })).toBe(`T\n\n#a #b #c\n\nhttps://${INSTALL_URL}\n`);
  });
  const probe = (over: Record<string, unknown> = {}, format = { duration: '28.0' }) => ({
    streams: [{ codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, pix_fmt: 'yuv420p', r_frame_rate: '30/1', ...over }],
    format,
  });
  const mp4 = (order: string[]) => {
    const b = new Uint8Array(order.length * 8);
    order.forEach((t, i) => {
      new DataView(b.buffer).setUint32(i * 8, 8);
      b.set([...t].map((c) => c.charCodeAt(0)), i * 8 + 4);
    });
    return b;
  };
  const fast = mp4(['ftyp', 'moov', 'mdat']);
  it('accepts 1080x1920 H.264 yuv420p 30 fps with faststart, as long as the scenes', () => {
    expect(videoProblems(probe(), fast, 28)).toEqual([]);
    expect(videoProblems(probe({}, { duration: '28.4' }), fast, 28)).toEqual([]);
  });
  it('names each property that is off', () => {
    expect(videoProblems(probe({ width: 1920, height: 1080 }), fast, 28).join()).toContain('size 1920x1080');
    expect(videoProblems(probe({ codec_name: 'vp9' }), fast, 28).join()).toContain('codec vp9');
    expect(videoProblems(probe({ pix_fmt: 'yuvj420p' }), fast, 28).join()).toContain('yuvj420p');
    expect(videoProblems(probe({ r_frame_rate: '25/1' }), fast, 28).join()).toContain('frame rate');
    expect(videoProblems(probe(), fast, 30).join()).toContain('duration');
    expect(videoProblems(probe(), mp4(['ftyp', 'mdat', 'moov']), 28).join()).toContain('faststart');
    const withAudio = probe();
    withAudio.streams.push({ codec_type: 'audio' } as never);
    expect(videoProblems(withAudio, fast, 28).join()).toContain('audio');
    expect(videoProblems({ streams: [] }, fast, 28)).toEqual(['no video stream']);
  });
  it('checks the cover: PNG, 1080x1920, under 2 MB', () => {
    const png = (w: number, h: number, extra = 0) => {
      const b = new Uint8Array(24 + extra);
      b.set([0x89, 0x50, 0x4e, 0x47]);
      const v = new DataView(b.buffer);
      v.setUint32(16, w);
      v.setUint32(20, h);
      return b;
    };
    expect(coverProblems(png(1080, 1920))).toEqual([]);
    expect(coverProblems(png(1280, 720)).join()).toContain('1280x720');
    expect(coverProblems(png(1080, 1920, COVER_MAX_BYTES)).join()).toContain('2 MB');
    expect(coverProblems(new Uint8Array(30))).toEqual(['not a PNG']);
  });
  it('is a real MP4 box walker', () => {
    expect(topBoxes(fast).map(([t]) => t)).toEqual(['ftyp', 'moov', 'mdat']);
  });
  it('cuts the cover at coverAt and the end card to its length', () => {
    expect(coverArgs('v.mp4', 'c.png', 12.5)).toContain('12.500');
    expect(cardSegmentArgs({ frame: 'f.png', segLen: 3.3, out: 'o.mkv' }).join(' ')).toContain('scale=1080:1920');
  });
});

describe('the frame and the safe zone', () => {
  it('stacks to 1080 x 1920 and records at CSS width 540, 2 device pixels', () => {
    expect(FRAME.pageY).toBe(FRAME.capY + FRAME.capH);
    expect(FRAME.panelY).toBe(FRAME.pageY + FRAME.pageH);
    expect(FRAME.panelY + FRAME.panelH).toBeLessThanOrEqual(HEIGHT);
    expect(STAGE_LAYOUT.page.w).toBe(540);
    expect(STAGE_LAYOUT.panel.w).toBe(540);
    expect(STAGE_LAYOUT.scale).toBe(2);
    expect(STAGE_LAYOUT.page.w * STAGE_LAYOUT.scale).toBe(WIDTH);
    expect(TOP_H).toBe(FRAME.pageY);
  });
  it('keeps the panel above the covered bottom and the recording inside the frame', () => {
    expect(FRAME.panelY + FRAME.panelH).toBeLessThanOrEqual(SAFE.y1);
    expect(SAFE).toEqual({ x0: 60, x1: 960, y0: 250, y1: 1500 });
  });
  it('puts the caption in x 60..960 and its three lines below y 250', () => {
    const html = framePage({ lang: 'en', caption: 'Hello', logo: '<svg/>', fonts: [] });
    expect(html).toContain('width:900px');
    expect(html).toContain(`padding:0 ${WIDTH - SAFE.x1}px 0 ${SAFE.x0}px`);
    expect(FRAME.capY + FRAME.capH / 2 - (3 * 56 * 1.2) / 2).toBeGreaterThanOrEqual(SAFE.y0);
  });
  it('escapes captions and shows the URL box only on the end card', () => {
    expect(framePage({ lang: 'en', caption: '<b>"x"</b>', logo: '', fonts: [] })).not.toContain('<b>"x"</b>');
    expect(framePage({ lang: 'en', caption: 'c', logo: '', fonts: [] })).not.toContain('id="url"');
    expect(framePage({ lang: 'ja', caption: 'c', end: true, logo: '', fonts: [], url: INSTALL_URL, free: 'Free' })).toContain('id="url">stubstage.com/install');
  });
  it('stacks top, page and panel for a recorded scene and holds the last frame', () => {
    const a = recordedSegmentArgs({ top: 't.png', page: 'p.ffconcat', panel: 's.ffconcat', segLen: 6.3, out: 'o.mkv' }).join(' ');
    expect(a).toContain('vstack=inputs=3');
    expect(a).toContain('tpad=stop_mode=clone:stop_duration=6.300');
    expect(a).toContain(`scale=${WIDTH}:${FRAME.pageH}`);
    expect(a).toContain(`scale=${WIDTH}:${FRAME.panelH}`);
    expect(a).toContain('out_range=tv');
    expect(a).toContain('-an');
  });
});

describe('AC-2: arguments', () => {
  const nns = ['01', '02', '03'];
  it('makes everything with no arguments', () => {
    expect(parseArgs([], nns)).toEqual({ ok: true, local: false, nns, langs: LOCALES });
  });
  it('takes --local, numbers and languages in any order, once, in canonical order', () => {
    expect(parseArgs(['de', '03', '--local', '01', '03', 'en'], nns)).toEqual({ ok: true, local: true, nns: ['01', '03'], langs: ['en', 'de'] });
  });
  it('refuses an unknown number, language or option with the usage', () => {
    for (const bad of [['09'], ['fr'], ['--fast'], ['-x'], ['1.5']]) {
      const r = parseArgs(bad, nns);
      expect(r.ok).toBe(false);
      expect(r.ok ? '' : r.error).toContain('Usage: pnpm shorts');
    }
  });
  it('rejects pseudo-locales', () => {
    for (const l of ['en-XA', 'en-XL', 'ar-XB']) expect(parseArgs([l], nns).ok).toBe(false);
  });
});

describe('AC-3: discovery', () => {
  const make = (shorts: Record<string, string | undefined>, captions: Record<string, Record<string, unknown>> = {}) => {
    const root = mkdtempSync(join(tmpdir(), 'shorts-fixture-'));
    tmp.push(root);
    for (const [name, src] of Object.entries(shorts)) {
      mkdirSync(join(root, name, 'captions'), { recursive: true });
      if (src !== undefined) writeFileSync(join(root, name, 'short.mjs'), src);
      for (const [lang, c] of Object.entries(captions)) writeFileSync(join(root, name, 'captions', `${lang}.json`), JSON.stringify(c));
    }
    return root;
  };
  const src = (over: Record<string, unknown> = {}) => `export default { ...${JSON.stringify({ ...good(), ...over })}, flows: () => ({}) };`;
  const run = async (root: string) => {
    const { entries, problems } = await loadShorts(root);
    return [...problems, ...discoveryProblems(entries)];
  };

  it('finds folders <nn>-<slug> with a short.mjs and ignores the rest', async () => {
    const root = make({ '07-x': src(), '08-y': src({ nn: '08', slug: 'y' }), 'notes': src(), '09-empty': undefined }, { en: enOf() });
    mkdirSync(join(root, 'notes'), { recursive: true });
    const { entries } = await loadShorts(root);
    expect(entries.map((e) => e.name)).toEqual(['07-x', '08-y']);
    expect(await run(root)).toEqual([]);
  });
  it('finds nothing in a missing folder', async () => {
    expect((await loadShorts(join(tmpdir(), 'no-such-shorts-folder'))).entries).toEqual([]);
  });
  it('fails when two folders share a number', () => {
    expect(discoveryProblems([entry({}, '07-x'), entry({ slug: 'y' }, '07-y')]).join('\n')).toContain('nn 07 is also the number of 07-x');
  });
  it('fails when the folder name differs from nn and slug', () => {
    expect(discoveryProblems([entry({}, '07-other')]).join()).toContain('the folder name differs from "07-x"');
    expect(discoveryProblems([entry({ nn: '7' }, '7-x')]).join()).toContain('not two digits');
  });
  it('fails when the length is outside 15 to 40 s', () => {
    expect(discoveryProblems([entry({ scenes: scenes(5, 5, 3) })]).join()).toContain('the length is 13 s');
    expect(discoveryProblems([entry({ scenes: scenes(20, 20, 3) })]).join()).toContain('the length is 43 s');
    expect(discoveryProblems([entry({ scenes: scenes(6, 6, 3) })])).toEqual([]);
    expect(discoveryProblems([entry({ scenes: scenes(18, 19, 3) })])).toEqual([]);
  });
  it('fails when the first scene is not recorded or the last is not the end card', () => {
    const s = scenes(8, 10, 3);
    expect(discoveryProblems([entry({ scenes: [{ ...s[0], kind: 'end' }, s[1], s[2]] })]).join()).toContain('first scene must be recorded');
    expect(discoveryProblems([entry({ scenes: [s[0], s[1], { ...s[2], kind: 'rec' }] })]).join()).toContain('last scene must be the end card');
    expect(discoveryProblems([entry({ scenes: [s[0], { ...s[1], kind: 'end' }, s[2]] })]).join()).toContain('only the last scene');
  });
  it('fails when a scene caption key is not in en', () => {
    const e = entry();
    delete (e.captions.en as Record<string, unknown>)['c1'];
    expect(discoveryProblems([e]).join()).toContain('caption key "c1" is not in captions/en.json');
    expect(discoveryProblems([{ ...entry(), captions: {} }]).join()).toContain('captions/en.json is missing');
  });
  it('fails on a bad shape: ids, build, case path, cover, flows', () => {
    const p = (over: Record<string, unknown>) => discoveryProblems([entry(over)]).join();
    expect(p({ build: 'dev' })).toContain('build "dev"');
    expect(p({ casePath: '/api/x' })).toContain('casePath');
    expect(p({ extraCasePaths: ['x'] })).toContain('extraCasePaths');
    expect(p({ coverAt: 99 })).toContain('coverAt 99');
    expect(p({ flows: undefined })).toContain('flows is not a function');
    expect(p({ scenes: [{ id: 'a', dur: 8, kind: 'rec', caption: 'c0' }, { id: 'a', dur: 10, kind: 'rec', caption: 'c1' }, { id: 'e', dur: 3, kind: 'end', caption: 'c2' }] })).toContain('used twice');
  });
  it('reports a short that does not load or a caption file that is not JSON', async () => {
    const root = make({ '01-bad': 'export default {' });
    mkdirSync(join(root, '02-ok', 'captions'), { recursive: true });
    writeFileSync(join(root, '02-ok', 'short.mjs'), src({ nn: '02', slug: 'ok' }));
    writeFileSync(join(root, '02-ok', 'captions', 'en.json'), '{');
    const { problems } = await loadShorts(root);
    expect(problems.join('\n')).toContain('01-bad: short.mjs does not load');
    expect(problems.join('\n')).toContain('02-ok: captions/en.json is not JSON');
  });
  it('measures the length as the sum of the scenes', () => {
    expect(lengthOf({ scenes: scenes(7, 12, 3) as never })).toBe(22);
  });
});

describe('AC-4: captions', () => {
  const short = { scenes: scenes(8, 10, 3) as never };
  const en = enOf();
  const bad = (over: Record<string, unknown>, drop: string[] = []) => {
    const f: Record<string, unknown> = { ...en, ...over };
    drop.forEach((k) => delete f[k]);
    return captionProblems(short, en, f, '07-x pl').join('\n');
  };
  it('lists the keys: each scene caption, the free line, the title, the hashtags', () => {
    expect(captionKeys(short)).toEqual(['c0', 'c1', 'c2', 'endFree', 'title', 'hashtags']);
  });
  it('accepts a complete file', () => {
    expect(captionProblems(short, en, { ...en }, '07-x pl')).toEqual([]);
  });
  it('names short, language and key for a key that is missing, empty or extra', () => {
    expect(bad({}, ['c1'])).toContain('07-x pl: "c1" is missing or empty');
    expect(bad({ c1: '  ' })).toContain('"c1" is missing or empty');
    expect(bad({ extra: 'x' })).toContain('"extra" is not a caption key');
    expect(captionProblems(short, en, undefined, '07-x pl')).toEqual(['07-x pl: captions/pl.json is missing']);
  });
  it('compares placeholders with English', () => {
    const e = { ...en, c0: 'Hello {name}' };
    expect(captionProblems(short, e, { ...e, c0: 'Cześć' }, '07-x pl').join()).toContain('other placeholders');
    expect(captionProblems(short, e, { ...e, c0: 'Cześć {name}' }, '07-x pl')).toEqual([]);
  });
  it('wants the install URL in the end caption', () => {
    expect(bad({ c2: 'Install it' })).toContain(`"c2" must contain ${INSTALL_URL}`);
  });
  it('wants exactly 3 #tags and a title of at most 100 characters', () => {
    for (const h of [['#a', '#b'], ['#a', '#b', '#c', '#d'], ['a', '#b', '#c'], ['#a b', '#b', '#c'], '#a #b #c', []]) expect(bad({ hashtags: h })).toContain('"hashtags" must be exactly 3');
    expect(bad({ title: 'x'.repeat(101) })).toContain('"title" is 101 characters');
    expect(bad({ title: 'x'.repeat(100) })).toBe('');
    expect(bad({ title: '' })).toContain('"title" is missing or empty');
  });
  it('checks every language to make, never falling back to English', () => {
    const e = { name: '07-x', short: good() as never, captions: { en, pl: { ...en, c1: '' } } };
    const out = allCaptionProblems([e], ['pl', 'de']);
    expect(out.join('\n')).toContain('07-x pl: "c1" is missing or empty');
    expect(out.join('\n')).toContain('07-x de: captions/de.json is missing');
  });
});

describe('AC-5: fit and safe zone', () => {
  const ok = { lines: 2, fontPx: 52, clipped: false, width: 700, missing: [] as string[], box: { x: 100, y: 300, w: 700, h: 120 } };
  it('accepts a caption of up to 3 lines at 48 px or more inside the safe zone', () => {
    expect(fitProblems('c', ok)).toEqual([]);
    expect(fitProblems('c', { ...ok, lines: 3, fontPx: 48 })).toEqual([]);
  });
  it('names the problem: lines, font, clipping, glyphs, width', () => {
    expect(fitProblems('c', { ...ok, lines: 4 }).join()).toContain('4 lines, at most 3');
    expect(fitProblems('c', { ...ok, fontPx: 44 }).join()).toContain('font 44');
    expect(fitProblems('c', { ...ok, clipped: true }).join()).toContain('clipped');
    expect(fitProblems('c', { ...ok, missing: ['あ'] }).join()).toContain('no glyph for あ');
    expect(fitProblems('c', { ...ok, width: 0 }).join()).toContain('width is 0');
  });
  it('fails a box outside x 60..960, y 250..1500', () => {
    for (const box of [{ x: 59, y: 300, w: 100, h: 50 }, { x: 900, y: 300, w: 61, h: 50 }, { x: 100, y: 249, w: 100, h: 50 }, { x: 100, y: 1460, w: 100, h: 41 }]) expect(fitProblems('c', { ...ok, box }).join()).toContain('outside the safe zone');
    expect(fitProblems('c', { ...ok, box: { x: 60, y: 250, w: 900, h: 1250 } })).toEqual([]);
  });
  it('skips the line and font checks for the URL box but keeps the zone', () => {
    expect(fitProblems('u', { ...ok, lines: 1, fontPx: 10 }, { lines: false })).toEqual([]);
    expect(fitProblems('u', { ...ok, box: { x: 70, y: 600, w: 920, h: 90 } }, { lines: false }).join()).toContain('outside the safe zone');
  });
});

describe('AC-7: the lab has the case', () => {
  it('names the case paths the lab does not list', () => {
    const lab = ['/cases/basics/fetch-json'];
    expect(missingCasePaths({ casePath: '/cases/basics/fetch-json' }, lab)).toEqual([]);
    expect(missingCasePaths({ casePath: '/cases/x/y' }, lab)).toEqual(['/cases/x/y']);
    expect(missingCasePaths({ casePath: '/cases/basics/fetch-json', extraCasePaths: ['/cases/a/b'] }, new Set(lab))).toEqual(['/cases/a/b']);
  });
});

describe('AC-8: the summary', () => {
  it('lists nn/lang: ok|failed and is not ok when any failed', () => {
    const s = summary([{ nn: '01', lang: 'en', ok: true }, { nn: '01', lang: 'pl', ok: false }]);
    expect(s.lines).toEqual(['01/en: ok', '01/pl: failed']);
    expect(s.ok).toBe(false);
    expect(summary([{ nn: '01', lang: 'en', ok: true }]).ok).toBe(true);
  });
});

describe('the committed shorts', () => {
  it('pass discovery and have complete captions in all five languages', async () => {
    const { entries, problems } = await loadShorts(ROOT);
    expect(problems).toEqual([]);
    expect(entries.length).toBeGreaterThan(0);
    expect(discoveryProblems(entries)).toEqual([]);
    expect(allCaptionProblems(entries, LOCALES)).toEqual([]);
  });
  it('are 15 to 40 s, recorded on a build, and end on a 3 s card', async () => {
    const { entries } = await loadShorts(ROOT);
    for (const { short } of entries) {
      expect(lengthOf(short)).toBeGreaterThanOrEqual(15);
      expect(lengthOf(short)).toBeLessThanOrEqual(40);
      expect(short.scenes.at(-1)?.dur).toBe(3);
    }
  });
  it('AC-6: find UI by the extension language file, not by English text', () => {
    for (const d of readdirSync(ROOT)) {
      const code = readFileSync(join(ROOT, d, 'short.mjs'), 'utf8');
      expect(code, d).not.toMatch(/getByText\(\s*['"`]/);
      expect(code, d).not.toMatch(/name:\s*['"`]/);
      expect(code, d).not.toMatch(/getByLabel\(\s*['"`]/);
    }
  });
});
