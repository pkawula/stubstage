// Writes the notes for the draft GitHub release of the npm package: node scripts/release-notes.mjs <file>
// They come from the commit titles since the last `npm-v*` tag, so read and edit the draft before you publish it.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));
const TITLE = /^(\w+)(?:\(([^)]*)\))?(!)?: (.+)$/;
const SECTIONS = [['Breaking changes', (c) => c.breaking], ['New', (c) => c.type === 'feat'], ['Fixed', (c) => c.type === 'fix'], ['Faster', (c) => c.type === 'perf']];

/** The part of a commit title that a user of the package cares about, or nothing. */
export function readTitle(title) {
  const [, type, scope, bang, text] = TITLE.exec(title) ?? [];
  if (!text) return;
  // The package bundles core, which work on the extension or the website also changes.
  const scopes = (scope ?? '').split(',').map((s) => s.trim());
  if (scopes.every((s) => s === 'extension' || s === 'website')) return;
  // The zero-width space keeps "@name" from notifying anyone.
  return { type, breaking: !!bang, text: (text[0].toUpperCase() + text.slice(1)).replace(/@(?=\w)/g, '@\u200b') };
}

export function notes(version, titles) {
  let left = titles.map(readTitle).filter((c) => !!c);
  const parts = SECTIONS.flatMap(([heading, is]) => {
    const found = left.filter(is);
    left = left.filter((c) => !is(c));
    return found.length ? [`## ${heading}\n\n${found.map((c) => `- ${c.text}`).join('\n')}`] : [];
  });
  if (!parts.length) parts.push('No changes for users of the package.');
  return `${parts.join('\n\n')}

## Install

\`\`\`bash
npm install --save-dev stubstage@${version} @playwright/test
\`\`\`

[Documentation](https://stubstage.com/docs/playwright) · [Package on npm](https://www.npmjs.com/package/stubstage)
`;
}

/** Commit titles of the package and the core it bundles, oldest first, since the last release. */
export function titlesSinceLastRelease(cwd = here) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const last = git('tag', '--list', 'npm-v*', '--merged', 'HEAD', '--sort=-version:refname').split('\n')[0];
  if (!last) throw new Error('no npm-v* tag to start from');
  return git('log', '--reverse', '--no-merges', '--format=%s', `${last}..HEAD`, '--', ':/packages/stubstage', ':/packages/core').split('\n').filter(Boolean);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(readFileSync(`${here}package.json`, 'utf8'));
  const text = notes(version, titlesSinceLastRelease());
  writeFileSync(process.argv[2], text);
  console.log(text);
}
