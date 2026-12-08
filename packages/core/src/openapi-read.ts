import { type LoadError } from './load';
import { MAX_DEPTH, TOO_DEEP } from './json-text';
import { type Ctx, type Obj, type Scope, SCHEMA_DIALECT, convertSchema, deref, fail, isObj, join, own, parseText, sampleOf, target } from './spec-read';

export { MAX_DEPTH, SCHEMA_DIALECT };

// Reads an OpenAPI 3.0 / 3.1 or Swagger 2.0 file (JSON or YAML) into endpoints with one JSON Schema and one example body per status.
// Pure TypeScript: no network, no extension APIs. Remote `$ref`s are only listed; their text can be given back through `options.remote`.

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

export interface OpenApiResponse {
  status: number;
  /** Media type of the body (without parameters). Missing when the status has no content. */
  mediaType?: string;
  /** Self-contained JSON Schema (draft 2020-12), with `$defs` when it uses shared parts. */
  schema?: Obj;
  /** The example body from the file, or a plain sample. Missing when there is no content or nothing to build one from. */
  body?: unknown;
  /** True when `body` is a sample built from the schema, not an example from the file. */
  sample: boolean;
  /** JSON Pointers (into `schema`) of objects the file closes with `additionalProperties: false`. OpenAPI 3.0 and Swagger 2.0 only: `schema` itself keeps `{}` there. Checks only. */
  strictObjects?: string[];
  /** OpenAPI 3.2 streamed body (`itemSchema`). `mediaType` is the stream type; `schema` and `body` are not set. */
  stream?: OpenApiStream;
}
export interface OpenApiStream {
  /** `sse` for `text/event-stream`, `ndjson` for JSON lines and `application/json-seq`. */
  format: 'sse' | 'ndjson';
  /** Self-contained JSON Schema (draft 2020-12) of one item. */
  itemSchema?: Obj;
  /** Items from the media `examples` (3.2 `dataValue`, else `value`), else one sample from `itemSchema`. */
  items: unknown[];
  /** True when `items` is a sample built from the schema. */
  sample: boolean;
}
export interface OpenApiEndpoint {
  /** `METHOD path`, unique in the file. */
  id: string;
  method: string;
  path: string;
  tags: string[];
  name: string;
  /** Lowest first. */
  statuses: number[];
  responses: OpenApiResponse[];
  /** The `default` response (status 0), when the file has one. Not part of `responses`; used by checks only. */
  defaultResponse?: OpenApiResponse;
  /** Range responses (`2XX`, `4XX`...), one per class, status = class * 100. Not part of `responses` (a range there is only a stand-in for its first status); used by checks only. */
  ranges?: OpenApiResponse[];
  /** Remote `$ref` targets this endpoint uses that were not given (a subset of the file's `remoteRefs`). */
  remoteRefs: string[];
}
export interface OpenApiFile {
  title: string;
  version: string;
  format: 'OpenAPI 3.0' | 'OpenAPI 3.1' | 'OpenAPI 3.2' | 'Swagger 2.0';
  syntax: 'JSON' | 'YAML';
  /** Path prefix of the API, e.g. `/v1`. Empty when none. */
  basePath: string;
  endpoints: OpenApiEndpoint[];
  /** Distinct targets of `$ref`s to other files or URLs that were not given in `options.remote`. */
  remoteRefs: string[];
  /** Remote `$ref`s found inside given remote files. They are skipped. */
  skippedRemote: string[];
}
export type OpenApiResult = { ok: true; file: OpenApiFile } | { ok: false; errors: LoadError[] };
export interface ReadOptions {
  /** Text of remote files by the `$ref` target (the part before `#`). Fetching is the caller's job. */
  remote?: Readonly<Record<string, string>>;
}

// --- Document ---

const isJsonMedia = (m: string) => m === 'application/json' || m.endsWith('+json') || /^application\/[\w.-]*json$/.test(m);
const bare = (m: string) => (m.split(';')[0] ?? '').trim().toLowerCase();

const STREAM_MEDIA: Readonly<Record<string, OpenApiStream['format']>> = {
  'text/event-stream': 'sse',
  'application/jsonl': 'ndjson',
  'application/x-ndjson': 'ndjson',
  'application/json-seq': 'ndjson',
};

function pickMedia(types: string[], content?: Obj, streams = false): string | undefined {
  if (streams && content) {
    const hit = types.find((m) => Object.hasOwn(STREAM_MEDIA, m) && Object.entries(content).some(([k, x]) => bare(k) === m && isObj(x) && own(x, 'itemSchema') !== undefined));
    if (hit) return hit;
  }
  return types.find(isJsonMedia) ?? types.find((m) => m.startsWith('text/')) ?? types[0];
}

