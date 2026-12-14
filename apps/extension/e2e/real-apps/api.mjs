// In-memory RealWorld/Conduit API with fixed seed data, a request journal and an /api/live SSE stream.
// createApi() -> { handle(req, res) -> boolean, journal(), reset(), close() }. Throwaway test harness.

const T0 = Date.UTC(2024, 0, 1, 9, 0, 0);
const iso = (n) => new Date(T0 + n * 3_600_000).toISOString();

const SEED_USERS = [
  { username: 'jake', email: 'jake@example.com', password: 'jakejake', bio: 'I work at statefarm', image: '' },
  { username: 'anna', email: 'anna@example.com', password: 'annaanna', bio: 'Writes about tooling', image: '' },
  { username: 'ola', email: 'ola@example.com', password: 'olaolaola', bio: '', image: '' },
];
const TOPICS = [
  ['Mocking HTTP in the browser', ['mocking', 'http'], 'anna'],
  ['Why fixtures beat live backends', ['testing', 'mocking'], 'jake'],
  ['Server-sent events in practice', ['sse', 'http'], 'ola'],
  ['Reading a HAR file', ['har', 'debugging'], 'anna'],
  ['XMLHttpRequest is not dead', ['xhr', 'http'], 'jake'],
  ['Fetch interception tricks', ['fetch', 'mocking'], 'ola'],
  ['Deterministic test data', ['testing'], 'jake'],
  ['WebSockets and proxies', ['websocket', 'http'], 'anna'],
  ['Debugging flaky tests', ['testing', 'debugging'], 'ola'],
  ['Single page apps and deep links', ['spa'], 'jake'],
  ['Offline-first development', ['offline', 'testing'], 'anna'],
  ['Pagination edge cases', ['http'], 'ola'],
];
const slugify = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const LIVE_TITLES = ['Fresh: caching headers', 'Fresh: retries and backoff', 'Fresh: GraphQL mocks', 'Fresh: CORS explained', 'Fresh: auth tokens'];

function seed() {
  const users = SEED_USERS.map((u) => ({ ...u }));
  const articles = TOPICS.map(([title, tagList, author], i) => ({
    slug: slugify(title),
    title,
    description: `About ${title.toLowerCase()}.`,
    body: `${title}.\n\nSeeded article number ${i + 1}.`,
    tagList,
    createdAt: iso(-i * 5),
    updatedAt: iso(-i * 5),
    author,
    favoritedBy: i % 3 === 0 ? ['jake'] : [],
  }));
  const comments = articles.slice(0, 4).flatMap((a, i) => [
    { id: i * 10 + 1, slug: a.slug, body: 'Nice write-up.', author: 'ola', createdAt: iso(-i * 5 + 1), updatedAt: iso(-i * 5 + 1) },
    { id: i * 10 + 2, slug: a.slug, body: 'Thanks for sharing.', author: 'jake', createdAt: iso(-i * 5 + 2), updatedAt: iso(-i * 5 + 2) },
  ]);
  return { users, articles, comments, follows: [['jake', 'anna']], tokens: new Map() };
}

