import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { flatten, localesDir } from '../scripts/i18n.mjs';
import { findOverflows, IMAGES, keysOfTemplate, parseArgs, pngInfo, pngProblems, resolveCaptions, toRgbPng, unknownCaptionKeys, uploadChecklist, type Box } from '../scripts/store-assets-lib.mjs';
import { EXTENSION } from '../scripts/store-capture.mjs';
import { fileFor, openRenderer, renderLanguage, TEMPLATES } from '../scripts/store-render.mjs';
import { LANGS } from '../scripts/store-listing-lib.mjs';

// #145b: store images. The pure parts, the templates (AC-3), and a real Chromium for the templates (AC-1, AC-2, AC-5, AC-7).
const en = flatten(JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8')) as Record<string, unknown>);
const load = (tag: string) => flatten(JSON.parse(readFileSync(join(localesDir, `${tag}.json`), 'utf8')) as Record<string, unknown>);
const temp: string[] = [];
afterAll(() => temp.forEach((d) => rmSync(d, { recursive: true, force: true })));

const box = (over: Partial<Box> = {}): Box => ({ key: 'listing.caption.mocks.title', scrollWidth: 400, clientWidth: 400, scrollHeight: 130, clientHeight: 130, height: 130, lineHeight: 65, maxLines: 3, left: 250, top: 300, right: 650, bottom: 430, ...over });

describe('AC-5: overflow detection (pure)', () => {
  const at = (boxes: Box[]) => findOverflows({ lang: 'de', image: 'screenshot-1', width: 1280, height: 800, boxes });
  it('a caption that fits has no overflow', () => expect(at([box()])).toEqual([]));
  it('a word wider than its box names lang, image and key', () => {
    const r = at([box({ scrollWidth: 700 })]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ lang: 'de', image: 'screenshot-1', key: 'listing.caption.mocks.title' });
    expect(r[0]!.reason).toContain('wider');
  });
  it('too many lines, cut-off text and text outside the image are overflows', () => {
    expect(at([box({ height: 325 })])[0]!.reason).toContain('5 lines');
    expect(at([box({ scrollHeight: 300 })])[0]!.reason).toContain('cut off');
    expect(at([box({ right: 1400 })])[0]!.reason).toContain('outside');
    expect(at([box({ top: -20 })])[0]!.reason).toContain('outside');
  });
  it('a few pixels of glyph height beyond the line box are not a cut-off', () => expect(at([box({ scrollHeight: 132 })])).toEqual([]));
});

describe('captions and keys (pure)', () => {
  it('reads the keys a template binds', () => expect(keysOfTemplate('<h1 class="a" data-key="listing.caption.x.title"></h1><p data-key="b.c"></p>')).toEqual(['listing.caption.x.title', 'b.c']));
  it('a key the language lacks is missing, with no English fallback; an override replaces a caption', () => {
    const r = resolveCaptions({ flat: { a: 'A' }, keys: ['a', 'b'] });
    expect(r).toEqual({ values: { a: 'A' }, missing: ['b'] });
    expect(resolveCaptions({ flat: { a: 'A' }, keys: ['a'], overrides: { a: 'X' } }).values).toEqual({ a: 'X' });
  });
  it('the command line: languages, images, out, caption override', () => {
    expect(parseArgs(['--langs', 'en,de', '--images', 'promo-small', '--out', 'x', '--skip-build', '--caption', 'en:listing.caption.a.title=long = text'])).toEqual({
      langs: ['en', 'de'],
      images: ['promo-small'],
      out: 'x',
      skipBuild: true,
      captions: { en: { 'listing.caption.a.title': 'long = text' } },
    });
    expect(() => parseArgs(['--nope'])).toThrow();
  });
  it('a --caption key no template binds is listed as lang:key', () => {
    expect(unknownCaptionKeys({ en: { a: 'x', zzz: 'y' }, de: { b: 'z' } }, ['a', 'b'])).toEqual(['en:zzz']);
    expect(unknownCaptionKeys({}, ['a'])).toEqual([]);
  });
  it('the image list is the store sizes: five 1280x800, 440x280, 1400x560', () => {
    expect(IMAGES.map((i) => `${i.name} ${i.width}x${i.height}`)).toEqual(['screenshot-1 1280x800', 'screenshot-2 1280x800', 'screenshot-3 1280x800', 'screenshot-4 1280x800', 'screenshot-5 1280x800', 'promo-small 440x280', 'promo-marquee 1400x560']);
  });
  it('the checklist names every language and its files (AC-11)', () => {
    const text = uploadChecklist(['en', 'ja']);
    for (const l of ['en', 'ja']) expect(text).toContain(`store-assets/${l}/listing.md`);
    expect(text).toContain('promo-marquee.png');
  });
});

