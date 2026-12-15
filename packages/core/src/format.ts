import * as v from 'valibot';
import { REGEX_ISSUE, regexProblem } from './regex';
import { say } from './problem';

/** Mock file format, version 1. This schema is the single source for the types, the loader and the committed JSON Schema. */
export const FORMAT_VERSION = 1;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isJson(x: unknown): x is Json {
  if (x === null || typeof x === 'boolean' || typeof x === 'string') return true;
  if (typeof x === 'number') return Number.isFinite(x);
  if (Array.isArray(x)) return x.every(isJson);
  if (typeof x === 'object') {
    const proto = Object.getPrototypeOf(x);
    return (proto === Object.prototype || proto === null) && Object.values(x).every(isJson);
  }
  return false;
}

/** Data only: JSON values, never code. */
const JsonValue = v.pipe(v.unknown(), v.check(isJson, say('NOT_PLAIN_JSON')));

const Id = v.pipe(v.string(), v.minLength(1, say('MUST_NOT_BE_EMPTY')));
const Name = v.string();
const Regex = v.pipe(
  v.string(),
  v.check((s) => regexProblem(s) === undefined, REGEX_ISSUE),
);
const Ms = v.pipe(v.number(), v.finite(), v.minValue(0));
const Count = v.pipe(v.number(), v.integer(), v.minValue(1));
const Status = v.pipe(v.number(), v.integer(), v.minValue(200), v.maxValue(599));
const Headers = v.record(v.string(), v.string());
const Range = (item: v.GenericSchema<number>) =>
  v.pipe(
    v.strictObject({ from: v.optional(item), to: v.optional(item) }),
    v.check((r) => r.from !== undefined || r.to !== undefined, say('RANGE_NEEDS_END')),
    v.check((r) => r.from === undefined || r.to === undefined || r.from <= r.to, say('RANGE_FROM_ABOVE_TO')),
  );

// --- Scene ---
/** Where a scene came from when an AI wrote it (#34): provenance only, nothing plays differently. `promptHash` is lowercase SHA-256 hex. */
const Generated = v.strictObject({
  packId: Id,
  model: Id,
  promptHash: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/, say('NOT_HASH64'))),
  seed: v.pipe(v.number(), v.integer(), v.minValue(0)),
  at: v.pipe(
    v.string(),
    v.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/, say('NOT_UTC_TIMESTAMP')),
    v.check((s) => !Number.isNaN(Date.parse(s)), say('NOT_UTC_TIMESTAMP')),
  ),
});
export const SceneSchema = v.strictObject({ id: Id, name: Name, enabled: v.boolean(), generated: v.optional(Generated) });

// --- Match ---
const UrlPattern = v.variant('type', [
  v.strictObject({ type: v.literal('exact'), value: v.string() }),
  v.strictObject({ type: v.literal('contains'), value: v.string() }),
  v.strictObject({ type: v.literal('wildcard'), value: v.string() }),
  v.strictObject({ type: v.literal('regex'), value: Regex }),
  v.strictObject({ type: v.literal('param'), value: v.string() }),
]);

const StringCondition = v.pipe(
  v.strictObject({
    equals: v.optional(v.string()),
    contains: v.optional(v.string()),
    regex: v.optional(Regex),
    present: v.optional(v.literal(true)),
    absent: v.optional(v.literal(true)),
  }),
  v.check((c) => Object.keys(c).length > 0, say('NEEDS_CONDITION')),
  v.check((c) => !(c.present && c.absent), say('PRESENT_AND_ABSENT')),
);

const BodyCondition = v.pipe(
  v.strictObject({
    equals: v.optional(v.string()),
    contains: v.optional(v.string()),
    regex: v.optional(Regex),
    json: v.optional(JsonValue),
  }),
  v.check((c) => Object.keys(c).length > 0, say('NEEDS_BODY_CONDITION')),
);

const MatchSchema = v.strictObject({
  methods: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
  url: v.optional(UrlPattern),
  query: v.optional(v.record(v.string(), StringCondition)),
  headers: v.optional(v.record(v.string(), StringCondition)),
  body: v.optional(BodyCondition),
  pageUrl: v.optional(UrlPattern),
});

