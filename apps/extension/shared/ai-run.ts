import { mergeRound, runScenarios, SLOT_ERRORS, type AskRequest, type AskResult, type PendingPack, type RunInput, type Slot, type SlotState } from '@stubstage/core/ai-scenarios';
import { askAi, type AiPort } from './ai-port';
import { savePending, updatePending } from './ai-pending';
import type { AiError, AiProviderId } from './ai/types';
import type { LocalArea } from './off';

// One scenario run (issue 34) as the panel starts it: every AI call goes through the worker port to the chosen provider only,
// the end of the run is kept as the pending pack. The panel shows `SlotState`s while it goes.

/** One AI call through the port. Resolves an error value when it fails or is cancelled; never rejects. */
export function portAsk(connect: () => AiPort, provider: AiProviderId, signal: AbortSignal): (req: AskRequest) => Promise<AskResult> {
  return (req) =>
    new Promise<AskResult>((resolve) => {
      const offline: AskResult = { ok: false, error: { kind: 'offline' } satisfies AiError };
      if (signal.aborted) return resolve(offline);
      let cancel = () => {};
      const end = (r: AskResult) => {
        signal.removeEventListener('abort', onAbort);
        resolve(r);
      };
      const onAbort = () => {
        cancel();
        end(offline);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        cancel = askAi(
          connect,
          { type: 'generate', provider, request: req },
          (reply) => {
            if (reply.type === 'result') end({ ok: true, value: reply.value });
            else if (reply.type === 'error') end({ ok: false, error: reply.error });
          },
          () => end(offline),
        );
      } catch {
        end(offline);
      }
    });
}

/**
 * How a run ended. `pending`: the pack is kept (the tab shows it); `error` is the AI error that ended the run, shown above the review.
 * `form`: back to the form; `error` is the AI error to show, `kept: 'exists' | 'failed'` why a pack could not be kept. `closed`: the panel went away, nothing was kept.
 */
export type RunOutcome = { kind: 'pending'; pack: PendingPack; error?: AiError } | { kind: 'form'; error?: AiError; keep?: 'exists' | 'failed' } | { kind: 'closed' };

export interface RunHandle {
  done: Promise<RunOutcome>;
  /** Stop: the call in flight is cancelled; what was kept so far goes to the pack. */
  stop(): void;
  /** The panel closes: the call is cancelled and nothing is kept. */
  dispose(): void;
}

export interface RunPorts {
  connect: () => AiPort;
  area: LocalArea;
  provider: AiProviderId;
  onSlot?: (s: SlotState) => void;
  /** A retry round (#109): the pack the round's results are merged into, and the slots it asked. The pack is only written at the end, never when the panel closes. */
  round?: { pack: PendingPack; slots: readonly Slot[] };
}

const isAiError = (x: unknown): x is AiError => typeof x === 'object' && x !== null && typeof (x as AiError).kind === 'string';
const asAiError = (e: unknown): AiError => (isAiError(e) ? e : { kind: 'provider' });

export function startRun(input: RunInput, ports: RunPorts): RunHandle {
  const ctl = new AbortController();
  let disposed = false;
  const round = ports.round;
  const done = (async (): Promise<RunOutcome> => {
    const result = await runScenarios(round ? { ...input, slots: round.slots } : input, { ask: portAsk(ports.connect, ports.provider, ctl.signal), signal: ctl.signal, slotErrors: SLOT_ERRORS, ...(ports.onSlot ? { onSlot: ports.onSlot } : {}) });
    if (disposed) return { kind: 'closed' };
    const error = result.error !== undefined ? asAiError(result.error) : undefined;
    if (round) {
      // A round always merges what it finished into the pack it started from (a Stop and an error too).
      const merged = mergeRound(round.pack, result.pack, round.slots);
      const updated = await updatePending(
        ports.area,
        (cur) => (cur.packId === round.pack.packId ? mergeRound(cur, result.pack, round.slots) : undefined),
        () => !disposed,
      );
      if (disposed) return { kind: 'closed' };
      return updated === 'saved' ? { kind: 'pending', pack: merged, ...(error ? { error } : {}) } : { kind: 'form', keep: 'failed' };
    }
    const cut = result.cancelled || result.error !== undefined;
    // A normal end always keeps the pack (even with nothing kept: the dropped and failed ones are shown). A Stop or an AI error keeps it when something was kept,
    // dropped, or failed on a slot error before it; slots failed by the Stop or the error itself do not count (#109 AC-8).
    const slotFailed = (result.pack.failed ?? []).some((f) => SLOT_ERRORS.includes(f.reason));
    if (cut && result.pack.scenarios.length === 0 && result.pack.dropped.length === 0 && !slotFailed) return { kind: 'form', ...(error ? { error } : {}) };
    const saved = await savePending(ports.area, result.pack, () => !disposed);
    if (disposed) return { kind: 'closed' };
    return saved === 'saved' ? { kind: 'pending', pack: result.pack, ...(error ? { error } : {}) } : { kind: 'form', keep: saved };
  })();
  return {
    done,
    stop: () => ctl.abort(),
    dispose: () => {
      disposed = true;
      ctl.abort();
    },
  };
}
