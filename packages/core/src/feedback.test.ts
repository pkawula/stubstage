import { describe, expect, it } from 'vitest';
import { loadMockFile, type MockDef, type MockFile } from './format-entry';
import { exportText } from './share';
import {
  attachmentName,
  attachmentText,
  canSend,
  feedbackLinks,
  FEEDBACK_EMAIL,
  GITHUB_ISSUES_ENABLED,
  GITHUB_REPO,
  HIDDEN,
  hideMock,
  MAX_GITHUB_URL,
  MAX_MAILTO_BODY,
  mockAttachment,
  recentEntries,
  sendTargets,
  type FeedbackInput,
  type FeedbackWords,
} from './feedback';

const loaded = (data: unknown): MockFile => {
  const r = loadMockFile(data);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.file;
};
const one = (mock: Record<string, unknown>): MockDef => loaded({ version: 1, scenes: [], mocks: [{ id: 'm', name: 'M', enabled: true, match: {}, ...mock }] }).mocks[0]!;

describe('AC-7: hideMock hides every header value and secret-named values', () => {
  it('match.headers condition values are hidden; present/absent and names stay', () => {
    const m = one({
      match: { headers: { Authorization: { equals: 'Bearer abc' }, 'x-tenant': { contains: 'acme', regex: '^ac' }, 'x-flag': { present: true }, 'x-no': { absent: true } } },
      response: { status: 200 },
    });
    expect(hideMock(m).match.headers).toEqual({
      Authorization: { equals: HIDDEN },
      'x-tenant': { contains: HIDDEN, regex: HIDDEN },
      'x-flag': { present: true },
      'x-no': { absent: true },
    });
  });

  it('request.headers and response.headers op values are hidden (all headers, not only sensitive); remove ops stay', () => {
    const m = one({
      request: { headers: [{ op: 'set', name: 'Authorization', value: 'Bearer abc' }, { op: 'add', name: 'x-plain', value: 'hello' }, { op: 'remove', name: 'cookie' }] },
      response: { headers: [{ op: 'set', name: 'content-type', value: 'application/json' }] },
    });
    const h = hideMock(m);
    expect(h.request!.headers).toEqual([{ op: 'set', name: 'Authorization', value: HIDDEN }, { op: 'add', name: 'x-plain', value: HIDDEN }, { op: 'remove', name: 'cookie' }]);
    expect(h.response!.headers).toEqual([{ op: 'set', name: 'content-type', value: HIDDEN }]);
  });

  it('cue headers are hidden in response, stream and cut-body cues', () => {
    const m = one({
      sequence: {
        pick: 'order',
        cues: [
          { type: 'response', status: 200, headers: { 'set-cookie': 'sid=1', 'x-a': 'b' } },
          { type: 'stream', kind: 'fetch', format: 'sse', headers: { 'x-stream': 'yes' }, steps: [], end: 'close' },
          { type: 'fault', kind: 'cut-body', bytes: 2, headers: { 'x-cut': 'v' }, text: 'abcd' },
          { type: 'real' },
        ],
      },
    });
    const cues = hideMock(m).sequence!.cues as { headers?: Record<string, string> }[];
    expect(cues.map((c) => c.headers)).toEqual([{ 'set-cookie': HIDDEN, 'x-a': HIDDEN }, { 'x-stream': HIDDEN }, { 'x-cut': HIDDEN }, undefined]);
  });

  it('request.query.set values with secret names are hidden; other names stay; remove stays', () => {
    const m = one({ request: { query: { set: { api_key: 'k1', access_token: 't1', page: '2' }, remove: ['session'] } } });
    expect(hideMock(m).request!.query).toEqual({ set: { api_key: HIDDEN, access_token: HIDDEN, page: '2' }, remove: ['session'] });
  });

  it('JSON body keys with secret names are hidden at any depth, in arrays too; a non-secret key stays visible', () => {
    const body = { user: { name: 'Ann', password: 'p', profile: { apiKey: 'x', author: 'Bo' } }, list: [{ token: 't' }, { id: 1 }], session: { nested: 'whole value' } };
    const want = { user: { name: 'Ann', password: HIDDEN, profile: { apiKey: HIDDEN, author: 'Bo' } }, list: [{ token: HIDDEN }, { id: 1 }], session: HIDDEN };
    const m = one({
      match: { body: { json: body } },
      sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: body }, { type: 'fault', kind: 'cut-body', bytes: 1, json: body }] },
      request: { body: { type: 'merge-patch', patch: body } },
      response: { body: { type: 'replace', json: body } },
    });
    const h = hideMock(m);
    expect(h.match.body!.json).toEqual(want);
    expect((h.sequence!.cues[0] as { json: unknown }).json).toEqual(want);
    expect((h.sequence!.cues[1] as { json: unknown }).json).toEqual(want);
    expect(h.request!.body).toEqual({ type: 'merge-patch', patch: want });
    expect(h.response!.body).toEqual({ type: 'replace', json: want });
  });

  it('json-patch: values under a secret path are hidden, values walked deep, plain paths stay', () => {
    const m = one({
      response: {
        body: {
          type: 'json-patch',
          ops: [
            { op: 'replace', path: '/auth/token', value: 'abc' },
            { op: 'add', path: '/user', value: { name: 'Ann', secret: 's' } },
            { op: 'replace', path: '/count', value: 3 },
            { op: 'remove', path: '/x' },
          ],
        },
      },
    });
    expect((hideMock(m).response!.body as { ops: unknown[] }).ops).toEqual([
      { op: 'replace', path: '/auth/token', value: HIDDEN },
      { op: 'add', path: '/user', value: { name: 'Ann', secret: HIDDEN } },
      { op: 'replace', path: '/count', value: 3 },
      { op: 'remove', path: '/x' },
    ]);
  });

  it('match.query condition values with secret names are hidden; other names and present/absent stay (r3 AC-7.2)', () => {
    const m = one({
      match: { query: { api_key: { equals: 'sk_live_1' }, access_token: { contains: 'abc', regex: '^a' }, session: { present: true }, page: { equals: '2' } } },
      response: { status: 200 },
    });
    expect(hideMock(m).match.query).toEqual({
      api_key: { equals: HIDDEN },
      access_token: { contains: HIDDEN, regex: HIDDEN },
      session: { present: true },
      page: { equals: '2' },
    });
  });

  it('secret-named query params inside URL strings are hidden: request.redirect, replaceUrl.with, match.url (r3 AC-7.3)', () => {
    const m = one({
      match: { url: { type: 'contains', value: 'https://api.test/v1?api_key=sk1&page=2' } },
      request: { redirect: 'https://x.test/cb?access_token=t1&state=ok#id_token=j', replaceUrl: { find: 'old', with: '/new?password=p&q=a' } },
    });
    const h = hideMock(m);
    expect(h.match.url).toEqual({ type: 'contains', value: `https://api.test/v1?api_key=${HIDDEN}&page=2` });
    expect(h.request!.redirect).toBe(`https://x.test/cb?access_token=${HIDDEN}&state=ok#id_token=${HIDDEN}`);
    expect(h.request!.replaceUrl).toEqual({ find: 'old', with: `/new?password=${HIDDEN}&q=a` });
    expect(hideMock(one({ request: { redirect: 'https://x.test/plain?page=1' } })).request!.redirect).toBe('https://x.test/plain?page=1');
  });

  it("URL strings use the import's secret-param names: OAuth code and otp are hidden too", () => {
    const h = hideMock(one({ match: { url: { type: 'contains', value: '/v?otp=1&page=2' } }, request: { redirect: 'https://x.test/cb?code=c1&state=ok' } }));
    expect(h.request!.redirect).toBe(`https://x.test/cb?code=${HIDDEN}&state=ok`);
    expect(h.match.url!.value).toBe(`/v?otp=${HIDDEN}&page=2`);
    expect(hideMock(one({ request: { redirect: '/cb?codec=x' } })).request!.redirect).toBe('/cb?codec=x');
  });

  it('secret-named JSON keys inside JSON-parsable text fields are hidden; non-JSON text stays (r3 AC-7.4)', () => {
    const secret = JSON.stringify({ user: { name: 'Ann', token: 't' }, list: [{ password: 'p' }] });
    const want = JSON.stringify({ user: { name: 'Ann', token: HIDDEN }, list: [{ password: HIDDEN }] });
    const plain = 'token=abc not json';
    const m = one({
      match: { body: { equals: secret, contains: plain } },
      request: { body: { type: 'replace', text: secret } },
      response: { body: { type: 'replace', text: plain } },
      sequence: {
        pick: 'order',
        cues: [
          { type: 'response', status: 200, text: secret },
          { type: 'fault', kind: 'cut-body', bytes: 1, text: secret },
          { type: 'stream', kind: 'eventsource', steps: [{ do: 'send', text: secret }, { do: 'send', text: plain }], end: 'close' },
        ],
      },
    });
    const h = hideMock(m);
    expect(h.match.body).toEqual({ equals: want, contains: plain });
    expect(h.request!.body).toEqual({ type: 'replace', text: want });
    expect(h.response!.body).toEqual({ type: 'replace', text: plain });
    const cues = h.sequence!.cues as { text?: string; steps?: { text?: string }[] }[];
    expect(cues[0]!.text).toBe(want);
    expect(cues[1]!.text).toBe(want);
    expect(cues[2]!.steps!.map((s) => s.text)).toEqual([want, plain]);
    // WebSocket receive steps: reply text and match equals/contains; plain text and regex stay.
    const ws = hideMock(
      one({
        sequence: {
          pick: 'order',
          cues: [
            {
              type: 'stream',
              kind: 'websocket',
              steps: [
                { do: 'receive', match: { equals: secret, contains: secret }, reply: { text: secret } },
                { do: 'receive', match: { contains: plain, regex: 'token' }, reply: { text: plain } },
                { do: 'receive', match: { equals: plain }, reply: { base64: 'AA==' } },
              ],
              end: 'close',
            },
          ],
        },
      }),
    );
    expect((ws.sequence!.cues[0] as { steps: unknown[] }).steps).toEqual([
      { do: 'receive', match: { equals: want, contains: want }, reply: { text: want } },
      { do: 'receive', match: { contains: plain, regex: 'token' }, reply: { text: plain } },
      { do: 'receive', match: { equals: plain }, reply: { base64: 'AA==' } },
    ]);
    // match.body.contains is checked too (a JSON fragment that parses).
    expect(hideMock(one({ match: { body: { contains: secret } }, response: { status: 200 } })).match.body).toEqual({ contains: want });
    // JSON without secrets keeps its exact text (formatting not changed).
    const pretty = '{\n  "name": "Ann"\n}';
    expect(hideMock(one({ response: { body: { type: 'replace', text: pretty } } })).response!.body).toEqual({ type: 'replace', text: pretty });
  });

  it('never mutates the input', () => {
    const m = one({
      match: { headers: { a: { equals: '1' } }, query: { token: { equals: 't' } }, url: { type: 'contains', value: '/a?token=t' }, body: { json: { token: 't' }, equals: '{"token":"t"}' } },
      request: { headers: [{ op: 'set', name: 'a', value: '1' }], query: { set: { token: 't' } }, redirect: '/b?token=t', replaceUrl: { find: 'x', with: '/c?token=t' } },
      response: { status: 200, headers: [{ op: 'set', name: 'b', value: '2' }], body: { type: 'replace', json: { password: 'p' } } },
      sequence: { pick: 'order', cues: [{ type: 'response', status: 200, headers: { c: '3' }, json: { secret: 's' } }] },
    });
    const before = structuredClone(m);
    hideMock(m);
    expect(m).toEqual(before);
  });

  it('mockAttachment is the exportText of the mock with values hidden; show gives the plain export', () => {
    const file = loaded({
      version: 1,
      scenes: [{ id: 's', name: 'S', enabled: true }],
      mocks: [
        { id: 'a', name: 'A', enabled: true, sceneId: 's', match: { headers: { authorization: { equals: 'Bearer zzz' } } }, response: { status: 200, headers: [{ op: 'set', name: 'x-k', value: 'secret-v' }] } },
        { id: 'b', name: 'B', enabled: true, match: {}, response: { status: 201 } },
      ],
    });
    const before = structuredClone(file);
    const hidden = mockAttachment(file, 'a')!;
    expect(hidden).not.toContain('Bearer zzz');
    expect(hidden).not.toContain('secret-v');
    expect(hidden).toContain('"authorization"');
    expect(hidden).toContain('"x-k"');
    const parsed = JSON.parse(hidden) as { mocks: { id: string }[]; scenes: { id: string }[] };
    expect(parsed.mocks.map((x) => x.id)).toEqual(['a']);
    expect(parsed.scenes.map((x) => x.id)).toEqual(['s']);
    expect(mockAttachment(file, 'a', true)).toBe(exportText(file, { kind: 'mock', id: 'a' }));
    expect(mockAttachment(file, 'nope')).toBeUndefined();
    expect(file).toEqual(before);
  });
});

