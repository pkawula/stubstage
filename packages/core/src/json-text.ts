import type { LoadError } from './load';

// Plain wording for a JSON text that does not parse. Shared by the OpenAPI and HAR readers.

export const MAX_DEPTH = 100;
export const TOO_DEEP = 'The file is nested too deeply to read';

export function lineCol(text: string, pos: number): { line: number; col: number } {
  let line = 1;
  let last = -1;
  for (let i = 0; i < pos && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      last = i;
    }
  }
  return { line, col: pos - last };
}

/** Where a JSON error is. Engines word it differently: a position, a line and column, or only a piece of the text. */
function jsonErrorAt(text: string, msg: string): { line: number; col: number } | undefined {
  const lc = /line (\d+) column (\d+)/.exec(msg);
  if (lc) return { line: Number(lc[1]), col: Number(lc[2]) };
  const pos = /position (\d+)/.exec(msg);
  if (pos) return lineCol(text, Number(pos[1]));
  if (/end of JSON input/i.test(msg)) return lineCol(text, text.trimEnd().length);
  // V8: `Unexpected token 'x', ..."piece"... is not valid JSON`, the dots outside the quotes when the piece is cut.
  const snip = /^Unexpected token '[\s\S]', (\.\.\.)?"([\s\S]*)"(?:\.\.\.)? is not valid JSON$/.exec(msg);
  if (!snip) return undefined;
  const lead = snip[1] !== undefined;
  const core = snip[2]!;
  const at = text.indexOf(core);
  if (at < 0) return undefined;
  // The engine shows up to 10 characters before the error.
  return lineCol(text, at + (lead ? Math.min(10, core.length - 1) : Math.max(0, core.length - 1)));
}

/** The error for a `JSON.parse` failure of `text`: a plain reason with the line and column when known. */
export function jsonParseError(text: string, e: unknown): LoadError {
  if (e instanceof RangeError) return { path: '(file)', message: TOO_DEEP };
  const msg = e instanceof Error ? e.message : 'Not valid JSON';
  const where = jsonErrorAt(text, msg);
  const reason = msg.replace(/, (\.\.\.)?"[\s\S]*"(\.\.\.)? is not valid JSON$/, '').replace(/\s*\(line.*$/, '').replace(/\s+in JSON at position \d+.*$/, '').replace(/\s+at position \d+.*$/, '');
  return where
    ? { path: `line ${where.line}, column ${where.col}`, message: `Not valid JSON at line ${where.line}, column ${where.col}: ${reason}` }
    : { path: '(file)', message: `Not valid JSON: ${reason}` };
}
