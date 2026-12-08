// Works out what an import text is, from its top-level keys. A separate entry (`@stubstage/core/detect`): pure, no parsing of big files.
import { parseDocument } from 'yaml';
import { jsonParseError, lineCol } from './json-text';

/** How much of the start of a text is looked at. A big file is never walked to its end. */
export const SNIFF_CHARS = 256 * 1024;

export type Syntax = 'JSON' | 'YAML';

export type Detected =
  | { kind: 'empty' }
  | { kind: 'stubstage'; syntax: Syntax }
  | { kind: 'har'; syntax: Syntax }
  | { kind: 'openapi'; syntax: Syntax; swagger: boolean; version: string }
  | { kind: 'asyncapi'; syntax: Syntax; version: string }
  /** Part of an API file. `message` says what is missing and what was found. */
  | { kind: 'fragment'; syntax: Syntax; found: string[]; missing: ('openapi' | 'paths')[]; message: string }
  | { kind: 'unknown'; message: string }
  /** Small text with no known key that does not parse. `where` is `line N, column M` when known. */
  | { kind: 'invalid'; syntax: Syntax; message: string; where?: string };

export const UNKNOWN_MESSAGE = 'Not a file Stubstage knows: no openapi, swagger, asyncapi or log key at the top';

interface Top {
  /** Top-level keys in order, with the plain value when it is a short scalar. */
  keys: Map<string, string>;
  /** The whole text was looked at. */
  complete: boolean;
}

const WS = /\s/;

/** Top-level keys of a JSON object. Skips nested values with a depth count, strings aside. Stops after `SNIFF_CHARS`. */
function jsonTop(text: string, start: number): Top {
  const keys = new Map<string, string>();
  const end = Math.min(text.length, start + SNIFF_CHARS);
  let depth = 0;
  let i = start;
  let expectKey = false;
  const readString = (at: number): { value: string; next: number } | undefined => {
    let j = at + 1;
    while (j < end) {
      const c = text.charCodeAt(j);
      if (c === 92) j += 2;
      else if (c === 34) {
        const raw = text.slice(at + 1, j);
        return { value: raw.includes('\\') ? safeUnescape(raw) : raw, next: j + 1 };
      } else j++;
    }
    return undefined;
  };
  while (i < end) {
    const c = text.charCodeAt(i);
    if (c === 123 || c === 91) {
      depth++;
      expectKey = depth === 1 && c === 123;
      i++;
    } else if (c === 125 || c === 93) {
      depth--;
      i++;
      if (depth <= 0) return { keys, complete: true };
    } else if (c === 44) {
      expectKey = depth === 1;
      i++;
    } else if (c === 34) {
      const s = readString(i);
      if (!s) return { keys, complete: false };
      i = s.next;
      if (depth === 1 && expectKey) {
        expectKey = false;
        while (i < end && WS.test(text[i]!)) i++;
        if (text.charCodeAt(i) !== 58) continue;
        i++;
        while (i < end && WS.test(text[i]!)) i++;
        let value = '';
        const v = text.charCodeAt(i);
        if (v === 34) {
          const sv = readString(i);
          if (sv) {
            value = sv.value;
            i = sv.next;
          }
        } else if ((v >= 48 && v <= 57) || v === 45) {
          const m = /^-?[\d.eE+-]+/.exec(text.slice(i, i + 32));
          if (m) {
            value = m[0];
            i += m[0].length;
          }
        }
        keys.set(s.value, value);
      }
    } else i++;
  }
  return { keys, complete: end === text.length && depth <= 0 };
}

function safeUnescape(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

const YAML_KEY = /^(?:"([^"\n]*)"|'([^'\n]*)'|([^\s#'"\-?:[\]{},&*!|>%@`][^\n:]*?|-[^\s\n][^\n:]*?))[ \t]*:(?:[ \t]+(.*))?$/;

/** Top-level keys of a YAML mapping: lines that start in column 0. */
function yamlTop(text: string): Top {
  const keys = new Map<string, string>();
  const complete = text.length <= SNIFF_CHARS;
  let chunk = complete ? text : text.slice(0, SNIFF_CHARS);
  if (!complete) chunk = chunk.slice(0, Math.max(0, chunk.lastIndexOf('\n'))); // the last line may be cut
  for (const line of chunk.split('\n')) {
    const l = line.endsWith('\r') ? line.slice(0, -1) : line;
    const m = YAML_KEY.exec(l);
    if (!m) continue;
    const key = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    let value = (m[4] ?? '').replace(/\s+#.*$/, '').trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    if (!keys.has(key)) keys.set(key, value);
  }
  return { keys, complete };
}

/** A small `{...}` text that is not JSON but is a YAML flow mapping, like `{openapi: 3.0.0, paths: {}}`. */
function yamlFlowTop(text: string): Top | undefined {
  if (text.length > SNIFF_CHARS) return undefined;
  try {
    JSON.parse(text);
    return undefined;
  } catch {
    // not JSON: try YAML
  }
  try {
    const doc = parseDocument(text, { schema: 'core', prettyErrors: false });
    if (doc.errors.length > 0) return undefined;
    const data = doc.toJS({ maxAliasCount: 50 }) as unknown;
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
    const keys = new Map<string, string>();
    for (const [k, v] of Object.entries(data)) keys.set(k, typeof v === 'string' || typeof v === 'number' ? String(v) : '');
    // Only when it names a known key; otherwise a broken JSON text keeps its "Not valid JSON at line N" message.
    if (!['openapi', 'swagger', 'asyncapi', 'paths', 'log'].some((k) => keys.has(k))) return undefined;
    return { keys, complete: true };
  } catch {
    return undefined;
  }
}

const SCHEMA_KEYS = ['components', 'schemas', 'definitions', 'type', 'properties', 'allOf', 'oneOf', 'anyOf', 'info', 'servers', 'tags', 'parameters', 'responses', 'requestBody', '$ref', 'required', 'enum', 'items'];
const looksLikeSchema = (x: unknown): boolean =>
  typeof x === 'object' && x !== null && !Array.isArray(x) && ['type', 'properties', '$ref', 'allOf', 'oneOf', 'anyOf', 'enum', 'items'].some((k) => Object.hasOwn(x, k));

const own = (o: object, k: string): unknown => (Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);

/** The name of a schema in a pasted fragment, when there is one. */
function schemaName(data: Record<string, unknown>): string | undefined {
  for (const holder of [own(own(data, 'components') as object ?? {}, 'schemas'), own(data, 'schemas'), own(data, 'definitions')]) {
    if (typeof holder === 'object' && holder !== null && !Array.isArray(holder)) {
      const k = Object.keys(holder)[0];
      if (k !== undefined) return k;
    }
  }
  for (const [k, val] of Object.entries(data)) if (looksLikeSchema(val) && !SCHEMA_KEYS.includes(k)) return k;
  return undefined;
}

const joinWords = (w: string[]): string => (w.length < 2 ? (w[0] ?? '') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`);

