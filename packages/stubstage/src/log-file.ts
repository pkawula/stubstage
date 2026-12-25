import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LOG_EXPORT_FORMAT, type LogExport } from '@stubstage/core';

/** Rejects when `path` holds something that must not be replaced, or cannot be. A Stubstage log or an empty file can. */
export async function checkLog(path: string): Promise<void> {
  const info = await stat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return undefined;
  });
  if (!info) return;
  if (!info.isFile()) throw new Error('it is not a file');
  // A rename would replace a file that is write protected.
  await access(path, constants.W_OK);
  if (info.size === 0) return;
  let format: unknown;
  try {
    format = (JSON.parse(await readFile(path, 'utf8')) as { format?: unknown }).format;
  } catch {
    // Not JSON, so not a log.
  }
  if (format !== LOG_EXPORT_FORMAT) throw new Error('the file holds something that is not a Stubstage log');
}

/** Replaces the whole file at once, so a reader never gets a part of it. */
export async function writeLog(path: string, log: LogExport): Promise<void> {
  const temp = join(dirname(path), `.stubstage-${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, `${JSON.stringify(log, null, 2)}\n`, { flag: 'wx' });
    await rename(temp, path);
  } catch (e) {
    await rm(temp, { force: true }).catch(() => {});
    throw e;
  }
}
