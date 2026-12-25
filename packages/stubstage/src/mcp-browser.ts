import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pageMocks, type MockFile } from '@stubstage/core/format';
import { CliError } from './cli-error';
import type { createInstaller, Session } from './install';
import { warningsFor } from './mcp-file';
import { CLOSE, launch, playwright } from './open';

// The browser of the MCP server: Chromium with the mocks, joinable by a fixed name.

/** Where Playwright keeps the browsers that can be joined by name, one file each. */
function registry(): string {
  const env = process.env;
  if (env['PWTEST_SERVER_REGISTRY']) return env['PWTEST_SERVER_REGISTRY'];
  const cache =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Caches')
      : process.platform === 'win32'
        ? env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local')
        : env['XDG_CACHE_HOME'] || join(homedir(), '.cache');
  return join(cache, 'ms-playwright', 'b');
}

const answers = (endpoint: string) =>
  new Promise<boolean>((done) => {
    const url = /^wss?:/.test(endpoint) ? new URL(endpoint) : undefined;
    const socket = url ? createConnection(Number(url.port), url.hostname) : createConnection(endpoint);
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => done(false));
  });

/** A live browser has the name. Playwright itself takes a name twice. */
async function taken(name: string): Promise<boolean> {
  const dir = registry();
  for (const entry of await readdir(dir).catch(() => [])) {
    try {
      const got = JSON.parse(await readFile(join(dir, entry), 'utf8')) as { title?: unknown; endpoint?: unknown };
      if (got.title === name && typeof got.endpoint === 'string' && (await answers(got.endpoint))) return true;
    } catch {
      // gone, or not one of its files
    }
  }
  return false;
}

const inUse = (name: string) =>
  new CliError(3, 'NAME_IN_USE', `A browser named "${name}" is already open. Pass another --name to stubstage mcp, and the same one to Playwright MCP in --endpoint.`);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Only one server at a time may look up a name and take it. The lock of a server that was killed is taken over. */
async function locked<T>(name: string, work: () => Promise<T>): Promise<T> {
  const file = join(dirname(registry()), `stubstage-${name}.lock`);
  await mkdir(dirname(file), { recursive: true });
  const until = Date.now() + 30_000;
  for (;;) {
    try {
      await writeFile(file, String(process.pid), { flag: 'wx' });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const pid = Number(await readFile(file, 'utf8').catch(() => ''));
    // An empty file is being written; one that stays empty is left over.
    const stale = pid ? !alive(pid) : Date.now() - ((await stat(file).catch(() => undefined))?.mtimeMs ?? Date.now()) > 5000;
    if (stale) await rm(file, { force: true });
    else if (Date.now() > until) throw inUse(name);
    else await new Promise((done) => setTimeout(done, 100));
  }
  try {
    return await work();
  } finally {
    await rm(file, { force: true });
  }
}

export interface Browser {
  /** True while the browser is open. */
  open(): boolean;
  /** The stage of the open browser, or of the last one (for its log). */
  stage(): Session | undefined;
  /** Opens a browser with the file's mocks, when none is open. */
  start(file: MockFile): Promise<boolean>;
  /** Gives the open browser another file. False when there is none, or it went away. */
  update(file: MockFile): Promise<boolean>;
  close(): Promise<void>;
}

export function createBrowser(name: string, headed: boolean, install: ReturnType<typeof createInstaller>): Browser {
  let session: Session | undefined;
  let running: { close(): Promise<void> } | undefined;
  let closing = Promise.resolve();
  let order = 0;
  return {
    open: () => running !== undefined,
    stage: () => session,
    async start(file) {
      if (running) return false;
      await closing;
      await playwright('open_browser');
      await locked(name, async () => {
        if (await taken(name)) throw inUse(name);
        const { context, remove } = await launch(headed, 'open_browser');
        let over = false;
        const gone = () => {
          if (over) return closing;
          over = true;
          running = undefined;
          closing = (async () => {
            let limit: NodeJS.Timeout | undefined;
            const hung = await Promise.race([context.close().then(() => false, () => false), new Promise<boolean>((done) => (limit = setTimeout(done, CLOSE, true)))]);
            clearTimeout(limit);
            // Takes the socket away; a browser that closed by itself may have done so already.
            await Promise.race([context.browser()?.unbind().catch(() => {}), new Promise((done) => setTimeout(done, hung ? CLOSE : 2000).unref())]);
            await remove();
          })();
          return closing;
        };
        try {
          context.on('close', () => void gone());
          session = await install(context, { file, mocks: pageMocks(file), warnings: warningsFor(file) }, { live: true, nextOrder: () => ++order });
          // A headed browser with no tab left is one the user has closed.
          const watch = (page: (typeof context)['pages'] extends () => (infer P)[] ? P : never) =>
            void page.on('close', () => void (headed && context.pages().length === 0 && gone()));
          context.on('page', watch);
          if (context.pages().length === 0) await context.newPage();
          context.pages().forEach(watch);
          await context.browser()!.bind(name);
          running = { close: gone };
          if (over) running = undefined;
        } catch (e) {
          await gone();
          throw e;
        }
      });
      return true;
    },
    async update(file) {
      if (!running) return false;
      try {
        await session!.update(file);
        return true;
      } catch (e) {
        // A browser that went away meanwhile has nothing to change.
        if (!running) return false;
        throw e;
      }
    },
    async close() {
      await running?.close();
      await closing;
    },
  };
}
