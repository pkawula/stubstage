import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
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

/** The holder of a lock touches it this often; a lock not touched for `STALE` is left over, whoever has its process id now. */
const BEAT = 1000;
const STALE = 5000;

const age = async (file: string) => Date.now() - ((await stat(file).catch(() => undefined))?.mtimeMs ?? Date.now());

async function leftOver(file: string): Promise<boolean> {
  // An empty file is being written; one that stays empty is left over.
  const pid = Number(await readFile(file, 'utf8').catch(() => ''));
  return (pid > 0 && !alive(pid)) || (await age(file)) > STALE;
}

/** Removes a left over lock. One at a time, and looked at again: else the lock another one has just taken could go. */
async function takeOver(file: string): Promise<void> {
  const guard = `${file}.break`;
  try {
    await writeFile(guard, '', { flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    if ((await age(guard)) > STALE) await rm(guard, { force: true });
    return;
  }
  try {
    if (await leftOver(file)) await rm(file, { force: true });
  } finally {
    await rm(guard, { force: true });
  }
}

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
    if (await leftOver(file)) await takeOver(file);
    if (Date.now() > until) throw inUse(name);
    await new Promise((done) => setTimeout(done, 100));
  }
  const beat = setInterval(() => void utimes(file, new Date(), new Date()).catch(() => {}), BEAT);
  try {
    return await work();
  } finally {
    clearInterval(beat);
    await rm(file, { force: true });
  }
}

export interface Browser {
  /** True while the browser is open. */
  open(): boolean;
  /** The stage of the open browser, or of the last one (for its log). */
  stage(): Session | undefined;
  /** The warnings for what the open browser plays now. */
  warnings(): string[];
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
  let playing: MockFile;
  return {
    open: () => running !== undefined,
    stage: () => session,
    warnings: () => [...new Set([...warningsFor(playing), ...session!.failures])],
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
          session = await install(context, { file, mocks: pageMocks(file), warnings: [] }, { live: true, nextOrder: () => ++order });
          playing = file;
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
        playing = file;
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
