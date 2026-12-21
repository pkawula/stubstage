// Store listing text (#145): `store-assets/<lang>/listing.md` from the `listing.*` and `manifest.description` keys of the language files.
// Pure parts and a small runner; no browser. No English fallback: a key missing in a language fails the run for that language.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { flatten } from './i18n.mjs';
import { hashOf } from './i18n-translate.mjs';

/** The languages of the store listing (no pseudo-locales). */
export const LANGS = ['en', 'pl', 'de', 'es', 'ja'];
/** Chrome Web Store summary limit (characters). */
export const SUMMARY_MAX = 132;
/** Sections of the description, in order: `listing.description.<section>.title` and `.i1`, `.i2`, ... */
const SECTIONS = ['can', 'stay', 'private', 'good'];

/** Keys the listing needs: all of `listing.*` and the summary. */
export const listingKeys = (en) => Object.keys(en).filter((k) => k.startsWith('listing.') || k === 'manifest.description');

/** `missing`: needed keys the language lacks. `stale`: keys whose English changed since the translation (per state hashes), a warning only. */
export function checkKeys({ flat, en, state }) {
  const keys = listingKeys(en);
  const missing = keys.filter((k) => typeof flat[k] !== 'string' || flat[k] === '');
  const hashes = state?.hashes ?? {};
  const stale = keys.filter((k) => !missing.includes(k) && k in hashes && hashes[k] !== hashOf(en[k]));
  return { missing, stale };
}

/** The listing.md text of one language (flat messages). Paragraphs: one blank line; bullets one per line; no hard wraps. */
export function buildListing(flat) {
  const items = (section) =>
    Object.keys(flat)
      .filter((k) => new RegExp(`^listing\\.description\\.${section}\\.i\\d+$`).test(k))
      .sort((a, b) => Number(a.split('.i').pop()) - Number(b.split('.i').pop()))
      .map((k) => `• ${flat[k]}`);
  const blocks = [flat['listing.description.intro']];
  for (const s of SECTIONS) blocks.push([flat[`listing.description.${s}.title`], ...items(s)].join('\n'));
  blocks.push(flat['listing.description.footer']);
  const summary = flat['manifest.description'];
  return `# Stubstage listing\n\n## Summary (max ${SUMMARY_MAX} characters, ${[...summary].length})\n${summary}\n\n## Description\n${blocks.join('\n\n')}\n`;
}

const readFlat = (file) => flatten(JSON.parse(readFileSync(file, 'utf8')));

/** Writes `<out>/<lang>/listing.md` for each language that has every key. Returns `{ code, errors, warnings }`: code 1 if a language misses keys or the summary is too long. */
export function runListing({ langs = LANGS, locales, state, out }) {
  const en = readFlat(join(locales, 'en.json'));
  const errors = [];
  const warnings = [];
  for (const lang of langs) {
    const file = join(locales, `${lang}.json`);
    if (!existsSync(file)) {
      errors.push(`${lang}: no language file`);
      continue;
    }
    const flat = lang === 'en' ? en : readFlat(file);
    const stateFile = join(state, `${lang}.json`);
    const st = lang !== 'en' && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null;
    const { missing, stale } = checkKeys({ flat, en, state: st });
    if (missing.length > 0) {
      errors.push(`${lang}: missing ${missing.length} key${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`);
      continue;
    }
    if ([...flat['manifest.description']].length > SUMMARY_MAX) {
      errors.push(`${lang}: summary longer than ${SUMMARY_MAX} characters`);
      continue;
    }
    if (stale.length > 0) warnings.push(`${lang}: English changed since translation: ${stale.join(', ')}`);
    mkdirSync(join(out, lang), { recursive: true });
    writeFileSync(join(out, lang, 'listing.md'), buildListing(flat));
  }
  return { code: errors.length > 0 ? 1 : 0, errors, warnings };
}
