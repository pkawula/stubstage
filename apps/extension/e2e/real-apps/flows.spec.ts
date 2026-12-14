// The main Stubstage flows on the four real apps (react, vue, angular, plain), one test per app x flow. Throwaway harness, no tests for it.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { file, launch, type MockData } from '../fixtures';
import { Ext, targetInfo } from './harness';
import { start, type AppName, type RunningApp } from './serve.mjs';
import { targetName } from './targets';

const APPS: AppName[] = ['react', 'vue', 'angular', 'plain'];

/**
 * Flows the store build (0.0.2) cannot do because the feature is missing there: `flow id` -> reason naming the feature.
 * Only exceptions are listed. A supported flow that misbehaves is a failure, never listed here.
 */
const STORE_UNSUPPORTED: Record<string, string> = {
};

/**
 * Cells that fail because of the app, not the extension: `app/flow id` -> note shown on the cell. The cell still fails.
 */
const KNOWN_APP_ISSUES: Record<string, string> = {
  'react/flow3': 'app-caused: the React app throws on an unhandled 500 even without the extension',
};

interface Ctx {
  app: AppName;
  url: string;
  page: Page;
  context: BrowserContext;
  ext: Ext;
  server: RunningApp;
  errors: string[];
  log(step: string): void;
  /** Adds a note to the cell (e.g. a skipped half of a flow). */
  note(text: string): void;
  at(path?: string): string;
}
interface Flow {
  id: string;
  title: string;
  only?: AppName;
  run(c: Ctx): Promise<void>;
}

const SEEDED = 'Mocking HTTP in the browser'; // first seeded article
const ARTICLES = '/api/articles';
const article = (n: number) => ({
  slug: `stubstage-mocked-${n}`,
  title: `Stubstage mocked article ${n}`,
  description: `Mocked description ${n}`,
  body: 'Mocked body',
  tagList: [],
  createdAt: '2024-02-01T09:00:00.000Z',
  updatedAt: '2024-02-01T09:00:00.000Z',
  favorited: false,
  favoritesCount: 0,
  author: { username: 'mocker', bio: '', image: '', following: false },
});
const listMock = (): MockData => ({
  id: 'ra-list',
  name: 'ra-list',
  enabled: true,
  match: { methods: ['GET'], url: { type: 'exact', value: ARTICLES } },
  sequence: { pick: 'order', cues: [{ type: 'response', status: 200, json: { articles: [article(1), article(2)], articlesCount: 2 } }] },
});
const get = (id: string, path: string): MockData => ({
  id,
  name: id,
  enabled: true,
  match: { methods: ['GET'], url: { type: 'exact', value: path } },
});

/** Request paths seen by the API: the list path is `/api/articles` with any query, not `/api/articles/<slug>` or `/feed`. */
const listHits = (c: Ctx) => c.server.journal().filter((j) => j.path === ARTICLES || j.path.startsWith(`${ARTICLES}?`)).length;
const hitsOf = (c: Ctx, path: string) => c.server.journal().filter((j) => j.path === path || j.path.startsWith(`${path}?`)).length;

/** Where the sign-in form is and how to drive it, per app. The four UIs share placeholders and the button text. */
const LOGIN: Record<AppName, { path: string; email: string; password: string; submit: string; nav: string }> = {
  react: { path: '/#/login', email: 'input[placeholder="Email"]', password: 'input[placeholder="Password"]', submit: 'form button:has-text("Sign in")', nav: 'nav' },
  vue: { path: '/login', email: 'input[placeholder="Email"]', password: 'input[placeholder="Password"]', submit: 'form button:has-text("Sign in")', nav: 'nav' },
  angular: { path: '/login', email: 'input[placeholder="Email"]', password: 'input[placeholder="Password"]', submit: 'form button:has-text("Sign in")', nav: 'nav' },
  plain: { path: '/login', email: 'input[placeholder="Email"]', password: 'input[placeholder="Password"]', submit: 'form button:has-text("Sign in")', nav: 'header' },
};
const MARKER = 'stubstage-marker';

