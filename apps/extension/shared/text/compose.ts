// Messages that are put together in code: a choice between two messages, a joined list, a value shown in another way. No words live here,
// only calls to `text` and `Intl`. Each function keeps the shape of the English helper it replaced.
import type { CheckText } from '@stubstage/core/check';
import type { ScenarioText } from '@stubstage/core/ai-scenarios';
import { clock, dayMonth, fileSize, list } from './intl';
import { text } from './text';

export { clock };

export const couldNotSave = (message?: string): string => (message ? text.common.couldNotSaveWhy({ message }) : text.common.couldNotSave);
export const toolbarOffFor = (host?: string): string => (host ? text.toolbar.offForHost({ host }) : text.toolbar.offFor);
export const previewFor = (provider: string | undefined, what: string): string => (provider ? text.ai.previewForProvider({ provider, what }) : text.ai.previewFor({ what }));
export const aiSend = (provider: string | undefined): string => (provider ? text.ai.sendTo({ provider }) : text.stream.stepLabels.send);
export const saveError = (message?: string): string => (message ? text.ai.saveErrorWhy({ message }) : text.ai.saveError);

/** The words for a type name in the API file checks. A name that has no words shows as it is. */
export const typeWord = (t: string): string => (Object.hasOwn(text.check.typeWords, t) ? text.check.typeWords[t as keyof typeof text.check.typeWords] : t);
export const typeWordAs = (t: string): string => (Object.hasOwn(text.check.typeWordsAs, t) ? text.check.typeWordsAs[t as keyof typeof text.check.typeWordsAs] : t);
/** The type of a field in plain words ("text or list"). */
export const aiTypeWord = (t: string): string =>
  list(
    t.split('|').map((x) => {
      const words: Record<string, string> = { string: text.check.typeWords.string, array: text.ai.typeWords.array, boolean: text.check.typeWords.boolean, '…': text.ai.typeWords.tooDeep };
      return Object.hasOwn(words, x) ? (words[x] as string) : x;
    }),
    'disjunction',
  );

type Titled = { title: string; text: string };
/** What went wrong with an AI call: a title and a line, in our words. */
export const aiErrors = {
  key: (name: string): Titled => ({ title: text.ai.errors.key.title({ name }), text: text.ai.errors.key.text }),
  credit: (name: string): Titled => ({ title: text.ai.errors.credit.title({ name }), text: text.ai.errors.credit.text({ name }) }),
  limit: (name: string, seconds?: number): Titled => ({ title: text.ai.errors.limit.title({ name }), text: seconds === undefined ? text.ai.errors.limit.text : text.ai.errors.limit.retryIn({ seconds }) }),
  offline: (name: string): Titled => ({ title: text.ai.errors.offline.title({ name }), text: text.ai.errors.offline.text }),
  localOffline: (name: string): Titled => ({ title: text.ai.errors.localOffline.title({ name }), text: text.ai.errors.localOffline.text }),
  model: (name: string): Titled => ({ title: text.ai.errors.model.title({ name }), text: text.ai.errors.model.text }),
  noKey: (name: string): Titled => ({ title: text.ai.errors.noKey.title({ name }), text: text.ai.errors.noKey.text }),
  locked: (name: string): Titled => ({ title: text.ai.errors.locked.title({ name }), text: text.ai.errors.locked.text }),
  noAccess: (name: string): Titled => ({ title: text.ai.errors.noAccess.title({ name }), text: text.ai.errors.noAccess.text }),
  localNoAccess: (name: string): Titled => ({ title: text.ai.errors.localNoAccess.title, text: text.ai.errors.localNoAccess.text({ name }) }),
  addressInvalid: (name: string): Titled => ({ title: text.ai.errors.addressInvalid.title({ name }), text: text.ai.errors.addressInvalid.text }),
  output: (name: string): Titled => ({ title: text.ai.errors.output.title, text: text.ai.errors.output.text({ name }) }),
  download: (name: string): Titled => ({ title: text.ai.errors.download.title({ name }), text: text.ai.errors.download.text }),
  provider: (name: string, status?: number): Titled => ({
    title: status === undefined ? text.ai.errors.provider.title({ name }) : text.ai.errors.provider.titleStatus({ name, status }),
    text: text.ai.errors.provider.text,
  }),
};

/** The values a closed part of the form holds, in one line: "No delay · No extra headers". */
export const foldLine = (parts: readonly (string | false | undefined)[]): string => parts.filter(Boolean).join(' · ');

