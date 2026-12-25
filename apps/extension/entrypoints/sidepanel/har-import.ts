import { useCallback, useEffect, useRef, useState } from 'react';
import { harTooBig, MAX_HAR_BYTES } from '@stubstage/core/har';
import type { RecordedCall } from '@stubstage/core/har';
import type { MockFile } from '@stubstage/core/format';
import { problem } from '@stubstage/core/format';
import type { HarIn, HarOut, HarPreview, HarSummary } from '../../shared/har-session';
import type { Done } from '../../shared/import-done';
import { uniqueScenes } from '../../shared/import-view';
import { panelText, type Problem } from '../../shared/problem-text';
import { store } from '../../shared/store';
import { text } from '../../shared/text/text';

// The state of "Import a network log" (#23). It lives in the panel, not the Import tab, so a read goes on while another tab is shown.
// The worker holds the read file; this side only ever gets summaries (see shared/har-session.ts).

export type HarPhase =
  | { kind: 'empty' }
  | { kind: 'reading'; name: string; size: number; browser?: string; done: number; total?: number }
  | { kind: 'failed'; errors: Problem[] }
  | { kind: 'ready'; name: string; size: number; summary: HarSummary };

export interface HarImport {
  phase: HarPhase;
  picked: ReadonlySet<string>;
  filter: string;
  /** Kept removed items by group id. */
  keep: Readonly<Record<string, string[]>>;
  merge: ReadonlySet<string>;
  /** The group shown in the preview. */
  open?: string;
  /** The preview of the open group (cleaned calls only). */
  preview?: HarPreview;
  /** A create that failed. */
  failure?: string;
  busy: boolean;
  openFile(f: File | undefined): void;
  /** A recording of the panel (#22), read in the same worker; every group starts picked. The caller drops its copy. `site`: where it was recorded (#150). */
  openCalls(calls: RecordedCall[], name: string, site?: string): void;
  /** Stops a read, or drops the read file: back to the start. */
  clear(): void;
  setFilter(s: string): void;
  toggle(ids: readonly string[], on: boolean): void;
  openGroup(id: string | undefined): void;
  setKept(group: string, id: string, on: boolean): void;
  setMerged(group: string, on: boolean): void;
  /** `sceneName` defaults to the file name. */
  create(sceneName?: string): Promise<void>;
}

const EMPTY: HarPhase = { kind: 'empty' };

/** Told when a read fails or a create is done (the import screen shows both, #28). */
export interface HarEvents {
  onFailed?(errors: Problem[]): void;
  onDone?(done: Done): void;
}

