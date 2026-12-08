import type { OpenApiEndpoint } from '@stubstage/core/openapi';
import { en } from './text/en';

type Problem = { path: string; message: string };

/** What the error box shows: a title, plain sentences, then (for several problems) a short list. */
export interface Explained {
  title: string;
  lines: string[];
  /** Where the one problem sits in the file (a path like `paths./a.get`), when known. */
  where?: string;
  list: { message: string; where?: string }[];
  fix: string;
}

const MISSING_VERSION = /^Missing the 'openapi'/;
const MISSING_PATHS = /^Missing the 'paths'/;
const SYNTAX = /^Not valid (JSON|YAML) at line (\d+), column (\d+): (.*)$/s;

/** A path worth showing: not the whole file, not a line number (the sentence already has it). */
const placeOf = (p: Problem): string | undefined => (p.path === '' || p.path.startsWith('(') || /^line \d/.test(p.path) ? undefined : p.path);
const wordOf = (p: Problem): string => {
  const m = SYNTAX.exec(p.message);
  return m ? en.openapi.syntaxAt(m[1]!, m[2]!, m[3]!, m[4]!) : p.message;
};

/** Reader errors in plain words: no `(file):` prefixes; a pasted schema fragment says what is missing and what to copy instead. */
export function explain(problems: readonly Problem[], text: boolean): Explained {
  const fix = text ? en.openapi.fixText : en.openapi.fixFile;
  const noVersion = problems.some((p) => MISSING_VERSION.test(p.message));
  const noPaths = problems.some((p) => MISSING_PATHS.test(p.message));
  if (problems.length > 0 && problems.every((p) => MISSING_VERSION.test(p.message) || MISSING_PATHS.test(p.message))) {
    const why = noVersion && noPaths ? en.openapi.partNoBoth : noVersion ? en.openapi.partNoVersion : en.openapi.partNoPaths;
    return { title: en.openapi.partTitle, lines: [why], list: [], fix: en.openapi.partFix };
  }
  const title = text ? en.openapi.unreadText : en.openapi.unreadFile;
  if (problems.length === 1) {
    const p = problems[0]!;
    return { title, lines: [wordOf(p)], where: placeOf(p), list: [], fix };
  }
  return { title: en.openapi.problems(problems.length, text), lines: [], list: problems.slice(0, 50).map((p) => ({ message: wordOf(p), where: placeOf(p) })), fix };
}

/** The last part of a remote target: `https://x.dev/a/money.yaml` → `money.yaml`. */
export const fileNameOf = (target: string): string => target.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() || target;

/** Endpoints that use any of the given remote targets, with the file names they use. */
export function remoteUsers(endpoints: readonly OpenApiEndpoint[]): { endpoint: OpenApiEndpoint; files: string[] }[] {
  return endpoints.filter((e) => e.remoteRefs.length > 0).map((endpoint) => ({ endpoint, files: [...new Set(endpoint.remoteRefs.map(fileNameOf))] }));
}

/** The row shows the name only when it adds something to `METHOD path`. */
export const extraName = (e: Pick<OpenApiEndpoint, 'method' | 'path' | 'name'>): string | undefined => (e.name === `${e.method} ${e.path}` ? undefined : e.name);
