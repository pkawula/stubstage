import { mock, cue, open, test } from './rig';

// Issue 20 in a real browser: a plain WebSocket page (AC-16) and socket.io-client v4 over WebSocket (AC-17), with no server at all.
const stream = (steps: object[], end = 'never', real = false) => ({ type: 'stream', kind: 'websocket', steps, end, ...(real ? { real } : {}) });
const wsUrl = (rig: { url: string }, path: string) => rig.url.replace('http', 'ws') + path;

test('AC-16: a plain WebSocket page sees open, the scripted message, the reply and close 4001, in that order', async ({ context, worker, rig }) => {
  const page = await open(
    context,
    worker,
    rig,
    [
      mock(
        'ws',
        '/ws',
        cue(
          stream([
            { do: 'send', text: 'hello' },
            { do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } },
            { do: 'close', code: 4001, reason: 'bye' },
          ]),
        ),
      ),
    ],
  );
  const seen = await page.evaluate(
    (url) =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = [];
        const ws = new WebSocket(url);
        ws.onopen = () => seen.push('open');
        ws.onmessage = (e) => {
          seen.push(`message:${e.data}`);
          if (e.data === 'hello') ws.send('ping');
        };
        ws.onclose = (e) => {
          seen.push(`close:${e.code}:${e.reason}:${e.wasClean}`);
          resolve(seen);
        };
      }),
    wsUrl(rig, '/ws'),
  );
  test.expect(seen).toEqual(['open', 'message:hello', 'message:pong', 'close:4001:bye:true']);
});

test('AC-17: socket.io-client v4 connects over a mocked Engine.IO handshake, gets hello and the reply event', async ({ context, worker, rig }) => {
  const handshake = { sid: 'abc', upgrades: [], pingInterval: 1_000_000, pingTimeout: 1_000_000, maxPayload: 1_000_000 };
  const page = await open(
    context,
    worker,
    rig,
    [
      mock(
        'io',
        '/socket.io/',
        cue(
          stream([
            { do: 'send', text: `0${JSON.stringify(handshake)}` },
            { do: 'receive', match: { equals: '40' }, reply: { text: '40{"sid":"x"}' } },
            { do: 'send', text: '42["hello",1]' },
            { do: 'receive', match: { contains: '"question"' }, reply: { text: '42["answer",9]' } },
          ]),
        ),
      ),
    ],
    '/socketio',
  );
  const out = await page.evaluate(
    (origin) =>
      new Promise<unknown[]>((resolve) => {
        const seen: unknown[] = [];
        const socket = (window as unknown as { io: (url: string, o: object) => { on: (e: string, f: (...a: unknown[]) => void) => void; emit: (e: string, ...a: unknown[]) => void } }).io(origin, { transports: ['websocket'] });
        socket.on('connect', () => {
          seen.push('connect');
          socket.emit('question', 5);
        });
        socket.on('hello', (n) => seen.push(['hello', n]));
        socket.on('answer', (n) => {
          seen.push(['answer', n]);
          resolve(seen);
        });
        setTimeout(() => resolve(seen), 8000);
      }),
    rig.url,
  );
  test.expect(out).toEqual(['connect', ['hello', 1], ['answer', 9]]);
});

test('AC-1, AC-2, AC-11 in Chrome: pass-through and real: true sockets keep the browser behavior (the server refuses the handshake)', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [mock('real', '/real', cue(stream([{ do: 'send', text: 'extra' }], 'never', true))), mock('mocked', '/mocked', cue(stream([])))]);
  const out = await page.evaluate(
    ([plain = '', real = '', mocked = '']) => {
      const run = (url: string) =>
        new Promise<string[]>((resolve) => {
          const ws = new WebSocket(url, 'chat');
          const seen = [`${ws instanceof WebSocket}:${ws.readyState}:${WebSocket.CLOSED}:${ws.CONNECTING}:${ws.url === url}:${ws.protocol}:${Object.prototype.toString.call(ws)}`];
          ws.addEventListener('error', () => seen.push('error'));
          ws.addEventListener('close', (e) => {
            seen.push(`close:${e.code}:${e.wasClean}:${ws.readyState}`);
            resolve(seen);
          });
          if (url === mocked) ws.close();
        });
      return Promise.all([run(plain), run(real), run(mocked)]);
    },
    [wsUrl(rig, '/nothing'), wsUrl(rig, '/real'), wsUrl(rig, '/mocked')],
  );
  for (const seen of out) {
    test.expect(seen[0]).toBe('true:0:3:0:true::[object WebSocket]');
    test.expect(seen.slice(1)).toEqual(['error', 'close:1006:false:3']);
  }
});

