import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { flatten, localesDir } from '../scripts/i18n.mjs';
import { hashOf } from '../scripts/i18n-translate.mjs';
import { buildListing, checkKeys, LANGS, listingKeys, runListing, SUMMARY_MAX } from '../scripts/store-listing-lib.mjs';

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const stateDir = join(scripts, 'i18n-data', 'state');
const load = (tag: string) => flatten(JSON.parse(readFileSync(join(localesDir, `${tag}.json`), 'utf8')) as Record<string, unknown>);
const en = load('en');
const temp: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'stubstage-listing-'));
  temp.push(d);
  return d;
};
afterAll(() => temp.forEach((d) => rmSync(d, { recursive: true, force: true })));

// --- AC-3: every caption text comes from a key (extends to templates in 145b) ---

describe('AC-3: listing text is bound to keys of en.json', () => {
  const files = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) files(full, out);
      else if (/^store-.*\.(mjs|html|css)$/.test(name) || /\.(html|svg)$/.test(name)) out.push(full);
    }
    return out;
  };
  const sources = [...readdirSync(scripts).filter((n) => /^store-.*\.mjs$/.test(n)).map((n) => join(scripts, n)), ...(() => { try { return files(join(scripts, 'store-templates')); } catch { return []; } })()];
  it('finds the listing sources', () => expect(sources.length).toBeGreaterThan(0));
  it('every `listing.*` reference in them is a key (or a key group) of en.json', () => {
    const keys = Object.keys(en);
    for (const file of sources) {
      const refs = [...readFileSync(file, 'utf8').matchAll(/['"`](listing\.[A-Za-z0-9_.]*[A-Za-z0-9_])['"`]/g)].map((m) => m[1] as string).filter((r) => r !== 'listing.md');
      for (const ref of refs) expect(keys.some((k) => k === ref || k.startsWith(`${ref}.`)), `${file}: ${ref}`).toBe(true);
    }
  });
  it('en.json has captions and demo names for the five screens', () => {
    for (const s of ['mocks', 'cues', 'log', 'popup', 'settings']) {
      expect(en[`listing.caption.${s}.title`], s).toBeTruthy();
      expect(en[`listing.caption.${s}.sub`], s).toBeTruthy();
    }
    expect(Object.keys(en).filter((k) => k.startsWith('listing.demo.')).length).toBeGreaterThanOrEqual(3);
  });
  it('the listing builder takes every word from the keys: a changed key changes the text', () => {
    const text = buildListing({ ...en, 'listing.description.intro': 'CHANGED INTRO' });
    expect(text).toContain('CHANGED INTRO');
    expect(text).not.toContain(en['listing.description.intro']);
  });
});

// --- AC-6: missing keys fail, stale keys warn ---

describe('AC-6: missing and stale keys', () => {
  const state = { lang: 'pl', hashes: Object.fromEntries(Object.entries(en).map(([k, v]) => [k, hashOf(v)])) };
  it('a complete language has nothing missing or stale', () => {
    expect(checkKeys({ flat: en, en, state })).toEqual({ missing: [], stale: [] });
  });
  it('a missing key is listed, with no English fallback', () => {
    const rest = { ...en };
    delete rest['listing.caption.log.title'];
    const r = checkKeys({ flat: rest, en, state });
    expect(r.missing).toEqual(['listing.caption.log.title']);
  });
  it('a key whose English changed since translation is stale, not missing', () => {
    const r = checkKeys({ flat: en, en: { ...en, 'listing.caption.log.sub': 'New English' }, state });
    expect(r).toEqual({ missing: [], stale: ['listing.caption.log.sub'] });
  });
  it('only listing.* and manifest.description are required', () => {
    expect(listingKeys(en).every((k) => k.startsWith('listing.') || k === 'manifest.description')).toBe(true);
    const r = checkKeys({ flat: { 'common.save': 'x' }, en, state });
    expect(r.missing).toEqual(listingKeys(en));
  });
  const mk = (flats: Record<string, Record<string, string>>) => {
    const locales = tempDir();
    const states = tempDir();
    for (const [tag, flat] of Object.entries(flats)) {
      const tree: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(flat)) {
        const parts = k.split('.');
        let o = tree;
        for (const p of parts.slice(0, -1)) o = (o[p] ??= {}) as Record<string, unknown>;
        o[parts[parts.length - 1] as string] = v;
      }
      writeFileSync(join(locales, `${tag}.json`), JSON.stringify(tree));
      if (tag !== 'en') writeFileSync(join(states, `${tag}.json`), JSON.stringify({ lang: tag, hashes: Object.fromEntries(Object.entries(flat).map(([k]) => [k, hashOf(en[k] ?? '')])) }));
    }
    return { locales, states, out: tempDir() };
  };
  it('the run exits 1 naming lang and keys when a language misses keys, and still writes the others', () => {
    const pl = { ...en };
    delete pl['listing.demo.slowSearch'];
    const p = mk({ en, pl });
    const r = runListing({ langs: ['en', 'pl'], locales: p.locales, state: p.states, out: p.out });
    expect(r.code).toBe(1);
    expect(r.errors.join('\n')).toContain('pl');
    expect(r.errors.join('\n')).toContain('listing.demo.slowSearch');
    expect(readFileSync(join(p.out, 'en', 'listing.md'), 'utf8')).toContain('Stubstage');
    expect(() => readFileSync(join(p.out, 'pl', 'listing.md'), 'utf8')).toThrow();
  });
  it('the run exits 0 with a warning when English changed since translation', () => {
    const pl = { ...en };
    const changed = { ...en, 'listing.caption.log.sub': 'New English' };
    const q = mk({ en: changed, pl });
    // pl state hashes were made from the old English
    const r = runListing({ langs: ['en', 'pl'], locales: q.locales, state: q.states, out: q.out });
    expect(r.code).toBe(0);
    expect(r.warnings.join('\n')).toContain('listing.caption.log.sub');
  });
});

