import { randomBytes } from 'node:crypto';
import type { BrowserContext, CDPSession, Frame, Page, Request } from '@playwright/test';
import { changeHeaders, hasNetworkChange, planNetwork, runNetwork, type HeaderList, type MockFile, type NetPlan, type NetResult } from '@stubstage/core/format';
import { isActive, unsupportedReasons, type MockDef } from '@stubstage/core';

// Redirects, address and query changes and header changes, which the extension leaves to Chrome's network rules. The same
// rules (core `planNetwork`) are done here through one browser-wide DevTools session. Playwright's own `route` is no use: it
// does not see redirected requests and would hold back a streamed answer until its end.

/** How long a request waits for Playwright to say which frame made it. Only one that no page made waits this long, once for each frame. */
const WAIT = 500;

interface Paused {
  requestId: string;
  frameId: string;
  request: { method: string; url: string; urlFragment?: string; headers: Record<string, string> };
  responseStatusCode?: number;
  responseStatusText?: string;
  responseErrorReason?: string;
  responseHeaders?: HeaderList;
}

/** Request headers Chrome's DevTools commands refuse to send. */
const REFUSED = new Set(['connection', 'content-length', 'host', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
/** Request headers Chrome puts back when they are left out: an empty value keeps its own away. */
const PUT_BACK = new Set(['cookie', 'referer', 'user-agent']);

/** The header changes of a mock that cannot be made here as in the extension: one line, or none. */
export function headerLimits(m: MockDef): string[] {
  const out = new Set<string>();
  for (const { op, name } of m.request?.headers ?? []) {
    const header = name.toLowerCase();
    if (REFUSED.has(header)) out.add(`the request header ${header} cannot be changed`);
    else if (header === 'accept-encoding' && op !== 'set') out.add('the request header accept-encoding can only be set');
  }
  if (m.response?.headers?.some((h) => h.name.toLowerCase() === 'set-cookie')) out.add('the response header set-cookie does not change the stored cookies');
  return out.size > 0 ? [`Mock "${m.name}": ${[...out].join('; ')}`] : [];
}

const requestHeaders = (headers: HeaderList, ops: NetResult['request']): HeaderList => {
  const can = ops.filter((o) => !REFUSED.has(o.header) && (o.header !== 'accept-encoding' || o.operation === 'set'));
  const out = changeHeaders(headers, can, 'request');
  return [...out, ...can.filter((o) => o.operation === 'remove' && PUT_BACK.has(o.header)).map((o) => ({ name: o.header, value: '' }))];
};

const allow = (origin: string): HeaderList => [{ name: 'Access-Control-Allow-Origin', value: origin }, { name: 'Access-Control-Allow-Credentials', value: 'true' }];
const bare = (url: string) => url.split('#', 1)[0]!;
const frameOf = (request: Request): Frame | undefined => {
  try {
    return request.frame();
  } catch {
    return undefined; // a service worker's
  }
};

/** Tells which frame made a paused request. The DevTools event has only an id Playwright does not show, so the two are matched by method and address. */
function trackFrames(shared: boolean) {
  const open = new Map<Request, Frame>();
  const known = new Map<string, Frame>();
  const lost = new Set<string>();
  const waiting = new Set<() => void>();
  const add = (request: Request) => {
    const frame = ['fetch', 'xhr', 'eventsource'].includes(request.resourceType()) ? frameOf(request) : undefined;
    if (!frame) return;
    open.set(request, frame);
    for (const wake of [...waiting]) wake();
  };
  const drop = (request: Request) => void open.delete(request);
  const watch = (context: BrowserContext) => void context.on('request', add).on('requestfinished', drop).on('requestfailed', drop);
  const unwatch = (context: BrowserContext) => void context.off('request', add).off('requestfinished', drop).off('requestfailed', drop);

  const take = (id: string, method: string, url: string, keep: boolean): Frame | undefined => {
    const all = [...open].filter(([r]) => r.method() === method && bare(r.url()) === url);
    const mine = known.get(id);
    const others = new Set([...known].filter(([key]) => key !== id).map(([, frame]) => frame));
    let fit = mine ? all.filter(([, f]) => f === mine) : all.filter(([, f]) => !others.has(f));
    // A popup still on `about:blank` can ask under the id of the page that opened it: with the file changed live, that id must
    // not stay with the popup.
    if (shared && mine && fit.length === 0) fit = all.filter(([, f]) => !others.has(f));
    const got = fit[0];
    if (!got) return undefined;
    if (!keep) open.delete(got[0]);
    if (fit.every(([, f]) => f === got[1])) known.set(id, got[1]);
    return got[1];
  };
  return {
    watch,
    unwatch,
    /** `keep`: the request itself is still to come. */
    async find(id: string, method: string, url: string, keep = false): Promise<Frame | undefined> {
      const until = Date.now() + WAIT;
      let frame = take(id, method, url, keep);
      while (!frame && !lost.has(id) && Date.now() < until) {
        await new Promise<void>((resolve) => {
          const wake = () => (clearTimeout(timer), waiting.delete(wake), resolve());
          const timer = setTimeout(wake, until - Date.now());
          waiting.add(wake);
        });
        frame = take(id, method, url, keep);
      }
      // A known frame's request that is not found was stopped by the page.
      if (!frame && !known.has(id)) lost.add(id);
      return frame;
    },
  };
}

/** The mocks whose network changes can be made. */
export const networkMocks = (file: MockFile) => file.mocks.filter((m) => isActive(m, file.scenes) && hasNetworkChange(m) && unsupportedReasons(m).length === 0);

export interface Network {
  /** The changes of another file, from the next request on. Those of a request already on its way stay. */
  update(file: MockFile): void;
}

/** Makes the network changes of the file for the target. Undefined when this browser cannot do it (only Chromium can). `live`: the file can change. */
export async function installNetwork(target: Page | BrowserContext, file: MockFile, warn: (line: string) => void, live = false): Promise<Network | undefined> {
  const page = 'context' in target ? target : undefined;
  const context = page ? page.context() : (target as BrowserContext);
  const browser = context.browser();
  let session: CDPSession;
  try {
    if (!browser) return undefined;
    session = await browser.newBrowserCDPSession();
  } catch {
    return undefined;
  }

  const frames = trackFrames(live);
  // The session gets the requests of the whole browser: those of other pages are only let through.
  for (const c of browser.contexts()) frames.watch(c);
  browser.on('context', frames.watch);
  const key = `.${randomBytes(6).toString('hex')}`;
  const plans = new Map<string, NetPlan>();
  const planFor = ({ protocol, hostname }: URL): NetPlan => {
    const site = `${protocol}//${hostname}/*`;
    let plan = plans.get(site);
    if (!plan) plans.set(site, (plan = planNetwork(file, { origins: [site], off: [] }, new Set(), key)));
    return plan;
  };
  const answers = new Map<string, NetResult['response']>();

  /** The page that asks, when it is one of the target. */
  const askedBy = async (e: Paused, preflightOf?: string): Promise<URL | undefined> => {
    const frame = await frames.find(e.frameId, preflightOf ?? e.request.method, bare(e.request.url), preflightOf !== undefined);
    if (!frame || (page ? frame.page() !== page : frame.page().context() !== context)) return undefined;
    const url = frame.url();
    return /^https?:/.test(url) ? new URL(url) : undefined;
  };

  const handle = async (e: Paused): Promise<void> => {
    const { requestId, request } = e;
    if (e.responseStatusCode !== undefined || e.responseErrorReason !== undefined) {
      const ops = answers.get(requestId);
      answers.delete(requestId);
      if (!ops || e.responseStatusCode === undefined) return void (await session.send('Fetch.continueRequest', { requestId }));
      const responseHeaders = changeHeaders(e.responseHeaders ?? [], ops, 'response');
      await session.send('Fetch.continueResponse', { requestId, responseCode: e.responseStatusCode, ...(e.responseStatusText ? { responsePhrase: e.responseStatusText } : {}), responseHeaders });
      return;
    }
    const headers = Object.entries(request.headers).map(([name, value]) => ({ name, value }));
    const header = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value;
    // Chrome's own preflight request: no rule is for it, and Playwright does not show it.
    const preflightOf = request.method === 'OPTIONS' ? header('access-control-request-method') : undefined;
    const from = await askedBy(e, preflightOf);
    if (!from) return void (await session.send('Fetch.continueRequest', { requestId }));
    const todo = runNetwork(planFor(from), { method: preflightOf ?? request.method, url: request.url + (request.urlFragment ?? '') });
    if (preflightOf) {
      // In the extension a redirected request is never announced to the old address, which may not allow the page at all.
      if (todo.redirect === undefined) return void (await session.send('Fetch.continueRequest', { requestId }));
      const responseHeaders = [
        ...allow(header('origin') ?? from.origin),
        { name: 'Access-Control-Allow-Methods', value: preflightOf },
        { name: 'Access-Control-Allow-Headers', value: header('access-control-request-headers') ?? '' },
        { name: 'Access-Control-Max-Age', value: '0' },
      ];
      return void (await session.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders }));
    }
    if (todo.redirect !== undefined) {
      // As Chrome's own redirect for a rule: it passes CORS itself, the new address has to allow the page as usual.
      const responseHeaders = [{ name: 'Location', value: todo.redirect }, ...allow(header('origin') ?? from.origin)];
      return void (await session.send('Fetch.fulfillRequest', { requestId, responseCode: 307, responseHeaders }));
    }
    if (todo.response.length > 0) answers.set(requestId, todo.response);
    await session.send('Fetch.continueRequest', {
      requestId,
      ...(todo.request.length > 0 ? { headers: requestHeaders(headers, todo.request) } : {}),
      ...(todo.response.length > 0 ? { interceptResponse: true } : {}),
    });
  };
  // A request that was stopped, or a closed browser, makes a command fail: there is nothing left to do then. Any other
  // failure is told, and must not leave the page waiting.
  session.on('Fetch.requestPaused', (e) => {
    void handle(e as Paused).catch(async (error: Error) => {
      const left = await session.send('Fetch.continueRequest', { requestId: e.requestId }).then(() => true, () => false);
      if (left) warn(`A request went out without its network changes: ${error.message}`);
    });
  });
  await session.send('Fetch.enable', { patterns: (['XHR', 'Fetch', 'EventSource'] as const).map((resourceType) => ({ resourceType })) });

  const stop = () => {
    browser.off('context', frames.watch);
    for (const c of browser.contexts()) frames.unwatch(c);
    void session.detach().catch(() => {});
  };
  if (page) page.once('close', stop);
  else context.once('close', stop);
  return {
    update(next) {
      file = next;
      plans.clear();
    },
  };
}
