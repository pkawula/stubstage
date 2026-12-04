import type { J } from './editor';
import type { StreamKind } from './stream-editor';

// "Paste a recorded stream": reads pasted text into steps. Pure; the text never leaves the panel.

export interface Pasted {
  steps: J[];
  /** How the text was read. */
  how: 'sse' | 'lines' | 'har';
  /** Messages found (steps that are not waits). */
  messages: number;
  /** The `format` a fetch cue takes (sse text, or lines: ndjson when each is JSON, else plain). Not for a HAR. */
  format?: 'sse' | 'ndjson' | 'plain';
}
export type PasteResult = ({ ok: true } & Pasted) | { ok: false; reason: string };
export const UNREADABLE = 'Could not read this as a stream';

const rec = (x: unknown): x is J => typeof x === 'object' && x !== null && !Array.isArray(x);
const FIELD = /^(data|event|id|retry)(?::|$)/;

function sse(lines: string[], kind: StreamKind): Pasted | undefined {
  const content = lines.filter((l) => l !== '' && !l.startsWith(':'));
  if (content.length === 0 || !content.every((l) => FIELD.test(l)) || !content.some((l) => l.startsWith('data'))) return undefined;
  const steps: J[] = [];
  let data: string[] = [];
  let event: string | undefined;
  let id: string | undefined;
  let retry: number | undefined;
  const flush = () => {
    if (data.length > 0) {
      const step: J = { do: 'send', text: data.join('\n') };
      if (kind !== 'websocket') {
        if (event !== undefined && event !== '') step.event = event;
        if (id !== undefined) step.id = id;
        if (retry !== undefined) step.retry = retry;
      }
      steps.push(step);
    }
    data = [];
    event = id = retry = undefined;
  };
  for (const l of lines) {
    if (l === '') flush();
    else if (l.startsWith(':')) continue;
    else {
      const at = l.indexOf(':');
      const name = at === -1 ? l : l.slice(0, at);
      let value = at === -1 ? '' : l.slice(at + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (name === 'data') data.push(value);
      else if (name === 'event') event = value;
      else if (name === 'id') id = value;
      else if (name === 'retry' && /^\d+$/.test(value)) retry = Number(value);
    }
  }
  flush();
  return steps.length === 0 ? undefined : { steps, how: 'sse', messages: steps.length, format: 'sse' };
}

function har(messages: unknown[]): Pasted | undefined {
  const steps: J[] = [];
  let last: number | undefined;
  let count = 0;
  for (const m of messages) {
    if (!rec(m) || (m.type !== 'send' && m.type !== 'receive') || typeof m.data !== 'string' || (m.opcode !== undefined && m.opcode !== 1 && m.opcode !== 2)) continue;
    const time = typeof m.time === 'number' && Number.isFinite(m.time) ? m.time : undefined;
    if (time !== undefined && last !== undefined && (time - last) * 1000 >= 1) steps.push({ do: 'wait', ms: Math.round((time - last) * 1000) });
    if (time !== undefined) last = time;
    const binary = m.opcode === 2;
    // The server's messages are what the page gets (`send`); the page's own are what the script waits for (`receive`).
    steps.push(m.type === 'send' ? { do: 'receive', match: { equals: m.data } } : { do: 'send', [binary ? 'base64' : 'text']: m.data });
    count++;
  }
  return count === 0 ? undefined : { steps, how: 'har', messages: count };
}

/** Reads pasted text: a HAR entry or its `_webSocketMessages`, SSE text, or lines (NDJSON or plain). */
export function readRecording(text: string, kind: StreamKind): PasteResult {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, reason: 'Nothing was pasted.' };
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let json: unknown;
    try {
      json = JSON.parse(trimmed);
    } catch {
      json = undefined;
    }
    const list = Array.isArray(json) && json.length > 0 && json.every((m) => rec(m) && (m.type === 'send' || m.type === 'receive')) ? json : rec(json) && Array.isArray(json._webSocketMessages) ? json._webSocketMessages : undefined;
    if (list) {
      const found = har(list);
      return found ? { ok: true, ...found } : { ok: false, reason: 'This HAR entry has no WebSocket messages. Nothing was changed.' };
    }
    if (rec(json) && (json.request !== undefined || json.response !== undefined) && json._webSocketMessages === undefined) return { ok: false, reason: 'This HAR entry has no WebSocket messages. Nothing was changed.' };
  }
  const lines = text.split(/\r\n|\r|\n/);
  const events = sse(lines, kind);
  if (events) return { ok: true, ...events };
  const each = lines.filter((l) => l.trim() !== '');
  if (each.length === 0) return { ok: false, reason: 'Nothing was pasted.' };
  const json = each.every((l) => {
    try {
      JSON.parse(l);
      return true;
    } catch {
      return false;
    }
  });
  return { ok: true, steps: each.map((l) => ({ do: 'send', text: l })), how: 'lines', messages: each.length, format: json ? 'ndjson' : 'plain' };
}

/** The cue with the pasted steps in place of its timeline (and, for a fetch cue, the format the text suggests). */
export function applyPaste(cue: J, pasted: Pasted): J {
  const out: J = { ...cue, steps: pasted.steps };
  if (cue.kind === 'fetch' && pasted.format) out.format = pasted.format;
  return out;
}
