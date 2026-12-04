import type { CueDef } from './format';
import { sleep } from './engine';
import { bytesOf } from './patch';

type StreamCue = Extract<CueDef, { type: 'stream' }>;
export type StepDef = StreamCue['steps'][number];
export type SendStep = Extract<StepDef, { do: 'send' }>;

/** One SSE event: `event`, `id`, `retry` (when set), then each line of `text` as `data:`, then a blank line. */
export function sseEvent(s: { text: string; event?: string; id?: string; retry?: number }): string {
  const head = (s.event === undefined ? '' : `event: ${s.event}\n`) + (s.id === undefined ? '' : `id: ${s.id}\n`) + (s.retry === undefined ? '' : `retry: ${s.retry}\n`);
  return `${head}${s.text.split(/\r\n|\r|\n/).map((l) => `data: ${l}\n`).join('')}\n`;
}

/** The bytes of one `send`. `base64` goes out raw in every format; `text` is framed by `format` and encoded whole. */
export function chunkOf(step: SendStep, format: StreamCue['format']): Uint8Array<ArrayBuffer> {
  if (step.base64 !== undefined) return bytesOf(step.base64);
  const text = step.text ?? '';
  return new TextEncoder().encode(format === 'sse' ? sseEvent({ ...step, text }) : format === 'ndjson' ? `${text}\n` : text);
}

/**
 * Plays a step timeline, not tied to any transport. `send` is called for each `send` step, `done` once when the
 * stream ends ('close' or 'error', by a step or by `end`). `wait` is relative to the previous step. Nothing runs
 * after `signal` aborts (a pending wait is cleared). With `end: never` it just stops after the last step.
 */
export async function playSteps(steps: readonly StepDef[], end: StreamCue['end'], on: { send(step: SendStep): void; done(how: 'close' | 'error'): void }, signal: AbortSignal): Promise<void> {
  try {
    for (const step of steps) {
      if (signal.aborted) return;
      if (step.do === 'send') on.send(step);
      else if (step.do === 'wait') await sleep(step.ms, signal);
      else if (step.do === 'close' || step.do === 'error') return on.done(step.do);
    }
    if (end !== 'never' && !signal.aborted) on.done(end);
  } catch {
    // aborted while waiting
  }
}
