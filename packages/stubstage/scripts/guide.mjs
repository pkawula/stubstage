// The agent guide (issue 196), read by its test and by check-pack.
import { readFileSync } from 'node:fs';

export const SKILL_DIR = 'skills/stubstage';
/** Every file of the guide, with its limit in bytes (issue 239). SKILL.md names the others. */
export const LIMITS = {
  'SKILL.md': 3_000,
  'playwright.md': 3_000,
  'cypress.md': 3_000,
  'cli.md': 3_000,
  'mock-file.md': 6_000,
  'log.md': 3_000,
  'mcp.md': 5_000,
};
/** The paths of the files in the package. */
export const GUIDE_FILES = Object.keys(LIMITS).map((name) => `${SKILL_DIR}/${name}`);
export const readGuide = (name) => readFileSync(new URL(`../${SKILL_DIR}/${name}`, import.meta.url), 'utf8');
/** The text examples() reads: the full test is in one file, the mock file it names in another. */
export const readExamples = () => readGuide('playwright.md') + readGuide('mock-file.md');

const FENCE = /^(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\1[ \t]*$/gm;

/** The fenced code blocks of Markdown text, in order: the language and the text inside. */
export const fences = (text) => [...text.matchAll(FENCE)].map((m) => ({ lang: m[2].trim(), body: m[3] }));

/** The text with its fenced blocks taken out. */
export const prose = (text) => text.replace(FENCE, '');

/** The one `ts` block that is a whole test, the other `ts` blocks, and the mock file the test names. */
export function examples(text) {
  const all = fences(text);
  const ts = all.filter((b) => b.lang === 'ts').map((b) => b.body);
  const full = ts.filter((b) => /^import /m.test(b));
  if (full.length !== 1) throw new Error(`the guide needs one full ts example, it has ${full.length}`);
  const file = /file: '([^']+)'/.exec(full[0])?.[1];
  // The block right after the line that names the file.
  const at = file ? text.indexOf(`\`${file}\``) : -1;
  const mocks = at === -1 ? undefined : fences(text.slice(at)).find((b) => b.lang === 'json')?.body;
  if (!mocks) throw new Error(`the guide has no json block after the name of ${file}`);
  return { test: full[0], snippets: ts.filter((b) => b !== full[0]), file, mocks };
}
