import * as v from 'valibot';
import { FORMAT_VERSION, MockFileSchema, type MockFile } from './format';
import { REGEX_ISSUE, regexProblem } from './regex';
import { plainCode, problem, type LoadError } from './problem';

export const MAX_ERRORS = 50;

/** What is wrong (`code`, `params`) and where: `path`, e.g. `mocks[2].sequence.cues[0].status`, or `(file)` for the whole file. */
export type { LoadError };

export type LoadResult<T = MockFile> = { ok: true; file: T } | { ok: false; errors: LoadError[] };

/** A step turns data of version N into data of version N+1. Keyed by N. */
export type Migrations = Record<number, (data: unknown) => unknown>;

export interface LoadOptions {
  /** Defaults to the current format version. */
  currentVersion?: number;
  /** Defaults to the registered steps (none yet: v1 is the first version). */
  migrations?: Migrations;
  /** Schema for `currentVersion`. Defaults to the v1 schema. */
  schema?: v.GenericSchema<unknown, unknown>;
}

/** Registered migration steps. Empty until a version 2 exists. */
export const MIGRATIONS: Migrations = {};

const WHOLE = '(file)';

function fail(errors: LoadError[]): { ok: false; errors: LoadError[] } {
  return { ok: false, errors: errors.slice(0, MAX_ERRORS) };
}

function pathOf(issue: v.BaseIssue<unknown>): string {
  let out = '';
  for (const item of issue.path ?? []) {
    out += typeof item.key === 'number' ? `[${item.key}]` : out ? `.${String(item.key)}` : String(item.key);
  }
  return out || WHOLE;
}

/** The problem for a valibot issue: a code from a schema check, else by the issue's type, expected and received values. */
function errorOf(issue: v.BaseIssue<unknown>): LoadError {
  const path = pathOf(issue);
  if (issue.expected === 'never' && issue.type !== 'check') return problem(path, 'UNKNOWN_FIELD');
  if (issue.type === 'object' && issue.received === 'undefined') return problem(path, 'MISSING_FIELD');
  if (issue.kind === 'schema' && issue.received === 'undefined' && (issue.path?.length ?? 0) > 0) return problem(path, 'MISSING_FIELD');
  const code = plainCode(issue.message);
  if (code) return problem(path, code);
  if (issue.message === REGEX_ISSUE) {
    const why = regexProblem(String(issue.input));
    if (why) return { path, ...why };
  }
  const params = { expected: issue.expected ?? '', received: issue.received };
  if (issue.kind === 'schema') return problem(path, 'WRONG_TYPE', params);
  // Valibot's own words (no custom message): only a message it built itself maps to a code.
  if (issue.type === 'min_value' || issue.type === 'max_value' || issue.type === 'value') return problem(path, 'BAD_VALUE', params);
  if (issue.type === 'min_length' || issue.type === 'max_length' || issue.type === 'length') return problem(path, 'BAD_LENGTH', params);
  if (issue.type === 'integer') return problem(path, 'NOT_INTEGER', { received: issue.received });
  if (issue.type === 'finite') return problem(path, 'NOT_FINITE', { received: issue.received });
  return problem(path, 'INVALID', { detail: issue.message });
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** Checks that need the whole file: repeated ids and scenes that do not exist. Tolerant of a broken shape. */
function crossChecks(data: unknown): LoadError[] {
  const errors: LoadError[] = [];
  if (!isRecord(data)) return errors;
  const sceneIds = new Set<string>();
  const seen = (list: unknown, name: string, into?: Set<string>) => {
    if (!Array.isArray(list)) return;
    const ids = new Set<string>();
    list.forEach((item, i) => {
      const id = isRecord(item) ? item['id'] : undefined;
      if (typeof id !== 'string' || id === '') return;
      if (ids.has(id)) errors.push(problem(`${name}[${i}].id`, 'REPEATED_ID', { id }));
      ids.add(id);
      into?.add(id);
    });
  };
  seen(data['scenes'], 'scenes', sceneIds);
  seen(data['mocks'], 'mocks');
  if (Array.isArray(data['mocks'])) {
    data['mocks'].forEach((m, i) => {
      const sceneId = isRecord(m) ? m['sceneId'] : undefined;
      if (typeof sceneId === 'string' && sceneId !== '' && !sceneIds.has(sceneId)) {
        errors.push(problem(`mocks[${i}].sceneId`, 'MISSING_SCENE', { id: sceneId }));
      }
    });
  }
  return errors;
}

function validate(data: unknown, schema: v.GenericSchema<unknown, unknown>): LoadResult<unknown> {
  const parsed = v.safeParse(schema, data);
  const errors: LoadError[] = [];
  if (!parsed.success) for (const issue of parsed.issues) errors.push(errorOf(issue));
  errors.push(...crossChecks(data));
  if (errors.length > 0 || !parsed.success) return fail(errors);
  return { ok: true, file: parsed.output };
}

/** Loads a mock file (JSON text or parsed data). All or nothing: any problem refuses the whole file. Never throws. */
export function loadMockFile(input: unknown, options: LoadOptions = {}): LoadResult {
  const current = options.currentVersion ?? FORMAT_VERSION;
  const steps = options.migrations ?? MIGRATIONS;
  const schema = options.schema ?? MockFileSchema;

  let data: unknown = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch (e) {
      return fail([problem(WHOLE, 'SYNTAX', { syntax: 'JSON', detail: e instanceof Error ? e.message : String(e) })]);
    }
  }
  if (!isRecord(data)) return fail([problem(WHOLE, 'NOT_AN_OBJECT')]);

  const version = data['version'];
  if (version === undefined) return fail([problem('version', 'NO_VERSION')]);
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return fail([problem('version', 'BAD_VERSION')]);
  }
  if (version > current) {
    return fail([problem('version', 'NEWER_VERSION', { version, current })]);
  }

  if (version < current) {
    let work: unknown;
    try {
      work = structuredClone(data);
    } catch {
      return fail([problem(WHOLE, 'NOT_COPYABLE')]);
    }
    for (let from = version; from < current; from++) {
      const step = steps[from];
      if (!step) return fail([problem('version', 'NO_MIGRATION', { from, to: from + 1 })]);
      try {
        work = step(work);
      } catch (e) {
        return fail([problem('version', 'MIGRATION_FAILED', { from, to: from + 1, detail: e instanceof Error ? e.message : String(e) })]);
      }
    }
    data = work;
  }

  const result = validate(data, schema);
  return result as LoadResult;
}
