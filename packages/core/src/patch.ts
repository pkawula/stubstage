import type { MockDef } from './format';
import { jsonEqual } from './match';

/** A body change from the mock file (the same shape for requests and responses). */
export type BodyChangeDef = NonNullable<NonNullable<MockDef['request']>['body']>;

type Json = unknown;
type Obj = Record<string, Json>;

export function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  try {
    return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

/** The new body of a `replace` change. `json` says it is JSON text. Undefined for patches. */
export function replacement(change: BodyChangeDef): { body: string | Uint8Array<ArrayBuffer>; json: boolean } | undefined {
  if (change.type !== 'replace') return undefined;
  if (change.json !== undefined) return { body: JSON.stringify(change.json), json: true };
  if (change.text !== undefined) return { body: change.text, json: false };
  return { body: bytesOf(change.base64 ?? ''), json: false };
}

const isObj = (x: Json): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const own = (o: object, k: string): boolean => Object.hasOwn(o, k);
const bad = (why: string): never => {
  throw new Error(why);
};
/** Set without ever touching a prototype, even for the key `__proto__`. */
const put = (o: Obj, k: string, v: Json): void => void Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });

// --- RFC 7396 merge patch ---
function merge(target: Json, patch: Json): Json {
  if (!isObj(patch)) return patch;
  const out: Obj = {};
  if (isObj(target)) for (const k of Object.keys(target)) put(out, k, target[k]);
  for (const k of Object.keys(patch)) {
    if (patch[k] === null) delete out[k];
    else put(out, k, merge(own(out, k) ? out[k] : undefined, patch[k]));
  }
  return out;
}

// --- RFC 6902 JSON Patch (on a private copy, so a failure changes nothing) ---
const pointer = (p: string): string[] =>
  p === '' ? [] : p[0] === '/' ? p.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~')) : bad('bad path');
/** An array index below `len`. */
const slot = (k: string, len: number): number => (/^(0|[1-9]\d*)$/.test(k) && +k < len ? +k : bad('bad array index'));
const walk = (doc: Json, keys: string[]): Json =>
  keys.reduce((at, k) => (Array.isArray(at) ? at[slot(k, at.length)] : isObj(at) && own(at, k) ? at[k] : bad('path not found')), doc);
const need = (x: Json): Json => (x === undefined ? bad('missing value or from') : x);
/** The container and last key of a path (no key: the whole document). */
const place = (doc: Json, path: string): [Json, string | undefined] => {
  const keys = pointer(path);
  const key = keys.pop();
  return [key === undefined ? undefined : walk(doc, keys), key];
};

function add(doc: Json, path: string, value: Json): Json {
  const [parent, key] = place(doc, path);
  if (key === undefined) return value;
  if (Array.isArray(parent)) parent.splice(key === '-' ? parent.length : slot(key, parent.length + 1), 0, value);
  else if (isObj(parent)) put(parent, key, value);
  else bad('cannot add here');
  return doc;
}

/** Removes the value at `path`: the new document and the removed value. */
function take(doc: Json, path: string): [Json, Json] {
  const [parent, key] = place(doc, path);
  if (key === undefined) return [undefined, doc];
  if (Array.isArray(parent)) return [doc, parent.splice(slot(key, parent.length), 1)[0]];
  if (!isObj(parent) || !own(parent, key)) return bad('path not found');
  const value = parent[key];
  delete parent[key];
  return [doc, value];
}

type Op = Extract<BodyChangeDef, { type: 'json-patch' }>['ops'][number];

function applyOp(doc: Json, { op, path, from, value }: Op): Json {
  if (op === 'add') return add(doc, path, structuredClone(need(value)));
  if (op === 'remove') return take(doc, path)[0];
  if (op === 'replace') return add(take(doc, path)[0], path, structuredClone(need(value)));
  if (op === 'copy') return add(doc, path, structuredClone(walk(doc, pointer(need(from) as string))));
  if (op === 'move') {
    if (path.startsWith(need(from) + '/')) bad('cannot move into itself');
    const [rest, moved] = take(doc, from as string);
    return add(rest, path, moved);
  }
  if (!jsonEqual(walk(doc, pointer(path)), need(value))) bad('test failed');
  return doc;
}

/** Applies a JSON Patch or merge patch to JSON text. Throws an Error with a plain reason; nothing is changed then. */
export function patchJson(change: BodyChangeDef, text: string): string {
  let doc: Json;
  try {
    doc = JSON.parse(text);
  } catch {
    return bad('the body is not JSON');
  }
  if (change.type === 'merge-patch') return JSON.stringify(merge(doc, change.patch));
  if (change.type === 'json-patch') {
    change.ops.forEach((op, i) => {
      try {
        doc = applyOp(doc, op);
      } catch (e) {
        bad(`patch step ${i + 1} (${op.op}) failed: ${(e as Error).message}`);
      }
    });
  }
  return JSON.stringify(doc) ?? 'null';
}