const WORDS: FeedbackWords = {
  types: { bug: 'Bug report', feature: 'Feature request', feedback: 'Feedback' },
  type: 'Type',
  topic: 'Topic',
  feature: 'Feature that broke',
  message: 'Message',
  steps: 'Steps',
  environment: 'Environment',
  extension: 'Extension',
  browser: 'Browser',
  os: 'OS',
  cut: '(cut: see attached file)',
  subject: (type, title) => `Stubstage ${type}: ${title}`,
};
const ENV = { extension: '1.2.3', browser: 'Chrome 131', os: 'macOS' };
const params = (url: string) => new URL(url).searchParams;
const mailBody = (url: string) => decodeURIComponent(/[?&]body=([^&]*)/.exec(url)![1]!);
const bodyParam = (url: string) => /[?&]body=([^&]*)/.exec(url)![1]!;

describe('AC-10: issue text, GitHub URL and mailto link', () => {
  const bug: FeedbackInput = { type: 'bug', topic: 'Cue skipped', feature: 'Sequences', message: 'Second cue never plays', steps: '1. open\n2. reload', environment: ENV };

  it('GitHub URL uses the template and field ids', () => {
    const l = feedbackLinks(bug, WORDS);
    expect(l.github.startsWith(`https://github.com/${GITHUB_REPO}/issues/new?`)).toBe(true);
    const p = params(l.github);
    expect(p.get('template')).toBe('bug.yml');
    expect(p.get('title')).toBe('Cue skipped');
    expect(p.get('feature')).toBe('Sequences');
    expect(p.get('message')).toBe('Second cue never plays');
    expect(p.get('steps')).toBe('1. open\n2. reload');
    expect(p.get('environment')).toBe('Extension: 1.2.3\nBrowser: Chrome 131\nOS: macOS');
    expect(l.cut).toBe(false);
    expect(params(feedbackLinks({ type: 'feature', topic: '', message: 'm' }, WORDS).github).get('template')).toBe('feature.yml');
    expect(params(feedbackLinks({ type: 'feedback', topic: '', message: 'm' }, WORDS).github).get('template')).toBe('feedback.yml');
  });

  it('mailto has subject and the issue text as body', () => {
    const l = feedbackLinks(bug, WORDS);
    expect(l.email.startsWith(`mailto:${FEEDBACK_EMAIL}?subject=`)).toBe(true);
    expect(decodeURIComponent(/subject=([^&]*)/.exec(l.email)![1]!)).toBe('Stubstage Bug report: Cue skipped');
    const body = mailBody(l.email);
    for (const s of ['Type: Bug report', 'Topic: Cue skipped', 'Feature that broke: Sequences', 'Second cue never plays', '1. open', 'Extension: 1.2.3', 'Browser: Chrome 131', 'OS: macOS']) expect(body).toContain(s);
  });

  it('feature and steps are sent only for bug reports; environment only when given', () => {
    const l = feedbackLinks({ type: 'feature', topic: 't', feature: 'AI', message: 'm', steps: 'x' }, WORDS);
    const p = params(l.github);
    expect(p.has('feature')).toBe(false);
    expect(p.has('steps')).toBe(false);
    expect(p.has('environment')).toBe(false);
    const body = mailBody(l.email);
    expect(body).not.toContain('Feature that broke');
    expect(body).not.toContain('Steps');
    expect(body).not.toContain('Environment');
  });

  it('title falls back to the first line of the message', () => {
    expect(params(feedbackLinks({ type: 'feedback', topic: '  ', message: 'First line\nsecond' }, WORDS).github).get('title')).toBe('First line');
  });

  it('a long message is cut to fit each link, with the visible note; short ones are not', () => {
    const long = 'word '.repeat(3000); // 15000 characters
    const l = feedbackLinks({ type: 'feedback', topic: 't', message: long }, WORDS);
    expect(l.github.length).toBeLessThanOrEqual(MAX_GITHUB_URL);
    expect(bodyParam(l.email).length).toBeLessThanOrEqual(MAX_MAILTO_BODY);
    expect(l.githubCut && l.emailCut && l.cut).toBe(true);
    expect(params(l.github).get('message')!.endsWith('(cut: see attached file)')).toBe(true);
    expect(mailBody(l.email)).toContain('(cut: see attached file)');
    // GitHub keeps more than mail
    expect(params(l.github).get('message')!.length).toBeGreaterThan(mailBody(l.email).length);
  });

  it('only the mail link is cut when the text fits GitHub but not mail', () => {
    const l = feedbackLinks({ type: 'feedback', topic: 't', message: 'x'.repeat(2500) }, WORDS);
    expect(l.githubCut).toBe(false);
    expect(l.emailCut).toBe(true);
    expect(params(l.github).get('message')).toBe('x'.repeat(2500));
    expect(params(l.github).get('message')).not.toContain('(cut');
  });

  it('a link exactly at its limit is not cut; one character over is', () => {
    const at = (n: number) => feedbackLinks({ type: 'feedback', topic: 't', message: 'x'.repeat(n) }, WORDS);
    const ghBase = at(1).github.length - 1;
    expect(at(MAX_GITHUB_URL - ghBase).github.length).toBe(MAX_GITHUB_URL);
    expect(at(MAX_GITHUB_URL - ghBase).githubCut).toBe(false);
    expect(at(MAX_GITHUB_URL - ghBase + 1).githubCut).toBe(true);
    const mailBase = bodyParam(at(1).email).length - 1;
    expect(bodyParam(at(MAX_MAILTO_BODY - mailBase).email).length).toBe(MAX_MAILTO_BODY);
    expect(at(MAX_MAILTO_BODY - mailBase).emailCut).toBe(false);
    expect(at(MAX_MAILTO_BODY - mailBase + 1).emailCut).toBe(true);
    // A cut keeps the longest prefix that fits: one-unit characters fill each link to its limit exactly.
    const cut = at(20000);
    expect(cut.github.length).toBe(MAX_GITHUB_URL);
    expect(bodyParam(cut.email).length).toBe(MAX_MAILTO_BODY);
  });

  it('steps are cut before the message', () => {
    const l = feedbackLinks({ type: 'bug', topic: 't', message: 'short message', steps: 's'.repeat(5000) }, WORDS);
    const body = mailBody(l.email);
    expect(body).toContain('short message');
    expect(body).toContain('(cut: see attached file)');
    expect(bodyParam(l.email).length).toBeLessThanOrEqual(MAX_MAILTO_BODY);
    expect(params(l.github).get('message')).toBe('short message');
  });

  it('cutting never splits characters made of two code units, and the encoded body stays within the limit', () => {
    const l = feedbackLinks({ type: 'feedback', topic: '😀'.repeat(300), message: '😀'.repeat(5000) }, WORDS);
    expect(() => decodeURIComponent(bodyParam(l.email))).not.toThrow();
    expect(bodyParam(l.email).length).toBeLessThanOrEqual(MAX_MAILTO_BODY);
    expect(l.github.length).toBeLessThanOrEqual(MAX_GITHUB_URL);
  });

  it('the links take no mock or log data (the input has no such field)', () => {
    const input = { ...bug, mock: '{"secret":"MOCKDATA"}', log: [{ url: 'LOGDATA' }] } as FeedbackInput;
    const l = feedbackLinks(input, WORDS);
    expect(l.github + l.email).not.toMatch(/MOCKDATA|LOGDATA/);
  });

  it('canSend needs a message that is not blank', () => {
    expect(canSend('')).toBe(false);
    expect(canSend('   \n ')).toBe(false);
    expect(canSend('x')).toBe(true);
  });
});