// --- Cues ---
const Delay = v.union([
  Ms,
  v.pipe(
    v.strictObject({ min: Ms, max: Ms }),
    v.check((d) => d.min <= d.max, say('DELAY_MIN_ABOVE_MAX')),
  ),
]);

const cueCommon = {
  repeat: v.optional(Count),
  weight: v.optional(v.pipe(v.number(), v.finite(), v.minValue(0))),
  calls: v.optional(Range(Count)),
  time: v.optional(Range(Ms)),
  delay: v.optional(Delay),
};

const ResponseCue = v.pipe(
  v.strictObject({
    ...cueCommon,
    type: v.literal('response'),
    status: Status,
    headers: v.optional(Headers),
    json: v.optional(JsonValue),
    text: v.optional(v.string()),
    base64: v.optional(v.string()),
  }),
  v.check(
    (c) => [c.json, c.text, c.base64].filter((x) => x !== undefined).length <= 1,
    say('ONE_BODY_AT_MOST'),
  ),
);

const Payload = v.pipe(
  v.strictObject({ text: v.optional(v.string()), base64: v.optional(v.string()) }),
  v.check((p) => (p.text === undefined) !== (p.base64 === undefined), say('ONE_PAYLOAD_EXACT')),
);

const StepSend = v.pipe(
  v.strictObject({
    do: v.literal('send'),
    text: v.optional(v.string()),
    base64: v.optional(v.string()),
    event: v.optional(v.string()),
    id: v.optional(v.string()),
    retry: v.optional(Ms),
  }),
  v.check((s) => (s.text === undefined) !== (s.base64 === undefined), say('ONE_PAYLOAD_EXACT')),
);

const StepReceive = v.strictObject({
  do: v.literal('receive'),
  match: v.pipe(
    v.strictObject({ equals: v.optional(v.string()), contains: v.optional(v.string()), regex: v.optional(Regex) }),
    v.check((c) => Object.keys(c).length > 0, say('NEEDS_RECEIVE_MATCH')),
  ),
  reply: v.optional(Payload),
});

const Step = v.variant('do', [
  StepSend,
  v.strictObject({ do: v.literal('wait'), ms: Ms }),
  v.strictObject({ do: v.literal('close'), code: v.optional(v.pipe(v.number(), v.integer())), reason: v.optional(v.string()) }),
  v.strictObject({ do: v.literal('error') }),
  v.strictObject({ do: v.literal('reconnect'), ms: v.optional(Ms) }),
  StepReceive,
]);

const StreamCue = v.pipe(
  v.strictObject({
    ...cueCommon,
    type: v.literal('stream'),
    kind: v.picklist(['fetch', 'eventsource', 'websocket']),
    status: v.optional(Status),
    headers: v.optional(Headers),
    format: v.optional(v.picklist(['sse', 'ndjson', 'plain'])),
    real: v.optional(v.boolean()),
    steps: v.array(Step),
    end: v.picklist(['close', 'error', 'never']),
  }),
  v.check((s) => s.kind === 'fetch' || (s.status === undefined && s.headers === undefined && s.format === undefined), say('FETCH_ONLY_FIELDS')),
  v.check((s) => s.kind !== 'fetch' || s.format !== undefined, say('FETCH_NEEDS_FORMAT')),
  v.check((s) => s.kind === 'websocket' || (s.real === undefined && !s.steps.some((x) => x.do === 'receive')), say('WEBSOCKET_ONLY')),
  v.check((s) => s.kind === 'eventsource' || !s.steps.some((x) => x.do === 'reconnect'), say('EVENTSOURCE_ONLY')),
);

