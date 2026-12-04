import { RE2JS } from 're2js';

/** Longest regex pattern accepted in a mock file. */
export const MAX_REGEX_LENGTH = 1000;

/** Plain reason why a pattern cannot be used, or undefined when it is fine. Linear-time engine only (no lookaround, no backreferences). */
export function regexProblem(pattern: string): string | undefined {
  if (pattern.length > MAX_REGEX_LENGTH) return `Regex is longer than ${MAX_REGEX_LENGTH} characters`;
  try {
    RE2JS.compile(pattern);
    return undefined;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return `Invalid or unsupported regex (no lookaround or backreferences): ${why}`;
  }
}