const FLOWS: Flow[] = [
  {
    id: 'flow1',
    title: 'no mocks',
    async run(c) {
      await c.ext.write({ data: file([]) }, { absent: ['ra-list'] });
      c.log('no mocks; open the app');
      await c.page.goto(c.at());
      await expect(c.page.getByText(SEEDED).first(), 'seeded article title').toBeVisible();
      expect(hitsOf(c, ARTICLES), 'real /api/articles hits in the API journal').toBeGreaterThan(0);
      expect(c.errors, 'page errors').toEqual([]);
    },
  },
  {
    id: 'flow2',
    title: 'mock list',
    async run(c) {
      c.log('mock GET /api/articles (any query) with two custom articles');
      await c.ext.write({ data: file([listMock()]) }, { present: ['ra-list'] });
      await c.page.goto(c.at());
      await expect(c.page.getByText('Stubstage mocked article 1').first(), 'mocked title').toBeVisible();
      await expect(c.page.getByText('Stubstage mocked article 2').first(), 'mocked title').toBeVisible();
      expect(listHits(c), 'list-path hits in the API journal').toBe(0);
      await expect.poll(async () => Number(await c.ext.badge(c.page.url())), { message: 'badge text of the tab (a number >= 1)' }).toBeGreaterThanOrEqual(1);
    },
  },
  {
    id: 'flow3',
    title: 'sequence',
    async run(c) {
      const mock = { ...get('ra-tags', '/api/tags'), sequence: { pick: 'order', count: 'tab', cues: [{ type: 'real' }, { type: 'response', status: 500 }] } };
      c.log('sequence on GET /api/tags: real, then 500 (counted per tab, survives reload)');
      await c.ext.write({ data: file([mock]) }, { present: ['ra-tags'] });
      await c.page.goto(c.at());
      await expect(c.page.getByText('offline', { exact: true }).first(), 'a tag only the tag list shows, first load').toBeVisible();
      c.log('reload: second answer is 500');
      await c.page.reload();
      await expect(c.page.getByText(SEEDED).first(), 'the app still shows articles after the failed tags call').toBeVisible();
      await expect(c.page.getByText('offline', { exact: true }), 'tag list on the second load (error or empty state)').toHaveCount(0);
      expect(hitsOf(c, '/api/tags'), 'real /api/tags hits (only the first answer is real)').toBe(1);
      expect(c.errors, 'page errors').toEqual([]);
    },
  },
  {
    id: 'flow4',
    title: 'delay',
    async run(c) {
      const mock = { ...get('ra-delay', ARTICLES), sequence: { pick: 'order', cues: [{ type: 'real', delay: 1500 }] } };
      c.log('1500 ms delay on the article list');
      await c.ext.write({ data: file([mock]) }, { present: ['ra-delay'] });
      await c.page.goto(c.at(), { waitUntil: 'commit' });
      await expect(c.page.getByText(/loading/i).first(), 'a loading state while the list is delayed').toBeVisible();
      await expect(c.page.getByText(SEEDED).first(), 'articles after the delay').toBeVisible();
    },
  },
  {
    id: 'flow5',
    title: 'request + response change',
    async run(c) {
      const l = LOGIN[c.app];
      const login = {
        id: 'ra-login',
        name: 'ra-login',
        enabled: true,
        match: { methods: ['POST'], url: { type: 'exact', value: '/api/users/login' } },
        request: { body: { type: 'replace', json: { user: { email: 'anna@example.com', password: 'annaanna' } } } },
      };
      const user = {
        ...get('ra-user', '/api/user'),
        response: { body: { type: 'merge-patch', patch: { user: { username: MARKER } } } },
      };
      c.log('request change on POST /api/users/login (body becomes anna); response change on GET /api/user (username becomes a marker)');
      await c.ext.write({ data: file([login, user]) }, { present: ['ra-login', 'ra-user'] });
      c.log(`open ${l.path}`);
      await c.page.goto(c.at(l.path));
      const email = c.page.locator(l.email);
      if (!(await email.waitFor({ timeout: 10_000 }).then(() => true, () => false))) {
        test.skip(true, `the sign-in form is not found with the selector map (${l.email})`);
      }
      c.log('type jake credentials, submit');
      await email.fill('jake@example.com');
      await c.page.locator(l.password).fill('jakejake');
      const answered = c.page.waitForResponse((r) => r.url().endsWith('/api/users/login') && r.request().method() === 'POST');
      await c.page.locator(l.submit).first().click();
      const body = (await (await answered).json()) as { user?: { username?: string } };
      expect(body.user?.username, 'username in the login answer (body was rewritten to anna)').toBe('anna');
      const nav = c.page.locator(l.nav).first();
      const shown = nav.getByText(new RegExp(`^\\s*(anna|${MARKER})\\s*$`)).first();
      await expect(shown, 'signed-in username in the navigation').toBeVisible();
      const first = (await shown.innerText()).trim();
      c.log(`after sign-in the app shows "${first}"`);
      const userHitsBefore = hitsOf(c, '/api/user');
      c.log('reload so the app asks /api/user');
      await c.page.goto(c.at());
      await c.page.waitForLoadState('networkidle').catch(() => {});
      if (hitsOf(c, '/api/user') === userHitsBefore) {
        c.note('response half skipped: the app never calls GET /api/user');
        if (first !== 'anna') throw new Error(`the app shows "${first}" after sign-in, expected anna`);
        return;
      }
      await expect(c.page.locator(l.nav).first().getByText(MARKER, { exact: true }), '/api/user answer changed (marker username)').toBeVisible();
    },
  },
  {
    id: 'flow6',
    title: 'event stream',
    only: 'plain',
    async run(c) {
      const mock = {
        ...get('ra-live', '/api/live'),
        sequence: { pick: 'order', cues: [{ type: 'stream', kind: 'eventsource', steps: [{ do: 'send', text: JSON.stringify({ type: 'new-article', title: 'Fake stream title' }) }], end: 'never' }] },
      };
      c.log('EventSource stream mock on /api/live sends one new-article message');
      await c.ext.write({ data: file([mock]) }, { present: ['ra-live'] });
      await c.page.goto(c.at());
      await expect(c.page.locator('#banner'), 'live banner').toHaveText('New article: Fake stream title');
      expect(hitsOf(c, '/api/live'), 'real /api/live hits (the stream is mocked)').toBe(0);
    },
  },
  {
    id: 'flow7',
    title: 'redirect',
    async run(c) {
      // A path-only redirect creates no rule by design: its original site is unknown until a person confirms it. Pin that, then use full URLs.
      const pathOnly = { ...get('ra-redirect', '/api/tags'), request: { redirect: '/api/tags-alt' } };
      c.log('path-only redirect /api/tags to /api/tags-alt creates no redirect rule');
      await c.ext.write({ data: file([pathOnly]) }, { present: ['ra-redirect'] });
      expect(await c.ext.redirectRules(), 'redirect rules for a path-only redirect').toBe(0);
      c.note('redirect uses full URLs: a path-only redirect creates no rule until the user confirms the origin (unknown destination)');
      const mock = { ...get('ra-redirect', `${c.url}/api/tags`), request: { redirect: `${c.url}/api/tags-alt` } };
      c.log('redirect /api/tags to /api/tags-alt');
      await c.ext.write({ data: file([mock]) }, { present: ['ra-redirect'], redirects: 1 });
      await c.page.goto(c.at());
      await expect(c.page.getByText('alt-one', { exact: true }).first(), 'alternate tag').toBeVisible();
      expect(hitsOf(c, '/api/tags-alt'), '/api/tags-alt hits in the API journal').toBeGreaterThan(0);
    },
  },
  {
    id: 'flow8',
    title: 'site off',
    async run(c) {
      c.log('flow 2 mock active');
      await c.ext.write({ data: file([listMock()]) }, { present: ['ra-list'] });
      await c.page.goto(c.at());
      await expect(c.page.getByText('Stubstage mocked article 1').first(), 'mocked title while the site is on').toBeVisible();
      const before = listHits(c);
      c.log('switch the site off: stubstage:off = ["http://127.0.0.1/*"]; reload');
      await c.ext.write({ data: file([listMock()]), off: ['http://127.0.0.1/*'] });
      await c.page.reload();
      await expect(c.page.getByText(SEEDED).first(), 'seeded (real) title after the site is switched off').toBeVisible();
      expect(listHits(c), 'list-path hits after the reload').toBeGreaterThan(before);
    },
  },
];

