/** A fake provider whose body arrives over time, for tests with fake timers (#291). */

/** Piece `n` of the body: text to send now, `undefined` for nothing this time, or `null` to end the body. */
export type Piece = (n: number) => string | null | undefined;

/** A fetch that sends `piece(0)` at once, then the next piece every `everyMs`, until one is `null`. Honors the signal. */
export function dripFetch(everyMs: number, piece: Piece, status = 200) {
  const signals: AbortSignal[] = [];
  const fn = (async (_input: RequestInfo | URL, init: RequestInit = {}) => {
    const signal = init.signal!;
    signals.push(signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        let n = 0;
        const send = (): void => {
          const text = piece(n++);
          if (text === null) return c.close();
          if (text !== undefined) c.enqueue(new TextEncoder().encode(text));
          timer = setTimeout(send, everyMs);
        };
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          c.error(new DOMException('aborted', 'AbortError'));
        }, { once: true });
        send();
      },
      cancel() {
        clearTimeout(timer);
      },
    });
    return new Response(body, { status });
  }) as typeof fetch;
  return { fn, signals };
}