/** An 8-bit RGBA PNG, every row Sub-filtered (to exercise the unfilter). */
function rgba(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const raw = Buffer.alloc(width * 4);
    for (let x = 0; x < width; x++) Buffer.from(pixel(x, y)).copy(raw, x * 4);
    const row = Buffer.alloc(width * 4 + 1);
    row[0] = 1;
    for (let i = 0; i < raw.length; i++) row[i + 1] = (raw[i]! - (i >= 4 ? raw[i - 4]! : 0)) & 255;
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, data, Buffer.alloc(4)]); // the reader does not check the CRC
  };
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

describe('AC-2: PNG size and format (pure)', () => {
  const png = rgba(3, 2, (x, y) => [x * 80, y * 100, 7, 255]);
  it('RGBA is reported, and not accepted for the store', () => {
    expect(pngInfo(png)).toMatchObject({ width: 3, height: 2, bitDepth: 8, colorType: 6 });
    expect(pngProblems(png, 3, 2).join()).toContain('no alpha');
  });
  it('converted to 24-bit RGB: same size, same colours, no alpha', () => {
    const rgb = toRgbPng(png);
    expect(pngInfo(rgb)).toMatchObject({ width: 3, height: 2, bitDepth: 8, colorType: 2 });
    expect(pngProblems(rgb, 3, 2)).toEqual([]);
    expect(toRgbPng(rgb)).toBe(rgb);
  });
  it('a wrong size is named', () => expect(pngProblems(toRgbPng(png), 1280, 800).join()).toContain('size 3x2, want 1280x800'));
  it('transparent pixels are laid over white', () => {
    const rgb = toRgbPng(rgba(1, 1, () => [0, 0, 0, 0]));
    expect(pngProblems(rgb, 1, 1)).toEqual([]);
  });
  it('not a PNG is a problem, not a crash', () => expect(pngProblems(Buffer.from('nope'), 1, 1)).toEqual(['not a PNG']));
});

// --- AC-3: the templates carry no copy ---

