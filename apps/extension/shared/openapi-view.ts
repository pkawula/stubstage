import type { OpenApiEndpoint } from '@stubstage/core/openapi';
import type { Detected } from '@stubstage/core/detect';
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

const EMPTY = /^Nothing to import$/;
const BIG = /^The file is larger than (\d+) MB$/;
const NOT_HAR = /^This is not a HAR file/;
const NO_ENDPOINTS = /^No endpoints in this file$/;

/** Which reader gave the problems. "Nothing to import" means a blank text for every reader, but also a HAR with no usable request or a Stubstage file with no mocks. */
export type ReadBy = 'har' | 'stubstage';

/** Special single problems: empty, too big, not a HAR, no endpoints. */
function special(p: Problem, text: boolean, by?: ReadBy): Explained | undefined {
  const t = en.importErr;
  if (EMPTY.test(p.message)) {
    if (by === 'har') return { title: t.noRequestsTitle, lines: [t.noRequestsLine], list: [], fix: t.noRequestsFix };
    if (by === 'stubstage') return { title: t.noMocksTitle, lines: [t.noMocksLine], list: [], fix: t.noMocksFix };
    return { title: t.emptyTitle, lines: [t.emptyLine(text)], list: [], fix: t.emptyFix(text) };
  }
  const big = BIG.exec(p.message);
  if (big) return { title: t.bigTitle(text), lines: [t.bigLine(big[1]!, big[1] === '100' ? 'a network log' : 'an API or Stubstage file')], list: [], fix: t.bigFix(text) };
  if (NOT_HAR.test(p.message)) return { title: t.notHarTitle, lines: [t.notHarLine], list: [], fix: t.notHarFix };
  if (NO_ENDPOINTS.test(p.message)) return { title: t.noEndpointsTitle, lines: [t.noEndpointsLine], list: [], fix: t.noEndpointsFix };
  return undefined;
}

/** What to show for a text detection could not send to a reader: unknown, fragment, AsyncAPI, empty, or not valid. Undefined when it can be read. */
export function explainDetected(d: Detected, text: boolean): Explained | undefined {
  const t = en.importErr;
  switch (d.kind) {
    case 'empty':
      return { title: t.emptyTitle, lines: [t.emptyLine(text)], list: [], fix: t.emptyFix(text) };
    case 'unknown':
      return { title: t.unknownTitle(text), lines: [d.message], list: [], fix: t.unknownFix };
    case 'fragment':
      return { title: en.openapi.partTitle, lines: [d.message], list: [], fix: text ? en.openapi.partFix : en.openapi.partFixFile };
    case 'asyncapi':
      return { title: t.asyncTitle(d.version), lines: [t.asyncLine], list: [], fix: t.asyncFix };
    case 'invalid':
      return explain([{ path: d.where ?? '(file)', message: d.message }], text);
    default:
      return undefined;
  }
}

/** Reader errors in plain words: no `(file):` prefixes; a pasted schema fragment says what is missing and what to copy instead.
 * `by`: the reader, when the text was not blank (detection catches blank text first). */
export function explain(problems: readonly Problem[], text: boolean, by?: ReadBy): Explained {
  const fix = text ? en.openapi.fixText : en.openapi.fixFile;
  const noVersion = problems.some((p) => MISSING_VERSION.test(p.message));
  const noPaths = problems.some((p) => MISSING_PATHS.test(p.message));
  if (problems.length > 0 && problems.every((p) => MISSING_VERSION.test(p.message) || MISSING_PATHS.test(p.message))) {
    const why = noVersion && noPaths ? en.openapi.partNoBoth : noVersion ? en.openapi.partNoVersion : en.openapi.partNoPaths;
    return { title: en.openapi.partTitle, lines: [why], list: [], fix: en.openapi.partFix };
  }
  if (problems.length === 1) {
    const s = special(problems[0]!, text, by);
    if (s) return s;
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
