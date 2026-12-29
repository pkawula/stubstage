import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isActive, unsupportedReasons } from '@stubstage/core';
import { loadMockFile, MAX_IMPORT_BYTES, pageMocks, parseImport, problem, tooBig, type LoadError, type ParseResult, type MockDef, type MockFile, type SceneDef } from '@stubstage/core/format';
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

export async function read(path: string, empty = false): Promise<MockFile> {
  return (await readText(path, empty)).file;
}

/** The checked file and the text it came from. */
export async function readText(path: string, empty = false): Promise<{ file: MockFile; text: string }> {
  let text: string;
  try {
    const info = await stat(path);
    // Refused before it is read into memory.
    if (info.isFile() && tooBig(info.size)) throw refuse(path, [problem('(file)', 'TOO_BIG', { mb: MAX_IMPORT_BYTES / 1024 / 1024 })]);
    text = await readFile(path, 'utf8');
  } catch (e) {
    throw (e as Failure).kind ? e : failure(`Cannot read ${path}: ${(e as Error).message}`, 'UNREADABLE_FILE');
  }
  const parsed = parse(text, empty);
  if (!parsed.ok) throw refuse(path, parsed.errors);
  return { file: parsed.file, text };
}

/** Checks the text of a mock file, as `read` does for a file on disk. */
export function checkText(path: string, text: string): MockFile {
  const parsed = parse(text, true);
  if (!parsed.ok) throw refuse(path, parsed.errors);
  return parsed.file;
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

/** Reads and checks a mock file. Rejects with the absolute path and every problem; the file on disk is never changed. */
export async function loadStage(path: string, scene?: string): Promise<Loaded> {
  const full = resolve(path);
  const saved = await read(full);
  const file = scene === undefined ? saved : withScene(saved, scene, full);
  return { file, mocks: pageMocks(file), warnings: warningsOf(file) };
}
