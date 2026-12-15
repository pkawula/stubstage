// Texts of the extension: build step for the language files (docs/I18N.md).
//   node scripts/i18n.mjs            typed wrapper + compiled ASTs
//   node scripts/i18n.mjs wrapper    only the typed wrapper (shared/text/messages.generated.ts)
//   node scripts/i18n.mjs compile    only the compiled ASTs (shared/text/compiled/<lang>.json, one asset per language, plus the pseudo-locales en-XA, en-XL and ar-XB made from en.json)
// The source is `shared/text/locales/<lang>.json` (nested ICU MessageFormat). `en.json` is the source and the fallback.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { IntlMessageFormat } = require('intl-messageformat');

const here = fileURLToPath(new URL('.', import.meta.url));
export const localesDir = join(here, '..', 'shared', 'text', 'locales');
export const compiledDir = join(here, '..', 'shared', 'text', 'compiled');
export const wrapperFile = join(here, '..', 'shared', 'text', 'messages.generated.ts');

/** ICU element types of formatjs (`TYPE` of the parser). */
const T = { literal: 0, argument: 1, number: 2, date: 3, time: 4, select: 5, plural: 6, pound: 7, tag: 8 };

/** Parses one message to its AST. Throws on invalid ICU. Tags are plain text (`ignoreTag`). */
export function parseMessage(message) {
  return new IntlMessageFormat(message, 'en', undefined, { ignoreTag: true }).getAst();
}

/** A language file as `{ 'group.key': 'message' }`. Throws when a value is not a string or an object. */
export function flatten(tree, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out[path] = v;
    else if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v, path));
    else throw new Error(`${path}: a message must be a string`);
  }
  return out;
}

const tagPattern = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** The languages found in a folder: every valid `<tag>.json` (a JSON object of messages), `en` first. No code lists them. */
export function languageTags(dir) {
  const tags = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const tag = name.slice(0, -'.json'.length);
    if (!tagPattern.test(tag)) continue;
    try {
      const tree = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (!tree || typeof tree !== 'object' || Array.isArray(tree)) continue;
      flatten(tree);
    } catch {
      continue;
    }
    tags.push(tag);
  }
  return tags.sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
}

const strength = { plain: 0, date: 1, number: 2, plural: 3, select: 4 };

/**
 * The arguments of an AST: name to kind (`plain`, `number`, `date`, `plural`, `select`). When a name is used in several ways
 * the strongest kind wins. `options` lists the branches of a select.
 */
export function args(ast, out = {}) {
  const add = (name, kind, options) => {
    const old = out[name];
    if (!old || strength[kind] > strength[old.kind]) out[name] = { kind, options: options ?? old?.options };
    else if (options && old.kind === 'select') old.options = [...new Set([...(old.options ?? []), ...options])];
  };
  for (const el of ast) {
    if (el.type === T.argument) add(el.value, 'plain');
    else if (el.type === T.number) add(el.value, 'number');
    else if (el.type === T.date || el.type === T.time) add(el.value, 'date');
    else if (el.type === T.select || el.type === T.plural) {
      add(el.value, el.type === T.select ? 'select' : 'plural', el.type === T.select ? Object.keys(el.options) : undefined);
      for (const branch of Object.values(el.options)) args(branch.value, out);
    } else if (el.type === T.tag) args(el.children, out);
  }
  return out;
}

const describeArgs = (a) => Object.keys(a).sort().map((n) => `${n}:${a[n].kind}`).join(', ');

/**
 * Checks a language against English. A problem is a key not in `en.json`, invalid ICU, or argument names or kinds that differ from English.
 * A key the language lacks is not a problem (it shows in English); `missing` counts them. `en` and `lang` are flat `{ 'group.key': message }`.
 */
