import type { CueDef } from './format';
import { sleep, type Track } from './engine';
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

export interface StepNotes {
  at(step: StepDef): void;
  end(how: 'close' | 'error' | 'never'): void;
}
const ENDS = { close: 'Ended: close', error: 'Ended: error', never: 'Stays open', page: 'Stopped by the page' };
/**
 * The log notes of one stream, in play order and with no message data: "Step N: send" (N counts every step, `wait` gives
 * no note), at most 9, then one last note with how it ended (`signal` aborting is "Stopped by the page"), after "… N more steps" when some were left out.
 */
export function stepNotes(track: Track, signal: AbortSignal): StepNotes {
  let i = 0;
  let said = 0;
  let more = 0;
  let over = false;
  const end = (how: keyof typeof ENDS): void => {
    if (over) return;
    over = true;
    signal.removeEventListener('abort', onAbort);
    track.note((more ? `… ${more} more ${more === 1 ? 'step' : 'steps'}. ` : '') + ENDS[how]);
  };
  const onAbort = () => end('page');
  signal.addEventListener('abort', onAbort, { once: true });
  return {
    at(s) {
      const t = s.do === 'receive' ? 'received a match' : s.do === 'close' ? `close${s.code === undefined ? '' : ` ${s.code}`}` : s.do;
      if (s.do !== 'wait' && !over) {
        if (said < 9) track.note(`Step ${i + 1}: ${t}`);
        else more++;
        said++;
      }
      i++;
    },
    end,
  };
}

/**
 * Plays a step timeline, not tied to any transport. `send` is called for each `send` step, `done` once when the
 * stream ends ('close' or 'error', by a step or by `end`). `wait` is relative to the previous step. Nothing runs
 * after `signal` aborts (a pending wait is cleared). With `end: never` it just stops after the last step.
 */
export async function playSteps(steps: readonly StepDef[], end: StreamCue['end'], on: { send(step: SendStep): void; done(how: 'close' | 'error'): void }, signal: AbortSignal, notes?: StepNotes): Promise<void> {
  try {
    for (const step of steps) {
      if (signal.aborted) return;
      notes?.at(step);
      if (step.do === 'send') on.send(step);
      else if (step.do === 'wait') await sleep(step.ms, signal);
      else if (step.do === 'close' || step.do === 'error') {
        notes?.end(step.do);
        return on.done(step.do);
      }
    }
    if (!signal.aborted) notes?.end(end);
    if (end !== 'never' && !signal.aborted) on.done(end);
  } catch {
    // aborted while waiting
  }
}

/** One event the parser read (`type` is `message` when the stream gave none), with the last event id in force. */
export interface SseEvent {
  type: string;
  data: string;
  lastEventId: string;
}

/**
 * The event stream interpretation of the HTML standard: bytes in, events out. `push` takes the next chunk (UTF-8, split
 * anywhere, BOM skipped); lines end in CRLF, LF or CR. `retry` gets a reconnection time in ms. An event with no `data`
 * is not dispatched, but `id` still gets the last event id at its end; an unfinished event or line at the end is dropped. `lastEventId` seeds the sticky id.
 */
export function sseParser(on: { event(e: SseEvent): void; id?(id: string): void; retry?(ms: number): void }, lastEventId = ''): { push(bytes: Uint8Array): void } {
  const decoder = new TextDecoder();
  let rest = '';
  let skipLf = false;
  let first = true;
  let id = lastEventId;
  let type = '';
  let data = '';
  let hasData = false;
  const line = (l: string): void => {
    if (l === '') {
      on.id?.(id);
      if (hasData) on.event({ type: type || 'message', data: data.slice(0, -1), lastEventId: id });
      type = data = '';
      hasData = false;
      return;
    }
    if (l[0] === ':') return;
    const at = l.indexOf(':');
    const name = at === -1 ? l : l.slice(0, at);
    let value = at === -1 ? '' : l.slice(at + 1);
    if (value[0] === ' ') value = value.slice(1);
    if (name === 'event') type = value;
    else if (name === 'data') {
      data += `${value}\n`;
      hasData = true;
    } else if (name === 'id') {
      if (!value.includes('\0')) id = value;
    } else if (name === 'retry' && /^\d+$/.test(value)) on.retry?.(Number(value));
  };
  return {
    push(bytes) {
      let text = rest + decoder.decode(bytes, { stream: true });
      if (first && text !== '') {
        first = false;
        if (text[0] === '﻿') text = text.slice(1);
      }
      if (skipLf && text !== '') {
        skipLf = false;
        if (text[0] === '\n') text = text.slice(1);
      }
      let from = 0;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c !== '\n' && c !== '\r') continue;
        line(text.slice(from, i));
        if (c === '\r') {
          if (text[i + 1] === '\n') i++;
          else if (i + 1 === text.length) skipLf = true;
        }
        from = i + 1;
      }
      rest = text.slice(from);
    },
  };
}
