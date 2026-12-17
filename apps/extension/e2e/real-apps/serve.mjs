// Serves one real test app (static build + SPA fallback) and the local Conduit API on 127.0.0.1.
// CLI: `node serve.mjs <vue|angular|react|plain>`. Tests: `const s = await start('vue'); ... await s.close()`.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi } from './api.mjs';
import { APP_NAMES, PLAIN_DIR, appDir, readLock } from './prepare.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

function webRoot(name) {
  if (!APP_NAMES.includes(name)) throw new Error(`unknown app "${name}" (valid: ${APP_NAMES.join(', ')})`);
  if (name === 'plain') return PLAIN_DIR;
  const apps = readLock();
  const root = join(appDir(name, apps), apps[name].outputDir);
  if (!existsSync(join(root, 'index.html'))) throw new Error(`${name} is not prepared: run prepare.mjs first`);
  return root;
}

export async function start(name) {
  const root = resolve(webRoot(name));
  const api = createApi();
  const server = createServer((req, res) => {
    if (api.handle(req, res)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    let file = normalize(join(root, pathname));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (extname(pathname)) {
        res.writeHead(404).end('not found');
        return;
      }
      file = join(root, 'index.html'); // SPA fallback
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : readFileSync(file));
  });
  await new Promise((ok, bad) => {
    server.once('error', bad);
    server.listen(0, '127.0.0.1', ok);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    journal: () => api.journal(),
    reset: () => api.reset(),
    close() {
      api.close();
      return new Promise((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      });
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const s = await start(process.argv[2] ?? '');
    console.log(s.url);
    const stop = () => s.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (e) {
    console.error(`real-apps: ${e.message}`);
    process.exit(1);
  }
}
