import { useCallback, useEffect, useRef, useState } from 'react';
import { liveRows, type RecordRow } from '../../shared/record-view';
import type { Done } from '../../shared/import-done';
import { browserRecordApi, MAX_RECORD_BYTES, MAX_RECORD_CALLS, recordTab, type Recording } from '../../shared/recording';
import { text } from '../../shared/text/text';
import { useHarImport, type HarImport } from './har-import';

// "Record this page" (#22). The recording lives in this panel only: while recording in `recordTab`, after Stop in the panel's
// own HAR worker (the same reader, picker and preview as a network log, #23). Nothing of it is written to storage or logged;
// it is dropped on Discard, on Back, once its mocks are made, and when the panel or the recorded tab closes.

export type RecordPhase =
  | { kind: 'off' }
  | { kind: 'on'; host: string; startedAt: number; rows: RecordRow[]; count: number }
  /** Stopped with nothing caught. `full`: why it stopped by itself. */
  | { kind: 'empty'; host: string; full?: string }
  /** Stopped: the calls are read in the worker, then picked. `full`: why it stopped by itself. */
  | { kind: 'pick'; host: string; title?: string; took: number; count: number; full?: string };

export interface Recorder {
  phase: RecordPhase;
  /** The reader and picker of the stopped recording. */
  har: HarImport;
  /** What happened last (mocks made, the tab closed), shown in the Mocks tab. */
  note?: Done;
  clearNote(): void;
  start(tabId: number, host: string, site?: string): void;
  stop(): void;
  /** Drops the recording, caught calls and all. */
  discard(): void;
  /** Stopped with nothing caught: records the same tab again. */
  again(): void;
  create(sceneName: string): Promise<void>;
  /** True once after the user moved to another recording screen (start, stop, record again): its heading takes focus. */
  takeFocus(): boolean;
  /** The user left the editor: a stopped recording's screen takes focus when it shows (#272). */
  focusStopped(): void;
}

/** `onAutoStop`: the recording stopped by itself (a cap), so the screen can move to where the pick is. */
export function useRecording(onAutoStop?: () => void): Recorder {
  const [phase, setPhase] = useState<RecordPhase>({ kind: 'off' });
  const [note, setNote] = useState<Done>();
  const rec = useRef<Recording>(undefined);
  const focus = useRef(false);
  const autoStop = useRef(onAutoStop);
  useEffect(() => {
    autoStop.current = onAutoStop;
  });
  const about = useRef<{ tabId: number; host: string; site?: string; startedAt: number; title?: string }>(undefined);
  const har = useHarImport({
    onDone: (done) => {
      setPhase({ kind: 'off' });
      setNote(done);
    },
  });
  const { openCalls, clear } = har;

  /** Ends the recording in the tab and forgets its calls (the worker's copy goes with `clear`). */
  const drop = useCallback(() => {
    rec.current?.discard();
    rec.current = undefined;
  }, []);

  const stop = useCallback(() => {
    const r = rec.current;
    const a = about.current;
    if (!r || !a) return;
    const full = r.full === 'calls' ? text.record.fullCalls({ n: MAX_RECORD_CALLS }) : r.full === 'bytes' ? text.record.fullBytes({ mb: MAX_RECORD_BYTES / 1024 / 1024 }) : undefined;
    const calls = r.stop();
    // The calls now live in the worker only.
    drop();
    focus.current = true;
    if (calls.length === 0) return setPhase({ kind: 'empty', host: a.host, ...(full ? { full } : {}) });
    openCalls(calls, a.host, a.site);
    setPhase({ kind: 'pick', host: a.host, title: a.title, took: Date.now() - a.startedAt, count: calls.length, ...(full ? { full } : {}) });
  }, [drop, openCalls]);
  // The recording calls the newest `stop` when it reaches a cap.
  const latestStop = useRef(stop);
  useEffect(() => {
    latestStop.current = stop;
  }, [stop]);

  const start = useCallback(
    (tabId: number, host: string, site?: string) => {
      drop();
      clear();
      setNote(undefined);
      focus.current = true;
      const startedAt = Date.now();
      about.current = { tabId, host, startedAt, ...(site ? { site } : {}) };
      const r = recordTab(browserRecordApi(), tabId, () => {
        if (rec.current !== r) return;
        if (r.full) {
          latestStop.current();
          autoStop.current?.();
          return;
        }
        const heads = r.heads();
        setPhase((p) => (p.kind === 'on' ? { ...p, rows: liveRows(heads), count: heads.length } : p));
      });
      rec.current = r;
      setPhase({ kind: 'on', host, startedAt, rows: [], count: 0 });
      // The page title names the scene; it is read now, as the page may change it.
      void browser.tabs.get(tabId).then(
        (t) => {
          if (about.current?.startedAt === startedAt) about.current.title = t.title;
        },
        () => {},
      );
    },
    [drop, clear],
  );

  const discard = useCallback(() => {
    drop();
    clear();
    setPhase({ kind: 'off' });
  }, [drop, clear]);

  const again = useCallback(() => {
    const a = about.current;
    if (a) start(a.tabId, a.host, a.site);
  }, [start]);

  // The recorded tab closed: the recording ends and is dropped.
  // Also after Stop with nothing caught: Record again must not target a closed tab.
  const live = phase.kind === 'on' || phase.kind === 'empty';
  useEffect(() => {
    if (!live) return;
    const gone = (tabId: number) => {
      if (tabId !== about.current?.tabId) return;
      discard();
      setNote({ text: text.record.tabClosed, ids: [] });
    };
    browser.tabs.onRemoved.addListener(gone);
    return () => browser.tabs.onRemoved.removeListener(gone);
  }, [live, discard]);

  // The panel closes: the tab is told to stop at once (its next batch would find no panel anyway).
  useEffect(() => {
    window.addEventListener('pagehide', drop);
    return () => {
      window.removeEventListener('pagehide', drop);
      drop();
    };
  }, [drop]);

  const clearNote = useCallback(() => setNote(undefined), []);

  const create = useCallback((sceneName: string) => har.create(sceneName), [har]);

  const takeFocus = useCallback(() => {
    const yes = focus.current;
    focus.current = false;
    return yes;
  }, []);

  // By the ref, not the phase: the caller may hold this from before the recording stopped.
  const focusStopped = useCallback(() => {
    if (!rec.current) focus.current = true;
  }, []);

  return { phase, har, note, clearNote, start, stop, discard, again, create, takeFocus, focusStopped };
}
