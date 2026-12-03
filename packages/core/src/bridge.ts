import type { Mock } from './mock';

/**
 * Events between the page script (MAIN world) and the bridge (ISOLATED world).
 * The page can see and fake these, so nothing secret may cross. Hardening: issue #17.
 */
export const HELLO = 'stubstage:hello';
export const MOCKS = 'stubstage:mocks';
export const MISSED = 'stubstage:missed';

export const encode = (mocks: Mock[]): string => JSON.stringify(mocks);

export function decode(detail: unknown): Mock[] | undefined {
  if (typeof detail !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(detail);
    return Array.isArray(value) && value.every(isMock) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isMock(value: unknown): value is Mock {
  const m = value as Partial<Mock> | null;
  return (
    typeof m === 'object' && m !== null && typeof m.id === 'string' &&
    typeof m.match?.method === 'string' && typeof m.match.path === 'string' && Array.isArray(m.cues)
  );
}