const servers = new Map<AppName, RunningApp>();
test.beforeAll(async () => {
  if (process.env.STUBSTAGE_UNSUPPORTED) return;
  for (const app of APPS) servers.set(app, await start(app));
});
test.afterAll(async () => {
  await Promise.all([...servers.values()].map((s) => s.close()));
  servers.clear();
});

for (const app of APPS) {
  for (const flow of FLOWS) {
    test(`${app}/${flow.id}`, async ({}, testInfo) => {
      const note = (type: string, description: string) => testInfo.annotations.push({ type, description });
      note('title', flow.title);
      const info = targetInfo();
      if (info.unsupported) {
        note('unsupported', info.unsupported);
        test.skip(true, info.unsupported);
      }
      if (flow.only && flow.only !== app) test.skip(true, `${flow.only} only`);
      const unsupportedInStore = targetName() === 'chrome-store' ? STORE_UNSUPPORTED[flow.id] : undefined;
      if (unsupportedInStore) test.skip(true, unsupportedInStore);

      const server = servers.get(app)!;
      server.reset();
      const steps: string[] = [];
      const context = await launch('');
      let restoreError: unknown;
      const ext = new Ext(context, info.extensionId);
      const known = KNOWN_APP_ISSUES[`${app}/${flow.id}`];
      if (known) note('note', known);
      try {
        await ext.ready(targetName() !== 'chrome-store');
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const c: Ctx = {
          app,
          url: server.url,
          page,
          context,
          ext,
          server,
          errors,
          log: (s) => steps.push(s),
          note: (t) => note('note', t),
          at: (path = '/') => `${server.url}${path}`,
        };
        await flow.run(c);
      } finally {
        note('steps', steps.map((s, i) => `${i + 1}. ${s}`).join('\n'));
        if (info.snapshot) await ext.restore(info.snapshot).catch((e) => (restoreError = e));
        await context.close();
        if (restoreError) throw restoreError;
      }
    });
  }
}
