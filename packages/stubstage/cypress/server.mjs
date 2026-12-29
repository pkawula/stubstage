// The app the Cypress tests open, and the Playwright run they are compared with. It counts what reaches it.
import { createServer } from 'node:http';

/** All four request kinds, from the first script of the page. */
const FIRST = `<script>
window.native = /native code/.test(Function.prototype.toString.call(fetch));
window.out = { sse: [], ws: [] };
fetch('/api/fetch').then(async (r) => { out.fetch = await r.text(); });
const x = new XMLHttpRequest();
x.open('GET', '/api/xhr');
x.onload = () => { out.xhr = x.responseText; };
x.send();
const e = new EventSource('/sse');
e.onmessage = (m) => { out.sse.push(m.data); if (out.sse.length === 2) e.close(); };
const w = new WebSocket('ws://' + location.host + '/socket');
w.onmessage = (m) => { out.ws.push(m.data); if (m.data === 'welcome') w.send('ping'); };
</script>`;

/** The same requests one after another, so their order in the log is fixed. */
const STEPS = `<script>
(async () => {
  const out = [];
  const read = async (path) => { const r = await fetch(path); return [r.status, await r.text()]; };
  out.push(await read('/api/count'));
  out.push(await new Promise((done) => { const x = new XMLHttpRequest(); x.open('GET', '/api/xhr'); x.onload = () => done(x.responseText); x.send(); }));
  out.push(await new Promise((done) => { const got = []; const e = new EventSource('/sse'); e.onmessage = (m) => { got.push(m.data); if (got.length === 2) { e.close(); done(got); } }; }));
  out.push(await new Promise((done) => { const got = []; const w = new WebSocket('ws://' + location.host + '/socket'); w.onmessage = (m) => { got.push(m.data); if (m.data === 'welcome') w.send('ping'); else { w.close(); done(got); } }; }));
  out.push(await read('/api/scene'));
  out.push(await read('/real'));
  window.out = out;
})();
</script>`;

/** One more tab counter than a page may have: the last request is missed, and goes to the server. */
const LIMIT = `<script>
(async () => {
  let last;
  for (let i = 0; i <= 1000; i++) last = await (await fetch('/api/limit?k=' + i)).text();
  window.out = [last];
})();
</script>`;

const MANY = `<script>
Promise.all(Array.from({ length: 1005 }, (_, i) => fetch('/api/many?i=' + i))).then(() => { window.done = true; });
</script>`;

const page = (script, next) => `<!doctype html><html><head><meta charset="utf-8">${script}</head><body><a href="${next}">next</a></body></html>`;

const PAGES = {
  '/': page(FIRST, '/two'),
  '/two': page(FIRST, '/'),
  '/csp': page(FIRST, '/two'),
  // No <head> tag, and a script before the body.
  '/nohead': `<!doctype html>${FIRST}<body><p>no head</p></body>`,
  '/steps': page(STEPS, '/steps2'),
  '/steps2': page(STEPS, '/steps'),
  '/limit': page(LIMIT, '/'),
  '/many': page(MANY, '/'),
  '/blank': page('', '/'),
};

export function serve() {
  let hits = [];
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/__hits') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(hits));
    if (path === '/__reset') {
      hits = [];
      return res.end('');
    }
    if (PAGES[path]) {
      const policy = path === '/csp' ? { 'content-security-policy': "script-src 'self' 'unsafe-inline'" } : {};
      return res.writeHead(200, { 'content-type': 'text/html', ...policy }).end(PAGES[path]);
    }
    if (path !== '/favicon.ico') hits.push(path);
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('real');
  });
  server.on('upgrade', (req, socket) => {
    hits.push(req.url);
    socket.destroy();
  });
  return new Promise((done) => server.listen(0, 'localhost', () => done({ url: `http://localhost:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) })));
}
