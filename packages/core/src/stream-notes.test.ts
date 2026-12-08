import { describe, expect, it, vi } from 'vitest';
import { checkLogItem, installFetch, type CueDef, type LogNote, type LogPost, type MockDef } from './index';

// Issue 21 AC-10, AC-11: content-free step notes in the log.
const API = 'https://shop.test/api/stream';
const mock = (cue: object): MockDef => ({ id: 'm', name: 'm', enabled: true, match: { url: { type: 'exact', value: API } }, sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'fetch', format: 'plain', end: 'close', steps: [], ...cue } as CueDef] } });
function setup(m: MockDef) {
  const items: (LogPost | LogNote)[] = [];
  const page = { fetch: vi.fn<typeof fetch>(async () => new Response('real')) as typeof fetch };
  installFetch(page, { onLog: (i) => items.push(i) }).setMocks([m]);
  return { page, notes: () => items.filter((i): i is LogNote => 'note' in i).map((i) => i.note) };
}
const send = (text: string) => ({ do: 'send', text });
const drain = async (res: Response) => {
  try {
    await res.text();
  } catch {
    // failed stream
  }
};

describe('AC-10 step notes', () => {
  it('one note per step in play order, wait gives none, then how it ended, never the data', async () => {
    const { page, notes } = setup(mock({ steps: [send('SECRET'), { do: 'wait', ms: 1 }, send('x')] }));
    await drain(await page.fetch(API));
    expect(notes()).toEqual(['Step 1: send', 'Step 3: send', 'Ended: close']);
  });
  it('close with a code, error steps, end error, stays open', async () => {
    const a = setup(mock({ steps: [send('a'), { do: 'error' }, send('b')] }));
    await drain(await a.page.fetch(API));
    expect(a.notes()).toEqual(['Step 1: send', 'Step 2: error', 'Ended: error']);
    const b = setup(mock({ end: 'error', steps: [] }));
    await drain(await b.page.fetch(API));
    expect(b.notes()).toEqual(['Ended: error']);
    const c = setup(mock({ end: 'never', steps: [send('a')] }));
    await c.page.fetch(API);
    await vi.waitFor(() => expect(c.notes()).toEqual(['Step 1: send', 'Stays open']));
  });
  it('the page stopping the stream is noted', async () => {
    const { page, notes } = setup(mock({ end: 'never', steps: [send('a'), { do: 'wait', ms: 5000 }, send('b')] }));
    const res = await page.fetch(API);
    await res.body!.cancel();
    await vi.waitFor(() => expect(notes()).toEqual(['Step 1: send', 'Stopped by the page']));
  });
  it('caps at 10: nine steps, then "… N more steps" with the ending', async () => {
    const { page, notes } = setup(mock({ steps: Array.from({ length: 14 }, (_, i) => send(`m${i}`)) }));
    await drain(await page.fetch(API));
    expect(notes()).toHaveLength(10);
    expect(notes()[8]).toBe('Step 9: send');
    expect(notes()[9]).toBe('… 5 more steps. Ended: close');
    const ten = setup(mock({ steps: Array.from({ length: 10 }, (_, i) => send(`m${i}`)) }));
    await drain(await ten.page.fetch(API));
    expect(ten.notes()[9]).toBe('… 1 more step. Ended: close');
    const exact = setup(mock({ steps: Array.from({ length: 9 }, (_, i) => send(`m${i}`)) }));
    await drain(await exact.page.fetch(API));
    expect(exact.notes()).toHaveLength(10);
    expect(exact.notes()[9]).toBe('Ended: close');
  });
});

describe('AC-11 the worker check accepts the notes', () => {
  it('every note wording passes checkLogItem', () => {
    for (const note of ['Step 3: send', 'Step 4: received a match', 'Step 5: reconnect', 'Step 6: close 4001', 'Step 7: error', 'Ended: close', 'Stays open', 'Stopped by the page', '… 5 more steps. Ended: error', '… 1 more step. Ended: close']) {
      expect(checkLogItem({ n: 1, note })).toEqual({ note: { n: 1, note } });
    }
  });
});