describe('AC-11: the attachment file', () => {
  it('holds exactly the picked parts, plus the full text when cut; nothing when nothing is picked', () => {
    expect(attachmentText({})).toBeUndefined();
    const mock = '{\n  "version": 1\n}\n';
    const text = attachmentText({ mock, log: [{ url: '/a' }], environment: ENV })!;
    expect(JSON.parse(text)).toEqual({ mock: { version: 1 }, log: [{ url: '/a' }], environment: ENV });
    expect(JSON.parse(attachmentText({ environment: ENV })!)).toEqual({ environment: ENV });
    expect(JSON.parse(attachmentText({}, { message: 'full', steps: 'all steps' })!)).toEqual({ message: 'full', steps: 'all steps' });
    expect(JSON.parse(attachmentText({}, { message: 'full' })!)).toEqual({ message: 'full' });
  });
  it('is named stubstage-feedback-<yyyymmdd-hhmm>.json', () => {
    expect(attachmentName(new Date(2026, 0, 5, 7, 3))).toBe('stubstage-feedback-20260105-0703.json');
  });
});

describe('AC-9: recent log entries', () => {
  it('keeps the last 50, oldest dropped, the same objects', () => {
    const entries = Array.from({ length: 60 }, (_, i) => ({ i }));
    const got = recentEntries(entries);
    expect(got).toHaveLength(50);
    expect(got[0]).toBe(entries[10]);
    expect(got[49]).toBe(entries[59]);
    expect(recentEntries([])).toEqual([]);
  });
});

describe('AC-13: GitHub issues gate', () => {
  it('is off until the repo is public: only email is offered', () => {
    expect(GITHUB_ISSUES_ENABLED).toBe(false);
    expect(GITHUB_REPO).toBe('pkawula/stubstage');
    expect(sendTargets()).toEqual(['email']);
    expect(sendTargets(true)).toEqual(['github', 'email']);
  });
});