function fragmentMessage(found: string[], missing: ('openapi' | 'paths')[], name: string | undefined): string {
  const has = name ? `a schema called ${name}` : found.length > 0 ? `${joinWords(found)} at the top` : 'some text';
  const none = missing.length === 2 ? 'no openapi line and no paths' : missing[0] === 'paths' ? 'no paths' : 'no openapi line';
  return missing.length === 2 && !name && found.length === 0 ? `It has ${none}, so there are no endpoints to mock.` : `It has ${has}, but ${none}, so there are no endpoints to mock.`;
}

function fragmentOrUnknown(text: string, syntax: Syntax): Detected {
  let data: unknown;
  try {
    if (syntax === 'JSON') {
      try {
        data = JSON.parse(text);
      } catch (e) {
        const err = jsonParseError(text, e);
        return { kind: 'invalid', syntax, message: err.message, where: err.path === '(file)' ? undefined : err.path };
      }
      return classify(data, syntax);
    }
    const doc = parseDocument(text, { schema: 'core', prettyErrors: false, merge: true });
    const bad = doc.errors[0];
    if (bad) {
      const pos = bad.linePos?.[0] ?? (bad.pos ? lineCol(text, bad.pos[0]) : undefined);
      const reason = bad.message.split('\n')[0] ?? 'Not valid YAML';
      return pos
        ? { kind: 'invalid', syntax, message: `Not valid YAML at line ${pos.line}, column ${pos.col}: ${reason}`, where: `line ${pos.line}, column ${pos.col}` }
        : { kind: 'invalid', syntax, message: `Not valid YAML: ${reason}` };
    }
    data = doc.toJS({ maxAliasCount: 50 });
  } catch {
    return { kind: 'unknown', message: UNKNOWN_MESSAGE };
  }
  return classify(data, syntax);
}

function classify(data: unknown, syntax: Syntax): Detected {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { kind: 'unknown', message: UNKNOWN_MESSAGE };
  const obj = data as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (!keys.some((k) => SCHEMA_KEYS.includes(k) || k === 'paths') && !keys.some((k) => looksLikeSchema(obj[k]))) return { kind: 'unknown', message: UNKNOWN_MESSAGE };
  const missing: ('openapi' | 'paths')[] = ['openapi', 'paths'];
  return { kind: 'fragment', syntax, found: keys, missing, message: fragmentMessage(keys, missing, schemaName(obj)) };
}

/** What a text is. Same answer for a file and for the same text pasted. Never throws. */
export function detectImport(raw: string): Detected {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  let start = 0;
  const cap = Math.min(text.length, SNIFF_CHARS);
  while (start < cap && WS.test(text[start]!)) start++;
  if (start === text.length) return { kind: 'empty' };
  if (start === cap) return { kind: 'unknown', message: UNKNOWN_MESSAGE }; // a huge blank prefix: nothing to sniff
  const first = text[start];
  if (first === '[') return { kind: 'unknown', message: UNKNOWN_MESSAGE };
  let syntax: Syntax = first === '{' ? 'JSON' : 'YAML';
  let top: Top;
  const flow = first === '{' ? yamlFlowTop(text) : undefined;
  if (flow) {
    syntax = 'YAML';
    top = flow;
  } else top = syntax === 'JSON' ? jsonTop(text, start) : yamlTop(text);
  const k = top.keys;
  const val = (key: string) => k.get(key) ?? '';

  if (k.has('version') && (k.has('mocks') || k.has('scenes'))) return { kind: 'stubstage', syntax };
  if (k.has('log')) return { kind: 'har', syntax };
  const hasApi = k.has('openapi') || k.has('swagger');
  if (hasApi && (k.has('paths') || !top.complete)) {
    return { kind: 'openapi', syntax, swagger: !k.has('openapi'), version: k.has('openapi') ? val('openapi') : val('swagger') };
  }
  if (k.has('asyncapi')) return { kind: 'asyncapi', syntax, version: val('asyncapi') };
  if (hasApi || k.has('paths')) {
    const missing: ('openapi' | 'paths')[] = hasApi ? ['paths'] : ['openapi'];
    const found = [...k.keys()];
    return { kind: 'fragment', syntax, found, missing, message: fragmentMessage(found, missing, undefined) };
  }
  if (k.has('version') && !top.complete) return { kind: 'stubstage', syntax };
  if (!top.complete) return { kind: 'unknown', message: UNKNOWN_MESSAGE };
  return fragmentOrUnknown(text, syntax);
}