// --- AC-8: listing.md ---

describe('AC-8: the listing text', () => {
  it('en: summary is manifest.description, at most 132 characters, and has the product line', () => {
    expect(en['manifest.description']!.length).toBeLessThanOrEqual(SUMMARY_MAX);
    expect(en['manifest.description']).toBe('Decide what your API says next. Mock fetch and XHR responses on the sites you choose, in order, slow or failing.');
  });
  it.each(LANGS)('%s: listing.md has the summary, the tagline once, and the formatting rules', (tag) => {
    const flat = load(tag);
    const md = buildListing(flat);
    expect(md).toContain(flat['manifest.description']!);
    const [head, desc] = md.split('\n## Description\n') as [string, string];
    expect(head).toContain('## Summary');
    expect(desc).toBeTruthy();
    // tagline once: in the summary, not as the first line of the description
    expect(desc.trimStart().startsWith(en['listing.caption.promo.tagline']!)).toBe(false);
    if (tag === 'en') expect(md.split('Decide what your API says next.').length - 1).toBe(1);
    expect(md.endsWith('\n')).toBe(true);
    expect(md).not.toMatch(/\n\n\n/);
    // paragraphs: a blank line between; inside one, only bullets or a heading line may start a new line
    for (const block of desc.trim().split('\n\n')) {
      const lines = block.split('\n');
      const rest = lines.slice(lines[0]!.startsWith('•') ? 0 : 1);
      expect(rest.every((l) => l.startsWith('• ')), `hard wrap in: ${block.slice(0, 60)}`).toBe(true);
    }
    expect((desc.match(/^• /gm) ?? []).length).toBe(Object.keys(flat).filter((k) => /^listing\.description\.[a-z]+\.i\d+$/.test(k)).length);
  });
  it('en: bullets are one per line and the description matches the store text', () => {
    const md = buildListing(en);
    expect(md).toContain('WHAT YOU CAN DO\n• Answer a request with your own status, headers and body\n• Answer in order:');
    expect(md).toContain('\n\nMADE TO STAY OUT OF YOUR WAY\n• ');
    expect(md).toContain('Free. Website and docs: https://stubstage.com');
  });
  it('the summary of every language is at most 132 characters', () => {
    for (const tag of LANGS) expect(load(tag)['manifest.description']!.length, tag).toBeLessThanOrEqual(SUMMARY_MAX);
  });
  it('the shipped language files have all listing keys, and the real run passes', () => {
    const out = tempDir();
    const r = runListing({ langs: [...LANGS], locales: localesDir, state: stateDir, out });
    expect(r.errors).toEqual([]);
    expect(r.code).toBe(0);
    for (const tag of LANGS) expect(readFileSync(join(out, tag, 'listing.md'), 'utf8')).toContain(load(tag)['manifest.description']!);
  });
});
