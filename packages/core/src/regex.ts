import { RE2JS } from 're2js';
import type { ProblemParams } from './problem';

/** Longest regex pattern accepted in a mock file. */
export const MAX_REGEX_LENGTH = 1000;

/** The message of a regex check in the schema. The loader turns it into the real problem with `regexProblem`. */
export const REGEX_ISSUE = 'REGEX';

export type RegexProblem = { code: 'REGEX_TOO_LONG'; params: ProblemParams['REGEX_TOO_LONG'] } | { code: 'REGEX_UNSUPPORTED'; params: ProblemParams['REGEX_UNSUPPORTED'] };

/** Why a pattern cannot be used, or undefined when it is fine. Linear-time engine only (no lookaround, no backreferences). */
export function regexProblem(pattern: string): RegexProblem | undefined {
  if (pattern.length > MAX_REGEX_LENGTH) return { code: 'REGEX_TOO_LONG', params: { max: MAX_REGEX_LENGTH } };
  try {
    RE2JS.compile(pattern);
    return undefined;
  } catch (e) {
    return { code: 'REGEX_UNSUPPORTED', params: { detail: e instanceof Error ? e.message : String(e) } };
  }
}

// --- patterns from an API file (JSON Schema `pattern`, `patternProperties`) ---

/** Longest API-file pattern we run. */
export const MAX_SCHEMA_PATTERN = 256;

/** Rewrites JS `\uHHHH` / `\u{H..}` escapes to RE2 `\x{H..}`. Surrogate pairs combine; undefined = invalid, null = lone surrogate. */
function rewriteUnicode(p: string): string | undefined | null {
  if (!p.includes('\\u')) return p;
  let out = '';
  const hex4 = (i: number): number | undefined => (/^[0-9a-fA-F]{4}$/.test(p.slice(i, i + 4)) ? parseInt(p.slice(i, i + 4), 16) : undefined);
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = p[i + 1];
    if (n === undefined) return p; // trailing backslash: let the engine report it
    if (n !== 'u') {
      out += c + n;
      i++;
      continue;
    }
    let cp: number | undefined;
    let end: number;
    if (p[i + 2] === '{') {
      const close = p.indexOf('}', i + 3);
      const body = close < 0 ? '' : p.slice(i + 3, close);
      if (!/^[0-9a-fA-F]{1,8}$/.test(body)) return undefined;
      cp = parseInt(body, 16);
      end = close;
    } else {
      cp = hex4(i + 2);
      end = i + 5;
    }
    if (cp === undefined || cp > 0x10ffff) return undefined;
    if (cp >= 0xd800 && cp <= 0xdbff && p[end + 1] === '\\' && p[end + 2] === 'u') {
      const lo = hex4(end + 3);
      if (lo !== undefined && lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        end += 6;
      }
    }
    if (cp >= 0xd800 && cp <= 0xdfff) return null;
    out += `\\x{${cp.toString(16)}}`;
    i = end;
  }
  return out;
}

/** RE2 error texts for things valid in JS but outside the linear-time syntax (lookaround, backreferences, `\p{Script=..}`, ...). */
const REFUSED = /unsupported Perl syntax|invalid named capture|invalid escape sequence|invalid character class range: `\\[pP]/;

export type SchemaPattern = { re: RE2JS } | { skip: 'refused' | 'invalid' };
const schemaCache = new Map<string, SchemaPattern>();

/**
 * Compiles an API-file pattern on the linear-time engine, never on the native RegExp.
 * `refused`: probably valid in JS but not runnable here. `invalid`: broken, or too long.
 */
export function schemaPattern(pattern: string): SchemaPattern {
  let r = schemaCache.get(pattern);
  if (r) return r;
  if (pattern.length > MAX_SCHEMA_PATTERN) return { skip: 'invalid' };
  const src = rewriteUnicode(pattern);
  if (src === undefined) r = { skip: 'invalid' };
  else if (src === null) r = { skip: 'refused' };
  else {
    try {
      r = { re: RE2JS.compile(src) };
    } catch (e) {
      r = { skip: REFUSED.test(e instanceof Error ? e.message : '') ? 'refused' : 'invalid' };
    }
  }
  if (schemaCache.size > 500) schemaCache.clear();
  schemaCache.set(pattern, r);
  return r;
}

/** True when the pattern matches anywhere in `s` (as JS `RegExp.test`). False when the pattern is not usable. */
export function schemaPatternTest(pattern: string, s: string): boolean {
  const p = schemaPattern(pattern);
  return 're' in p && p.re.matcher(s).find();
}
