import { buildLogExport, checkLogItem, decodeLog, maskUrl, MAX_NOTE, MAX_NOTES, type LogExport, type LogExportInput } from '@stubstage/core';
import type { MockFile } from '@stubstage/core/format';

/** At most this many entries for each page, as for a tab in the extension; the oldest go first. */
export const MAX_ENTRIES = 1000;

export interface Entry extends LogExportInput {
  /** The order of arrival, over all pages. */
  order: number;
  /** Document and request number: tells a request apart. */
  key: string;
  notes?: string[];
}
interface PageLog {
  seen: number;
  dropped: number;
  entries: Entry[];
  index: Map<string, Entry>;
}

const short = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

/** The request log of one stage, kept in the test process so it survives navigations and closed pages. */
export function createLogStore(nextOrder?: () => number) {
  const pages = new Map<object, PageLog>();
  let order = 0;
  const take = nextOrder ?? (() => ++order);
  return {
    /** The entries still kept, in no order; `order` is that of arrival. */
    entries: (): Entry[] => [...pages.values()].flatMap((p) => p.entries),
    /** One item sent by a page (which page code could fake): a bad one is ignored. */
    add(page: object, doc: unknown, origin: unknown, text: unknown): void {
      if (!short(doc, 64) || !short(origin, 2000)) return;
      const got = checkLogItem(decodeLog(text)?.item);
      if (!got) return;
      let log = pages.get(page);
      if (!log) pages.set(page, (log = { seen: 0, dropped: 0, entries: [], index: new Map() }));
      if ('note' in got) {
        const entry = log.index.get(`${doc}:${got.note.n}`);
        if (entry && (entry.notes?.length ?? 0) < MAX_NOTES) (entry.notes ??= []).push(got.note.note.slice(0, MAX_NOTE));
        return;
      }
      const { n, ...fields } = got.entry;
      const key = `${doc}:${n}`;
      const url = maskUrl(fields.url);
      if (url === '' || log.index.has(key)) return;
      const entry: Entry = { ...fields, url, origin, key, order: take() };
      log.entries.push(entry);
      log.index.set(key, entry);
      log.seen++;
      if (log.entries.length > MAX_ENTRIES) {
        log.index.delete(log.entries.shift()!.key);
        log.dropped++;
      }
    },
    export(file: MockFile, source: { version: string; page?: string | undefined }): LogExport {
      const all = [...pages.values()];
      return buildLogExport({
        entries: all.flatMap((p) => p.entries).sort((a, b) => a.order - b.order),
        file,
        seen: all.reduce((sum, p) => sum + p.seen, 0),
        dropped: all.reduce((sum, p) => sum + p.dropped, 0),
        now: Date.now(),
        source: { tool: 'cli', ...source },
      });
    },
  };
}
