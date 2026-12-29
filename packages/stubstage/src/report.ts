import type { Tally } from '@stubstage/core';
import type { createLogStore } from './log-store';
import type { createTabCounters } from './tally';

/** What the page script reports: a log item, or a call of a tab counter. A page could send anything: what is not right is ignored. */
export function report(
  log: ReturnType<typeof createLogStore>,
  tick: ReturnType<typeof createTabCounters>,
  /** The mocks with a tab counter, each with what it is like now. */
  counted: ReadonlyMap<string, string>,
  page: object,
  kind: unknown,
  args: unknown[],
): Tally | null {
  if (kind === 'log') log.add(page, args[0], args[1], args[2]);
  else if (kind === 'tick') {
    const [mockId, key] = args;
    if (typeof mockId === 'string' && typeof key === 'string' && counted.has(mockId)) return tick(page, mockId, key, counted.get(mockId));
  }
  return null;
}