export function createApi() {
  let db = seed();
  let journal = [];
  const streams = new Set();

  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
    return true;
  };
  const fail = (res, status, errors) => send(res, status, { errors });
  const tokenOf = (u) => {
    const t = `tok.${u.username}`;
    db.tokens.set(t, u.username);
    return t;
  };
  const userBody = (u) => ({ user: { email: u.email, token: tokenOf(u), username: u.username, bio: u.bio, image: u.image } });
  const authUser = (req) => {
    const m = /^Token (.+)$/.exec(req.headers.authorization ?? '');
    const name = m && db.tokens.get(m[1]);
    return db.users.find((u) => u.username === name) ?? null;
  };
  const profile = (u, me) => ({
    username: u.username,
    bio: u.bio,
    image: u.image,
    following: !!me && db.follows.some(([a, b]) => a === me.username && b === u.username),
  });
  const shape = (a, me) => ({
    slug: a.slug,
    title: a.title,
    description: a.description,
    body: a.body,
    tagList: a.tagList,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    favorited: !!me && a.favoritedBy.includes(me.username),
    favoritesCount: a.favoritedBy.length,
    author: profile(db.users.find((u) => u.username === a.author), me),
  });
  const readJson = (req) =>
    new Promise((resolve) => {
      let s = '';
      req.on('data', (c) => (s += c));
      req.on('end', () => {
        try {
          resolve(JSON.parse(s || '{}'));
        } catch {
          resolve({});
        }
      });
    });
  const page = (list, q, me) => {
    const offset = Math.max(0, Number(q.get('offset')) || 0);
    const limit = q.has('limit') ? Math.max(0, Number(q.get('limit')) || 0) : 20;
    return { articles: list.slice(offset, offset + limit).map((a) => shape(a, me)), articlesCount: list.length };
  };

  function live(req, res) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    let n = 0;
    const notice = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    notice({ type: 'connected' });
    const timer = setInterval(() => {
      const title = LIVE_TITLES[n % LIVE_TITLES.length];
      notice({ type: 'new-article', n: n + 1, title, slug: slugify(title) });
      n++;
    }, 3000);
    const stream = { res, timer };
    streams.add(stream);
    const drop = () => {
      clearInterval(timer);
      streams.delete(stream);
    };
    req.on('close', drop);
    res.on('close', drop);
    return true;
  }

  async function route(req, res, url) {
    const q = url.searchParams;
    const parts = url.pathname.split('/').slice(2).map(decodeURIComponent); // after /api
    const method = req.method;
    const me = authUser(req);
    const [a, b, c] = parts;

    if (a === 'live' && method === 'GET') return live(req, res);
    if (a === 'tags' && method === 'GET') return send(res, 200, { tags: [...new Set(db.articles.flatMap((x) => x.tagList))].sort() });

    if (a === 'tags-alt' && method === 'GET') return send(res, 200, { tags: ['alt-one', 'alt-two'] });

    if (a === 'articles' && !b && method === 'GET') {
      let list = db.articles;
      if (q.get('tag')) list = list.filter((x) => x.tagList.includes(q.get('tag')));
      if (q.get('author')) list = list.filter((x) => x.author === q.get('author'));
      if (q.get('favorited')) list = list.filter((x) => x.favoritedBy.includes(q.get('favorited')));
      return send(res, 200, page(list, q, me));
    }
    if (a === 'articles' && b === 'feed' && method === 'GET') {
      if (!me) return fail(res, 401, { token: ['is missing'] });
      const followed = db.follows.filter(([f]) => f === me.username).map(([, t]) => t);
      return send(res, 200, page(db.articles.filter((x) => followed.includes(x.author)), q, me));
    }
    if (a === 'articles' && b && !c && method === 'GET') {
      const art = db.articles.find((x) => x.slug === b);
      return art ? send(res, 200, { article: shape(art, me) }) : fail(res, 404, { article: ['not found'] });
    }
    if (a === 'articles' && b && c === 'comments' && method === 'GET') {
      if (!db.articles.some((x) => x.slug === b)) return fail(res, 404, { article: ['not found'] });
      const comments = db.comments
        .filter((x) => x.slug === b)
        .map((x) => ({ id: x.id, body: x.body, createdAt: x.createdAt, updatedAt: x.updatedAt, author: profile(db.users.find((u) => u.username === x.author), me) }));
      return send(res, 200, { comments });
    }
    if (a === 'profiles' && b && !c && method === 'GET') {
      const u = db.users.find((x) => x.username === b);
      return u ? send(res, 200, { profile: profile(u, me) }) : fail(res, 404, { profile: ['not found'] });
    }
    if (a === 'users' && b === 'login' && method === 'POST') {
      const { user = {} } = await readJson(req);
      const u = db.users.find((x) => x.email === user.email && x.password === user.password);
      return u ? send(res, 200, userBody(u)) : fail(res, 422, { 'email or password': ['is invalid'] });
    }
    if (a === 'users' && !b && method === 'POST') {
      const { user = {} } = await readJson(req);
      const errors = {};
      if (!user.username) errors.username = ["can't be blank"];
      else if (db.users.some((x) => x.username === user.username)) errors.username = ['has already been taken'];
      if (!user.email) errors.email = ["can't be blank"];
      else if (db.users.some((x) => x.email === user.email)) errors.email = ['has already been taken'];
      if (!user.password) errors.password = ["can't be blank"];
      if (Object.keys(errors).length) return fail(res, 422, errors);
      const u = { username: user.username, email: user.email, password: user.password, bio: '', image: '' };
      db.users.push(u);
      return send(res, 201, userBody(u));
    }
    if (a === 'user' && !b && (method === 'GET' || method === 'PUT')) {
      if (!me) return fail(res, 401, { token: ['is missing'] });
      if (method === 'PUT') {
        const { user = {} } = await readJson(req);
        for (const k of ['email', 'username', 'bio', 'image', 'password']) if (typeof user[k] === 'string' && (user[k] || k === 'bio' || k === 'image')) me[k] = user[k];
      }
      return send(res, 200, userBody(me));
    }
    return fail(res, 404, { api: ['not found'] });
  }

  return {
    /** Handles /api/*, /__journal and /__reset. Returns false when the request is not for the API. */
    handle(req, res) {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/__journal' && req.method === 'GET') return send(res, 200, journal);
      if (url.pathname === '/__reset' && req.method === 'POST') {
        this.reset();
        return send(res, 200, { ok: true });
      }
      if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return false;
      journal.push({ method: req.method, path: url.pathname + url.search, time: new Date().toISOString() });
      route(req, res, url).catch(() => {
        if (!res.headersSent) fail(res, 500, { server: ['error'] });
        else res.end();
      });
      return true;
    },
    journal: () => journal.map((j) => ({ ...j })),
    reset() {
      db = seed();
      journal = [];
    },
    /** Ends every open /api/live stream and stops its timer. */
    close() {
      for (const s of [...streams]) {
        clearInterval(s.timer);
        s.res.end();
        streams.delete(s);
      }
    },
  };
}
