import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tooBig, type MockFile } from '@stubstage/core/format';
import { checked, failure, loadedOf, tooLarge, type Failure, type Loaded } from './stage-file';

export { checkText, failure, warningsOf, withScene, words, type Failure, type Loaded } from './stage-file';

export async function read(path: string, empty = false): Promise<MockFile> {
  return (await readText(path, empty)).file;
}

/** The checked file and the text it came from. */
export async function readText(path: string, empty = false): Promise<{ file: MockFile; text: string }> {
  let text: string;
  try {
    const info = await stat(path);
    // Refused before it is read into memory.
    if (info.isFile() && tooBig(info.size)) throw tooLarge(path);
    text = await readFile(path, 'utf8');
  } catch (e) {
    throw (e as Failure).kind ? e : failure(`Cannot read ${path}: ${(e as Error).message}`, 'UNREADABLE_FILE');
  }
  return { file: checked(path, text, empty), text };
}

/** Reads and checks a mock file. Rejects with the absolute path and every problem; the file on disk is never changed. */
export async function loadStage(path: string, scene?: string): Promise<Loaded> {
  const full = resolve(path);
  return loadedOf(await read(full), scene, full);
}
