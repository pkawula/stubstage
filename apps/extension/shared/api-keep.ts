import { apiChannels, apiEndpoints, checkMock, checkMocks, type ApiChannel, type ApiEndpoint, type MockCheck } from '@stubstage/core/check';
import type { AsyncApiFile } from '@stubstage/core/asyncapi';
import type { MockDef } from '@stubstage/core/format';
import type { OpenApiFile } from '@stubstage/core/openapi';
import { verdictOf, type KeptApi, type KeptFiles, type Mark } from './api-check';
import { checkText } from './text/compose';

// Runs the checks of issue 26 (the validator). Only the side panel imports this file.
// Issue 25: HTTP mocks are checked against the kept OpenAPI file, WebSocket mocks against the kept AsyncAPI file.

/** Every mock checked, by mock id. No `endpoints`: HTTP mocks are not checked; no `channels`: WebSocket mocks are not. */
export const checksOf = (mocks: readonly MockDef[], endpoints: readonly ApiEndpoint[] | undefined, channels?: readonly ApiChannel[]): Map<string, MockCheck> =>
  new Map(checkMocks(mocks, endpoints, checkText, channels).map((c) => [c.mockId, c]));

/** Every mock checked against the kept files. */
export const checksOfFiles = (mocks: readonly MockDef[], files: KeptFiles): Map<string, MockCheck> => checksOf(mocks, files.openapi?.endpoints, files.asyncapi?.channels);

/** One mock checked against the kept files. */
export const checkOne = (mock: MockDef, files: KeptFiles): MockCheck => checkMock(mock, files.openapi?.endpoints, checkText, files.asyncapi?.channels);

const failing = (mocks: readonly MockDef[], kept: Pick<KeptApi, 'endpoints' | 'channels'>, marks: readonly Mark[]): Set<string> => {
  const checks = kept.channels ? checksOf(mocks, undefined, kept.channels) : checksOf(mocks, kept.endpoints);
  return new Set(mocks.filter((m) => verdictOf(m, checks.get(m.id), marks) === 'bad').map((m) => m.id));
};

function keep(name: string, format: string, now: number, mocks: readonly MockDef[], parts: Pick<KeptApi, 'endpoints' | 'channels' | 'notLoaded'>, old?: KeptApi): KeptApi {
  const marks = old?.marks ?? [];
  let newly: string[] = [];
  if (old) {
    const before = failing(mocks, old, marks);
    newly = [...failing(mocks, parts, marks)].filter((id) => !before.has(id));
  }
  return { name, format, updated: now, ...parts, marks, newly };
}

/**
 * The value to keep for a read API file. A replace (`old` given) keeps the marks and notes the mocks it made stop matching.
 * `mocks` are the saved mocks now.
 */
export function keptFrom(name: string, file: OpenApiFile, now: number, mocks: readonly MockDef[], old?: KeptApi): KeptApi {
  return keep(name, file.format, now, mocks, { endpoints: apiEndpoints(file), notLoaded: file.remoteRefs.length + file.skippedRemote.length }, old);
}

/** The same for an AsyncAPI file (issue 25): its WebSocket channels, no endpoints. */
export function keptFromAsync(name: string, file: AsyncApiFile, now: number, mocks: readonly MockDef[], old?: KeptApi): KeptApi {
  return keep(name, file.format, now, mocks, { endpoints: [], channels: apiChannels(file), notLoaded: file.remoteRefs.length + file.skippedRemote.length }, old);
}
