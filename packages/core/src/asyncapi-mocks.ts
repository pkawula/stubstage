import type { MockDef, MockFile } from './format';
import { FORMAT_VERSION } from './format';
import type { AsyncApiFile, AsyncApiMessage } from './asyncapi-read';

// Turns picked AsyncAPI messages into a Stubstage mock file. Pure: ids come from `newId` (random by default).

export interface AsyncToMocksOptions {
  newId?: () => string;
}

type Cue = NonNullable<MockDef['sequence']>['cues'][number];
type Step = Extract<Cue, { type: 'stream' }>['steps'][number];

const textOf = (x: unknown): string => (typeof x === 'string' ? x : (JSON.stringify(x) ?? '{}'));
// Matches any text the page sends.
const ANY = '[\\s\\S]*';

function stepOf(m: AsyncApiMessage): Step {
  if (m.direction === 'server-sends') return { do: 'send', text: textOf(m.body) };
  return m.reply ? { do: 'receive', match: { regex: ANY }, reply: { text: textOf(m.reply.body) } } : { do: 'receive', match: { regex: ANY } };
}

/** One mock per channel that has a picked message (ids in `picked`), switched off, in one new scene named after the API. */
export function asyncToMockFile(file: AsyncApiFile, picked: readonly string[], options: AsyncToMocksOptions = {}): MockFile {
  const newId = options.newId ?? (() => crypto.randomUUID());
  const want = new Set(picked);
  const sceneId = newId();
  const mocks: MockDef[] = file.channels
    .filter((c) => c.messages.some((m) => want.has(m.id)))
    .map((c) => ({
      id: newId(),
      name: c.title,
      enabled: false,
      sceneId,
      match: { url: { type: 'param' as const, value: c.mockPath } },
      sequence: { pick: 'call' as const, cues: [{ type: 'stream' as const, kind: 'websocket' as const, steps: c.messages.filter((m) => want.has(m.id)).map(stepOf), end: 'never' as const }] },
    }));
  return { version: FORMAT_VERSION, mocks, scenes: [{ id: sceneId, name: file.title, enabled: true }] };
}