const FaultCue = v.variant('kind', [
  v.strictObject({ ...cueCommon, type: v.literal('fault'), kind: v.literal('network-error') }),
  v.strictObject({ ...cueCommon, type: v.literal('fault'), kind: v.literal('timeout') }),
  v.strictObject({ ...cueCommon, type: v.literal('fault'), kind: v.literal('block') }),
  // With a body (json, text or base64), the page gets the first `bytes` of it without the server. Without one, the real response is cut.
  v.pipe(
    v.strictObject({
      ...cueCommon,
      type: v.literal('fault'),
      kind: v.literal('cut-body'),
      bytes: v.pipe(v.number(), v.integer(), v.minValue(0)),
      status: v.optional(Status),
      headers: v.optional(Headers),
      json: v.optional(JsonValue),
      text: v.optional(v.string()),
      base64: v.optional(v.string()),
    }),
    v.check((c) => [c.json, c.text, c.base64].filter((x) => x !== undefined).length <= 1, say('ONE_BODY_AT_MOST')),
    v.forward(
      v.check((c) => c.status === undefined || [c.json, c.text, c.base64].some((x) => x !== undefined), say('STATUS_NEEDS_BODY')),
      ['status'],
    ),
    v.forward(
      v.check((c) => c.headers === undefined || [c.json, c.text, c.base64].some((x) => x !== undefined), say('HEADERS_NEED_BODY')),
      ['headers'],
    ),
  ),
]);

const RealCue = v.strictObject({ ...cueCommon, type: v.literal('real') });

const Cue = v.variant('type', [ResponseCue, StreamCue, FaultCue, RealCue]);

const SequenceSchema = v.strictObject({
  pick: v.picklist(['order', 'random', 'call', 'time']),
  after: v.optional(v.picklist(['last', 'loop', 'real'])),
  count: v.optional(v.picklist(['page', 'tab'])),
  counterBy: v.optional(v.pipe(v.string(), v.minLength(1))),
  cues: v.pipe(v.array(Cue), v.minLength(1, say('NEEDS_ONE_CUE'))),
});

// --- request / response changes ---
const BodyChange = v.variant('type', [
  v.pipe(
    v.strictObject({ type: v.literal('replace'), json: v.optional(JsonValue), text: v.optional(v.string()), base64: v.optional(v.string()) }),
    v.check((b) => [b.json, b.text, b.base64].filter((x) => x !== undefined).length === 1, say('ONE_BODY_EXACT')),
  ),
  v.strictObject({
    type: v.literal('json-patch'),
    ops: v.array(
      v.strictObject({
        op: v.picklist(['add', 'remove', 'replace', 'move', 'copy', 'test']),
        path: v.string(),
        from: v.optional(v.string()),
        value: v.optional(JsonValue),
      }),
    ),
  }),
  v.strictObject({ type: v.literal('merge-patch'), patch: JsonValue }),
]);

const HeaderOp = v.pipe(
  v.strictObject({ op: v.picklist(['add', 'set', 'remove']), name: v.pipe(v.string(), v.minLength(1)), value: v.optional(v.string()) }),
  v.check((h) => (h.op === 'remove') === (h.value === undefined), say('HEADER_OP_VALUE')),
);

const RequestChange = v.strictObject({
  body: v.optional(BodyChange),
  headers: v.optional(v.array(HeaderOp)),
  redirect: v.optional(v.string()),
  replaceUrl: v.optional(v.strictObject({ find: v.pipe(v.string(), v.minLength(1)), with: v.string() })),
  query: v.optional(v.strictObject({ set: v.optional(v.record(v.string(), v.string())), remove: v.optional(v.array(v.string())) })),
});

const ResponseChange = v.strictObject({
  status: v.optional(Status),
  body: v.optional(BodyChange),
  headers: v.optional(v.array(HeaderOp)),
});

// --- Mock ---
export const MockSchema = v.pipe(
  v.strictObject({
    id: Id,
    name: Name,
    enabled: v.boolean(),
    sceneId: v.optional(Id),
    match: MatchSchema,
    sequence: v.optional(SequenceSchema),
    request: v.optional(RequestChange),
    response: v.optional(ResponseChange),
  }),
  v.check((m) => m.sequence !== undefined || m.request !== undefined || m.response !== undefined, say('NEEDS_BEHAVIOUR')),
);

export const MockFileSchema = v.strictObject({
  $schema: v.optional(v.string()),
  version: v.literal(FORMAT_VERSION),
  mocks: v.array(MockSchema),
  scenes: v.array(SceneSchema),
});

export type MockFile = v.InferOutput<typeof MockFileSchema>;
export type MockDef = v.InferOutput<typeof MockSchema>;
export type SceneDef = v.InferOutput<typeof SceneSchema>;
export type SequenceDef = v.InferOutput<typeof SequenceSchema>;
export type CueDef = v.InferOutput<typeof Cue>;
export type MatchDef = v.InferOutput<typeof MatchSchema>;