/** `site`: the panel's allowed site (a match pattern), the page URL of a file's mocks when the file does not say better (#150). */
export function useHarImport(events: HarEvents = {}, site?: string): HarImport {
  const on = useRef(events);
  const siteRef = useRef(site);
  useEffect(() => {
    on.current = events;
    siteRef.current = site;
  });
  const [phase, setPhase] = useState<HarPhase>(EMPTY);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [keep, setKeep] = useState<Record<string, string[]>>({});
  const [merge, setMerge] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string>();
  const [preview, setPreview] = useState<HarPreview>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const worker = useRef<Worker | undefined>(undefined);
  const asked = useRef(0);
  const waiting = useRef(new Map<number, (file: MockFile | undefined) => void>());

  const stop = useCallback(() => {
    worker.current?.terminate();
    worker.current = undefined;
    // A build that will never answer ends with nothing.
    for (const done of waiting.current.values()) done(undefined);
    waiting.current.clear();
  }, []);
  useEffect(() => stop, [stop]);

  const reset = () => {
    setPicked(new Set());
    setFilter('');
    setKeep({});
    setMerge(new Set());
    setOpen(undefined);
    setPreview(undefined);
    setFailure(undefined);
  };

  const clear = useCallback(() => {
    stop();
    setPhase(EMPTY);
    reset();
  }, [stop]);

  const send = (m: HarIn) => worker.current?.postMessage(m);

  const openFile = (f: File | undefined) => {
    stop();
    reset();
    if (!f) return setPhase(EMPTY);
    if (harTooBig(f.size)) {
      const errors = [problem('(file)', 'TOO_BIG', { mb: MAX_HAR_BYTES / 1024 / 1024 })];
      setPhase({ kind: 'failed', errors });
      return on.current.onFailed?.(errors);
    }
    start({ name: f.name, size: f.size }, { type: 'read', file: f, ...(siteRef.current ? { site: siteRef.current } : {}) }, false);
  };

  const openCalls = (calls: RecordedCall[], name: string, where?: string) => {
    stop();
    reset();
    start({ name, size: 0 }, { type: 'record', calls, ...(where ? { site: where } : {}) }, true);
  };

  /** A new worker reads `first`; `pickAll` picks every group once read (a recording). */
  const start = (base: { name: string; size: number }, first: HarIn, pickAll: boolean) => {
    const w = new Worker(new URL('./har.worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    setPhase({ kind: 'reading', ...base, done: 0 });
    w.onmessage = (e: MessageEvent<HarOut>) => {
      if (worker.current !== w) return;
      const m = e.data;
      if (m.type === 'about') setPhase((p) => (p.kind === 'reading' ? { ...p, browser: m.browser } : p));
      else if (m.type === 'progress') setPhase((p) => (p.kind === 'reading' ? { ...p, done: m.done, total: m.total } : p));
      else if (m.type === 'read') {
        setPhase({ kind: 'ready', ...base, summary: m.summary });
        if (pickAll) setPicked(new Set(m.summary.groups.map((g) => g.id)));
      }
      else if (m.type === 'failed') {
        stop();
        setPhase({ kind: 'failed', errors: m.errors });
        on.current.onFailed?.(m.errors);
      } else if (m.type === 'preview') {
        if (m.id === asked.current) setPreview(m.preview);
      } else if (m.type === 'built') {
        waiting.current.get(m.id)?.(m.file);
        waiting.current.delete(m.id);
      }
    };
    w.onerror = (e) => {
      e.preventDefault();
      if (worker.current !== w) return;
      stop();
      const errors = [panelText(text.har.workerFailed)];
      setPhase({ kind: 'failed', errors });
      on.current.onFailed?.(errors);
    };
    send(first);
  };

  // The preview follows the open group and its choices.
  const keepOf = open ? keep[open] : undefined;
  const merged = open ? merge.has(open) : false;
  const ready = phase.kind === 'ready';
  useEffect(() => {
    if (!open || !ready) return;
    const id = ++asked.current;
    const m: HarIn = { type: 'preview', id, group: open, keep: keepOf ?? [], merge: merged };
    worker.current?.postMessage(m);
  }, [open, keepOf, merged, ready]);

  const toggle = (ids: readonly string[], on: boolean) =>
    setPicked((old) => {
      const next = new Set(old);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const openGroup = (id: string | undefined) => {
    setPreview(undefined);
    setOpen(id);
  };

  const setKept = (group: string, id: string, on: boolean) =>
    setKeep((old) => {
      const now = old[group] ?? [];
      return { ...old, [group]: on ? [...now.filter((x) => x !== id), id] : now.filter((x) => x !== id) };
    });

  const setMerged = (group: string, on: boolean) =>
    setMerge((old) => {
      const next = new Set(old);
      if (on) next.add(group);
      else next.delete(group);
      return next;
    });

  const create = async (sceneName?: string) => {
    if (phase.kind !== 'ready' || picked.size === 0 || !worker.current) return;
    setBusy(true);
    setFailure(undefined);
    const scene = sceneName?.trim() || phase.name;
    try {
      const id = ++asked.current;
      const built = await new Promise<MockFile | undefined>((resolve) => {
        waiting.current.set(id, resolve);
        send({ type: 'build', id, picked: [...picked], keep, merge: [...merge], sceneName: scene });
      });
      if (!built) return;
      const current = await store().read();
      if (!current.ok) return setFailure(text.openapi.saved);
      // A new scene, never one with a name already taken (#92).
      const incoming = uniqueScenes(built, current.value.scenes);
      const r = await store().importFile(current.value, incoming, {});
      if (!r.ok) return setFailure(r.error.message);
      clear();
      on.current.onDone?.({ text: text.openapi.created({ n: incoming.mocks.length, scene: incoming.scenes[0]?.name ?? scene }), ids: r.value.ids });
    } finally {
      setBusy(false);
    }
  };

  return { phase, picked, filter, keep, merge, open, preview: open ? preview : undefined, failure, busy, openFile, openCalls, clear, setFilter, toggle, openGroup, setKept, setMerged, create };
}
