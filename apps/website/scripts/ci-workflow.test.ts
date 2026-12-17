import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 150c (F-07): the CI workflow has a read-only token and only pinned actions.
const workflow = readFileSync(fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url)), 'utf8');
const lines = workflow.split('\n');

describe('.github/workflows/ci.yml (150c AC-11, AC-12)', () => {
  it('AC-11: top-level permissions are contents: read, and no job sets permissions', () => {
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(lines.filter((l) => /^\s+permissions:/.test(l))).toEqual([]);
    expect(lines.filter((l) => /^permissions:/.test(l))).toHaveLength(1);
  });
  it('AC-12: every uses: is a full 40-char SHA with the tag in a trailing comment', () => {
    const uses = lines.filter((l) => /^\s*-?\s*uses:/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const l of uses) expect(l, l).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/);
  });
});