/** A status key as a number: `404` as is, `2XX` as 200. Undefined for `default`, extensions and 1xx or other codes. */
function statusOfKey(key: string): number | undefined {
  const m = /^([1-5])(?:XX|xx)$/.exec(key);
  if (m) return Number(m[1]) * 100;
  return /^[1-5]\d\d$/.test(key) ? Number(key) : undefined;
}

function exampleOf(media: Obj | undefined, schemaRaw: unknown, scope: Scope, ctx: Ctx, swaggerExamples: unknown, mime: string, path: string): unknown {
  if (media) {
    if (own(media, 'example') !== undefined) return media.example;
    if (isObj(media.examples)) {
      for (const k of Object.keys(media.examples)) {
        const ex = deref(media.examples[k], scope, `${path}.examples.${k}`, ctx);
        if (ex && own(ex.value, 'externalValue') === undefined && own(ex.value, 'value') !== undefined) return ex.value.value;
      }
    }
  }
  // The schema's own example; a `$ref` schema is followed one step for it.
  let s = schemaRaw;
  if (isObj(s) && typeof s.$ref === 'string') {
    const t = target(s.$ref, scope, ctx);
    s = t.kind === 'ok' ? t.value : undefined;
  }
  if (isObj(s)) {
    if (own(s, 'example') !== undefined) return s.example;
    if (Array.isArray(s.examples) && s.examples.length > 0) return s.examples[0];
  }
  if (isObj(swaggerExamples) && Object.hasOwn(swaggerExamples, mime)) return swaggerExamples[mime];
  return undefined;
}

function isArraySchema(s: unknown, defs: Obj, depth: number): boolean {
  if (!isObj(s) || depth > 8) return false;
  if (typeof s.$ref === 'string') {
    return s.$ref.startsWith('#/$defs/') && isArraySchema(own(defs, s.$ref.slice(8)), defs, depth + 1);
  }
  if (s.type === 'array' || (Array.isArray(s.type) && s.type.includes('array'))) return true;
  return ['oneOf', 'anyOf'].some((k) => Array.isArray(s[k]) && (s[k] as unknown[]).some((b) => isArraySchema(b, defs, depth + 1)));
}

function readStream(format: OpenApiStream['format'], media: Obj, scope: Scope, path: string, ctx: Ctx): OpenApiStream {
  const conv = convertSchema(media.itemSchema, scope, path, ctx);
  const defs = isObj(conv.schema.$defs) ? conv.schema.$defs : {};
  const isArrayItem = isArraySchema(conv.schema, defs, 0);
  const items: unknown[] = [];
  if (isObj(media.examples)) {
    for (const k of Object.keys(media.examples)) {
      const ex = deref(media.examples[k], scope, `${path}.examples.${k}`, ctx);
      if (!ex || own(ex.value, 'externalValue') !== undefined) continue;
      const value = own(ex.value, 'dataValue') !== undefined ? ex.value.dataValue : own(ex.value, 'value');
      if (value === undefined) continue;
      // A list of items in one example is several items, unless the item itself is a list.
      if (Array.isArray(value) && !isArrayItem) items.push(...value);
      else items.push(value);
    }
  }
  if (items.length > 0) return { format, itemSchema: conv.schema, items, sample: false };
  return { format, itemSchema: conv.schema, items: [sampleOf(conv.schema, defs)], sample: true };
}

