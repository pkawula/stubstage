// Test data only (never imported by the extension code): a file that uses every part of the format, with keys in a scrambled order.
/** Every part of the format, with keys deliberately in the wrong order. */
export const FULL = (): unknown => ({
  scenes: [
    { enabled: false, name: 'Checkout down', id: 's1' },
    { enabled: true, name: 'Other', id: 's2' },
  ],
  mocks: [
    {
      response: {
        headers: [
          { value: 'v', name: 'X-B', op: 'add' },
          { name: 'X-A', op: 'remove' },
        ],
        body: { patch: { z: 1, a: { y: [3, { d: 1, c: 2 }], b: null } }, type: 'merge-patch' },
        status: 201,
      },
      request: {
        query: { remove: ['z', 'a'], set: { zed: '1', alpha: '2' } },
        replaceUrl: { with: 'b', find: 'a' },
        redirect: 'https://example.com/x',
        headers: [{ value: 'secret-token', name: 'Authorization', op: 'set' }],
        body: { ops: [{ value: { b: 1, a: 2 }, path: '/a', op: 'add' }, { from: '/a', path: '/b', op: 'move' }], type: 'json-patch' },
      },
      sequence: {
        cues: [
          { json: { b: 1, a: [{ y: 1, x: 2 }] }, headers: { 'X-Z': '1', 'X-A': '2' }, status: 200, type: 'response', delay: { max: 300, min: 100 }, time: { to: 9, from: 1 }, calls: { to: 3, from: 1 }, weight: 2, repeat: 2 },
          { text: 'down', status: 503, type: 'response', delay: 50 },
          { base64: 'AAA=', status: 200, type: 'response' },
          {
            end: 'close',
            steps: [
              { text: 't', do: 'send', retry: 5, id: '1', event: 'e' },
              { base64: 'AA==', do: 'send' },
              { ms: 5, do: 'wait' },
              { reason: 'r', code: 1000, do: 'close' },
              { do: 'error' },
            ],
            format: 'sse',
            headers: { b: '1', a: '2' },
            status: 200,
            kind: 'fetch',
            type: 'stream',
          },
          { steps: [{ text: 'x', do: 'send' }, { ms: 1, do: 'reconnect' }], end: 'never', kind: 'eventsource', type: 'stream' },
          { end: 'close', steps: [{ reply: { text: 'r' }, match: { regex: 'a+', contains: 'b', equals: 'c' }, do: 'receive' }], real: true, kind: 'websocket', type: 'stream' },
          { kind: 'network-error', type: 'fault' },
          { kind: 'timeout', type: 'fault' },
          { kind: 'block', type: 'fault' },
          { json: { b: 1, a: 2 }, headers: { b: '1', a: '2' }, status: 200, bytes: 4, kind: 'cut-body', type: 'fault' },
          { type: 'real' },
        ],
        counterBy: 'id',
        count: 'tab',
        after: 'loop',
        pick: 'call',
      },
      match: {
        pageUrl: { value: '/p', type: 'contains' },
        body: { json: { b: 1, a: 2 }, regex: 'x', contains: 'y', equals: 'z' },
        headers: { Zed: { absent: true }, Alpha: { present: true, } },
        query: { zz: { regex: 'a', contains: 'b', equals: 'c' }, aa: { equals: 'x' } },
        url: { value: '/api/:id', type: 'param' },
        methods: ['POST', 'GET'],
      },
      sceneId: 's1',
      enabled: true,
      name: 'Full',
      id: 'm1',
    },
    { response: { status: 200 }, match: {}, enabled: false, name: 'Plain', id: 'm2' },
    { sequence: { pick: 'time', cues: [{ type: 'real' }] }, match: { url: { type: 'regex', value: 'a|b' } }, enabled: true, name: 'In s2', id: 'm3', sceneId: 's2' },
  ],
  version: 1,
  $schema: './mock-file.v1.schema.json',
});
