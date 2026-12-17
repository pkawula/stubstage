import type { OpenApiEndpoint } from '@stubstage/core/openapi';
import type { Detected } from '@stubstage/core/detect';
import { text as ui } from './text/text';
import { fragmentLine, syntaxAt } from './text/compose';
import { wordsOf, type Problem } from './problem-text';

/** What the error box shows: a title, plain sentences, then (for several problems) a short list. */
export interface Explained {
  title: string;
  lines: string[];
  /** Where the one problem sits in the file (a path like `paths./a.get`), when known. */
  where?: string;
  list: { message: string; where?: string }[];
  fix: string;
}

/** A path worth showing: not the whole file, not a line number (the sentence already has it). */
const placeOf = (p: Problem): string | undefined => (p.path === '' || p.path.startsWith('(') || /^line \d/.test(p.path) ? undefined : p.path);
const wordOf = (p: Problem): string => (p.code === 'SYNTAX_AT' ? syntaxAt(p.params) : wordsOf(p));

/** Which reader gave the problems. "Nothing to import" means a blank text for every reader, but also a HAR with no usable request or a Stubstage file with no mocks. */
export type ReadBy = 'har' | 'stubstage';

/** Special single problems: empty, too big, not a HAR, no endpoints. */
function special(p: Problem, text: boolean, by?: ReadBy): Explained | undefined {
  const t = ui.importErr;
  if (p.code === 'NOTHING_TO_IMPORT') {
    if (by === 'har') return { title: t.noRequestsTitle, lines: [t.noRequestsLine], list: [], fix: t.noRequestsFix };
    if (by === 'stubstage') return { title: t.noMocksTitle, lines: [t.noMocksLine], list: [], fix: t.noMocksFix };
    return { title: t.emptyTitle, lines: [t.emptyLine({ text })], list: [], fix: t.emptyFix({ text }) };
  }
  if (p.code === 'TOO_BIG') return { title: t.bigTitle({ text }), lines: [t.bigLine(p.params)], list: [], fix: t.bigFix({ text }) };
  if (p.code === 'NOT_HAR') return { title: t.notHarTitle, lines: [t.notHarLine], list: [], fix: t.notHarFix };
  if (p.code === 'NO_ENDPOINTS') return { title: t.noEndpointsTitle, lines: [t.noEndpointsLine], list: [], fix: t.noEndpointsFix };
  return undefined;
}

/** What to show for a text detection could not send to a reader: unknown, fragment, empty, or not valid. Undefined when it can be read. */
export function explainDetected(d: Detected, text: boolean): Explained | undefined {
  const t = ui.importErr;
  switch (d.kind) {
    case 'empty':
      return { title: t.emptyTitle, lines: [t.emptyLine({ text })], list: [], fix: t.emptyFix({ text }) };
    case 'unknown':
      return { title: t.unknownTitle({ text }), lines: [t.unknownLine], list: [], fix: t.unknownFix };
    case 'fragment':
      return { title: ui.openapi.partTitle, lines: [fragmentLine(d)], list: [], fix: text ? ui.openapi.partFix : ui.openapi.partFixFile };
    case 'invalid':
      return explain([d.error], text);
    default:
      return undefined;
  }
}

/** Reader errors in plain words: no `(file):` prefixes; a pasted schema fragment says what is missing and what to copy instead.
 * `by`: the reader, when the text was not blank (detection catches blank text first). */
export function explain(problems: readonly Problem[], text: boolean, by?: ReadBy): Explained {
  const fix = text ? ui.openapi.fixText : ui.openapi.fixFile;
  const noVersion = problems.some((p) => p.code === 'MISSING_OPENAPI');
  const noPaths = problems.some((p) => p.code === 'MISSING_PATHS');
  if (problems.length > 0 && problems.every((p) => p.code === 'MISSING_OPENAPI' || p.code === 'MISSING_PATHS')) {
    const why = noVersion && noPaths ? ui.openapi.partNoBoth : noVersion ? ui.openapi.partNoVersion : ui.openapi.partNoPaths;
    return { title: ui.openapi.partTitle, lines: [why], list: [], fix: ui.openapi.partFix };
  }
  if (problems.length === 1) {
    const s = special(problems[0]!, text, by);
    if (s) return s;
  }
  const title = text ? ui.openapi.unreadText : ui.openapi.unreadFile;
  if (problems.length === 1) {
    const p = problems[0]!;
    return { title, lines: [wordOf(p)], where: placeOf(p), list: [], fix };
  }
  return { title: ui.openapi.problems({ n: problems.length, text }), lines: [], list: problems.slice(0, 50).map((p) => ({ message: wordOf(p), where: placeOf(p) })), fix };
}

/** The last part of a remote target: `https://x.dev/a/money.yaml` → `money.yaml`. */
export const fileNameOf = (target: string): string => target.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() || target;

/** Endpoints that use any of the given remote targets, with the file names they use. */
export function remoteUsers(endpoints: readonly OpenApiEndpoint[]): { endpoint: OpenApiEndpoint; files: string[] }[] {
  return endpoints.filter((e) => e.remoteRefs.length > 0).map((endpoint) => ({ endpoint, files: [...new Set(endpoint.remoteRefs.map(fileNameOf))] }));
}

/** The row shows the name only when it adds something to `METHOD path`. */
export const extraName = (e: Pick<OpenApiEndpoint, 'method' | 'path' | 'name'>): string | undefined => (e.name === `${e.method} ${e.path}` ? undefined : e.name);
