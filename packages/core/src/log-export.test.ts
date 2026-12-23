import { describe, expect, it } from 'vitest';
import { buildLogExport, parseLogExport, type LogExportInput, type LogExportOptions } from './index';

// Issue 166: the request log as a file.
const NOW = Date.UTC(2026, 11, 21, 10, 0, 0);
const entry = (o: Partial<LogExportInput> & { time: number }): LogExportInput => ({ method: 'GET', url: 'https://a.test/x', kind: 'fetch', who: 'real', origin: 'https://a.test', ...o });
const file = {
  mocks: [
    { id: 'm1', name: 'One', enabled: true, sceneId: 's1', match: { url: { type: 'exact' as const, value: 'x' } }, sequence: { pick: 'order' as const, cues: [] } },
    { id: 'm2', name: 'Two', enabled: true, match: { url: { type: 'exact' as const, value: 'y' } }, sequence: { pick: 'order' as const, cues: [] } },
  ],
  scenes: [{ id: 's1', name: 'Scene one', enabled: true }],
};
const opts = (entries: LogExportInput[], more: Partial<LogExportOptions> = {}): LogExportOptions => ({
  entries,
  file: file as never,
  seen: entries.length,
  dropped: 0,
  now: NOW,
  source: { tool: 'extension', version: '0.0.4', page: 'https://a.test/p?token=abc' },
  ...more,
});

describe('AC-1 the export shape', () => {
  it('has the header, sorts oldest first, and keeps only known fields', () => {
    const out = buildLogExport(
      opts([
        { ...entry({ time: 2000, who: 'mock', mockId: 'm2', mockName: 'Two', cue: 1, cueType: 'response', status: 201, notes: ['n1'] }), k: 'secret', next: 2 } as LogExportInput,
        entry({ time: 1000, who: 'missed', reason: 'no match' }),
      ]),
    );
    expect(out).toMatchObject({ format: 'stubstage-log', version: 1, exportedAt: '2026-12-21T10:00:00.000Z', source: { tool: 'extension', version: '0.0.4', page: 'https://a.test/p?token=***' }, seen: 2, dropped: 0, filter: null });
    expect(out.entries).toEqual([
      { time: '1970-01-01T00:00:01.000Z', method: 'GET', url: 'https://a.test/x', kind: 'fetch', who: 'missed', reason: 'no match', frame: 'https://a.test' },
      { time: '1970-01-01T00:00:02.000Z', method: 'GET', url: 'https://a.test/x', kind: 'fetch', who: 'mock', status: 201, mock: { id: 'm2', name: 'Two', cue: 1, cueType: 'response' }, frame: 'https://a.test', notes: ['n1'] },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/secret|"k"|"next"/);
  });
  it('records the filter that is set', () => {
    expect(buildLogExport(opts([], { filter: { text: ' api ', method: 'POST', who: 'mock' } })).filter).toEqual({ text: ' api ', method: 'POST', who: 'mock' });
    expect(buildLogExport(opts([], { filter: { text: '  ', method: '', who: '' } })).filter).toBeNull();
  });
});

describe('AC-2 the schema', () => {
  const good = () => buildLogExport(opts([entry({ time: 1 })]));
  it('accepts a built export', () => expect(parseLogExport(good()).success).toBe(true));
  it('refuses an unknown format, another version, or a missing field', () => {
    expect(parseLogExport({ ...good(), format: 'other' }).success).toBe(false);
    expect(parseLogExport({ ...good(), version: 2 }).success).toBe(false);
    for (const key of ['entries', 'seen', 'source', 'exportedAt']) {
      const copy: Record<string, unknown> = { ...good() };
      delete copy[key];
      expect(parseLogExport(copy).success, key).toBe(false);
    }
  });
});

describe('AC-3 the scene is as saved at export time', () => {
  it('has the scene of a mock that answered, and none for no scene, a deleted mock or another who', () => {
    const out = buildLogExport(
      opts([
        entry({ time: 1, who: 'mock', mockId: 'm1', mockName: 'old name' }),
        entry({ time: 2, who: 'mock', mockId: 'm2' }),
        entry({ time: 3, who: 'mock', mockId: 'gone' }),
        entry({ time: 4, who: 'real', mockId: 'm1' }),
      ]),
    );
    expect(out.entries.map((e) => e.scene ?? null)).toEqual([{ id: 's1', name: 'Scene one' }, null, null, null]);
  });
  it('has no scene without a mock file', () => {
    expect(buildLogExport(opts([entry({ time: 1, who: 'mock', mockId: 'm1' })], { file: undefined })).entries[0]!.scene).toBeUndefined();
  });
});

describe('AC-7 more than 200 entries', () => {
  it('keeps all, oldest first', () => {
    const many = Array.from({ length: 450 }, (_, i) => entry({ time: 450 - i }));
    const out = buildLogExport(opts(many));
    expect(out.entries).toHaveLength(450);
    const times = out.entries.map((e) => Date.parse(e.time));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});
