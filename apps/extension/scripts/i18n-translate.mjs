// Translation tooling for the language files (docs/I18N.md, "How to translate"). Dev only: no network, no key, never in CI.
//   node scripts/i18n-translate.mjs prepare <lang> [--work <dir>] [--batch-size <n>]   batch files of what still needs a translation
//   node scripts/i18n-translate.mjs apply <lang> [<file>]                             a translator output file, or a checker verdict file; no file: only drop what left en.json
//   node scripts/i18n-translate.mjs check-input <lang> [--work <dir>] [--batch-size <n>]   review packets for the checker
//   node scripts/i18n-translate.mjs adopt <lang>                                      record hashes for translated keys that have none
//   node scripts/i18n-translate.mjs mark-reviewed <lang>                              a person reviewed the language: status `reviewed`
// The translating and the checking are done by subagents of a Claude Code session (`i18n-prompts/`); this file only prepares what they need
// and is the gate that decides what may be written: `apply` never writes a file that fails the validity test.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { args, checkLanguage, checkManifestTexts, checkPlurals, flatten, languageTags, localesDir, MANIFEST_LIMITS, parseMessage, pluralCategories, readStatus, STATUS_FILE } from './i18n.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));

/** Where things are. Tests pass their own. */
export const defaultPaths = {
  /** The language files and the status file. */
  locales: localesDir,
  /** Committed data: `glossary.json`, `limits.json`, `state/<lang>.json`. */
  data: join(here, 'i18n-data'),
  /** Work dir (gitignored): `<work>/<lang>/batch-*.json`, `review-*.json`. */
  work: join(here, '..', '.i18n-work'),
  /** Source files searched for the use of each message. */
  src: join(here, '..'),
};

/** Unusable input (bad file, schema, language): the CLI exits non-zero. A rejected message is not one. */
export class UsageError extends Error {}

export const DEFAULT_BATCH_SIZE = 40;
const tagOk = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export const hashOf = (source) => createHash('sha1').update(source).digest('hex').slice(0, 12);
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const groupOf = (key) => key.split('.')[0];
const chars = (s) => [...s].length;

function assertLang(lang) {
  if (typeof lang !== 'string' || !tagOk.test(lang)) throw new UsageError(`"${lang}" is not a language tag (like pl, de, pt-BR)`);
  if (lang === 'en') throw new UsageError('en is the source language: it is not translated');
}

// --- data ---

export function loadData(paths = defaultPaths) {
  const glossary = readJson(join(paths.data, 'glossary.json'));
  const limits = readJson(join(paths.data, 'limits.json'));
  return { glossary, limitKeys: new Set(limits.keys) };
}

const emptyState = (lang) => ({ lang, hashes: {}, terms: {}, flags: {}, stillFlagged: {}, unchecked: [], machineSince: [] });
const stateFile = (paths, lang) => join(paths.data, 'state', `${lang}.json`);

export function loadState(paths, lang) {
  const file = stateFile(paths, lang);
  if (!existsSync(file)) return emptyState(lang);
  return { ...emptyState(lang), ...readJson(file), lang };
}

/** Writes the state with its keys in `en.json` order (stable diffs). */
function saveState(paths, state, enKeys) {
  const order = new Map(enKeys.map((k, i) => [k, i]));
  const byEn = (obj) => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9) || a.localeCompare(b)));
  const listed = (list) => [...new Set(list)].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9) || a.localeCompare(b));
  writeJson(stateFile(paths, state.lang), {
    lang: state.lang,
    hashes: byEn(state.hashes),
    terms: Object.fromEntries(Object.entries(state.terms).sort(([a], [b]) => a.localeCompare(b))),
    flags: byEn(state.flags),
    stillFlagged: byEn(state.stillFlagged),
    unchecked: listed(state.unchecked),
    machineSince: listed(state.machineSince),
  });
}

const enTree = (paths) => readJson(join(paths.locales, 'en.json'));
const langPath = (paths, lang) => join(paths.locales, `${lang}.json`);
const readLang = (paths, lang) => (existsSync(langPath(paths, lang)) ? flatten(readJson(langPath(paths, lang))) : {});