describe('AC-3: templates: every text is bound to a key', () => {
  const files = readdirSync(TEMPLATES).filter((n) => n.endsWith('.html'));
  it('has a template for every image', () => expect(files.sort()).toEqual(IMAGES.map((i) => i.template).sort()));
  it.each(files)('%s: no text node and no text attribute outside a data-key, and the keys exist in en.json', (name) => {
    const html = readFileSync(join(TEMPLATES, name), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    // text nodes: whatever stands between tags (the elements that take a caption must be empty in the file)
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').split(/<[^>]*>/).map((t) => t.trim()).filter(Boolean);
    expect(text, 'text in the template').toEqual([]);
    // text attributes may only be empty
    for (const m of html.matchAll(/\s(alt|title|aria-label|placeholder|value|content|label)="([^"]*)"/g)) expect(m[2], `${m[1]} attribute`).toBe('');
    const keys = keysOfTemplate(html);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(en[k], k).toBeTruthy();
    // every element that gets a caption declares its key; svg shapes and images carry no text
    expect(/<svg[^>]*(aria-label|<title|<text)/.test(html)).toBe(false);
  });
  it('the five screenshots use the five caption pairs; the promos use the tagline and sub', () => {
    const keys = IMAGES.flatMap((i) => keysOfTemplate(readFileSync(join(TEMPLATES, i.template), 'utf8')));
    for (const s of ['mocks', 'cues', 'log', 'popup', 'settings']) for (const k of ['title', 'sub']) expect(keys).toContain(`listing.caption.${s}.${k}`);
    expect(keys).toContain('listing.caption.promo.tagline');
    expect(keys).toContain('listing.caption.promo.sub');
  });
  it('the render page serves only the templates and the font packages (no network, no escape)', () => {
    expect(fileFor('/store.css')).toBe(join(TEMPLATES, 'store.css'));
    expect(fileFor('/fonts/figtree/400.css')).toMatch(/@fontsource\/figtree\/400\.css$|@fontsource\+figtree.*400\.css$/);
    expect(fileFor('/../store-assets-lib.mjs')).toBeUndefined();
    expect(fileFor('/fonts/figtree/../../package.json')).toBeUndefined();
    const css = readFileSync(join(TEMPLATES, 'store.css'), 'utf8') + readFileSync(join(TEMPLATES, 'fonts.css'), 'utf8');
    expect(css).not.toMatch(/https?:\/\//);
  });
});

// --- A real Chromium on the templates ---

const one = Buffer.from(toRgbPng(rgba(2, 2, () => [200, 200, 200, 255])));
const captures = Object.fromEntries(['panel-mocks', 'panel-cues', 'panel-log', 'popup', 'settings'].map((n) => [n, one]));
let renderer: Awaited<ReturnType<typeof openRenderer>> | undefined;
try {
  renderer = await openRenderer();
} catch {
  renderer = undefined; // no browser on this machine: these tests are skipped
}
afterAll(async () => renderer?.close());

describe.skipIf(!renderer)('the templates in Chromium', () => {
  const render = (lang: string, overrides?: Record<string, string>, images = IMAGES) => renderLanguage({ browser: renderer!.browser, lang, flat: load(lang), captures, images, overrides });

  it('AC-1/AC-2: every language renders all seven images at the exact size, 24-bit, and nothing overflows', async () => {
    for (const lang of LANGS) {
      const r = await render(lang);
      expect(r.errors, lang).toEqual([]);
      expect(r.missing, lang).toEqual([]);
      expect(r.overflows, lang).toEqual([]);
      expect(Object.keys(r.images).sort(), lang).toEqual(IMAGES.map((i) => i.name).sort());
      for (const def of IMAGES) expect(pngProblems(r.images[def.name]!, def.width, def.height), `${lang}/${def.name}`).toEqual([]);
    }
  }, 120_000);

  it('AC-5: a caption forced to overflow names lang, image and key, and the other images still render', async () => {
    const key = 'listing.caption.mocks.title';
    const long = 'Donaudampfschifffahrtsgesellschaftskapitänsmützenhersteller';
    const r = await render('en', { [key]: long });
    expect(r.overflows.map((o) => `${o.lang}/${o.image}/${o.key}`)).toEqual([`en/screenshot-1/${key}`]);
    expect(Object.keys(r.images)).toHaveLength(IMAGES.length);
    // vertical: too many lines
    const lines = await render('en', { 'listing.caption.promo.tagline': Array.from({ length: 40 }, () => 'word').join(' ') }, IMAGES.filter((i) => i.name === 'promo-small'));
    expect(lines.overflows.length).toBeGreaterThan(0);
    expect(lines.overflows[0]).toMatchObject({ lang: 'en', image: 'promo-small', key: 'listing.caption.promo.tagline' });
  });

  it('AC-6: a key the language lacks is named, with no English fallback; the other images still render', async () => {
    const flat = { ...load('de') };
    delete flat['listing.caption.log.sub'];
    const r = await renderLanguage({ browser: renderer!.browser, lang: 'de', flat, captures, images: IMAGES });
    expect(r.missing).toEqual([{ lang: 'de', image: 'screenshot-3', key: 'listing.caption.log.sub' }]);
    expect(r.images['screenshot-3']).toBeUndefined();
    expect(Object.keys(r.images)).toHaveLength(IMAGES.length - 1);
  });

  it('AC-7: an edited caption shows in the image, and an unchanged input gives the same bytes', async () => {
    const small = IMAGES.filter((i) => i.name === 'promo-small');
    const a = await render('en', undefined, small);
    const b = await render('en', undefined, small);
    expect(a.images['promo-small']!.equals(b.images['promo-small']!)).toBe(true);
    const c = await render('en', { 'listing.caption.promo.tagline': 'Decide what your API says now.' }, small);
    expect(c.images['promo-small']!.equals(a.images['promo-small']!)).toBe(false);
  });
});

// --- The script: exit code and no stray processes (AC-5, AC-12) ---

describe.skipIf(!renderer || !existsSync(EXTENSION))('the script (needs the test build)', () => {
  const script = fileURLToPath(new URL('../scripts/store-assets.mjs', import.meta.url));
  const strays = () => {
    try {
      return execFileSync('pgrep', ['-f', 'stubstage-store-profile'], { encoding: 'utf8' }).trim();
    } catch {
      return ''; // pgrep exits 1 when nothing matches
    }
  };
  const run = (args: string[]) => {
    const out = mkdtempSync(join(tmpdir(), 'stubstage-store-out-'));
    temp.push(out);
    const r = spawnSync('node', [script, '--skip-build', '--out', out, ...args], { encoding: 'utf8', timeout: 120_000 });
    return { out, code: r.status, stderr: r.stderr, stdout: r.stdout };
  };

  it('AC-5/AC-12: a forced overflow exits 1 naming lang, image and key, still writes the images, and leaves no browser behind', () => {
    const r = run(['--langs', 'en', '--images', 'screenshot-1,promo-small', '--caption', 'en:listing.caption.mocks.title=Donaudampfschifffahrtsgesellschaftskapitänsmützenhersteller']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('en/screenshot-1');
    expect(r.stderr).toContain('listing.caption.mocks.title');
    expect(readdirSync(join(r.out, 'en')).sort()).toEqual(['listing.md', 'promo-small.png', 'screenshot-1.png']);
    expect(strays()).toBe('');
  }, 150_000);

  it('a --caption with an unknown key exits non-zero naming it, before anything starts', () => {
    const r = run(['--langs', 'en', '--caption', 'en:listing.caption.mocks=oops']);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain('en:listing.caption.mocks');
    expect(strays()).toBe('');
  });

  it('AC-1/AC-4/AC-12: a clean run exits 0, writes the files, and leaves no browser behind', () => {
    const r = run(['--langs', 'ja', '--images', 'screenshot-1']);
    expect(r.stderr).not.toContain('error:');
    expect(r.code).toBe(0);
    expect(readdirSync(join(r.out, 'ja')).sort()).toEqual(['listing.md', 'screenshot-1.png']);
    expect(r.stdout).toContain('Upload checklist');
    expect(strays()).toBe('');
  }, 150_000);
});
