import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect as pw, test as plain } from '@playwright/test';
import { cue, mock, reply, test } from './rig';
import { expect, file, seed } from './fixtures';

// Site access (issue 5): what the production build asks for, and that a site that is not allowed is left alone.

plain('AC-1: the production manifest asks for exactly the six permissions (offscreen: Chrome-only, #32b D-13) and no all-sites access', () => {
  const path = fileURLToPath(new URL('../.output/chrome-mv3/manifest.json', import.meta.url));
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  pw([...(manifest.permissions as string[])].sort()).toEqual(['activeTab', 'declarativeNetRequestWithHostAccess', 'offscreen', 'scripting', 'sidePanel', 'storage']);
  for (const key of ['host_permissions', 'content_scripts', 'web_accessible_resources']) pw(manifest, key).not.toHaveProperty(key);
  // gh-68: only the lab ping origins, no ids
  pw(manifest.externally_connectable).toEqual({ matches: ['https://lab.stubstage.com/*', 'http://127.0.0.1/*', 'http://two.localhost/*'] });
  // issue 30: plus the AI providers, asked for one at a time
  pw(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*', 'https://api.anthropic.com/*', 'https://api.openai.com/*', 'https://openrouter.ai/*']);
});

const probe = (target: import('@playwright/test').Page | import('@playwright/test').Frame, path: string) =>
  target.evaluate(async (p) => {
    const native = (f: unknown) => Function.prototype.toString.call(f).includes('[native code]');
    const viaFetch = await (await fetch(p)).json();
    const viaXhr = await new Promise((r) => {
      const x = new XMLHttpRequest();
      x.open('GET', p);
      x.onload = () => r(JSON.parse(x.responseText));
      x.send();
    });
    return { fetchNative: native(window.fetch), xhrNative: native(XMLHttpRequest.prototype.send), viaFetch, viaXhr };
  }, path);

test('AC-8: a site that is not allowed has native fetch and XHR and reaches the real server, also as a frame of an allowed page', async ({ context, worker, rig }) => {
  await seed(worker, file([mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } })))]));

  const plainPage = await context.newPage();
  await plainPage.goto(rig.other + '/');
  const out = await probe(plainPage, '/api/echo');
  expect(out.fetchNative).toBe(true);
  expect(out.xhrNative).toBe(true);
  expect(out.viaFetch.via).toBe('real');
  expect(out.viaXhr).toMatchObject({ via: 'real' });
  expect(rig.hits.map((h) => h.path)).toEqual(['/api/echo', '/api/echo']);

  // An allowed page holding a frame of a site that is not allowed.
  rig.hits.length = 0;
  const allowed = await context.newPage();
  await allowed.goto(rig.url + '/');
  await allowed.evaluate(async (src) => {
    const f = document.createElement('iframe');
    f.src = src;
    document.body.append(f);
    await new Promise((r) => (f.onload = r));
  }, rig.other + '/blank');
  const outer = await probe(allowed, '/api/echo');
  expect(outer.viaFetch.via).toBe('mock');
  const frame = allowed.frames().find((f) => f.url().startsWith(rig.other))!;
  const inner = await probe(frame, '/api/echo');
  expect(inner.fetchNative).toBe(true);
  expect(inner.xhrNative).toBe(true);
  expect([inner.viaFetch.via, inner.viaXhr]).toEqual(['real', expect.objectContaining({ via: 'real' })]);
  expect(rig.hits.map((h) => h.path)).toEqual(['/api/echo', '/api/echo']);
});

test('AC-8: a frame from an allowed site gets mocks inside a page that is not allowed', async ({ context, worker, rig }) => {
  await seed(worker, file([mock('m', '/api/echo', cue(reply({ json: { via: 'mock' } }), reply({ json: { via: 'mock' } })))]));
  const outer = await context.newPage();
  await outer.goto(rig.other + '/');
  await outer.evaluate(async (src) => {
    const f = document.createElement('iframe');
    f.src = src;
    document.body.append(f);
    await new Promise((r) => (f.onload = r));
  }, rig.url + '/blank');
  const frame = outer.frames().find((f) => f.url().startsWith(rig.url))!;
  const inner = await probe(frame, '/api/echo');
  expect(inner.viaFetch.via).toBe('mock');
  expect(inner.viaXhr).toMatchObject({ via: 'mock' });
  expect(inner.fetchNative).toBe(false);
  expect(rig.hits).toEqual([]);
  expect((await probe(outer, '/api/echo')).viaFetch.via).toBe('real');
});

