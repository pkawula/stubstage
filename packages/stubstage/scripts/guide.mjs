// The agent guide (issue 196), read by its test and by check-pack.
import { readFileSync } from 'node:fs';

export const GUIDE = 'skills/stubstage/SKILL.md';
/** The part on the MCP server, which GUIDE names. */
export const MCP_GUIDE = 'skills/stubstage/mcp.md';
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
export const readGuide = () => read(GUIDE);
export const readMcpGuide = () => read(MCP_GUIDE);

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
