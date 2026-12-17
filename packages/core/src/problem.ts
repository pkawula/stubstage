// What went wrong when core loads, imports or detects a file: a code plus values, never an English sentence.
// The app turns a problem into words (see `apps/extension/shared/text/en.ts`). Words from other libraries (V8 `JSON.parse`,
// `yaml`, re2js, a valibot issue core cannot name, a thrown migration error) travel as `detail`, never as a code.

type None = { [key: string]: never };
type Syntax = 'JSON' | 'YAML';

/** Every problem code with the values it carries. Adding a code here makes the app's text table fail to compile until it has words. */
export interface ProblemParams {
  // --- Mock file (load.ts, format.ts) ---
  NOT_AN_OBJECT: None;
  NO_VERSION: None;
  BAD_VERSION: None;
  NEWER_VERSION: { version: number; current: number };
  NOT_COPYABLE: None;
  NO_MIGRATION: { from: number; to: number };
  MIGRATION_FAILED: { from: number; to: number; detail: string };
  UNKNOWN_FIELD: None;
  MISSING_FIELD: None;
  REPEATED_ID: { id: string };
  MISSING_SCENE: { id: string };
  /** A valibot type issue: `expected` and `received` are valibot's own descriptions of types and values. */
  WRONG_TYPE: { expected: string; received: string };
  BAD_VALUE: { expected: string; received: string };
  BAD_LENGTH: { expected: string; received: string };
  NOT_INTEGER: { received: string };
  NOT_FINITE: { received: string };
  /** A valibot issue core has no code for. `detail` is its own text. */
  INVALID: { detail: string };
  NOT_PLAIN_JSON: None;
  MUST_NOT_BE_EMPTY: None;
  RANGE_NEEDS_END: None;
  RANGE_FROM_ABOVE_TO: None;
  NOT_HASH64: None;
  NOT_UTC_TIMESTAMP: None;
  NEEDS_CONDITION: None;
  PRESENT_AND_ABSENT: None;
  NEEDS_BODY_CONDITION: None;
  NEEDS_RECEIVE_MATCH: None;
  DELAY_MIN_ABOVE_MAX: None;
  ONE_BODY_AT_MOST: None;
  ONE_BODY_EXACT: None;
  ONE_PAYLOAD_EXACT: None;
  FETCH_ONLY_FIELDS: None;
  FETCH_NEEDS_FORMAT: None;
  WEBSOCKET_ONLY: None;
  EVENTSOURCE_ONLY: None;
  STATUS_NEEDS_BODY: None;
  HEADERS_NEED_BODY: None;
  NEEDS_ONE_CUE: None;
  HEADER_OP_VALUE: None;
  NEEDS_BEHAVIOUR: None;
  REGEX_TOO_LONG: { max: number };
  REGEX_UNSUPPORTED: { detail: string };
  // --- Any text to import (json-text.ts, share.ts, spec-read.ts, har-read.ts, har-record.ts) ---
  SYNTAX: { syntax: Syntax; detail: string };
  SYNTAX_AT: { syntax: Syntax; line: number; col: number; detail: string };
  TOO_DEEP: None;
  NOTHING_TO_IMPORT: None;
  TOO_BIG: { mb: number };
  PROTO_KEY: None;
  TOO_LARGE_TO_READ: None;
  YAML_LOOP: None;
  YAML_ALIASES: None;
  UNREADABLE: None;
  RECORDING_UNREADABLE: None;
  REF_MISSING: { ref: string };
  REF_LOOP: None;
  // --- OpenAPI, AsyncAPI, HAR ---
  NOT_API_OBJECT: None;
  MISSING_OPENAPI: None;
  MISSING_PATHS: None;
  UNSUPPORTED_API_VERSION: { swagger: boolean; version: string };
  NO_ENDPOINTS: None;
  NOT_ASYNCAPI_OBJECT: None;
  MISSING_ASYNCAPI: None;
  UNSUPPORTED_ASYNCAPI_VERSION: { version: string };
  NO_WS_CHANNELS: { found: string[] };
  NO_MESSAGES: None;
  NOT_HAR: None;
}

export type ProblemCode = keyof ProblemParams;

/** One problem: where (`path`), what (`code`) and the values (`params`). No English. */
export type LoadError = { [C in ProblemCode]: { path: string; code: C; params: ProblemParams[C] } }[ProblemCode];

/** Codes with no values. */
export type PlainCode = { [C in ProblemCode]: ProblemParams[C] extends None ? C : never }[ProblemCode];

/** One problem. Codes with values take them as the last argument. */
export function problem<C extends PlainCode>(path: string, code: C): LoadError;
export function problem<C extends ProblemCode>(path: string, code: C, params: ProblemParams[C]): LoadError;
export function problem(path: string, code: ProblemCode, params: object = {}): LoadError {
  return { path, code, params } as LoadError;
}

/** A refusal with one problem. */
export type Refusal = { ok: false; errors: LoadError[] };

const PLAIN: Record<PlainCode, true> = {
  NOT_AN_OBJECT: true,
  NO_VERSION: true,
  BAD_VERSION: true,
  NOT_COPYABLE: true,
  UNKNOWN_FIELD: true,
  MISSING_FIELD: true,
  NOT_PLAIN_JSON: true,
  MUST_NOT_BE_EMPTY: true,
  RANGE_NEEDS_END: true,
  RANGE_FROM_ABOVE_TO: true,
  NOT_HASH64: true,
  NOT_UTC_TIMESTAMP: true,
  NEEDS_CONDITION: true,
  PRESENT_AND_ABSENT: true,
  NEEDS_BODY_CONDITION: true,
  NEEDS_RECEIVE_MATCH: true,
  DELAY_MIN_ABOVE_MAX: true,
  ONE_BODY_AT_MOST: true,
  ONE_BODY_EXACT: true,
  ONE_PAYLOAD_EXACT: true,
  FETCH_ONLY_FIELDS: true,
  FETCH_NEEDS_FORMAT: true,
  WEBSOCKET_ONLY: true,
  EVENTSOURCE_ONLY: true,
  STATUS_NEEDS_BODY: true,
  HEADERS_NEED_BODY: true,
  NEEDS_ONE_CUE: true,
  HEADER_OP_VALUE: true,
  NEEDS_BEHAVIOUR: true,
  TOO_DEEP: true,
  NOTHING_TO_IMPORT: true,
  PROTO_KEY: true,
  TOO_LARGE_TO_READ: true,
  YAML_LOOP: true,
  YAML_ALIASES: true,
  UNREADABLE: true,
  RECORDING_UNREADABLE: true,
  REF_LOOP: true,
  NOT_API_OBJECT: true,
  MISSING_OPENAPI: true,
  MISSING_PATHS: true,
  NO_ENDPOINTS: true,
  NOT_ASYNCAPI_OBJECT: true,
  MISSING_ASYNCAPI: true,
  NO_MESSAGES: true,
  NOT_HAR: true,
};

/**
 * Valibot takes one string as a custom message. A schema check gives its code as that string; the loader reads it back.
 * (Valibot's own messages never equal a code.)
 */
export const plainCode = (text: string): PlainCode | undefined => (Object.hasOwn(PLAIN, text) ? (text as PlainCode) : undefined);
/** The message of a schema check: a code without values. */
export const say = <C extends PlainCode>(code: C): C => code;
