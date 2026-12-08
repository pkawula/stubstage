import { type LoadError, MAX_ERRORS } from './load';
import { TOO_DEEP } from './json-text';
import { type Ctx, type Obj, type Scope, convertSchema, deref, fail, isObj, join, own, parseText, sampleOf } from './spec-read';

// Reads an AsyncAPI 2.x / 3.x file (JSON or YAML) into WebSocket channels with their messages and one JSON Schema per message.
// Our own reader (no `@asyncapi/parser`): only channels, operations, messages, payloads, examples and servers are read.
// Pure TypeScript: no network, no extension APIs. Remote `$ref`s are only listed; their text can be given back through `options.remote`.

export interface AsyncApiMessage {
  /** Unique in the file. */
  id: string;
  /** `name`, else `title`, else the key of the message. */
  name: string;
  /** `server-sends`: the mock sends it to the page. `page-sends`: the page sends it, the mock receives it. */
  direction: 'server-sends' | 'page-sends';
  /** Self-contained JSON Schema (draft 2020-12), with `$defs` when it uses shared parts. Missing when there is no payload or its schema format is not read. */
  schema?: Obj;
  /** The example payload from the file, else a plain sample from the schema, else `{}`. */
  body: unknown;
  /** True when `body` is not an example from the file. */
  sample: boolean;
  /** `not-read` when the payload uses a schema format other than JSON Schema / AsyncAPI schema (Avro, RAML, Protobuf...). */
  shape?: 'not-read';
  /** Name of that schema format, e.g. `Avro`. */
  schemaFormat?: string;
  /** AsyncAPI 3.x: the answer the operation declares for a message the page sends (the server sends it, so its `schema` is checked like one). */
  reply?: { body: unknown; sample: boolean; name?: string; schema?: Obj };
}
export interface AsyncApiChannel {
  /** Key of the channel in the file. */
  id: string;
  title: string;
  /** `wss://host/path`, or the path alone when the file has no server. */
  url: string;
  /** Path for a mock URL (`:room` for `{room}`), server path first. */
  mockPath: string;
  messages: AsyncApiMessage[];
  /** Remote `$ref` targets this channel uses that were not given. */
  remoteRefs: string[];
}
export interface AsyncApiFile {
  title: string;
  version: string;
  /** `AsyncAPI 2.6.0`: the version written in the file. */
  format: string;
  syntax: 'JSON' | 'YAML';
  channels: AsyncApiChannel[];
  remoteRefs: string[];
  skippedRemote: string[];
}
export type AsyncApiResult = { ok: true; file: AsyncApiFile } | { ok: false; errors: LoadError[] };
export interface AsyncApiReadOptions {
  /** Text of remote files by the `$ref` target (the part before `#`). Fetching is the caller's job. */
  remote?: Readonly<Record<string, string>>;
}

const WS = new Set(['ws', 'wss']);
const text = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() !== '' ? x.trim() : undefined);

interface Server {
  name: string;
  protocol: string;
  /** `host` + `pathname` with variables at their default, no scheme. */
  hostPath: string;
  /** Path only, no trailing slash. */
  path: string;
}

const withDefaults = (s: string, vars: unknown): string =>
  s.replace(/\{([^}]+)\}/g, (all, name: string) => {
    const v = isObj(vars) && Object.hasOwn(vars, name) ? vars[name] : undefined;
    return isObj(v) && (typeof v.default === 'string' || typeof v.default === 'number') ? String(v.default) : all;
  });