/** What was removed before sending, in words ("2 headers, 1 cookie"), or "Nothing removed". */
export function removedBy(by: { headers: number; cookies: number; tokens: number; other: number }): string {
  const parts = [
    by.headers > 0 ? text.ai.gen.removedHeaders({ n: by.headers }) : '',
    by.cookies > 0 ? text.ai.gen.removedCookies({ n: by.cookies }) : '',
    by.tokens > 0 ? text.ai.gen.removedTokens({ n: by.tokens }) : '',
    by.other > 0 ? text.ai.gen.removedOther({ n: by.other }) : '',
  ].filter(Boolean);
  return parts.length > 0 ? list(parts, 'unit') : text.ai.gen.nothingRemoved;
}

export const summaryMock = (name: string | undefined, cue: string | number | undefined, status: string | number | undefined): string =>
  `${text.log.summaryMock({ name: name as string })}${cue ? text.log.summaryCue({ cue }) : ''}${status ? text.log.summaryStatus({ status }) : ''}`;
export const notMocked = (reason: string | undefined): string => (reason === undefined ? text.log.notMockedUnknown : text.log.notMocked({ reason }));
/** The paragraphs of the log help. */
export const helpText = (maxEntries: number, maxRows: number): string[] => [text.log.helpMocked, text.log.helpKeeps, text.log.helpLives, text.log.helpQuery, text.log.helpNewest({ maxEntries, maxRows }), text.network.help];

export const openapiAbout = (title: string, version: string): string => (version ? text.openapi.about({ title, version }) : title);
export const openapiFacts = (format: string, syntax: string, n?: number): string => [format, syntax, ...(n === undefined ? [] : [text.common.endpoints({ n })])].join(' · ');
export const syntaxAt = ({ syntax, line, col, detail }: { syntax: string; line: number; col: number; detail: string }): string =>
  text.openapi.syntaxAt({ syntax, line, col, detail: detail.replace(/\.?$/, '.') });
export const asyncapiFacts = (format: string, syntax: string, n: number): string => [format, syntax, text.common.channels({ n })].join(' · ');

/** What a pasted piece of an API file has and lacks. */
export function fragmentLine({ found, missing, name }: { found: readonly string[]; missing: readonly ('openapi' | 'paths')[]; name?: string }): string {
  const has = name ? text.importErr.fragmentSchema({ name }) : found.length > 0 ? text.importErr.fragmentTop({ found: list(found) }) : text.importErr.fragmentText;
  const none = missing.length === 2 ? text.importErr.fragmentNone2 : missing[0] === 'paths' ? text.importErr.fragmentNoPaths : text.importErr.fragmentNoOpenapi;
  return missing.length === 2 && !name && found.length === 0 ? text.importErr.fragmentBare({ none }) : text.importErr.fragmentFull({ has, none });
}

export const openApiName = (swagger: boolean, version: string): string => text.importer.openApiName({ swagger, version }).trim();
export const asyncName = (version: string): string => text.importer.asyncName({ version }).trim();
export const importerFacts = (bytes: number, looks?: string): string => [fileSize(bytes), ...(looks ? [text.importer.looksLike({ looks })] : [])].join(' · ');
export const harFacts = (bytes: number, browser?: string, n?: number): string =>
  [fileSize(bytes), browser ? text.har.from({ browser }) : text.har.file, ...(n === undefined ? [] : [text.common.requests({ n })])].join(' · ');
export const harLeft = (skipped: number, dropped: number): string =>
  [skipped > 0 ? text.har.leftSkipped({ n: skipped }) : '', dropped > 0 ? text.har.groupDropped({ n: dropped }) : ''].filter(Boolean).join(' ');

export const liveCut = (n: number, bytes?: number): string => text.record.liveCut({ n, size: bytes === undefined ? text.record.overCap : fileSize(bytes) });
export const recordFacts = (ms: number, n: number, kinds: number): string => `${clock(ms)} · ${text.common.requests({ n })} · ${text.record.kinds({ n: kinds })}`;
export const cutBody = (bytes?: number): string => text.record.cutBody({ size: bytes === undefined ? text.record.overCap : fileSize(bytes) });
/** "Checkout, recorded 8 Dec" */
export const sceneName = (name: string, when: Date): string => text.record.sceneName({ name, date: dayMonth(when) });

export const cuePath = (n: number, rest?: string): string => (rest ? text.editor.cuePathRest({ n, rest }) : text.editor.cuePath({ n }));
export const stepPath = (cue: number, step: number, rest?: string): string => (rest ? text.editor.stepPathRest({ cue, step, rest }) : text.editor.stepPath({ cue, step }));
export const alsoHas = (others: readonly string[]): string => text.stream.alsoHas({ others: list(others), count: others.length });

/** Why a generated scenario failed its shape check. A reason without words shows a general one. */
export const scenarioShape = (reason: string): string =>
  Object.hasOwn(text.scenarioCheck.shapes, reason) ? text.scenarioCheck.shapes[reason as keyof typeof text.scenarioCheck.shapes] : text.scenarioCheck.shapeUnknown;
