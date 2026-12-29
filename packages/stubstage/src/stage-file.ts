// What a loaded mock file needs, with nothing of Node in it: the Playwright entry, the command line and the Cypress entry use it.
import { isActive, unsupportedReasons } from '@stubstage/core';
import { hasNetworkChange, loadMockFile, MAX_IMPORT_BYTES, pageMocks, parseImport, problem, type LoadError, type ParseResult, type MockDef, type MockFile, type SceneDef } from '@stubstage/core/format';
// The panel's English words for the problems core reports; only this part of the file is bundled.
import { problem as texts } from '../../../apps/extension/shared/text/locales/en.json';

export interface Loaded {
  /** The file, with the scene switched as asked. */
  file: MockFile;
  /** The mocks a page gets: the same as the extension's copy for pages. */
  mocks: MockDef[];
  warnings: string[];
}

export function words(e: LoadError): string {
  const text = (texts as Record<string, string>)[e.code] ?? e.code;
  const params = e.params as Record<string, unknown>;
  // The one ICU form these texts use: `{name, select, true {A} other {B}}`.
  const chosen = text.replace(/\{(\w+), select,((?: \w+ \{[^{}]*\})+)\}/g, (_, name: string, list: string) => {
    const options = Object.fromEntries([...list.matchAll(/(\w+) \{([^{}]*)\}/g)].map((m) => [m[1]!, m[2]!]));
    return options[String(params[name])] ?? options['other'] ?? '';
  });
  return chosen.replace(/\{(\w+)\}/g, (all, name: string) => String(params[name] ?? all));
}

/** What the command line needs to know about a refusal; the message stays the runner's. Not listed when the error is printed. */
export type Failure = Error & { kind?: 'UNREADABLE_FILE' | 'BAD_FILE' | 'BAD_SCENE'; problems?: LoadError[] | undefined };

export const failure = (message: string, kind: NonNullable<Failure['kind']>, problems?: LoadError[]): Failure =>
  Object.defineProperties(new Error(message), { kind: { value: kind }, problems: { value: problems } });

const refuse = (path: string, errors: LoadError[]) => failure(`Cannot load ${path}:\n${errors.map((e) => `  ${e.path}: ${words(e)}`).join('\n')}`, 'BAD_FILE', errors);

/** `empty`: a file with no mocks and no scenes is fine (the MCP server's own; the command line and the extension refuse it). */
function parse(text: string, empty: boolean): ParseResult {
  const parsed = parseImport(text);
  // Only a whole, valid file without mocks and scenes gets this code; a blank one is still refused.
  if (empty && !parsed.ok && parsed.errors[0]?.code === 'NOTHING_TO_IMPORT' && text.trim() !== '') return loadMockFile(text.replace(/^\uFEFF/, '')) as ParseResult;
  return parsed;
}

/** Checks the text of a mock file, as `read` does for a file on disk. */
export function checkText(path: string, text: string): MockFile {
  return checked(path, text, true);
}

/** The named scene (id first, then exact name) on, all others off. */
export function withScene(file: MockFile, wanted: string, path: string): MockFile {
  const list = (scenes: readonly SceneDef[]) => scenes.map((s) => `"${s.name}" (id ${s.id})`).join(', ');
  const byId = file.scenes.find((s) => s.id === wanted);
  const named = byId ? [byId] : file.scenes.filter((s) => s.name === wanted);
  if (named.length === 0) {
    throw failure(`Unknown scene "${wanted}" in ${path}. ${file.scenes.length > 0 ? `Its scenes: ${list(file.scenes)}` : 'The file has no scenes.'}`, 'BAD_SCENE');
  }
  if (named.length > 1) throw failure(`Several scenes are named "${wanted}" in ${path}: ${list(named)}. Pass the id.`, 'BAD_SCENE');
  return { ...file, scenes: file.scenes.map((s) => ({ ...s, enabled: s.id === named[0]!.id })) };
}

/** The mocks that are skipped as a whole, with the reasons the panel shows: the active ones, or `every` one. */
export const warningsOf = (file: MockFile, every = false): string[] =>
  file.mocks.flatMap((m) => {
    const reasons = every || isActive(m, file.scenes) ? unsupportedReasons(m) : [];
    return reasons.length > 0 ? [`Mock "${m.name}": skipped as a whole, as in the panel: ${reasons.join('; ')}`] : [];
  });


/** A file that is too large to be read. */
export const tooLarge = (path: string) => refuse(path, [problem('(file)', 'TOO_BIG', { mb: MAX_IMPORT_BYTES / 1024 / 1024 })]);

/** The mock file in a text, or an error that names the path and every problem. */
export function checked(path: string, text: string, empty = false): MockFile {
  const parsed = parse(text, empty);
  if (!parsed.ok) throw refuse(path, parsed.errors);
  return parsed.file;
}

/** The loaded file, with the scene switched as asked. `path` is the one errors name. */
export function loadedOf(saved: MockFile, scene: string | undefined, path: string): Loaded {
  const file = scene === undefined ? saved : withScene(saved, scene, path);
  return { file, mocks: pageMocks(file), warnings: warningsOf(file) };
}

/** The active mocks with a redirect, address, query or header change that can be made. */
export const networkMocks = (file: MockFile) => file.mocks.filter((m) => isActive(m, file.scenes) && hasNetworkChange(m) && unsupportedReasons(m).length === 0);

/** Cypress makes none of the network changes: one line for each mock that has some. */
export const notInCypress = (file: MockFile): string[] => networkMocks(file).map((m) => `Mock "${m.name}": its redirect, address, query and header changes are not applied in Cypress`);

/** `file` as an absolute path, starting at `root` when it is relative. As `resolve` of Node, which the browser does not have. */
export function absolute(root: string, file: string): string {
  const windows = /^([a-z]:|\\\\)/i.test(root);
  const separator = windows ? /[\\/]/ : /\//;
  const full = (windows ? /^([a-z]:[\\/]|\\\\)/i : /^\//).test(file) ? file : `${root}/${file}`;
  const [first = '', ...rest] = full.split(separator);
  const out: string[] = [];
  for (const part of rest) {
    if (part === '..') out.pop();
    else if (part !== '.' && part !== '') out.push(part);
  }
  // A network path (`\\\\server\\share`) keeps both of its first separators.
  const start = windows && full.startsWith('\\\\') ? '\\' : '';
  return `${start}${first}${windows ? '\\' : '/'}${out.join(windows ? '\\' : '/')}`;
}
