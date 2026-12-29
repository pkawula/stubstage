import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { maskUrl } from '@stubstage/core';
import { detectText } from '@stubstage/core/detect';
import { MAX_IMPORT_BYTES, problem, tooBig, uniqueScenes, type LoadError, type MockFile } from '@stubstage/core/format';
import { harSite, harTooBig, harToMockFile, MAX_HAR_BYTES, readHar, siteHost, type HarFile } from '@stubstage/core/har';
import { readOpenApi, toMockFile, type OpenApiFile } from '@stubstage/core/openapi';
import { CliError, usage } from './cli-error';
import { listed } from './commands';
import { failure, words, type Failure } from './load';
import { changeFile } from './mcp-file';
import { shown } from './shown';

// `stubstage import` (issue 197): the mocks the side panel makes from a HAR or OpenAPI file, added to a mock file.

type Source = { kind: 'har'; file: HarFile } | { kind: 'openapi'; file: OpenApiFile };

/** A request of the input that can become a mock. */
interface Named {
  id: string;
  method: string;
  path: string;
  operationName?: string;
}

interface Skipped {
  code: string;
  message: string;
  count: number;
  /** The mock (its id) this is about. */
  mock?: string;
  /** Where a part that was not loaded is, and the mocks (their ids) that use it. */
  ref?: string;
  mocks?: string[];
}

/** The parser quotes the text after a colon ("Unexpected token: ..."): that part may hold a secret. */
const unquoted = (p: LoadError): LoadError => ('detail' in p.params && 'syntax' in p.params && p.params.syntax === 'YAML' ? ({ ...p, params: { ...p.params, detail: p.params.detail.split(': ', 1)[0]! } } as LoadError) : p);

const badInput = (path: string, why: string, problems?: LoadError[]) =>
  new CliError(1, 'BAD_FILE', `Cannot import ${path}: ${why}`, problems?.map((p) => ({ path: p.path, code: p.code, message: words(p) })));
const refused = (path: string, errors: LoadError[]) => {
  const problems = errors.map(unquoted);
  return badInput(path, problems.length === 1 ? words(problems[0]!) : `${problems.length} problems`, problems);
};
const over = (path: string, max: number) => refused(path, [problem('(file)', 'TOO_BIG', { mb: max / 1024 / 1024 })]);

async function readInput(path: string): Promise<Source> {
  let data: Buffer;
  try {
    const info = await stat(path);
    if (info.isFile() && harTooBig(info.size)) throw over(path, MAX_HAR_BYTES);
    data = await readFile(path);
  } catch (e) {
    throw e instanceof CliError ? e : failure(`Cannot read ${shown(path)}: ${shown((e as Error).message)}`, 'UNREADABLE_FILE');
  }
  const text = data.toString('utf8');
  const found = detectText(text);
  if (found.kind !== 'har' && tooBig(data.length)) throw over(path, MAX_IMPORT_BYTES);
  switch (found.kind) {
    case 'har': {
      const read = readHar(text);
      if (!read.ok) throw refused(path, read.errors);
      return { kind: 'har', file: read.file };
    }
    // The reader says what a fragment is missing.
    case 'openapi':
    case 'fragment': {
      const read = readOpenApi(text);
      if (!read.ok) throw refused(path, read.errors);
      return { kind: 'openapi', file: read.file };
    }
    case 'empty':
      throw refused(path, [problem('(file)', 'NOTHING_TO_IMPORT')]);
    case 'invalid':
      throw refused(path, [found.error]);
    case 'asyncapi':
      throw badInput(path, 'AsyncAPI files are not supported by import');
    case 'stubstage':
      throw badInput(path, 'it is a Stubstage mock file already, not a HAR or OpenAPI file');
    case 'unknown':
      throw badInput(path, 'it is not a HAR or OpenAPI file');
  }
}