// Issue 147: a message sent while the `open` event is dispatched reaches the cue's receive steps.
const early = (page: import('@playwright/test').Page, url: string, mode: 'onopen' | 'listener' | 'buffer' | 'blob', msg = 'ping') =>
  page.evaluate(
    ([u, m, text]) =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = [];
        const ws = new WebSocket(u!);
        const bytes = new Uint8Array([1, 2, 3, 4]);
        if (m === 'buffer' || m === 'blob') ws.binaryType = 'arraybuffer';
        const fire = () => ws.send(m === 'buffer' ? bytes.buffer : m === 'blob' ? new Blob([bytes]) : text!);
        if (m === 'listener') ws.addEventListener('open', () => (seen.push('open'), fire()));
        else ws.onopen = () => (seen.push('open'), fire());
        ws.onmessage = (e) => {
          const d = e.data;
          seen.push(d instanceof ArrayBuffer ? `bin:${[...new Uint8Array(d)].join(',')}` : `message:${d}`);
          if (d === 'pong' || d instanceof ArrayBuffer) setTimeout(() => resolve(seen), 100);
        };
        ws.onclose = (e) => {
          seen.push(`close:${e.code}:${e.reason}:${e.wasClean}`);
          resolve(seen);
        };
        setTimeout(() => resolve(seen), 3000);
      }),
    [url, mode, msg],
  );

test('gh-147 AC-1: a message sent in onopen is answered', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('ws', '/ws', cue(stream([{ do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }]))),
  ]);
  test.expect(await early(page, wsUrl(rig, '/ws'), 'onopen')).toEqual(['open', 'message:pong']);
});

test('gh-147 AC-2: a send in an addEventListener open handler triggers close 4001', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('ws', '/ws', cue(stream([{ do: 'receive', match: { contains: 'close' } }, { do: 'close', code: 4001, reason: 'bye' }]))),
  ]);
  test.expect(await early(page, wsUrl(rig, '/ws'), 'listener', 'please close')).toEqual(['open', 'close:4001:bye:true']);
});

test('gh-147 AC-3: binary sent in onopen (ArrayBuffer and Blob) is matched and answered', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('ws', '/ws', cue(stream([{ do: 'receive', match: { equals: 'AQIDBA==' }, reply: { base64: 'BAMCAQ==' } }]))),
  ]);
  test.expect(await early(page, wsUrl(rig, '/ws'), 'buffer')).toEqual(['open', 'bin:4,3,2,1']);
  const page2 = await open(context, worker, rig, [
    mock('ws', '/ws', cue(stream([{ do: 'receive', match: { equals: 'AQIDBA==' }, reply: { base64: 'BAMCAQ==' } }]))),
  ]);
  test.expect(await early(page2, wsUrl(rig, '/ws'), 'blob')).toEqual(['open', 'bin:4,3,2,1']);
});

test('gh-147 AC-4: an early message is kept until the receive step is reached', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('ws', '/ws', cue(stream([{ do: 'send', text: 'hello' }, { do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }]))),
  ]);
  test.expect(await early(page, wsUrl(rig, '/ws'), 'onopen')).toEqual(['open', 'message:hello', 'message:pong']);
});

test('gh-147 AC-5: send right after new WebSocket throws InvalidStateError and is not matched', async ({ context, worker, rig }) => {
  const page = await open(context, worker, rig, [
    mock('ws', '/ws', cue(stream([{ do: 'receive', match: { equals: 'ping' }, reply: { text: 'pong' } }]))),
  ]);
  const out = await page.evaluate(
    (url) =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = [];
        const ws = new WebSocket(url);
        try {
          ws.send('ping');
        } catch (e) {
          seen.push((e as Error).name);
        }
        ws.onmessage = (e) => seen.push(`message:${e.data}`);
        setTimeout(() => resolve(seen), 500);
      }),
    wsUrl(rig, '/ws'),
  );
  test.expect(out).toEqual(['InvalidStateError']);
});
