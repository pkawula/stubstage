import { apiEndpoints, checkMocks, type ApiEndpoint, type MockCheck } from '@stubstage/core/check';
import type { MockDef } from '@stubstage/core/format';
import type { OpenApiFile } from '@stubstage/core/openapi';
import { verdictOf, type KeptApi, type Mark } from './api-check';
import { en } from './text/en';

// Runs the checks of issue 26 (the validator). Only the side panel imports this file.

/** Every mock checked against the file, by mock id. */
export const checksOf = (mocks: readonly MockDef[], endpoints: readonly ApiEndpoint[]): Map<string, MockCheck> => new Map(checkMocks(mocks, endpoints, en.check).map((c) => [c.mockId, c]));

const failing = (mocks: readonly MockDef[], endpoints: readonly ApiEndpoint[], marks: readonly Mark[]): Set<string> => {
  const checks = checksOf(mocks, endpoints);
  return new Set(mocks.filter((m) => verdictOf(m, checks.get(m.id), marks) === 'bad').map((m) => m.id));
};

/**
 * The value to keep for a read API file. A replace (`old` given) keeps the marks and notes the mocks it made stop matching.
 * `mocks` are the saved mocks now.
 */
export function keptFrom(name: string, file: OpenApiFile, now: number, mocks: readonly MockDef[], old?: KeptApi): KeptApi {
  const endpoints = apiEndpoints(file);
  const marks = old?.marks ?? [];
  let newly: string[] = [];
  if (old) {
    const before = failing(mocks, old.endpoints, marks);
    newly = [...failing(mocks, endpoints, marks)].filter((id) => !before.has(id));
  }
  return { name, format: file.format, updated: now, endpoints, notLoaded: file.remoteRefs.length + file.skippedRemote.length, marks, newly };
}