export const statusNotListed = (status: number, listed: readonly number[]): string =>
  listed.length > 0 ? text.check.statusListsOthers({ status, listed: list(listed.map(String), 'unit') }) : text.check.statusNotListed({ status });
export const typeMessage = (expected: readonly string[], path: string): string => {
  const named = expected.map(typeWordAs);
  return text.check.rule.typeMessage({ path, types: named.length > 0 ? list(named, 'disjunction') : text.check.anotherType });
};
export const typeDetail = (kind: 'text' | 'number' | 'whole' | 'boolean' | 'list' | 'object' | 'null', shown: string): string => {
  const type = typeWord(kind === 'text' ? 'string' : kind === 'whole' ? 'integer' : kind === 'list' ? 'array' : kind);
  return kind === 'text' || kind === 'number' || kind === 'whole' || kind === 'boolean' ? text.check.typeDetailValue({ type, shown }) : text.check.typeDetail({ type });
};
export const enumMessage = (allowed: readonly string[], path: string): string => text.check.rule.enumMessage({ path, allowed: list(allowed, 'unit') });
/** "Updated 5 minutes ago." for the minutes since a file was kept. */
export const updated = (minutes: number): string =>
  minutes < 1
    ? text.check.updated({ unit: 'other', n: 0 })
    : minutes < 60
      ? text.check.updated({ unit: 'minute', n: minutes })
      : minutes < 60 * 24
        ? text.check.updated({ unit: 'hour', n: Math.floor(minutes / 60) })
        : text.check.updated({ unit: 'day', n: Math.floor(minutes / 60 / 24) });
export const storeInvalid = (path: string, message: string): string => text.store.invalid({ path, message }).trim();

/** The words core needs to check a mock against an API file (core takes words from its caller). */
export const checkText: CheckText = {
  statusNotListed,
  typeMessage,
  typeDetail,
  notNull: (path) => text.check.rule.notNull({ path }),
  enumMessage,
  enumDetail: (shown) => text.check.enumDetail({ shown }),
  required: (path) => text.check.rule.required({ path }),
  extra: (path) => text.check.rule.extra({ path }),
  min: (limit, exclusive, path) => text.check.rule.min({ path, limit, exclusive }),
  max: (limit, exclusive, path) => text.check.rule.max({ path, limit, exclusive }),
  minLength: (n, path) => text.check.rule.minLength({ path, n }),
  maxLength: (n, path) => text.check.rule.maxLength({ path, n }),
  minItems: (n, path) => text.check.rule.minItems({ path, n }),
  maxItems: (n, path) => text.check.rule.maxItems({ path, n }),
  pattern: (path) => text.check.rule.pattern({ path }),
  format: (name, path) => text.check.rule.format({ path, name }),
  constant: (shown, path) => text.check.rule.constant({ path, shown }),
  oneOf: (path) => text.check.rule.oneOf({ path }),
  other: (rule, path) => text.check.rule.other({ path, rule }),
  fixEnum: (shown) => text.check.fixEnum({ shown }),
  fixNumber: (shown) => text.check.fixNumber({ shown }),
  fixString: (shown) => text.check.fixNumber({ shown }),
};

/** The words core needs for a generated scenario that failed a try. */
export const scenarioWords: ScenarioText = {
  statusKind: (kind, status) => text.scenarioCheck.statusKind({ kind: kind === 'error' || kind === 'stream' || kind === 'goodBadGood' ? kind : 'other', status }),
  shape: scenarioShape,
};

/** The name of an AI provider, or the id when it has none. */
export const providerName = (id: string): string => (Object.hasOwn(text.ai.providers, id) ? text.ai.providers[id as keyof typeof text.ai.providers] : id);
/** Who answered a request, in words. */
export const whoText = (who: 'mock' | 'real' | 'missed' | 'aborted'): string => (who === 'mock' ? text.common.mock : who === 'real' ? text.common.realServer : text.log.who[who]);
/** The label of a stream step type. */
export const stepLabel = (type: 'send' | 'wait' | 'receive' | 'reconnect' | 'close' | 'error'): string => (type === 'close' ? text.common.close : text.stream.stepLabels[type]);
/** What the Import tab says it can read: a name and a line each. */
export const importKinds = (): { name: string; about: string }[] => [
  { name: text.importer.harName, about: text.importer.kind1About },
  { name: text.importer.kind2Name, about: text.importer.kind2About },
  { name: text.importer.kind3Name, about: text.importer.kind3About },
  { name: text.importer.kind4Name, about: text.importer.kind4About },
];
/** Other things that go wrong when importing. */
export const importOther = (): string[] => [text.importer.otherNotKnown, text.importer.otherRef];