/** The language file as a tree: the keys of `flat` in the order and nesting of `en.json`. */
function treeLike(en, flat, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(en)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      if (path in flat) out[k] = flat[path];
    } else {
      const sub = treeLike(v, flat, path);
      if (Object.keys(sub).length > 0) out[k] = sub;
    }
  }
  return out;
}

// --- where a message is used ---

const skipDirs = new Set(['node_modules', '.output', '.wxt', '.i18n-work', 'scripts', 'e2e', 'compiled', 'locales', 'test-results', 'playwright-report']);

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (skipDirs.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== 'messages.generated.ts' && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** `{ 'group.key': ['relative/file.ts', ...] }`: the files that read each message (`text.group.key`, or `__MSG_group_key__` for the manifest). */
export function usageIndex(src, enKeys) {
  const refs = [];
  for (const file of sourceFiles(src)) {
    const body = readFileSync(file, 'utf8');
    const found = new Set([...body.matchAll(/\btext\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g)].map((m) => m[1]));
    refs.push({ file: relative(src, file), found, body });
  }
  const out = {};
  for (const key of enKeys) {
    const underscored = key.replace(/\./g, '_');
    out[key] = refs
      .filter(({ found, body }) => [...found].some((ref) => ref === key || key.startsWith(`${ref}.`)) || (key.startsWith('manifest.') && body.includes(underscored)))
      .map((r) => r.file)
      .sort();
  }
  return out;
}

// --- per message facts ---

/** Maximum length in characters and whether it is hard: `manifest.*` and the keys of `limits.json` are hard, the rest is a hint. */
export function maxLengthOf(key, source, limitKeys) {
  if (key === 'manifest.description') return { chars: MANIFEST_LIMITS['manifest.description'], hard: true };
  if (key.startsWith('manifest.')) return { chars: MANIFEST_LIMITS['manifest.name'], hard: true };
  const hard = limitKeys.has(key);
  // A hard limit leaves room for ordinary translations of short buttons ("Add" -> "Hinzufügen"); the soft hint stays 1.5x.
  const max = hard ? Math.max(Math.ceil(chars(source) * 2), chars(source) + 10) : Math.max(Math.ceil(chars(source) * 1.5), chars(source) + 6);
  return { chars: max, hard };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = (term) => new RegExp(`(?<![A-Za-z0-9])${escapeRe(term)}(?![A-Za-z0-9])`, 'g');

/** The do-not-translate terms that appear in a message. */
export const dntIn = (source, dnt) => dnt.filter((term) => termRe(term).test(source));

function hasPlural(message) {
  try {
    return JSON.stringify(parseMessage(message)).includes('"pluralType"');
  } catch {
    return false;
  }
}

/** Why a translation may not be written, or `undefined` when it may. The one gate of `apply`. */
export function rejectReason({ key, source, message, lang, en, dnt, limitKeys }) {
  // An empty English message (a hint with nothing to say) has an empty translation; any other message needs words.
  if (typeof message !== 'string' || (message.trim() === '' && source.trim() !== '')) return 'empty message';
  const flat = { [key]: message };
  const icu = checkLanguage(en, flat).problems[0];
  if (icu) return icu.reason;
  const manifest = checkManifestTexts(flat)[0];
  if (manifest) return manifest.reason;
  const plural = checkPlurals(lang, flat)[0];
  if (plural) return plural.reason;
  for (const term of dntIn(source, dnt)) if (!termRe(term).test(message)) return `drops or alters "${term}" (do not translate)`;
  const max = maxLengthOf(key, source, limitKeys);
  if (max.hard && chars(message) > max.chars) return `longer than ${max.chars} characters (${chars(message)})`;
  return undefined;
}

// --- what is pending ---

/** `{ items: [{ key, kind: 'new' | 'changed' | 'flagged', previous?, flag? }], removed: [key] }` for a language, in `en.json` order. */
export function pending(en, lang, state) {
  const items = [];
  for (const [key, source] of Object.entries(en)) {
    if (!(key in lang)) {
      items.push({ key, kind: 'new' });
      continue;
    }
    const hash = state.hashes[key];
    if (hash !== undefined && hash !== hashOf(source)) items.push({ key, kind: 'changed', previous: lang[key] });
    else if (state.flags[key]?.round === 'queued') items.push({ key, kind: 'flagged', previous: lang[key], flag: state.flags[key].reason });
  }
  const removed = [...new Set([...Object.keys(lang), ...Object.keys(state.hashes)])].filter((key) => !(key in en));
  return { items, removed };
}

function messageEntry({ key, kind, previous, flag }, en, lang, ctx) {
  const source = en[key];
  const max = maxLengthOf(key, source, ctx.limitKeys);
  const parsed = args(parseMessage(source));
  const entry = {
    key,
    kind,
    source,
    hash: hashOf(source),
    usedIn: ctx.usage[key] ?? [],
    maxLength: { chars: max.chars, hard: max.hard, rule: max.hard ? 'hard: longer is rejected' : 'about as long as English, at most 1.5x' },
    args: Object.fromEntries(Object.entries(parsed).map(([n, a]) => [n, a.options ? { kind: a.kind, options: a.options } : { kind: a.kind }])),
    pluralCategories: hasPlural(source) ? pluralCategories(lang) : [],
    dnt: dntIn(source, ctx.glossary.dnt),
  };
  if (previous !== undefined) entry.previousTranslation = previous;
  if (flag !== undefined) entry.checkerReason = flag;
  return entry;
}

function chunk(messages, size) {
  const groups = new Map();
  for (const m of messages) {
    const g = groupOf(m.key);
    groups.set(g, [...(groups.get(g) ?? []), m]);
  }
  const out = [];
  for (const [group, list] of groups) for (let i = 0; i < list.length; i += size) out.push({ group, index: Math.floor(i / size) + 1, messages: list.slice(i, i + size) });
  return out;
}

const header = (lang, state, glossary) => ({ lang, pluralCategories: pluralCategories(lang), glossary: glossary.terms, dnt: glossary.dnt, termChoices: state.terms, notes: glossary.notes });
const workDir = (paths, lang) => join(paths.work, lang);
const clearWork = (dir, prefix) => {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) if (name.startsWith(prefix) && name.endsWith('.json')) rmSync(join(dir, name));
};

/**
 * Writes the batch files of what still needs a translation (new, changed, flagged by the checker) and returns the counts.
 * Only messages not yet applied are listed, so interrupted work resumes by running it again.
 */
export function prepare(lang, { paths = defaultPaths, batchSize = DEFAULT_BATCH_SIZE } = {}) {
  assertLang(lang);
  const en = flatten(enTree(paths));
  const state = loadState(paths, lang);
  const { glossary, limitKeys } = loadData(paths);
  const current = readLang(paths, lang);
  const { items, removed } = pending(en, current, state);
  const dir = workDir(paths, lang);
  clearWork(dir, 'batch-');
  const usage = items.length > 0 ? usageIndex(paths.src, Object.keys(en)) : {};
  const ctx = { usage, limitKeys, glossary };
  const lines = chunk(items.map((i) => messageEntry(i, en, lang, ctx)), batchSize);
  const files = [];
  for (const { group, index, messages } of lines) {
    const id = `batch-${group}-${index}`;
    const file = join(dir, `${id}.json`);
    writeJson(file, { kind: 'batch', id, ...header(lang, state, glossary), messages });
    files.push(file);
  }
  const count = (kind) => items.filter((i) => i.kind === kind).length;
  const untracked = Object.keys(en).filter((key) => key in current && state.hashes[key] === undefined);
  return { lang, new: count('new'), changed: count('changed'), flagged: count('flagged'), removed: removed.length, untracked: untracked.length, total: items.length, batches: files.length, files };
}

export const formatPrepare = (r) =>
  `${r.lang}: pending ${r.total} (new ${r.new}, changed ${r.changed}, flagged for retranslation ${r.flagged}), ${r.batches} batch${r.batches === 1 ? '' : 'es'}${r.removed ? `, ${r.removed} removed from en.json (apply drops them)` : ''}${r.untracked ? `\n${r.untracked} key${r.untracked === 1 ? '' : 's'} untracked (translated, no hash: later English changes are not detected): run \`adopt ${r.lang}\`` : ''}${r.files.length ? '\napply ALL outputs of this prepare before running prepare again (it re-splits the batches)' : ''}\n${r.files.map((f) => `  ${f}`).join('\n')}`.trimEnd();

/** Review packets for the checker: every message applied and not yet checked, with source, translation and context. */
export function checkInput(lang, { paths = defaultPaths, batchSize = DEFAULT_BATCH_SIZE } = {}) {
  assertLang(lang);
  const en = flatten(enTree(paths));
  const translated = readLang(paths, lang);
  const state = loadState(paths, lang);
  const { glossary, limitKeys } = loadData(paths);
  const keys = Object.keys(en).filter((k) => state.unchecked.includes(k) && k in translated);
  const dir = workDir(paths, lang);
  clearWork(dir, 'review-');
  const usage = keys.length > 0 ? usageIndex(paths.src, Object.keys(en)) : {};
  const ctx = { usage, limitKeys, glossary };
  const messages = keys.map((key) => ({ ...messageEntry({ key, kind: 'review' }, en, lang, ctx), translation: translated[key] }));
  const files = [];
  for (const { group, index, messages: list } of chunk(messages, batchSize)) {
    const id = `review-${group}-${index}`;
    const file = join(dir, `${id}.json`);
    writeJson(file, { kind: 'review', id, ...header(lang, state, glossary), messages: list });
    files.push(file);
  }
  return { lang, total: keys.length, packets: files.length, files };
}

export const formatCheckInput = (r) => `${r.lang}: ${r.total} message${r.total === 1 ? '' : 's'} to check, ${r.packets} packet${r.packets === 1 ? '' : 's'}\n${r.files.map((f) => `  ${f}`).join('\n')}`.trimEnd();

// --- apply ---

const fail = (message) => {
  throw new UsageError(message);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function readOutput(file) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return fail(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(raw)) fail(`${file}: must be a JSON object`);
  return raw;
}

function noExtra(raw, allowed, what) {
  const extra = Object.keys(raw).filter((k) => !allowed.includes(k));
  if (extra.length > 0) fail(`${what}: unknown field${extra.length > 1 ? 's' : ''} ${extra.join(', ')} (allowed: ${allowed.join(', ')})`);
}

/** Translator output: `{ lang, batch, translations: { key: message }, terms?: { english: translated } }`. Throws `UsageError` on a bad file. */
export function parseTranslations(raw, lang, paths = defaultPaths, en) {
  noExtra(raw, ['lang', 'batch', 'translations', 'terms'], 'translator output');
  if (raw.lang !== lang) fail(`translator output: "lang" is ${JSON.stringify(raw.lang)}, expected "${lang}"`);
  if (typeof raw.batch !== 'string' || !/^batch-[\w.-]+$/.test(raw.batch)) fail('translator output: "batch" must be the id of a batch (batch-<group>-<n>)');
  if (!isObject(raw.translations)) fail('translator output: "translations" must be an object of key to message');
  for (const [k, v] of Object.entries(raw.translations)) if (typeof v !== 'string') fail(`translator output: the message of ${k} must be a string`);
  const terms = raw.terms ?? {};
  if (!isObject(terms)) fail('translator output: "terms" must be an object of English term to translation');
  for (const [k, v] of Object.entries(terms)) if (typeof v !== 'string' || v.trim() === '' || chars(k) > 80 || chars(v) > 80) fail(`translator output: term "${k}" must map to a short non-empty string`);
  const batchFile = join(workDir(paths, lang), `${raw.batch}.json`);
  if (!existsSync(batchFile)) fail(`translator output: batch ${raw.batch} not found in ${workDir(paths, lang)} (run prepare first)`);
  const batch = readJson(batchFile);
  const inBatch = new Map((batch.messages ?? []).map((m) => [m.key, m]));
  const keys = Object.keys(raw.translations);
  const unknown = keys.filter((k) => !(k in en));
  if (unknown.length > 0) fail(`translator output: key${unknown.length > 1 ? 's' : ''} not in en.json: ${unknown.join(', ')}`);
  const stray = keys.filter((k) => !inBatch.has(k));
  if (stray.length > 0) fail(`translator output: key${stray.length > 1 ? 's' : ''} not in batch ${raw.batch}: ${stray.join(', ')}`);
  return { translations: raw.translations, terms, batch: inBatch };
}

/** Checker verdict: `{ lang, packet?, flagged: [{ key, reason }] }`. */
export function parseVerdict(raw, lang, paths = defaultPaths, en) {
  noExtra(raw, ['lang', 'packet', 'flagged'], 'checker verdict');
  if (raw.lang !== lang) fail(`checker verdict: "lang" is ${JSON.stringify(raw.lang)}, expected "${lang}"`);
  if (!Array.isArray(raw.flagged)) fail('checker verdict: "flagged" must be a list of { key, reason }');
  const flagged = raw.flagged.map((f, i) => {
    if (!isObject(f) || typeof f.key !== 'string' || typeof f.reason !== 'string' || f.reason.trim() === '') return fail(`checker verdict: flagged[${i}] must be { "key": string, "reason": non-empty string }`);
    noExtra(f, ['key', 'reason'], `checker verdict: flagged[${i}]`);
    return { key: f.key, reason: f.reason };
  });
  const unknown = flagged.filter((f) => !(f.key in en)).map((f) => f.key);
  if (unknown.length > 0) fail(`checker verdict: key${unknown.length > 1 ? 's' : ''} not in en.json: ${unknown.join(', ')}`);
  let packetKeys;
  if (raw.packet !== undefined) {
    if (typeof raw.packet !== 'string' || !/^review-[\w.-]+$/.test(raw.packet)) fail('checker verdict: "packet" must be the id of a review packet (review-<group>-<n>)');
    const file = join(workDir(paths, lang), `${raw.packet}.json`);
    if (!existsSync(file)) fail(`checker verdict: packet ${raw.packet} not found in ${workDir(paths, lang)} (run check-input first)`);
    packetKeys = (readJson(file).messages ?? []).map((m) => m.key);
    const stray = flagged.filter((f) => !packetKeys.includes(f.key)).map((f) => f.key);
    if (stray.length > 0) fail(`checker verdict: key${stray.length > 1 ? 's' : ''} not in packet ${raw.packet}: ${stray.join(', ')}`);
  }
  return { flagged, packetKeys };
}

function writeStatus(paths, lang, value) {
  const file = join(paths.locales, STATUS_FILE);
  const all = readStatus(paths.locales);
  all[lang] = value;
  writeJson(file, Object.fromEntries(Object.entries(all).sort(([a], [b]) => a.localeCompare(b))));
}

/** The result of a file as the validity test sees it: problems of the whole language (empty when it may be written). */
function wholeFileProblems(lang, en, flat) {
  return [...checkLanguage(en, flat).problems, ...checkManifestTexts(flat), ...checkPlurals(lang, flat)];
}

/**
 * Applies a translator output file or a checker verdict (told apart by schema). Writes only messages that pass `rejectReason`,
 * in `en.json` order; unchanged (also person-edited) messages are never touched; messages gone from `en.json` are dropped.
 * Returns the report; throws `UsageError` for an unusable file.
 */
export function apply(lang, file, { paths = defaultPaths } = {}) {
  assertLang(lang);
  const enT = enTree(paths);
  const en = flatten(enT);
  if (file === undefined) return applyTranslations(lang, { translations: {}, terms: {}, batch: new Map(), id: '(sync)' }, { paths, en, enT });
  const raw = readOutput(file);
  if ('flagged' in raw) return applyVerdict(lang, raw, { paths, en, enT });
  if ('translations' in raw) return applyTranslations(lang, { ...parseTranslations(raw, lang, paths, en), id: raw.batch }, { paths, en, enT });
  return fail(`${file}: neither a translator output ("translations") nor a checker verdict ("flagged")`);
}

function applyTranslations(lang, { translations, terms, batch, id }, { paths, en, enT }) {
  const { glossary, limitKeys } = loadData(paths);
  const state = loadState(paths, lang);
  const had = existsSync(langPath(paths, lang));
  const current = readLang(paths, lang);
  const status = readStatus(paths.locales);
  const todo = new Map(pending(en, current, state).items.map((i) => [i.key, i]));
  const next = { ...current };
  const written = [];
  const rejected = [];

  for (const [key, message] of Object.entries(translations)) {
    const item = todo.get(key);
    if (!item) {
      rejected.push({ key, reason: 'not pending: already translated and unchanged (a translation is never overwritten)' });
      continue;
    }
    if (batch.get(key)?.hash !== hashOf(en[key])) {
      rejected.push({ key, reason: 'the English text changed since prepare: run prepare again' });
      continue;
    }
    const reason = rejectReason({ key, source: en[key], message, lang, en, dnt: glossary.dnt, limitKeys });
    if (reason) {
      rejected.push({ key, reason });
      continue;
    }
    next[key] = message;
    written.push(key);
    state.hashes[key] = hashOf(en[key]);
    if (item.kind === 'flagged') state.flags[key] = { round: 'retranslated', reason: item.flag };
    else {
      delete state.flags[key];
      delete state.stillFlagged[key];
    }
    if (!state.unchecked.includes(key)) state.unchecked.push(key);
    if (status[lang] === 'reviewed' && !state.machineSince.includes(key)) state.machineSince.push(key);
  }

  const removed = [...new Set([...Object.keys(next), ...Object.keys(state.hashes)])].filter((key) => !(key in en));
  for (const key of removed) {
    delete next[key];
    for (const map of [state.hashes, state.flags, state.stillFlagged]) delete map[key];
  }
  state.unchecked = state.unchecked.filter((k) => k in en);
  state.machineSince = state.machineSince.filter((k) => k in en);

  const termsStored = [];
  const termsKept = [];
  for (const [term, value] of Object.entries(terms)) {
    if (state.terms[term] === undefined) {
      state.terms[term] = value;
      termsStored.push(term);
    } else if (state.terms[term] !== value) termsKept.push({ term, kept: state.terms[term], offered: value });
  }

  const problems = wholeFileProblems(lang, en, next);
  if (problems.length > 0) fail(`${lang}.json would not pass the validity test, nothing written (${problems.map((p) => `${p.key}: ${p.reason}`).join('; ')}). Fix the file by hand first.`);

  if (written.length > 0 || removed.length > 0 || had) {
    const keys = Object.keys(en);
    if (written.length > 0 || had) writeJson(langPath(paths, lang), treeLike(enT, next));
    if (status[lang] === undefined && (written.length > 0 || had)) writeStatus(paths, lang, 'machine');
    saveState(paths, state, keys);
  } else if (termsStored.length > 0) saveState(paths, state, Object.keys(en));

  return {
    kind: 'translations',
    lang,
    batch: id,
    written,
    rejected,
    removed,
    termsStored,
    termsKept,
    status: readStatus(paths.locales)[lang] ?? 'machine',
    machineSinceReview: status[lang] === 'reviewed' ? state.machineSince : [],
  };
}

function applyVerdict(lang, raw, { paths, en }) {
  const { flagged, packetKeys } = parseVerdict(raw, lang, paths, en);
  const state = loadState(paths, lang);
  const current = readLang(paths, lang);
  const queued = [];
  const still = [];
  const skipped = [];
  for (const { key, reason } of flagged) {
    if (!(key in current)) {
      skipped.push({ key, reason: 'no translation to flag' });
      continue;
    }
    if (state.flags[key]?.round === 'retranslated') {
      state.stillFlagged[key] = reason;
      still.push({ key, reason });
    } else {
      state.flags[key] = { round: 'queued', reason };
      queued.push({ key, reason });
    }
  }
  const checked = new Set(packetKeys ?? flagged.map((f) => f.key));
  state.unchecked = state.unchecked.filter((k) => !checked.has(k));
  saveState(paths, state, Object.keys(en));
  return { kind: 'verdict', lang, queued, stillFlagged: still, skipped, checked: [...checked].length };
}

/** Records the current English hash for translated keys that have none, so later English changes re-queue them. Returns the adopted keys. */
export function adopt(lang, { paths = defaultPaths } = {}) {
  assertLang(lang);
  if (!languageTags(paths.locales).includes(lang)) fail(`${lang}: there is no ${lang}.json`);
  const en = flatten(enTree(paths));
  const current = readLang(paths, lang);
  const state = loadState(paths, lang);
  const keys = Object.keys(en).filter((key) => key in current && state.hashes[key] === undefined);
  for (const key of keys) state.hashes[key] = hashOf(en[key]);
  if (keys.length > 0) saveState(paths, state, Object.keys(en));
  return { lang, adopted: keys };
}

/** A person reviewed the language: its status becomes `reviewed` and the "machine-translated since review" list is cleared. */
export function markReviewed(lang, { paths = defaultPaths } = {}) {
  assertLang(lang);
  if (!languageTags(paths.locales).includes(lang)) fail(`${lang}: there is no ${lang}.json`);
  writeStatus(paths, lang, 'reviewed');
  const state = loadState(paths, lang);
  state.machineSince = [];
  saveState(paths, state, Object.keys(flatten(enTree(paths))));
  return { lang, status: 'reviewed' };
}

export function formatReport(r) {
  const lines = [];
  if (r.kind === 'verdict') {
    lines.push(`${r.lang}: verdict applied: ${r.checked} checked, ${r.queued.length} flagged for one retranslation round, ${r.stillFlagged.length} still flagged`);
    for (const f of r.queued) lines.push(`  flagged ${f.key}: ${f.reason}`);
    for (const f of r.stillFlagged) lines.push(`  still flagged (kept, not queued again) ${f.key}: ${f.reason}`);
    for (const f of r.skipped) lines.push(`  skipped ${f.key}: ${f.reason}`);
    return lines.join('\n');
  }
  lines.push(`${r.lang} (${r.batch}): written ${r.written.length}, rejected ${r.rejected.length}${r.removed.length ? `, removed ${r.removed.length}` : ''}; status ${r.status}`);
  for (const f of r.rejected) lines.push(`  rejected ${f.key}: ${f.reason}`);
  for (const k of r.removed) lines.push(`  removed ${k} (not in en.json any more)`);
  if (r.termsStored.length > 0) lines.push(`  term choices stored: ${r.termsStored.join(', ')}`);
  for (const t of r.termsKept) lines.push(`  term choice kept: "${t.term}" stays "${t.kept}" (offered "${t.offered}")`);
  if (r.machineSinceReview.length > 0) lines.push(`  machine-translated since review (${r.machineSinceReview.length}): ${r.machineSinceReview.join(', ')}`);
  return lines.join('\n');
}

// --- command line ---

function options(argv) {
  const rest = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--work') opts.work = argv[++i];
    else if (argv[i] === '--batch-size') opts.batchSize = Number(argv[++i]);
    else rest.push(argv[i]);
  }
  if (opts.batchSize !== undefined && !(Number.isInteger(opts.batchSize) && opts.batchSize > 0)) fail('--batch-size must be a whole number, 1 or more');
  return { rest, opts };
}

export function main(argv) {
  const [command, ...tail] = argv;
  const { rest, opts } = options(tail);
  const paths = { ...defaultPaths, ...(opts.work ? { work: opts.work } : {}) };
  const run = { paths, ...(opts.batchSize ? { batchSize: opts.batchSize } : {}) };
  switch (command) {
    case 'prepare':
      return formatPrepare(prepare(rest[0], run));
    case 'check-input':
      return formatCheckInput(checkInput(rest[0], run));
    case 'apply':
      return formatReport(apply(rest[0], rest[1], { paths }));
    case 'adopt': {
      const r = adopt(rest[0], { paths });
      return `${r.lang}: adopted ${r.adopted.length} key${r.adopted.length === 1 ? '' : 's'} (hash recorded)`;
    }
    case 'mark-reviewed':
      return `${markReviewed(rest[0], { paths }).lang}: status reviewed`;
    default:
      return fail('usage: pnpm i18n:translate <prepare|apply|check-input|adopt|mark-reviewed> <lang> [file] [--work <dir>] [--batch-size <n>]');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
