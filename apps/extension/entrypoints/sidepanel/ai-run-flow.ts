import { useCallback, useEffect, useRef, useState } from 'react';
import type { PendingPack, RunInput, SlotState } from '@stubstage/core/ai-scenarios';
import { startRun, type RunHandle, type RunOutcome } from '../../shared/ai-run';
import { readPending } from '../../shared/ai-pending';
import { defaultForm, withSlot, type RunForm } from '../../shared/ai-run-view';
import type { AiError, AiProviderId } from '../../shared/ai/types';
import { AI_PENDING_KEY } from '../../shared/keys';
import type { LocalArea } from '../../shared/off';
import { connectAi } from './AiParts';

export type RunPhase = { kind: 'form' } | { kind: 'preview' } | { kind: 'running'; total: number; model: string; states: SlotState[] };

/** What the form says after a run that kept nothing: the AI error, or why a pack could not be kept. */
export interface RunNotice {
  error?: AiError;
  keep?: 'exists' | 'failed';
}

export interface AiRunFlow {
  form: RunForm;
  setForm: (next: RunForm) => void;
  phase: RunPhase;
  notice?: RunNotice;
  /** A run was started in this panel (the screens after it take focus). */
  ran: boolean;
  openPreview(): void;
  closePreview(): void;
  /** Send was clicked in the preview: the run starts. */
  start(input: RunInput, provider: AiProviderId): void;
  stop(): void;
}

const local = () => browser.storage.local as unknown as LocalArea;

/**
 * The scenario run of the AI tab (issue 34). It lives in the panel, not in the tab, so a run goes on while another tab is
 * shown; closing the panel cancels it and keeps nothing.
 */
export function useAiRun(): AiRunFlow {
  const [form, setForm] = useState<RunForm>(defaultForm);
  const [phase, setPhase] = useState<RunPhase>({ kind: 'form' });
  const [notice, setNotice] = useState<RunNotice>();
  const [ran, setRan] = useState(false);
  const handle = useRef<RunHandle>(undefined);
  useEffect(() => () => handle.current?.dispose(), []);

  const start = useCallback((input: RunInput, provider: AiProviderId) => {
    if (handle.current) return;
    setNotice(undefined);
    setRan(true);
    setPhase({ kind: 'running', total: input.count, model: input.model, states: [] });
    const h = startRun(input, {
      connect: connectAi,
      area: local(),
      provider,
      onSlot: (s) => setPhase((p) => (p.kind === 'running' ? { ...p, states: withSlot(p.states, s) } : p)),
    });
    handle.current = h;
    void h.done.then((out: RunOutcome) => {
      if (handle.current !== h) return;
      handle.current = undefined;
      if (out.kind === 'closed') return;
      setPhase({ kind: 'form' });
      if (out.kind === 'form') setNotice({ ...(out.error ? { error: out.error } : {}), ...(out.keep ? { keep: out.keep } : {}) });
    });
  }, []);

  return {
    form,
    setForm,
    phase,
    ran,
    ...(notice ? { notice } : {}),
    openPreview: () => setPhase((p) => (p.kind === 'form' ? { kind: 'preview' } : p)),
    closePreview: () => setPhase((p) => (p.kind === 'preview' ? { kind: 'form' } : p)),
    start,
    stop: () => handle.current?.stop(),
  };
}

/** The pending pack, kept up to date (also when another panel writes or discards it). `loaded` is false until the first read. */
export function usePending(): { loaded: boolean; pack?: PendingPack } {
  const [state, setState] = useState<{ loaded: boolean; pack?: PendingPack }>({ loaded: false });
  useEffect(() => {
    let live = true;
    const load = () => void readPending(local()).then((pack) => live && setState(pack ? { loaded: true, pack } : { loaded: true }));
    load();
    const changed = (c: Record<string, unknown>, area: string) => void (area === 'local' && AI_PENDING_KEY in c && load());
    browser.storage.onChanged.addListener(changed);
    return () => {
      live = false;
      browser.storage.onChanged.removeListener(changed);
    };
  }, []);
  return state;
}
