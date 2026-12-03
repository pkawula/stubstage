import type { MockDef } from './format';

/**
 * Events between the page script (MAIN world) and the bridge (ISOLATED world).
 * The page can see and fake these, so nothing secret may cross. Hardening: issue #17.
 */
export const HELLO = 'stubstage:hello';
export const MOCKS = 'stubstage:mocks';
export const MISSED = 'stubstage:missed';

export const encode = (mocks: readonly MockDef[]): string => JSON.stringify(mocks);

export function decode(detail: unknown): MockDef[] | undefined {
  if (typeof detail !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(detail);
    return Array.isArray(value) && value.every(isMock) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Shape check only (the page script must not bundle the validator). The bridge sends data the loader already checked. */
function isMock(value: unknown): value is MockDef {
  const m = value as Partial<MockDef> | null;
  if (typeof m !== 'object' || m === null || typeof m.id !== 'string' || typeof m.enabled !== 'boolean') return false;
  if (typeof m.match !== 'object' || m.match === null || Array.isArray(m.match)) return false;
  if (m.sequence === undefined) return true;
  const cues = (m.sequence as { cues?: unknown } | null)?.cues;
  return Array.isArray(cues) && cues.every((c) => typeof c === 'object' && c !== null && typeof (c as { type?: unknown }).type === 'string');
}
