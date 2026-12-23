import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isActive } from '@stubstage/core';
import { MAX_IMPORT_BYTES, networkReasons, pageMocks, parseImport, problem, tooBig, type LoadError, type MockDef, type MockFile, type SceneDef } from '@stubstage/core/format';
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
  return text.replace(/\{(\w+)\}/g, (all, name: string) => String((e.params as Record<string, unknown>)[name] ?? all));
}

const refuse = (path: string, errors: LoadError[]) => new Error(`Cannot load ${path}:\n${errors.map((e) => `  ${e.path}: ${words(e)}`).join('\n')}`);

async function read(path: string): Promise<MockFile> {
  let text: string;
  try {
    const info = await stat(path);
    // Refused before it is read into memory.
    if (info.isFile() && tooBig(info.size)) throw refuse(path, [problem('(file)', 'TOO_BIG', { mb: MAX_IMPORT_BYTES / 1024 / 1024 })]);
    text = await readFile(path, 'utf8');
  } catch (e) {
    const message = (e as Error).message;
    throw message.startsWith('Cannot load ') ? e : new Error(`Cannot read ${path}: ${message}`);
  }
  const parsed = parseImport(text);
  if (!parsed.ok) throw refuse(path, parsed.errors);
  return parsed.file;
}

/** The named scene (id first, then exact name) on, all others off. */
function withScene(file: MockFile, wanted: string, path: string): MockFile {
  const list = (scenes: readonly SceneDef[]) => scenes.map((s) => `"${s.name}" (id ${s.id})`).join(', ');
  const byId = file.scenes.find((s) => s.id === wanted);
  const named = byId ? [byId] : file.scenes.filter((s) => s.name === wanted);
  if (named.length === 0) {
    throw new Error(`Unknown scene "${wanted}" in ${path}. ${file.scenes.length > 0 ? `Its scenes: ${list(file.scenes)}` : 'The file has no scenes.'}`);
  }
  if (named.length > 1) throw new Error(`Several scenes are named "${wanted}" in ${path}: ${list(named)}. Pass the id.`);
  return { ...file, scenes: file.scenes.map((s) => ({ ...s, enabled: s.id === named[0]!.id })) };
}

/** The parts of a mock that only Chrome's network rules can do (core `network.ts`). */
function notApplied({ request, response }: MockDef): string[] {
  const q = request?.query;
  return [
    ...(request?.headers?.length ? ['request.headers'] : []),
    ...(request?.redirect !== undefined ? ['request.redirect'] : []),
    ...(request?.replaceUrl ? ['request.replaceUrl'] : []),
    ...(q && (Object.keys(q.set ?? {}).length > 0 || (q.remove?.length ?? 0) > 0) ? ['request.query'] : []),
    ...(response?.headers?.length ? ['response.headers'] : []),
  ];
}

function warningsOf(file: MockFile): string[] {
  return file.mocks.flatMap((m) => {
    const parts = isActive(m, file.scenes) ? notApplied(m) : [];
    if (parts.length === 0) return [];
    const skipped = networkReasons(m).length > 0 ? ' (the whole mock is skipped, as in the panel)' : '';
    return [`Mock "${m.name}": not applied here: ${parts.join(', ')}${skipped}`];
  });
}

/** Reads and checks a mock file. Rejects with the absolute path and every problem; the file on disk is never changed. */
export async function loadStage(path: string, scene?: string): Promise<Loaded> {
  const full = resolve(path);
  const saved = await read(full);
  const file = scene === undefined ? saved : withScene(saved, scene, full);
  return { file, mocks: pageMocks(file), warnings: warningsOf(file) };
}