function readResponse(status: number, raw: unknown, scope: Scope, path: string, rootProduces: string[], opProduces: string[] | undefined, ctx: Ctx): OpenApiResponse {
  const found = deref(raw, scope, path, ctx);
  const res = found?.value;
  const sc = found?.scope ?? scope;
  const swagger = ctx.dialect === 'swagger2';
  let mediaType: string | undefined;
  let media: Obj | undefined;
  let schemaRaw: unknown;
  let mediaPath = path;
  if (res) {
    if (swagger) {
      schemaRaw = own(res, 'schema');
      const produces = opProduces ?? rootProduces;
      mediaType = schemaRaw !== undefined || isObj(res.examples) ? (pickMedia(produces) ?? (isObj(res.examples) ? Object.keys(res.examples)[0] : undefined) ?? 'application/json') : undefined;
      mediaPath = join(path, 'schema');
    } else if (isObj(res.content)) {
      const types = Object.keys(res.content);
      const key = pickMedia(types.map(bare), res.content, ctx.streams);
      const real = types.find((t) => bare(t) === key);
      if (real !== undefined && isObj(res.content[real])) {
        media = res.content[real];
        mediaType = key;
        schemaRaw = own(media, 'schema');
        mediaPath = join(join(join(path, 'content'), real), 'schema');
        if (ctx.streams && key !== undefined && Object.hasOwn(STREAM_MEDIA, key) && own(media, 'itemSchema') !== undefined) {
          return { status, mediaType: key, sample: false, stream: readStream(STREAM_MEDIA[key]!, media, sc, join(join(join(path, 'content'), real), 'itemSchema'), ctx) };
        }
      }
    }
  }
  if (!res || mediaType === undefined) return { status, sample: false };
  const out: OpenApiResponse = { status, mediaType, sample: false };
  let defs: Obj = {};
  if (schemaRaw !== undefined) {
    const conv = convertSchema(schemaRaw, sc, mediaPath, ctx);
    out.schema = conv.schema;
    if (conv.strict.length > 0) out.strictObjects = conv.strict;
    defs = isObj(out.schema.$defs) ? out.schema.$defs : {};
  }
  const example = exampleOf(media, schemaRaw, sc, ctx, swagger ? res.examples : undefined, mediaType, path);
  if (example !== undefined) out.body = example;
  else if (out.schema) {
    out.body = sampleOf(out.schema, defs);
    out.sample = true;
  }
  return out;
}

function basePathOf(doc: Obj, dialect: Ctx['dialect']): string {
  let p = '';
  if (dialect === 'swagger2') p = typeof doc.basePath === 'string' ? doc.basePath : '';
  else if (Array.isArray(doc.servers) && isObj(doc.servers[0]) && typeof doc.servers[0].url === 'string') {
    const server = doc.servers[0];
    let url = String(server.url);
    const vars = isObj(server.variables) ? server.variables : {};
    url = url.replace(/\{([^}]+)\}/g, (all, name: string) => {
      const v = Object.hasOwn(vars, name) ? vars[name] : undefined;
      return isObj(v) && (typeof v.default === 'string' || typeof v.default === 'number') ? String(v.default) : all;
    });
    p = url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, '').replace(/^\/\/[^/?#]*/, '').replace(/[?#].*$/, '');
  }
  p = p.replace(/\/+$/, '');
  return p === '' ? '' : p.startsWith('/') ? p : `/${p}`;
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);

/** Reads the text of an API description. Never throws. */
export function readOpenApi(text: string, options: ReadOptions = {}): OpenApiResult {
  try {
    return read(text, options);
  } catch (e) {
    return fail(e instanceof RangeError ? TOO_DEEP : 'The file cannot be read');
  }
}

