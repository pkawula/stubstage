import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// #45: the repo is AGPL-3.0-only, in the LICENSE file and in every package.json.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string) => readFileSync(root + path, 'utf8');
const AGPL_3_SHA256 = '8d56b405468aad11f87ab5763f901e276e08d9646ff5c8481b1762b6b789e9ed';

describe('licence (#45 AC-6)', () => {
  it('LICENSE is the GNU AGPL v3 text, unchanged', () => {
    const text = read('LICENSE');
    expect(text).toMatch(/^\s+GNU AFFERO GENERAL PUBLIC LICENSE\n\s+Version 3, 19 November 2007\n/);
    expect(createHash('sha256').update(text).digest('hex')).toBe(AGPL_3_SHA256);
  });

  it('every tracked package.json says AGPL-3.0-only, and only stubstage is not private (#194 AC-1)', () => {
    const files = execFileSync('git', ['ls-files', '--', 'package.json', '*/package.json'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
    expect(files).toEqual(expect.arrayContaining(['package.json', 'packages/core/package.json', 'apps/extension/package.json', 'apps/website/package.json', 'packages/stubstage/package.json']));
    for (const file of files) {
      const pkg = JSON.parse(read(file)) as { license?: string; private?: boolean };
      expect(pkg.license, file).toBe('AGPL-3.0-only');
      expect(pkg.private, file).toBe(file === 'packages/stubstage/package.json' ? undefined : true);
    }
  });
});
