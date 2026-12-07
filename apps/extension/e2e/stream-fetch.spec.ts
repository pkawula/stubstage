import { expect } from './fixtures';
import { cue, mock, open, test } from './rig';

// Issue 18 in a real browser: a mocked fetch answers as a stream (AC-1, AC-9).
const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');

test('AC-1: two chunks with the wait between them, then done; head from the cue', async ({ context, worker, rig }) => {
  const steps = [{ do: 'send', text: 'Hel' }, { do: 'wait', ms: 100 }, { do: 'send', text: 'lo' }];
  const page = await open(context, worker, rig, [mock('s', '/api/chat', cue({ type: 'stream', kind: 'fetch', format: 'plain', steps, end: 'close' }))]);
  const out = await page.evaluate(async (url) => {
    const res = await fetch(url);
    const r = res.body!.getReader();
    const dec = new TextDecoder();
    const a = await r.read();
    const t = performance.now();
    const b = await r.read();
    const gap = performance.now() - t;
    const end = await r.read();
    return { head: [res.status, res.headers.get('content-type'), res.url], chunks: [dec.decode(a.value), dec.decode(b.value)], gap, done: end.done };
  }, `${rig.url}/api/chat`);
  expect(out.head).toEqual([200, 'text/plain; charset=utf-8', `${rig.url}/api/chat`]);
  expect(out.chunks).toEqual(['Hel', 'lo']);
  expect(out.gap).toBeGreaterThanOrEqual(90);
  expect(out.done).toBe(true);
  expect(rig.hits).toEqual([]);
});

test('AC-9: base64 chunks split inside multi-byte characters decode whole', async ({ context, worker, rig }) => {
  const bytes = [...Buffer.from('é€😀')];
  const steps = [bytes.slice(0, 3), bytes.slice(3, 6), bytes.slice(6)].map((p) => ({ do: 'send', base64: b64(p) }));
  const stream = { type: 'stream', kind: 'fetch', format: 'plain', steps, end: 'close' };
  const page = await open(context, worker, rig, [mock('s', '/api/chat', cue(stream, stream, stream))]);
  const out = await page.evaluate(async (url) => {
    const viaDecoder = async () => {
      const r = (await fetch(url)).body!.getReader();
      const dec = new TextDecoder();
      let text = '';
      for (let x = await r.read(); !x.done; x = await r.read()) text += dec.decode(x.value, { stream: true });
      return text + dec.decode();
    };
    const viaStream = async () => {
      const r = (await fetch(url)).body!.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      for (let x = await r.read(); !x.done; x = await r.read()) text += x.value;
      return text;
    };
    return [await viaDecoder(), await viaStream(), await (await fetch(url)).text()];
  }, `${rig.url}/api/chat`);
  expect(out).toEqual(['é€😀', 'é€😀', 'é€😀']);
});
