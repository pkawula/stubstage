import { usage } from './cli-error';
import type { Entry } from './log-store';

/** Characters of an address kept in an answer. */
const URL_LENGTH = 200;

export interface LogQuery {
  limit?: number | undefined;
  cursor?: string | undefined;
  url?: string | undefined;
  status?: number | undefined;
  unmatched?: boolean | undefined;
}

/** A page of the log, newest first. The cursor is the number of the last entry given, so new requests move nothing. */
export function readLog(entries: readonly Entry[], { limit = 20, cursor, url, status, unmatched }: LogQuery) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw usage('limit must be a number from 1 to 100');
  if (cursor !== undefined && !/^\d+$/.test(cursor)) throw usage('cursor must be the "next" of an earlier answer');
  const wanted = url?.toLowerCase();
  const all = entries
    .filter((e) => (wanted === undefined || e.url.slice(0, URL_LENGTH).toLowerCase().includes(wanted)) && (status === undefined || e.status === status) && (!unmatched || (e.who === 'real' && e.mockId === undefined)))
    .sort((a, b) => b.order - a.order);
  const rest = cursor === undefined ? all : all.filter((e) => e.order < Number(cursor));
  const page = rest.slice(0, limit);
  return {
    entries: page.map((e) => ({
      time: new Date(e.time).toISOString(),
      method: e.method,
      url: e.url.slice(0, URL_LENGTH),
      who: e.who,
      // Left out of the line when not set.
      status: e.status,
      mock: e.mockId,
      cue: e.cue,
      reason: e.reason,
      notes: e.notes,
    })),
    total: all.length,
    next: rest.length > page.length ? String(page.at(-1)!.order) : undefined,
  };
}