const ONLY = /^\s*([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s+(\S[\s\S]*)$/;
const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(', ');
const MAX_NAMES = 20;

type Wanted = { value: string; method: string; rest: string };

function parseOnly(value: string): Wanted {
  const m = ONLY.exec(value);
  if (!m) throw usage(`--only needs a method and a path, such as "GET /api/cart", not "${shown(value)}"`);
  return { value, method: m[1]!.toUpperCase(), rest: m[2]!.trimEnd() };
}

/** One space after the path. */
const even = (s: string) => s.trimEnd().replace(/^(\S+)\s+/, '$1 ');
const fits = (r: Named, { method, rest }: Wanted) =>
  r.method === method && (rest === r.path.trim() || (r.operationName !== undefined && even(rest) === even(`${r.path} ${r.operationName}`)));

/** The ids of the requests named. Throws when a value names none. */
function pick(all: readonly Named[], only: readonly Wanted[], input: string): string[] {
  const unmatched = [...new Set(only.filter((w) => !all.some((r) => fits(r, w))).map((w) => shown(w.value)))];
  if (unmatched.length > 0) {
    const names = all.slice(0, MAX_NAMES).map((r) => r.id);
    const more = all.length > MAX_NAMES ? ` and ${all.length - MAX_NAMES} more` : '';
    throw new CliError(1, 'BAD_ONLY', `No request in ${input} fits --only ${quoted(unmatched)}. Its requests: ${quoted(names)}${more}`);
  }
  return all.filter((r) => only.some((w) => fits(r, w))).map((r) => r.id);
}

/** What was left out of the mocks made of `picked`, in this order; `ids[i]` is the mock id of `picked[i]`. */
function skippedOf(source: Source, picked: ReadonlyMap<string, string>, unnamed: number): Skipped[] {
  const out: Skipped[] = [];
  const add = (code: string, message: string, count: number, more: Partial<Skipped> = {}) => void out.push({ code, message, count, ...more });
  if (source.kind === 'har') {
    const { skipped, dropped, groups } = source.file;
    if (skipped > 0) add('BAD_ENTRY', 'Entries without a valid http(s) address, method or status', skipped);
    if (dropped > 0) add('NO_ANSWER', 'Calls with status 1xx or 304', dropped);
    for (const g of groups) {
      const mock = picked.get(g.id);
      const missing = g.calls.filter((c) => c.bodyMissing).length;
      if (mock !== undefined && missing > 0) add('NO_BODY', 'Answers whose body is not in the file; the mock has them without a body', missing, { mock });
    }
  } else {
    for (const ref of source.file.remoteRefs) {
      const mocks = source.file.endpoints.filter((e) => e.remoteRefs.includes(ref)).flatMap((e) => picked.get(e.id) ?? []);
      add('NOT_LOADED', 'Part of the API is in another file, which is not loaded', mocks.length, { ref: refShown(ref), mocks });
    }
  }
  if (unnamed > 0) add('NOT_NAMED', 'Requests not named in --only', unnamed);
  return out;
}

const refShown = (ref: string) => (/^https?:\/\//i.test(ref) ? maskUrl(ref) : ref.startsWith('//') ? maskUrl(`https:${ref}`).slice('https:'.length) : ref);

export async function importFile(input: string, path: string, options: { only?: string[] | undefined; on: boolean }) {
  const only = options.only?.map(parseOnly);
  const from = resolve(input);
  const to = resolve(path);
  const source = await readInput(from);
  const all: readonly Named[] = source.kind === 'har' ? source.file.groups : source.file.endpoints;
  const wanted = only ? pick(all, only, from) : all.map((r) => r.id);

  const picked = new Map<string, string>();
  const change = (old: MockFile) => {
    const fresh = source.kind === 'har' ? harToMockFile(source.file, wanted, { sceneName: basename(from) }) : toMockFile(source.file, wanted);
    // A HAR mock is named by its request; OpenAPI mocks are in the order of the file.
    if (source.kind === 'har') for (const m of fresh.mocks) picked.set(m.name, m.id);
    else wanted.forEach((id, i) => picked.set(id, fresh.mocks[i]!.id));
    const { scenes } = uniqueScenes(fresh, old.scenes);
    const mocks = fresh.mocks.map((m) => ({ ...m, enabled: options.on }));
    return { id: scenes[0]!.id, file: { ...old, mocks: [...old.mocks, ...mocks], scenes: [...old.scenes, ...scenes] } };
  };
  const made = await changeFile(to, change).catch((e: Failure & { code?: string }) => {
    // The file on disk is fine; with the new mocks it would not be.
    throw e.code === 'BAD_MOCK' ? failure(`Cannot add the mocks to ${to}:`, 'BAD_FILE', e.problems) : e;
  });

  const ids = new Set(picked.values());
  const { scenes, mocks } = listed(made.file);
  return {
    ok: true,
    file: to,
    created: made.created,
    kind: source.kind,
    on: options.on,
    scene: scenes.find((s) => s.id === made.id)!,
    site: (source.kind === 'har' && siteHost(harSite(source.file))) || null,
    added: mocks.filter((m) => ids.has(m.id)),
    skipped: skippedOf(source, picked, all.length - wanted.length),
    removed: source.kind === 'har' ? source.file.groups.flatMap((g) => (picked.has(g.id) ? g.removed.map(({ where, name }) => ({ mock: picked.get(g.id)!, where, name })) : [])) : [],
  };
}
