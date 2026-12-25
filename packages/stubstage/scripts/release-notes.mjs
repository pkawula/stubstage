// Writes the notes for a draft GitHub release: node scripts/release-notes.mjs <file> [product], npm when no product is named.
// They come from the commit titles since the last tag of that product (products.mjs), so read and edit the draft before you publish it.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findProduct, PRODUCTS } from './products.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const here = fileURLToPath(new URL('..', import.meta.url));
const TITLE = /^(\w+)(?:\(([^)]*)\))?(!)?: (.+)$/;
const SECTIONS = [['Breaking changes', (c) => c.breaking], ['New', (c) => c.type === 'feat'], ['Fixed', (c) => c.type === 'fix'], ['Faster', (c) => c.type === 'perf']];

/** The part of a commit title that a user of the product cares about, or nothing. */
export function readTitle(title, product = PRODUCTS.npm) {
  const [, type, scope, bang, text] = TITLE.exec(title) ?? [];
  if (!text) return;
  const scopes = (scope ?? '').split(',').map((s) => s.trim());
  if (scopes.every((s) => product.skipScopes.includes(s))) return;
  // The zero-width space keeps "@name" from notifying anyone.
  return { type, breaking: !!bang, text: (text[0].toUpperCase() + text.slice(1)).replace(/@(?=\w)/g, '@\u200b') };
}

export function notes(version, titles, product = PRODUCTS.npm) {
  // No titles at all, not an empty list: there is no earlier release to compare with.
  if (!titles) return `${product.first}\n\n${product.closing(version)}\n`;
  let left = titles.map((title) => readTitle(title, product)).filter((c) => !!c);
  const parts = SECTIONS.flatMap(([heading, is]) => {
    const found = left.filter(is);
    left = left.filter((c) => !is(c));
    return found.length ? [`## ${heading}\n\n${found.map((c) => `- ${c.text}`).join('\n')}`] : [];
  });
  if (!parts.length) parts.push(product.nothing);
  return `${parts.join('\n\n')}

${product.closing(version)}
`;
}

/**
 * Commit titles that touch the product, oldest first, since its last release.
 * Nothing when there is no earlier release and the product allows that.
 */
export function titlesSinceLastRelease(cwd = here, product = PRODUCTS.npm, version) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const { tagPrefix, paths } = product;
  const tags = git('tag', '--list', `${tagPrefix}*`, '--merged', 'HEAD', '--sort=-version:refname').split('\n');
  const own = product.resume ? `${tagPrefix}${version}` : undefined;
  const last = tags.find((tag) => tag !== own && /^\d+\.\d+\.\d+$/.test(tag.slice(tagPrefix.length)));
  if (!last && product.first) return;
  if (!last) throw new Error(`no ${tagPrefix}* tag to start from`);
  return git('log', '--reverse', '--no-merges', '--format=%s', `${last}..HEAD`, '--', ...paths.map((path) => `:/${path}`)).split('\n').filter(Boolean);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const product = findProduct(process.argv[3]);
  const { version } = JSON.parse(readFileSync(`${root}${product.versionFile}`, 'utf8'));
  const text = notes(version, titlesSinceLastRelease(here, product, version), product);
  writeFileSync(process.argv[2], text);
  console.log(text);
}
