import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { writeKeeping } from './log-file';

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, writeFile: vi.fn(real.writeFile) };
});

const dir = mkdtempSync(join(tmpdir(), 'stubstage-write-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('writeKeeping', () => {
  it('gives the temporary file the permissions of the target from the start', async () => {
    const path = join(dir, 'private.json');
    writeFileSync(path, 'old');
    chmodSync(path, 0o600);
    await writeKeeping(path, 'new');
    expect(vi.mocked(writeFile)).toHaveBeenLastCalledWith(expect.stringContaining('.tmp'), 'new', { flag: 'wx', mode: 0o600 });
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
