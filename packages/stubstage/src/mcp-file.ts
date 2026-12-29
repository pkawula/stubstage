import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { exportText, type MockDef, type MockFile } from '@stubstage/core/format';
import { CliError } from './cli-error';
import { checkText, failure, readText, warningsOf, withScene, type Failure } from './load';
import { writeKeeping } from './log-file';
import { headerLimits } from './network';
import { networkMocks } from './stage-file';

// The server's mock file. It is read from disk for each call, so edits by hand are kept.

export interface Read {
  file: MockFile;
  /** The `$schema` of the text, which the export leaves out. */
  schema: unknown;
  /** There was no file at the path. */
  created?: true;
}

const EMPTY = (): MockFile => ({ version: 1, mocks: [], scenes: [] });

/** The file as it is now; no file at the path is a file with nothing in it. */
export async function readStage(path: string): Promise<Read> {
  if (!(await lstat(path).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? undefined : true)))) return { file: EMPTY(), schema: undefined, created: true };
  const { file, text } = await readText(path, true);
  return { file, schema: (JSON.parse(text.replace(/^\uFEFF/, '')) as { $schema?: unknown }).$schema };
}

/** All warnings of a file: what is skipped as a whole, and the header changes that cannot be made. */
export const warningsFor = (file: MockFile): string[] => [...warningsOf(file), ...networkMocks(file).flatMap(headerLimits)];

/** Writes the file in the extension's export format, checked first as `validate` does. Gives the file as a reader gets it. */
async function save(path: string, next: MockFile, schema: unknown): Promise<MockFile> {
  let checked: MockFile;
  let text: string;
  try {
    // Checked before the export too, which expects a file of the format.
    text = exportText(checkText(path, JSON.stringify(next)))!;
    if (schema !== undefined) text = `${JSON.stringify({ $schema: schema, ...(JSON.parse(text) as object) }, null, 2)}\n`;
    checked = checkText(path, text);
  } catch (e) {
    // The file on disk was fine: what is wrong came with the call.
    const { problems } = e as Failure;
    throw Object.assign(failure(`The change breaks the mock file format: ${path}`, 'BAD_FILE', problems), { code: 'BAD_MOCK' });
  }
  try {
    await writeKeeping(path, text);
  } catch (e) {
    throw new CliError(3, 'WRITE_FAILED', `Cannot write ${path}: ${(e as Error).message.split('\n', 1)[0]}`);
  }
  return checked;
}

export type Fields = Record<string, unknown>;
export const isFields = (x: unknown): x is Fields => typeof x === 'object' && x !== null && !Array.isArray(x);

export interface Change {
  /** The mock or scene changed. */
  id: string | null;
  file: MockFile;
  /** Nothing to write. */
  same?: boolean;
}

const badMock = (message: string) => new CliError(1, 'BAD_MOCK', message);
export const unknownId = (id: string, path: string) => new CliError(1, 'UNKNOWN_ID', `No mock with id "${id}" in ${path}`);

function checkScene(file: MockFile, mock: Fields, path: string): void {
  const id = mock['sceneId'];
  if (typeof id === 'string' && !file.scenes.some((s) => s.id === id)) throw new CliError(1, 'BAD_SCENE', `Unknown scene "${id}" in ${path}`);
}

export function createMock(file: MockFile, path: string, mock: unknown, before: string | undefined): Change {
  if (!isFields(mock)) throw badMock('mock must be an object');
  const made: Fields = { ...mock };
  if (!Object.hasOwn(made, 'id')) made['id'] = randomUUID();
  if (!Object.hasOwn(made, 'enabled')) made['enabled'] = true;
  const id = made['id'];
  if (file.mocks.some((m) => m.id === id)) throw new CliError(1, 'ID_IN_USE', `The id "${String(id)}" is already in use in ${path}`);
  checkScene(file, made, path);
  let at = file.mocks.length;
  if (before !== undefined) {
    at = file.mocks.findIndex((m) => m.id === before);
    if (at === -1) at = file.mocks.findIndex((m) => m.name === before);
    if (at === -1) throw unknownId(before, path);
  }
  const mocks = [...file.mocks];
  mocks.splice(at, 0, made as unknown as MockDef);
  return { id: String(id), file: { ...file, mocks } };
}

export function updateMock(file: MockFile, path: string, id: string, fields: Fields): Change {
  const at = file.mocks.findIndex((m) => m.id === id);
  if (at === -1) throw unknownId(id, path);
  const made: Fields = { ...(file.mocks[at] as unknown as Fields) };
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete made[key];
    else made[key] = value;
  }
  checkScene(file, made, path);
  const mocks = [...file.mocks];
  mocks[at] = made as unknown as MockDef;
  return { id, file: { ...file, mocks } };
}

export function deleteMock(file: MockFile, path: string, id: string): Change {
  if (!file.mocks.some((m) => m.id === id)) throw unknownId(id, path);
  return { id, file: { ...file, mocks: file.mocks.filter((m) => m.id !== id) } };
}

export function switchScene(file: MockFile, path: string, wanted: string | null): Change {
  const next = wanted === null ? { ...file, scenes: file.scenes.map((s) => ({ ...s, enabled: false })) } : withScene(file, wanted, path);
  return { id: wanted === null ? null : next.scenes.find((s) => s.enabled)!.id, file: next, same: isDeepStrictEqual(next, file) };
}

/** Reads, changes and writes the file. A failure leaves it as it was, byte for byte. */
export async function changeFile(path: string, change: (file: MockFile) => Change) {
  const read = await readStage(path);
  const made = change(read.file);
  const file = made.same ? read.file : await save(path, made.file, read.schema);
  const old = new Set(warningsFor(read.file));
  return { id: made.id, file, created: read.created === true, warnings: warningsFor(file).filter((w) => !old.has(w)) };
}

