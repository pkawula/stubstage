// @ts-check
// `pnpm lab-cases`: writes src/data/lab-cases.json from the lab's /lab/cases.json at the commit pinned in
// apps/extension/e2e/lab.lock.json. Builds the pinned lab under apps/extension/.cache when it is not there yet (as test:e2e does).
// The docs test reads the file: every lab link in the docs must be one of these cases, with the case title as its text.
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareLab, readLock } from '../../extension/e2e/lab-prepare.mjs';

export const OUT = fileURLToPath(new URL('../src/data/lab-cases.json', import.meta.url));

/** The file's content: the lab commit and each case's path and title, in the lab's order. */
export function labCasesFile(/** @type {{ cases: { path: string, title: string }[] }} */ index, /** @type {string} */ commit) {
  return { commit, cases: index.cases.map((c) => ({ path: c.path, title: c.title })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { index } = prepareLab();
  const file = labCasesFile(index, readLock().commit);
  writeFileSync(OUT, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`wrote ${OUT}: ${file.cases.length} cases at ${file.commit.slice(0, 7)}`);
}