function read(text: string, options: ReadOptions): OpenApiResult {
  const parsed = parseText(text);
  if (!parsed.ok) return parsed;
  const doc = parsed.data;
  if (!isObj(doc)) return fail('Expected an API description (an object), found something else');

  const hasVersion = Object.hasOwn(doc, 'openapi') || Object.hasOwn(doc, 'swagger');
  const missingNow: LoadError[] = [];
  if (!hasVersion) missingNow.push({ path: '(file)', message: "Missing the 'openapi' (or 'swagger') field. This may be a schema fragment, not a whole API file" });
  if (!isObj(doc.paths)) missingNow.push({ path: '(file)', message: "Missing the 'paths' field" });
  let dialect: Ctx['dialect'];
  let format: OpenApiFile['format'];
  let streams = false;
  if (hasVersion) {
    const isSwagger = Object.hasOwn(doc, 'swagger') && !Object.hasOwn(doc, 'openapi');
    const rawVer = isSwagger ? doc.swagger : doc.openapi;
    // Unquoted YAML `3.0` is the number 3: keep its trailing .0.
    const ver = typeof rawVer === 'number' && Number.isInteger(rawVer) ? rawVer.toFixed(1) : String(rawVer);
    const m = isSwagger ? /^2(\.0)?$/.exec(ver) : /^3\.([012])(\.\d+.*)?$/.exec(ver);
    if (!m) return fail(`${isSwagger ? 'Swagger' : 'OpenAPI'} version ${ver} is not supported. Use OpenAPI 3.0, 3.1, 3.2 or Swagger 2.0`, isSwagger ? 'swagger' : 'openapi');
    streams = !isSwagger && m[1] === '2';
    dialect = isSwagger ? 'swagger2' : m[1] === '0' ? 'oas30' : 'oas31';
    format = isSwagger ? 'Swagger 2.0' : (`OpenAPI 3.${m[1]}` as OpenApiFile['format']);
  } else {
    dialect = 'oas30';
    format = 'OpenAPI 3.0';
  }
  if (missingNow.length > 0) return { ok: false, errors: missingNow };

  const paths = doc.paths as Obj;
  const main: Scope = { id: '', root: doc };
  const ctx: Ctx = { main, remote: options.remote ?? {}, remoteScopes: new Map(), remoteRefs: new Set(), using: new Set(), skippedRemote: new Set(), errors: [], dialect, streams };
  const rootProduces = strings(doc.produces);
  const endpoints: OpenApiEndpoint[] = [];

  for (const path of Object.keys(paths)) {
    if (path.startsWith('x-')) continue;
    const here = `paths.${path}`;
    ctx.using = new Set();
    const item = deref(paths[path], main, here, ctx);
    if (!item) continue;
    const itemUses = [...ctx.using];
    for (const method of METHODS) {
      const op = own(item.value, method);
      if (!isObj(op)) continue;
      const M = method.toUpperCase();
      const at = `${here}.${method}`;
      const id = `${M} ${path}`;
      ctx.using = new Set(itemUses);
      const responses = isObj(op.responses) ? op.responses : {};
      const byStatus = new Map<number, { raw: unknown; key: string; explicit: boolean }>();
      let dflt: { raw: unknown; key: string } | undefined;
      const ranges = new Map<number, { raw: unknown; key: string }>();
      for (const key of Object.keys(responses)) {
        if (key === 'default') dflt = { raw: responses[key], key };
        else {
          const status = statusOfKey(key);
          if (status === undefined || status < 200) continue;
          const explicit = !/xx$/i.test(key);
          if (!explicit && !ranges.has(status)) ranges.set(status, { raw: responses[key], key });
          const have = byStatus.get(status);
          if (!have || (explicit && !have.explicit)) byStatus.set(status, { raw: responses[key], key, explicit });
        }
      }
      if (byStatus.size === 0 && dflt) byStatus.set(200, { ...dflt, explicit: false });
      const opProduces = Array.isArray(op.produces) ? strings(op.produces) : undefined;
      const list = [...byStatus.keys()].sort((a, b) => a - b).map((status) => {
        const e = byStatus.get(status)!;
        return readResponse(status, e.raw, main, `${at}.responses.${e.key}`, rootProduces, opProduces, ctx);
      });
      const name = [op.summary, op.operationId].find((s): s is string => typeof s === 'string' && s.trim() !== '')?.trim() ?? id;
      const endpoint: OpenApiEndpoint = { id, method: M, path, tags: strings(op.tags), name, statuses: list.map((r) => r.status), responses: list, remoteRefs: [] };
      endpoint.remoteRefs = [...ctx.using];
      // Extra reads for checks only: they must not add remote refs or errors to the file.
      const quiet = <T>(fn: () => T): T => {
        const keep = { using: ctx.using, remoteRefs: new Set(ctx.remoteRefs), skipped: new Set(ctx.skippedRemote), errors: ctx.errors.length };
        try {
          return fn();
        } finally {
          ctx.using = keep.using;
          ctx.remoteRefs = keep.remoteRefs;
          ctx.skippedRemote = keep.skipped;
          ctx.errors.length = keep.errors;
        }
      };
      if (dflt) endpoint.defaultResponse = quiet(() => readResponse(0, dflt.raw, main, `${at}.responses.default`, rootProduces, opProduces, ctx));
      if (ranges.size > 0) endpoint.ranges = [...ranges.entries()].sort((a, b) => a[0] - b[0]).map(([status, r]) => quiet(() => readResponse(status, r.raw, main, `${at}.responses.${r.key}`, rootProduces, opProduces, ctx)));
      endpoints.push(endpoint);
    }
  }

  if (ctx.errors.length > 0) return { ok: false, errors: ctx.errors };
  if (endpoints.length === 0) return fail('No endpoints in this file', 'paths');
  const info = isObj(doc.info) ? doc.info : {};
  return {
    ok: true,
    file: {
      title: typeof info.title === 'string' && info.title.trim() !== '' ? info.title.trim() : 'Imported API',
      version: typeof info.version === 'string' || typeof info.version === 'number' ? String(info.version) : '',
      format,
      syntax: parsed.syntax,
      basePath: basePathOf(doc, dialect),
      endpoints,
      remoteRefs: [...ctx.remoteRefs],
      skippedRemote: [...ctx.skippedRemote],
    },
  };
}
