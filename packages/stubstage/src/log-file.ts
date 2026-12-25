import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LOG_EXPORT_FORMAT, type LogExport } from '@stubstage/core';

const missing = (e: NodeJS.ErrnoException) => {
  if (e.code !== 'ENOENT') throw e;
  return undefined;
};

/**
 * The file to replace for `path`: the target of a link, so the link stays. Rejects when it holds something that must not
 * be replaced, or cannot be. A Stubstage log or an empty file can. A link to a missing file is refused.
 */
async function ownedFile(path: string): Promise<string> {
  const target = (await lstat(path).catch(missing))?.isSymbolicLink() ? await realpath(path) : path;
  const info = await stat(target).catch(missing);
  if (!info) return target;
  if (!info.isFile()) throw new Error('it is not a file');
  // A rename would replace a file that is write protected.
  await access(target, constants.W_OK);
  if (info.size === 0) return target;
  let format: unknown;
  try {
    format = (JSON.parse(await readFile(target, 'utf8')) as { format?: unknown }).format;
  } catch {
    // Not JSON, so not a log.
  }
  if (format !== LOG_EXPORT_FORMAT) throw new Error('the file holds something that is not a Stubstage log');
  return target;
}

/** Replaces the whole file at once, so a reader never gets a part of it. Whose file it is is checked at every write. */
export async function writeLog(path: string, log: LogExport): Promise<void> {
  const target = await ownedFile(path);
  const temp = join(dirname(target), `.stubstage-${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, `${JSON.stringify(log, null, 2)}\n`, { flag: 'wx' });
    await rename(temp, target);
  } catch (e) {
    await rm(temp, { force: true }).catch(() => {});
    throw e;
  }
}