export function checkLanguage(en, lang) {
  const problems = [];
  for (const [key, message] of Object.entries(lang)) {
    if (!(key in en)) {
      problems.push({ key, reason: 'key is not in en.json' });
      continue;
    }
    let ast;
    try {
      ast = parseMessage(message);
    } catch (error) {
      problems.push({ key, reason: `invalid ICU: ${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    const want = describeArgs(args(parseMessage(en[key])));
    const got = describeArgs(args(ast));
    if (want !== got) problems.push({ key, reason: `arguments differ from English: en has [${want}], this has [${got}]` });
  }
  return { problems, missing: Object.keys(en).filter((key) => !(key in lang)).length };
}

/** CLDR order. `Intl.PluralRules` gives categories in an order that differs between Node versions (22 vs 24), so they are sorted into this one. */
const PLURAL_ORDER = ['zero', 'one', 'two', 'few', 'many', 'other'];

/** The plural categories a language needs, per `Intl.PluralRules` (`other` always), in CLDR order. `type` is `cardinal` or `ordinal`. An unknown tag gives `['other']`. */
export function pluralCategories(tag, type = 'cardinal') {
  try {
    const found = new Set(new Intl.PluralRules(tag, { type }).resolvedOptions().pluralCategories);
    found.add('other');
    return PLURAL_ORDER.filter((c) => found.has(c));
  } catch {
    return ['other'];
  }
}

/** Every plural of an AST as `{ type: 'cardinal' | 'ordinal', branches: string[] }`, nested ones included. */
function hasPound(ast) {
  return ast.some((el) => el.type === T.pound || (el.type === T.tag && hasPound(el.children)) || ((el.type === T.select || el.type === T.plural) && Object.values(el.options).some((b) => hasPound(b.value))));
}

function pluralsOf(ast, out = []) {
  for (const el of ast) {
    if (el.type === T.plural) out.push({ type: el.pluralType === 'ordinal' ? 'ordinal' : 'cardinal', branches: Object.keys(el.options), counted: Object.values(el.options).some((b) => hasPound(b.value)) });
    if (el.type === T.select || el.type === T.plural) for (const branch of Object.values(el.options)) pluralsOf(branch.value, out);
    else if (el.type === T.tag) pluralsOf(el.children, out);
  }
  return out;
}

/** The plural categories one message lacks for a language (`['few', 'many']`); an exact `=N` branch does not stand in for a category, and a plural of `=N` branches plus `other` only, with no `#` (no counted output), is exempt. */
export function missingPluralCategories(tag, message) {
  let ast;
  try {
    ast = parseMessage(message);
  } catch {
    return []; // invalid ICU is reported by checkLanguage
  }
  const missing = new Set();
  // A plural of exact values only (`=0 {..} other {..}`) is a choice between cases, not grammar: it needs no category.
  const grammatical = (p) => !(p.branches.some((b) => b.startsWith('=')) && p.branches.every((b) => b.startsWith('=') || b === 'other') && !p.counted);
  for (const p of pluralsOf(ast).filter(grammatical)) for (const category of pluralCategories(tag, p.type)) if (!p.branches.includes(category)) missing.add(category);
  return [...missing];
}

/** Plural problems of one language (flat messages): a plural without a category the language needs. Names the key. */
export function checkPlurals(tag, flat) {
  const problems = [];
  for (const [key, message] of Object.entries(flat)) {
    const missing = missingPluralCategories(tag, message);
    if (missing.length > 0) problems.push({ key, reason: `plural lacks ${missing.join(', ')} (${tag} needs ${pluralCategories(tag).join(', ')})` });
  }
  return problems;
}

/** The status file next to the language files (`<tag>: machine | reviewed`). Never a language (`languageTags`). */
export const STATUS_FILE = 'status.json';

/** The statuses of a folder: `{ tag: 'machine' | 'reviewed' }`. A missing, broken or unknown entry is left out (it counts as `machine`). */
export function readStatus(dir = localesDir) {
  try {
    const raw = JSON.parse(readFileSync(join(dir, STATUS_FILE), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => v === 'machine' || v === 'reviewed'));
  } catch {
    return {};
  }
}

/** The status each shipped translation carries, `{ tag: 'machine' | 'reviewed' }`. English (the source) and the pseudo-locales are not translations: no entry. A tag with no entry in the file is `machine`. */
export function languageStatuses(tags, status) {
  return Object.fromEntries(tags.filter((tag) => tag !== 'en' && !PSEUDO_TAGS.includes(tag)).map((tag) => [tag, status[tag] === 'reviewed' ? 'reviewed' : 'machine']));
}

const ident = /^[A-Za-z_$][\w$]*$/;
const quote = (s) => JSON.stringify(s);
const key = (k) => (ident.test(k) ? k : quote(k));

function paramType(a) {
  if (a.kind === 'select') {
    const opts = a.options ?? [];
    const named = opts.filter((o) => o !== 'other');
    if (named.length > 0 && named.every((o) => o === 'true' || o === 'false')) return 'boolean';
    return opts.map(quote).join(' | ');
  }
  if (a.kind === 'number' || a.kind === 'plural') return 'number';
  if (a.kind === 'date') return 'Date';
  return 'string | number';
}

/** The TypeScript type of one message: a string, or a function of named values. */
export function messageType(ast) {
  const a = args(ast);
  const names = Object.keys(a);
  if (names.length === 0) return 'string';
  return `(params: { ${names.map((n) => `${key(n)}: ${paramType(a[n])}`).join('; ')} }) => string`;
}

function typeOf(tree, indent) {
  const pad = '  '.repeat(indent);
  const lines = Object.entries(tree).map(([k, v]) => (typeof v === 'string' ? `${pad}  ${key(k)}: ${messageType(parseMessage(v))};` : `${pad}  ${key(k)}: ${typeOf(v, indent + 1)};`));
  return `{\n${lines.join('\n')}\n${pad}}`;
}

/** The source of the typed wrapper, made from `en.json`. Calling a key that is not there, or with the wrong values, fails `typecheck`. */
export function wrapperSource(enTree) {
  return `// Generated by scripts/i18n.mjs from shared/text/locales/en.json. Do not edit: run \`pnpm --filter @stubstage/extension i18n\`.
// A message without values is a string; one with values is a function of one object (plural and number: number, select: its options, date: Date).

export type Text = ${typeOf(enTree, 0)};
`;
}

function formatjs() {
  return require.resolve('@formatjs/cli/bin/formatjs');
}

/** Compiles flat messages to their ASTs with `formatjs compile --ast`. Returns `{ 'group.key': ast }`. */
export function compileFlat(flat) {
  const tmp = mkdtempSync(join(tmpdir(), 'stubstage-i18n-'));
  try {
    const input = join(tmp, 'in.json');
    const output = join(tmp, 'out.json');
    writeFileSync(input, JSON.stringify(flat));
    execFileSync(process.execPath, [formatjs(), 'compile', '--format', 'simple', '--ast', '--ignore-tag', input, '--out-file', output], { stdio: ['ignore', 'ignore', 'pipe'] });
    return JSON.parse(readFileSync(output, 'utf8'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Compiles one language file to its AST. Returns `{ 'group.key': ast }`. */
export function compileFile(file) {
  return compileFlat(flatten(JSON.parse(readFileSync(file, 'utf8'))));
}

/** The pseudo-locale (Chrome's convention): English made of accented letters and ~30% longer, to show text that is not translated or does not fit. Never shipped. */
export const PSEUDO = 'en-XA';
/** Long words: en-XA accents, every word of 4+ letters written twice with no break (German-like). Never shipped. */
export const PSEUDO_LONG = 'en-XL';
/** Right to left (Chrome's ar-XB): every word wrapped in RLO...PDF, arrows swapped. Never shipped. */
export const PSEUDO_RTL = 'ar-XB';
/** Every pseudo-locale: made at build from `en.json`, never a source file, never shipped by a production build. */
export const PSEUDO_TAGS = [PSEUDO, PSEUDO_LONG, PSEUDO_RTL];

const ACCENTS = {
  a: 'á', b: 'ƀ', c: 'ç', d: 'ď', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'í', j: 'ĵ', k: 'ķ', l: 'ĺ', m: 'ṁ',
  n: 'ñ', o: 'ó', p: 'ƥ', q: 'ɋ', r: 'ŕ', s: 'š', t: 'ť', u: 'ú', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
  A: 'Á', B: 'Ɓ', C: 'Ç', D: 'Ď', E: 'É', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Í', J: 'Ĵ', K: 'Ķ', L: 'Ĺ', M: 'Ṁ',
  N: 'Ñ', O: 'Ó', P: 'Ƥ', Q: 'Ɋ', R: 'Ŕ', S: 'Š', T: 'Ť', U: 'Ú', V: 'Ṽ', W: 'Ŵ', X: 'Ẋ', Y: 'Ý', Z: 'Ž',
};

/** Accents the letters of a piece of literal text and pads it by ~30% (`~`). Text without letters stays as it is. */
function pseudoText(literal) {
  const letters = (literal.match(/[A-Za-z]/g) ?? []).length;
  if (letters === 0) return literal;
  return literal.replace(/[A-Za-z]/g, (c) => ACCENTS[c]) + '~'.repeat(Math.ceil(letters * 0.3));
}

const accent = (s) => s.replace(/[A-Za-z]/g, (c) => ACCENTS[c]);

/** en-XL: accented, and each word of 4+ letters twice in a row with no break. Padding is not needed: the doubling is the length. */
function longText(literal) {
  return accent(literal).replace(/[A-Za-zÀ-ÿĀ-ſƀ-ɏḀ-ỿ]{4,}/g, (w) => w + w);
}

const RLO = '\u202E';
const PDF = '\u202C';
/** ar-XB: each word between RLO and PDF (it reads from the right), `←` and `→` swapped. */
function rtlText(literal) {
  return literal
    .replace(/[←→]/g, (c) => (c === '←' ? '→' : '←'))
    .replace(/[A-Za-z0-9]+(?:['’][A-Za-z]+)*/g, (w) => `${RLO}${w}${PDF}`);
}

const TRANSFORMS = { [PSEUDO]: pseudoText, [PSEUDO_LONG]: longText, [PSEUDO_RTL]: rtlText };

const escapeLiteral = (s, inPlural) => {
  const out = s.replace(/'/g, "''").replace(/[{}]/g, (c) => `'${c}'`);
  return inPlural ? out.replace(/#/g, "'#'") : out;
};

/** Prints an AST back to ICU, changing only the literal text. Arguments, keywords, offsets and `#` are kept. */
function printPseudo(ast, transform, inPlural = false) {
  return ast
    .map((el) => {
      switch (el.type) {
        case T.literal:
          return escapeLiteral(transform(el.value), inPlural);
        case T.argument:
          return `{${el.value}}`;
        case T.number:
        case T.date:
        case T.time: {
          const kind = el.type === T.number ? 'number' : el.type === T.date ? 'date' : 'time';
          const style = el.style == null ? '' : typeof el.style === 'string' ? `, ${el.style}` : `, ::${el.style.tokens ? el.style.tokens.map((t) => [t.stem, ...t.options].join('/')).join(' ') : el.style.pattern}`;
          return `{${el.value}, ${kind}${style}}`;
        }
        case T.select:
        case T.plural: {
          const kind = el.type === T.select ? 'select' : el.pluralType === 'ordinal' ? 'selectordinal' : 'plural';
          const offset = el.type === T.plural && el.offset ? ` offset:${el.offset}` : '';
          const branches = Object.entries(el.options).map(([k, v]) => ` ${k} {${printPseudo(v.value, transform, el.type === T.plural)}}`);
          return `{${el.value}, ${kind},${offset}${branches.join('')}}`;
        }
        case T.pound:
          return '#';
        default:
          return '';
      }
    })
    .join('');
}

/** The messages of a pseudo-locale (`en-XA` by default) made from flat English messages, as flat ICU text (so `checkLanguage` can judge them). */
export function pseudoMessages(en, tag = PSEUDO) {
  const transform = TRANSFORMS[tag];
  if (!transform) throw new Error(`${tag} is not a pseudo-locale`);
  return Object.fromEntries(Object.entries(en).map(([key, message]) => [key, printPseudo(parseMessage(message), transform)]));
}

/** Chrome's own `_locales` folders (https://developer.chrome.com/docs/extensions/reference/api/i18n#locales). A tag not here gets no `_locales` folder. */
export const CHROME_LOCALES = [
  'ar', 'am', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'en_AU', 'en_GB', 'en_US', 'es', 'es_419', 'et', 'fa', 'fi', 'fil', 'fr', 'gu', 'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'kn', 'ko', 'lt', 'lv', 'ml', 'mr', 'ms', 'nl', 'no', 'pl', 'pt_BR', 'pt_PT', 'ro', 'ru', 'sk', 'sl', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'vi', 'zh_CN', 'zh_TW',
];

/** Limits of the Chrome Web Store for the manifest texts (characters). */
export const MANIFEST_LIMITS = { 'manifest.name': 75, 'manifest.description': 132 };

/** The `_locales` folder of a language tag (`pt-BR` is `pt_BR`), or `undefined` when Chrome does not support it (or it is a pseudo-locale). */
export function chromeLocale(tag) {
  if (PSEUDO_TAGS.includes(tag)) return undefined;
  const folder = tag.replace(/-/g, '_').toLowerCase();
  return CHROME_LOCALES.find((l) => l.toLowerCase() === folder);
}

/** The text of a message that has no ICU arguments (quotes resolved), or `undefined` when it has some. */
function plainText(message) {
  const ast = parseMessage(message);
  return ast.every((el) => el.type === T.literal) ? ast.map((el) => el.value).join('') : undefined;
}

/** Problems of the manifest texts of one language (flat messages): ICU arguments, or a text longer than the store allows. */
export function checkManifestTexts(flat) {
  const problems = [];
  for (const [key, message] of Object.entries(flat)) {
    if (!key.startsWith('manifest.')) continue;
    let text;
    try {
      text = plainText(message);
    } catch {
      continue; // invalid ICU is reported by checkLanguage
    }
    if (text === undefined) {
      problems.push({ key, reason: 'a manifest text cannot have ICU arguments' });
      continue;
    }
    if (key === 'manifest.name' && text !== 'Stubstage') problems.push({ key, reason: 'the product name is not translated: it must be "Stubstage"' });
    const max = MANIFEST_LIMITS[key];
    if (max !== undefined && [...text].length > max) problems.push({ key, reason: `longer than ${max} characters (${[...text].length})` });
  }
  return problems;
}

/** The Chrome messages of one language: `manifest.name` becomes `manifest_name` (Chrome keys allow letters, digits and `_`). A language without manifest keys gives `{}`. */
export function manifestMessages(flat) {
  const out = {};
  for (const [key, message] of Object.entries(flat)) {
    if (!key.startsWith('manifest.')) continue;
    const text = plainText(message);
    if (text !== undefined) out[key.replace(/\./g, '_')] = { message: text };
  }
  return out;
}

/**
 * Writes `<out>/_locales/<folder>/messages.json` for every language with manifest texts and a Chrome-supported tag, from the language files.
 * Returns the folders written and the tags skipped for lack of Chrome support (the caller warns). Never writes a pseudo-locale.
 */
export function writeChromeLocales(from = localesDir, out) {
  const written = [];
  const skipped = [];
  for (const tag of languageTags(from).filter((t) => !PSEUDO_TAGS.includes(t))) {
    const messages = manifestMessages(flatten(JSON.parse(readFileSync(join(from, `${tag}.json`), 'utf8'))));
    if (Object.keys(messages).length === 0) continue;
    const folder = chromeLocale(tag);
    if (!folder) {
      skipped.push(tag);
      continue;
    }
    mkdirSync(join(out, '_locales', folder), { recursive: true });
    writeFileSync(join(out, '_locales', folder, 'messages.json'), JSON.stringify(messages, null, 2));
    written.push(folder);
  }
  return { written, skipped };
}

/** The tags a build ships: the pseudo-locales only in dev and test builds, never in production. */
export function shippedTags(tags, mode) {
  return mode === 'production' ? tags.filter((tag) => !PSEUDO_TAGS.includes(tag)) : tags;
}

/**
 * Writes one AST asset per language (`<out>/<tag>.json`) and `languages.json` (the tags found). Removes assets of languages that are gone.
 * With `pseudo`, the pseudo-locales (`en-XA`, `en-XL`, `ar-XB`) are made from `en.json` too (the build decides where it ships: `shippedTags`).
 */
export function compileAll(from = localesDir, out = compiledDir, { pseudo = false } = {}) {
  const tags = languageTags(from).filter((tag) => !PSEUDO_TAGS.includes(tag));
  if (pseudo && tags.includes('en')) tags.push(...PSEUDO_TAGS);
  tags.sort((a, b) => (a === 'en' ? -1 : b === 'en' ? 1 : a.localeCompare(b)));
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) if (name.endsWith('.json') && !tags.includes(name.slice(0, -5))) rmSync(join(out, name));
  for (const tag of tags) {
    const ast = PSEUDO_TAGS.includes(tag) ? compileFlat(pseudoMessages(flatten(JSON.parse(readFileSync(join(from, 'en.json'), 'utf8'))), tag)) : compileFile(join(from, `${tag}.json`));
    writeFileSync(join(out, `${tag}.json`), JSON.stringify(ast));
  }
  writeFileSync(join(out, 'languages.json'), JSON.stringify(tags));
  return tags;
}

export function writeWrapper(from = localesDir, to = wrapperFile) {
  writeFileSync(to, wrapperSource(JSON.parse(readFileSync(join(from, 'en.json'), 'utf8'))));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const what = process.argv[2] ?? 'all';
  if (!existsSync(join(localesDir, 'en.json'))) throw new Error('shared/text/locales/en.json is missing');
  if (what === 'all' || what === 'wrapper') writeWrapper();
  if (what === 'all' || what === 'compile') compileAll(localesDir, compiledDir, { pseudo: true });
}