const cleanPath = (p: string): string => {
  const t = p.replace(/[?#].*$/, '').replace(/\/+$/, '');
  return t === '' ? '' : t.startsWith('/') ? t : `/${t}`;
};

function readServer(name: string, raw: unknown, major: number, scope: Scope, path: string, ctx: Ctx): Server | undefined {
  const found = deref(raw, scope, path, ctx);
  const s = found?.value;
  if (!s) return undefined;
  let protocol = (text(s.protocol) ?? '').toLowerCase();
  let hostPath = '';
  if (major >= 3) {
    hostPath = withDefaults(text(s.host) ?? '', s.variables);
    const pathname = withDefaults(text(s.pathname) ?? '', s.variables);
    if (pathname !== '') hostPath += pathname.startsWith('/') ? pathname : `/${pathname}`;
  } else {
    let url = withDefaults(text(s.url) ?? '', s.variables);
    const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(url);
    if (m) {
      if (protocol === '') protocol = m[1]!.toLowerCase();
      url = url.slice(m[0].length);
    }
    hostPath = url;
  }
  const slash = hostPath.indexOf('/');
  return { name, protocol, hostPath: hostPath.replace(/\/+$/, ''), path: cleanPath(slash < 0 ? '' : hostPath.slice(slash)) };
}

// A schema format that is JSON Schema or the AsyncAPI schema object: the only ones read.
const READ_FORMAT = /^application\/(vnd\.aai\.asyncapi|schema)(\+(json|yaml))?(;.*)?$/i;
function formatName(f: string): string {
  const l = f.toLowerCase();
  if (l.includes('avro')) return 'Avro';
  if (l.includes('raml')) return 'RAML';
  if (l.includes('protobuf') || l.includes('proto')) return 'Protobuf';
  if (l.includes('openapi')) return 'OpenAPI';
  return f;
}

const lastKey = (ref: string): string => {
  const k = ref.split('/').pop() ?? '';
  try {
    return decodeURIComponent(k);
  } catch {
    return k;
  }
};

interface MessageSource {
  /** Where it was found, for errors. */
  path: string;
  raw: unknown;
  /** Key used when the message has no name or title. */
  fallback: string;
}

interface Resolved {
  name: string;
  schema?: Obj;
  body: unknown;
  sample: boolean;
  shape?: 'not-read';
  schemaFormat?: string;
}

function readMessage(src: MessageSource, scope: Scope, ctx: Ctx): Resolved | undefined {
  const found = deref(src.raw, scope, src.path, ctx);
  if (!found) return undefined;
  const sc = found.scope;
  let msg: Obj = found.value;
  // Traits: only `payload`, `name`, `title`, `examples` are merged; the message itself wins, a later trait wins over an earlier one.
  if (Array.isArray(msg.traits)) {
    const merged: Obj = {};
    msg.traits.forEach((t, i) => {
      const tr = deref(t, sc, `${src.path}.traits[${i}]`, ctx);
      if (!tr) return;
      for (const k of ['payload', 'name', 'title', 'examples', 'schemaFormat']) if (own(tr.value, k) !== undefined) merged[k] = tr.value[k];
    });
    msg = { ...merged, ...msg };
  }
  const refKey = isObj(src.raw) && typeof own(src.raw, '$ref') === 'string' ? lastKey(src.raw.$ref as string) : undefined;
  const name = text(msg.name) ?? text(msg.title) ?? refKey ?? text(msg.messageId) ?? src.fallback;
  let payload = own(msg, 'payload');
  let format = text(msg.schemaFormat);
  // 3.x multi format schema object: `{ schemaFormat, schema }`.
  if (isObj(payload) && own(payload, 'schema') !== undefined && typeof own(payload, 'schemaFormat') === 'string') {
    format = payload.schemaFormat as string;
    payload = payload.schema;
  }
  const out: Resolved = { name, body: {}, sample: true };
  let example: unknown;
  if (Array.isArray(msg.examples)) {
    for (const e of msg.examples) {
      if (isObj(e) && own(e, 'payload') !== undefined) {
        example = e.payload;
        break;
      }
    }
  }
  if (format !== undefined && !READ_FORMAT.test(format)) {
    out.shape = 'not-read';
    out.schemaFormat = formatName(format);
    if (example !== undefined) Object.assign(out, { body: example, sample: false });
    return out;
  }
  if (payload !== undefined) {
    const conv = convertSchema(payload, sc, join(`${src.path}`, 'payload'), ctx);
    out.schema = conv.schema;
    if (example === undefined) {
      const own1 = own(conv.schema, 'example') !== undefined ? conv.schema.example : Array.isArray(conv.schema.examples) && conv.schema.examples.length > 0 ? conv.schema.examples[0] : undefined;
      if (own1 !== undefined) example = own1;
    }
    if (example === undefined) {
      const defs = isObj(conv.schema.$defs) ? conv.schema.$defs : {};
      Object.assign(out, { body: sampleOf(conv.schema, defs), sample: true });
      return out;
    }
  }
  if (example !== undefined) Object.assign(out, { body: example, sample: false });
  return out;
}

/** Reads the text of an AsyncAPI file. Never throws. */
export function readAsyncApi(input: string, options: AsyncApiReadOptions = {}): AsyncApiResult {
  try {
    return read(input, options);
  } catch (e) {
    return fail(e instanceof RangeError ? TOO_DEEP : 'The file cannot be read');
  }
}

interface Row {
  direction: AsyncApiMessage['direction'];
  src: MessageSource;
  reply?: unknown;
}

const key = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1');

function read(input: string, options: AsyncApiReadOptions): AsyncApiResult {
  const parsed = parseText(input);
  if (!parsed.ok) return parsed;
  const doc = parsed.data;
  if (!isObj(doc)) return fail('Expected an AsyncAPI file (an object), found something else');
  if (!Object.hasOwn(doc, 'asyncapi')) return fail("Missing the 'asyncapi' field. This may not be an AsyncAPI file", 'asyncapi');
  const rawVer = doc.asyncapi;
  const ver = typeof rawVer === 'number' && Number.isInteger(rawVer) ? rawVer.toFixed(1) : String(rawVer);
  const vm = /^(\d+)\.(\d+)(\.\d+.*)?$/.exec(ver);
  const major = vm ? Number(vm[1]) : NaN;
  if (major !== 2 && major !== 3) return fail(`AsyncAPI ${ver} is not supported. Use 2.x or 3.x`, 'asyncapi');
  if (!isObj(doc.channels) || Object.keys(doc.channels).length === 0) return fail('No WebSocket channels in this file', 'channels');

  const main: Scope = { id: '', root: doc };
  const ctx: Ctx = { main, remote: options.remote ?? {}, remoteScopes: new Map(), remoteRefs: new Set(), using: new Set(), skippedRemote: new Set(), errors: [], dialect: 'oas31', contentSchema: true };
  const channels = doc.channels;

  // Servers by name. 3.x `channel.servers` are refs to them.
  const servers: Server[] = [];
  const byName = new Map<string, Server>();
  if (isObj(doc.servers)) {
    for (const name of Object.keys(doc.servers)) {
      const s = readServer(name, doc.servers[name], major, main, `servers.${name}`, ctx);
      if (s) {
        servers.push(s);
        byName.set(name, s);
      }
    }
  }
  const serverOf = (channel: Obj, at: string): Server[] | 'all' => {
    if (!Array.isArray(channel.servers)) return 'all';
    const out: Server[] = [];
    channel.servers.forEach((x, i) => {
      let name: string | undefined;
      if (typeof x === 'string') name = x;
      else if (isObj(x) && typeof own(x, '$ref') === 'string') {
        const ref = x.$ref as string;
        name = ref.startsWith('#/servers/') ? lastKey(ref) : undefined;
        if (name === undefined || !byName.has(name)) {
          addMissing(ctx, ref, `${at}.servers[${i}]`);
          name = undefined;
        }
      }
      const s = name === undefined ? undefined : byName.get(name);
      if (s) out.push(s);
    });
    return out;
  };

  const outChannels: AsyncApiChannel[] = [];
  const foundProtocols = new Set<string>();
  let skippedNoWs = 0;
  const usedIds = new Set<string>();

  for (const ckey of Object.keys(channels)) {
    const at = `channels.${ckey}`;
    ctx.using = new Set();
    const found = deref(channels[ckey], main, at, ctx);
    if (!found) continue;
    const ch = found.value;
    const sc = found.scope;
    const chServers = serverOf(ch, at);
    const list = chServers === 'all' ? servers : chServers;
    let server: Server | undefined;
    if (servers.length > 0) {
      for (const s of list) if (s.protocol !== '') foundProtocols.add(s.protocol);
      server = list.find((s) => WS.has(s.protocol));
      if (!server) {
        skippedNoWs++;
        continue;
      }
    }
    const address = major >= 3 ? (text(ch.address) ?? ckey) : ckey;
    const addr = address.startsWith('/') ? address : `/${address}`;
    const plain = (server?.path ?? '') + addr;
    const mockPath = plain.replace(/\{([^{}/]+)\}/g, ':$1');
    const url = server ? `${server.protocol}://${server.hostPath}${addr}` : addr;
    const title = text(ch.title) ?? (major >= 3 ? ckey : address);

    // Rows (messages with a direction) in file order.
    const rows: Row[] = [];
    if (major >= 3) {
      const chMsgs = isObj(ch.messages) ? ch.messages : {};
      const ops = isObj(doc.operations) ? doc.operations : {};
      for (const opKey of Object.keys(ops)) {
        const opAt = `operations.${opKey}`;
        const o = deref(ops[opKey], main, opAt, ctx);
        if (!o) continue;
        const op = o.value;
        const target = isObj(op.channel) ? own(op.channel, '$ref') : undefined;
        if (typeof target !== 'string' || target !== `#/channels/${key(ckey)}` && lastKey(target) !== ckey) continue;
        const action = op.action;
        if (action !== 'send' && action !== 'receive') continue;
        const direction: Row['direction'] = action === 'send' ? 'server-sends' : 'page-sends';
        const refs: unknown[] = Array.isArray(op.messages) ? op.messages : Object.keys(chMsgs).map((k) => ({ $ref: `#/channels/${key(ckey)}/messages/${key(k)}` }));
        refs.forEach((r, i) => {
          const fb = isObj(r) && typeof own(r, '$ref') === 'string' ? lastKey(r.$ref as string) : `${opKey} ${i + 1}`;
          rows.push({ direction, src: { path: `${opAt}.messages[${i}]`, raw: r, fallback: fb }, reply: direction === 'page-sends' ? own(op, 'reply') : undefined });
        });
      }
    } else {
      for (const op of Object.keys(ch)) {
        if (op !== 'subscribe' && op !== 'publish') continue;
        const o = deref(ch[op], sc, `${at}.${op}`, ctx);
        if (!o) continue;
        const direction: Row['direction'] = op === 'subscribe' ? 'server-sends' : 'page-sends';
        const m = own(o.value, 'message');
        const items: { raw: unknown; path: string }[] = [];
        // A `$ref` message is read through first: a shared message may itself be a `oneOf` list.
        const viaRef = isObj(m) && typeof own(m, '$ref') === 'string' ? deref(m, sc, `${at}.${op}.message`, ctx) : undefined;
        if (isObj(m) && typeof own(m, '$ref') === 'string' && !viaRef) continue; // the error is already reported
        const single = viaRef ? viaRef.value : isObj(m) ? m : undefined;
        if (single && Array.isArray(single.oneOf)) single.oneOf.forEach((x, i) => items.push({ raw: x, path: `${at}.${op}.message.oneOf[${i}]` }));
        else if (m !== undefined) items.push({ raw: m, path: `${at}.${op}.message` });
        items.forEach((it, i) => {
          const fb = text(isObj(o.value) ? o.value.operationId : undefined) ?? `${op} ${i + 1}`;
          rows.push({ direction, src: { path: it.path, raw: it.raw, fallback: fb } });
        });
      }
    }

    const messages: AsyncApiMessage[] = [];
    for (const row of rows) {
      const r = readMessage(row.src, sc, ctx);
      if (!r) continue;
      const base = `${ckey} ${row.direction === 'server-sends' ? 'send' : 'receive'} ${r.name}`;
      let id = base;
      for (let n = 2; usedIds.has(id); n++) id = `${base} (${n})`;
      usedIds.add(id);
      const m: AsyncApiMessage = { id, name: r.name, direction: row.direction, body: r.body, sample: r.sample };
      if (r.schema) m.schema = r.schema;
      if (r.shape) {
        m.shape = r.shape;
        m.schemaFormat = r.schemaFormat;
      }
      if (row.reply !== undefined) {
        const rp = deref(row.reply, main, `${row.src.path}.reply`, ctx);
        const first = rp && Array.isArray(rp.value.messages) ? rp.value.messages[0] : undefined;
        if (first !== undefined) {
          const rr = readMessage({ path: `${row.src.path}.reply.messages[0]`, raw: first, fallback: 'reply' }, rp!.scope, ctx);
          if (rr) m.reply = { body: rr.body, sample: rr.sample, name: rr.name, ...(rr.schema ? { schema: rr.schema } : {}) };
        }
      }
      messages.push(m);
    }
    outChannels.push({ id: ckey, title, url, mockPath, messages, remoteRefs: [...ctx.using] });
  }

  if (ctx.errors.length > 0) return { ok: false, errors: ctx.errors.slice(0, MAX_ERRORS) };
  if (outChannels.length === 0) {
    const found = [...foundProtocols];
    return fail(found.length > 0 && skippedNoWs > 0 ? `No WebSocket channels in this file. Found: ${found.join(', ')}` : 'No WebSocket channels in this file', 'channels');
  }
  if (outChannels.every((c) => c.messages.length === 0)) return fail('No messages in this file', 'channels');
  const info = isObj(doc.info) ? doc.info : {};
  return {
    ok: true,
    file: {
      title: text(info.title) ?? 'Imported API',
      version: typeof info.version === 'string' || typeof info.version === 'number' ? String(info.version) : '',
      format: `AsyncAPI ${ver}`,
      syntax: parsed.syntax,
      channels: outChannels,
      remoteRefs: [...ctx.remoteRefs],
      skippedRemote: [...ctx.skippedRemote],
    },
  };
}

function addMissing(ctx: Ctx, ref: string, path: string) {
  if (ctx.errors.length < MAX_ERRORS) ctx.errors.push({ path, message: `The reference ${ref} points to something that does not exist` });
}
