import type { LoadError } from '@stubstage/core/format';
import { en } from './text/en';

// Core reports a problem as a code with values; the words come from `text/en.ts`. This is the one place that turns one into the other.

/** A problem the panel found itself (the file reader failed, the saved mocks are unusable), shaped like a core problem. Its `text` is already from `text/en.ts`. */
export type PanelProblem = { path: string; code: 'TEXT'; params: { text: string } };
/** Any problem the import screens show. */
export type Problem = LoadError | PanelProblem;
/** A problem in words, for a list. */
export interface ProblemLine {
  path: string;
  message: string;
}

export const panelText = (text: string, path = '(file)'): PanelProblem => ({ path, code: 'TEXT', params: { text } });

/** The words for one problem. */
export function wordsOf(p: Problem): string {
  if (p.code === 'TEXT') return p.params.text;
  // `p.code` and `p.params` belong together by the type of core; the table is typed to match (see `ProblemText`).
  return (en.problem[p.code] as (params: unknown) => string)(p.params);
}

export const lineOf = (p: Problem): ProblemLine => ({ path: p.path, message: wordsOf(p) });
