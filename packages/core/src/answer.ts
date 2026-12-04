import type { CueDef } from './format';
import { bytesOf } from './patch';

/** Statuses whose responses must not have a body. */
export const NO_BODY = new Set([204, 205, 304]);

type ReplyCue = Pick<Extract<CueDef, { type: 'response' }>, 'status' | 'headers' | 'json' | 'text' | 'base64'>;

/** What a response cue says: status, headers (the JSON content type first, the cue's own win) and the body bytes (null: none). */
export function cueParts(cue: ReplyCue): { status: number; headers: [string, string][]; bytes: Uint8Array<ArrayBuffer> | null } {
  const headers = new Headers();
  let bytes: Uint8Array<ArrayBuffer> | null = null;
  if (!NO_BODY.has(cue.status)) {
    if (cue.json !== undefined) {
      bytes = new TextEncoder().encode(JSON.stringify(cue.json));
      headers.set('content-type', 'application/json');
    } else if (cue.text !== undefined) bytes = new TextEncoder().encode(cue.text);
    else if (cue.base64 !== undefined) bytes = bytesOf(cue.base64);
  }
  for (const [k, v] of Object.entries(cue.headers ?? {})) headers.set(k, v);
  return { status: cue.status, headers: [...headers], bytes };
}
