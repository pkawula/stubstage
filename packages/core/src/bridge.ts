import type { MockDef } from './format';
import type { Tally } from './mock';

/**
 * Events between the page script (MAIN world) and the bridge (ISOLATED world).
 * The page can see and fake these, so nothing secret may cross. Hardening: issue #17.
 */
export const HELLO = 'stubstage:hello';
export const MOCKS = 'stubstage:mocks';
export const MISSED = 'stubstage:missed';
/** The page asks for the next call number of a tab counter; the bridge answers with TICKED. */
export const TICK = 'stubstage:tick';
export const TICKED = 'stubstage:ticked';
/** The bridge tells the page to start its counters again (one mock, or all). */
export const RESTART = 'stubstage:restart';

const parse = (detail: unknown): Record<string, unknown> | undefined => {
  try {
    const v: unknown = typeof detail === 'string' ? JSON.parse(detail) : undefined;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/** A checked TICK message: which counter (mock id and `counterBy` value) and the page's request number. */
export function decodeTick(detail: unknown): { id: number; mock: string; key: string } | undefined {
  const v = parse(detail);
  return v && typeof v.id === 'number' && typeof v.mock === 'string' && typeof v.key === 'string' ? { id: v.id, mock: v.mock, key: v.key } : undefined;
}

/** A checked RESTART message: the mock id, or undefined for all. Anything else is refused (null). */
export function decodeRestart(detail: unknown): { mock?: string } | null {
  const v = parse(detail);
  if (!v || (v.mock !== undefined && typeof v.mock !== 'string')) return null;
  return v.mock === undefined ? {} : { mock: v.mock };
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** A checked answer to a tab counter call. Missing numbers mean the counter could not be read. */
export function decodeTicked(detail: unknown): { id: number; tally?: Tally } | undefined {
  const v = parse(detail);
  if (!v || typeof v.id !== 'number') return undefined;
  return num(v.calls) && num(v.elapsed) ? { id: v.id, tally: { calls: v.calls, elapsed: v.elapsed } } : { id: v.id };
}

/** Page side of the tab counters: asks the bridge (and through it the background) and waits for the answer. */
export function tabOverEvents(doc: EventTarget): (mockId: string, key: string) => Promise<Tally | undefined> {
  let next = 0;
  const waiting = new Map<number, (t: Tally | undefined) => void>();
  doc.addEventListener(TICKED, (event) => {
    const got = decodeTicked((event as CustomEvent).detail);
    const done = got && waiting.get(got.id);
    if (got && done) {
      waiting.delete(got.id);
      done(got.tally);
    }
  });
  return (mock, key) =>
    new Promise((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      doc.dispatchEvent(new CustomEvent(TICK, { detail: JSON.stringify({ id, mock, key }) }));
    });
}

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
