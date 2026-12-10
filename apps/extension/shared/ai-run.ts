import { runScenarios, type AskRequest, type AskResult, type PendingPack, type RunInput, type SlotState } from '@stubstage/core/ai-scenarios';
import { askAi, type AiPort } from './ai-port';
import { savePending } from './ai-pending';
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
 * How a run ended. `pending`: the pack is kept (the tab shows it). `form`: back to the form; `error` is the AI error to show,
 * `kept: 'exists' | 'failed'` why a pack could not be kept. `closed`: the panel went away, nothing was kept.
 */
export type RunOutcome = { kind: 'pending'; pack: PendingPack } | { kind: 'form'; error?: AiError; keep?: 'exists' | 'failed' } | { kind: 'closed' };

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
}

const isAiError = (x: unknown): x is AiError => typeof x === 'object' && x !== null && typeof (x as AiError).kind === 'string';

export function startRun(input: RunInput, ports: RunPorts): RunHandle {
  const ctl = new AbortController();
  let disposed = false;
  const done = (async (): Promise<RunOutcome> => {
    const result = await runScenarios(input, { ask: portAsk(ports.connect, ports.provider, ctl.signal), signal: ctl.signal, ...(ports.onSlot ? { onSlot: ports.onSlot } : {}) });
    if (disposed) return { kind: 'closed' };
    const cut = result.cancelled || result.error !== undefined;
    // A normal end always keeps the pack (even with nothing kept: the dropped ones are shown). A Stop or an AI error keeps it only when something was kept.
    if (cut && result.pack.scenarios.length === 0) return { kind: 'form', ...(result.error !== undefined && isAiError(result.error) ? { error: result.error } : result.error !== undefined ? { error: { kind: 'provider' } as AiError } : {}) };
    const saved = await savePending(ports.area, result.pack, () => !disposed);
    if (disposed) return { kind: 'closed' };
    return saved === 'saved' ? { kind: 'pending', pack: result.pack } : { kind: 'form', keep: saved };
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
