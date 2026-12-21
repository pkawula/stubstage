// Store images (#145): the pure parts of `pnpm store:assets`: image list, caption keys, overflow check, PNG format. No browser here.
import { crc32, deflateSync, inflateSync } from 'node:zlib';

/** The images of one language, with the exact size the Chrome Web Store asks for. */
export const IMAGES = [
  ...[1, 2, 3, 4, 5].map((n) => ({ name: `screenshot-${n}`, template: `screenshot-${n}.html`, width: 1280, height: 800 })),
  { name: 'promo-small', template: 'promo-small.html', width: 440, height: 280 },
  { name: 'promo-marquee', template: 'promo-marquee.html', width: 1400, height: 560 },
];

/** The keys a template binds its texts to: every `data-key="..."`. */
export const keysOfTemplate = (html) => [...html.matchAll(/\sdata-key="([^"]+)"/g)].map((m) => m[1]);

/** `--caption` overrides whose key no template binds (`captions`: `{ lang: { key: text } }`, `keys`: every key of every template): `lang:key` each. */
export const unknownCaptionKeys = (captions, keys) => Object.entries(captions).flatMap(([lang, byKey]) => Object.keys(byKey).filter((k) => !keys.includes(k)).map((k) => `${lang}:${k}`));

/** Texts of the template for one language. `missing`: keys the language lacks (no English fallback). `overrides`: `{ key: text }` for tests. */
export function resolveCaptions({ flat, keys, overrides = {} }) {
  const values = {};
  const missing = [];
  for (const key of keys) {
    const text = key in overrides ? overrides[key] : flat[key];
    if (typeof text !== 'string' || text === '') missing.push(key);
    else values[key] = text;
  }
  return { values, missing };
}

/**
 * Overflows among the measured caption boxes of one image. A box is `{ key, scrollWidth, clientWidth, scrollHeight, clientHeight, height, lineHeight, maxLines, left, top, right, bottom }`
 * (pixels; the last four are relative to the image). Problems: a word wider than its box (horizontal), more lines than the box allows (vertical),
 * text cut off by the box, text outside the image.
 * @returns {{ lang: string, image: string, key: string, reason: string }[]}
 */
export function findOverflows({ lang, image, width, height, boxes }) {
  const out = [];
  for (const b of boxes) {
    const why = [];
    if (b.scrollWidth > b.clientWidth + 1) why.push(`a word is wider than its box (${b.scrollWidth}px in ${b.clientWidth}px)`);
    if (b.scrollHeight > b.clientHeight + b.lineHeight * 0.25) why.push(`text is cut off (${b.scrollHeight}px in ${b.clientHeight}px)`);
    const lines = Math.round(b.height / b.lineHeight);
    if (b.maxLines && lines > b.maxLines) why.push(`${lines} lines, at most ${b.maxLines}`);
    if (b.left < 0 || b.top < 0 || b.right > width + 1 || b.bottom > height + 1) why.push('outside the image');
    for (const reason of why) out.push({ lang, image, key: b.key, reason });
  }
  return out;
}

// --- PNG ---

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunks(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  const out = [];
  for (let at = 8; at + 12 <= buf.length; ) {
    const len = buf.readUInt32BE(at);
    out.push({ type: buf.toString('latin1', at + 4, at + 8), data: buf.subarray(at + 8, at + 8 + len) });
    at += 12 + len;
  }
  return out;
}

/** Size and pixel format from the header. Color type 2 = RGB (24-bit), 6 = RGBA. */
export function pngInfo(buf) {
  const ihdr = chunks(buf).find((c) => c.type === 'IHDR');
  if (!ihdr) throw new Error('PNG without a header');
  return { width: ihdr.data.readUInt32BE(0), height: ihdr.data.readUInt32BE(4), bitDepth: ihdr.data[8], colorType: ihdr.data[9], interlace: ihdr.data[12] };
}

/** What is wrong with an output image: not the exact size, or not 24-bit without alpha. */
export function pngProblems(buf, width, height) {
  let info;
  try {
    info = pngInfo(buf);
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
  const out = [];
  if (info.width !== width || info.height !== height) out.push(`size ${info.width}x${info.height}, want ${width}x${height}`);
  if (info.colorType !== 2 || info.bitDepth !== 8) out.push(`not 24-bit RGB (color type ${info.colorType}, ${info.bitDepth} bits): the store takes no alpha channel`);
  return out;
}

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

const chunk = (type, data) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
};

/** The same picture as 24-bit RGB without alpha (transparent pixels are laid over white). Takes 8-bit RGB or RGBA, not interlaced. */
export function toRgbPng(buf) {
  const info = pngInfo(buf);
  if (info.bitDepth !== 8 || info.interlace !== 0 || (info.colorType !== 2 && info.colorType !== 6)) throw new Error(`PNG format not supported (color type ${info.colorType}, ${info.bitDepth} bits)`);
  if (info.colorType === 2) return buf;
  const { width, height } = info;
  const raw = inflateSync(Buffer.concat(chunks(buf).filter((c) => c.type === 'IDAT').map((c) => c.data)));
  const bpp = 4;
  const stride = width * bpp;
  const prev = Buffer.alloc(stride);
  const cur = Buffer.alloc(stride);
  const rgb = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      cur[i] = (f === 0 ? x : f === 1 ? x + a : f === 2 ? x + b : f === 3 ? x + ((a + b) >> 1) : x + paeth(a, b, c)) & 255;
    }
    const row = y * (width * 3 + 1);
    rgb[row] = 0;
    for (let px = 0; px < width; px++) {
      const al = cur[px * 4 + 3] / 255;
      for (let k = 0; k < 3; k++) rgb[row + 1 + px * 3 + k] = Math.round(cur[px * 4 + k] * al + 255 * (1 - al));
    }
    cur.copy(prev);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rgb, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// --- Command line and report ---

/** `--langs en,de`, `--images screenshot-1,promo-small`, `--out dir`, `--skip-build`, `--caption lang:key=text` (a caption override, to try an overflow). */
export function parseArgs(argv) {
  const o = { langs: undefined, images: undefined, out: undefined, skipBuild: false, captions: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--langs') o.langs = next().split(',');
    else if (a === '--images') o.images = next().split(',');
    else if (a === '--out') o.out = next();
    else if (a === '--skip-build') o.skipBuild = true;
    else if (a === '--caption') {
      const m = /^([A-Za-z-]+):([^=]+)=(.*)$/s.exec(next());
      if (!m) throw new Error('--caption wants lang:key=text');
      (o.captions[m[1]] ??= {})[m[2]] = m[3];
    } else throw new Error(`unknown option ${a}`);
  }
  return o;
}

/** What the owner does in the Chrome Web Store dashboard (AC-11), per language. */
export function uploadChecklist(langs, out = 'store-assets') {
  const lines = ['', 'Upload checklist (Chrome Web Store dashboard > Store listing, one language at a time):'];
  for (const lang of langs) {
    lines.push(`  [ ] ${lang}: choose the language, paste Summary and Description from ${out}/${lang}/listing.md,`);
    lines.push(`      upload ${out}/${lang}/screenshot-1.png .. screenshot-5.png (1280x800), promo-small.png (440x280), promo-marquee.png (1400x560)`);
  }
  lines.push('  [ ] Look at every image once (captions readable, Japanese line breaks, no missing glyphs) before you save.');
  return lines.join('\n');
}
