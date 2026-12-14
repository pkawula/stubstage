import type { LoadError, ProblemParams } from '@stubstage/core/format';
import { list } from './text/intl';
import { text as ui } from './text/text';

// Core reports a problem as a code with values; the words come from `text/locales/<lang>.json`. This is the one place that turns one into the other.

type None = { [key: string]: never };
/**
 * One message for each problem code of core: a string when the code carries no values, else a function of its values.
 * A code without a message in `en.json` fails the typecheck. `NO_WS_CHANNELS` has two (with and without the names found); it is chosen in `wordsOf`.
 */
export type ProblemText = { [C in keyof ProblemParams]: C extends 'NO_WS_CHANNELS' ? string : ProblemParams[C] extends None ? string : (params: ProblemParams[C]) => string };
/** The messages by code. */
const problems: ProblemText = ui.problem;

/** A problem the panel found itself (the file reader failed, the saved mocks are unusable), shaped like a core problem. Its `text` is already words. */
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
  if (p.code === 'NO_WS_CHANNELS') return p.params.found.length > 0 ? ui.problem.NO_WS_CHANNELS_FOUND({ found: list(p.params.found, 'unit') }) : ui.problem.NO_WS_CHANNELS;
  // `p.code` and `p.params` belong together by the type of core; the table is typed to match (`ProblemText`).
  const message = problems[p.code];
  return typeof message === 'string' ? message : (message as (params: unknown) => string)(p.params);
}

export const lineOf = (p: Problem): ProblemLine => ({ path: p.path, message: wordsOf(p) });
