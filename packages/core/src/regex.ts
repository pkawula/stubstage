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
