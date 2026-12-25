import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { BrowserContext, Frame, Page } from '@playwright/test';
import { encode, forOrigin, type MockDef } from '@stubstage/core';
import { pageMocks, type MockFile } from '@stubstage/core/format';
import type { Stage, StubstageOptions } from '../types/playwright.cjs';
import { createTabCounters } from './counters';
import { loadStage, type Loaded } from './load';
import { createLogStore } from './log-store';
import { headerLimits, installNetwork, networkMocks, type Network } from './network';

/** The name the page script reports under. */
export const BINDING = '__stubstageRunner';
/** Set on a target that has a stage. A registered symbol, so the ESM and CommonJS copies of this package see each other's. */
const TAKEN = Symbol.for('stubstage.runner');
/** How long a change may wait for the browser. What does not answer in time (a dialog is open) gets it later, and so do documents that other tabs load meanwhile: Playwright adds start scripts tab by tab. */
const PUSH = 5000;

type Marked = { [TAKEN]?: boolean };
const taken = (target: object) => (target as Marked)[TAKEN] === true;
const mark = (target: object, value: boolean) => void ((target as Marked)[TAKEN] = value);

const MISSING = 'its redirect, query and header changes are not applied, they need a Chromium browser that Playwright controls';

/** The origin a document wants mocks for. Runs in the page; `window[key]` is `push` of page.ts. */
const asked = (key: string): string | undefined => (window as unknown as Record<string, (() => string) | undefined>)[key]?.();

/** Hands new mocks to one document, if it still has the origin they were cut for. Runs in the page. */
function give([key, origin, rev, mocks]: [string, string, number, string]): void {
  const push = (window as unknown as Record<string, ((rev?: number, mocks?: string) => string) | undefined>)[key];
  if (push?.() === origin) push(rev, mocks);
}

export interface Session extends Stage {
  store: ReturnType<typeof createLogStore>;
  /** Only with `live`: plays this file from the next request of every open document, and in every later one. */
  update(file: MockFile): Promise<void>;
  /** What went wrong while the mocks played: unlike the warnings of the file, these stay when it changes. */
  failures: string[];
}

export interface InstallOptions {
  /** The mocks can be changed later (the MCP server). */
  live?: boolean;
  /** Numbers log entries across stages. */
  nextOrder?: () => number;
}

/** Puts a loaded file on a target. `pageScript` is the built page engine (`page.ts`), which reads `__STUBSTAGE_CONFIG__`. */
export function createInstaller(pageScript: string, version: string) {
  return async function install(target: Page | BrowserContext, { file, mocks, warnings: skipped }: Loaded, { live = false, nextOrder }: InstallOptions = {}): Promise<Session> {
    const page = typeof (target as Partial<Page>)?.context === 'function' ? (target as Page) : undefined;
    const context = page ? page.context() : (target as BrowserContext);
    const warnings = [...skipped];
    const failures: string[] = [];
    const warn = (line: string) => {
      if (failures.includes(line)) return;
      failures.push(line);
      warnings.push(line);
    };
    const log = createLogStore(nextOrder);
    const tick = createTabCounters();
    let current = file;
    let playing: MockDef[] = mocks;
    let rev = 0;
    const key = live ? `__stubstage_${randomBytes(12).toString('hex')}` : undefined;
    /** The mocks with a tab counter, each with what it is like now. */
    let counted = new Map<string, string>();
    const count = () => (counted = new Map(playing.filter((m) => m.sequence?.count === 'tab').map((m) => [m.id, live ? JSON.stringify(m) : ''])));
    count();
    /** Gives one open document the mocks of its origin, and no others. */
    const deliver = async (frame: Frame) => {
      // A frame that never loaded (`loading=lazy`) answers nothing; it gets them from the init script.
      if (!key || frame.url() === '') return;
      // A frame that is gone or loading anew gets them from the init script too.
      const origin = await frame.evaluate(asked, key).catch(() => undefined);
      if (!origin || !/^https?:/.test(origin)) return;
      await frame.evaluate(give, [key, origin, rev, encode(forOrigin(playing, origin))] as [string, string, number, string]).catch(() => {});
    };
    await target.exposeBinding(BINDING, (source, kind: unknown, ...args: unknown[]) => {
      // Page code can call this with anything: nothing here may throw into the test process.
      if (kind === 'log') log.add(source.page, args[0], args[1], args[2]);
      else if (kind === 'tick') {
        const [mockId, tab] = args;
        if (typeof mockId === 'string' && typeof tab === 'string' && counted.has(mockId)) return tick(source.page, mockId, tab, counted.get(mockId));
      } else if (kind === 'hello' && live) {
        // A document that started while the mocks were being changed. Nothing is answered here: the page could be asking.
        const [seen] = args;
        if (typeof seen === 'number' && Number.isInteger(seen) && seen >= 0 && seen < rev) void deliver(source.frame);
      }
      return null;
    });
    let network: Network | undefined;
    const changeNetwork = async (next: MockFile) => {
      const changed = networkMocks(next);
      if (network) network.update(next);
      // Only when needed: without it no request is held back. With a file that can change it is needed from the start:
      // Chrome holds back no request of a document loaded before.
      else if (changed.length > 0 || live) network = await installNetwork(target, next, warn, live);
      // With a file that can change, the caller reads these from the file as it is (`warningsFor`).
      if (!live) warnings.push(...changed.flatMap((m) => (network ? headerLimits(m) : [`Mock "${m.name}": ${MISSING}`])));
    };
    await changeNetwork(file);
    /** The init script with the mocks as they are now. */
    const script = () => {
      const config = JSON.stringify({ binding: BINDING, mocks: encode(playing), live: key ? { key, rev } : undefined });
      return { content: `(function (__STUBSTAGE_CONFIG__) {\n${pageScript}\n})(${config});` };
    };
    let installed = await target.addInitScript(script());
    /** The swaps of the init script, one after another, also when one takes longer than its change. */
    let swaps: Promise<unknown> = Promise.resolve();
    const swap = () => {
      const mine = rev;
      const done = swaps.then(async () => {
        // A later change brings newer mocks.
        if (mine !== rev) return;
        const added = await target.addInitScript(script());
        const old = installed;
        installed = added;
        await old.dispose();
      });
      swaps = done.catch(() => {});
      return done;
    };

    return {
      warnings,
      store: log,
      failures,
      log: async () => log.export(current, { version, page: page && /^https?:/.test(page.url()) ? page.url() : undefined }),
      async update(next) {
        if (!key) throw new Error('stubstage: this stage cannot change its mocks');
        const before = new Map(playing.map((m) => [m.id, m]));
        const written = new Map(current.mocks.map((m) => [m.id, m]));
        const now = new Map(next.mocks.map((m) => [m.id, m]));
        const version = rev + 1;
        // An unchanged mock stays the same text, so the page keeps its counters. `since` makes every other one a new mock,
        // also one that only changed in what the page does not get, or was off for a while.
        playing = pageMocks(next).map((m) => (before.has(m.id) && isDeepStrictEqual(written.get(m.id), now.get(m.id)) ? before.get(m.id)! : { ...m, since: version }));
        current = next;
        rev = version;
        count();
        await changeNetwork(next);
        // Both at once: a document that starts before the script is swapped asks with `hello`.
        const work = Promise.all([swap(), ...context.pages().flatMap((p) => p.frames()).map(deliver)]);
        work.catch(() => {});
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([work, new Promise<void>((done) => (timer = setTimeout(done, PUSH)))]).finally(() => clearTimeout(timer));
      },
    };
  };
}

export function createStubstage(pageScript: string, version: string) {
  const install = createInstaller(pageScript, version);
  return async function stubstage(target: Page | BrowserContext, options: StubstageOptions): Promise<Stage> {
    const page = typeof (target as Partial<Page>)?.context === 'function' ? (target as Page) : undefined;
    if (!page && typeof (target as Partial<BrowserContext>)?.pages !== 'function') throw new TypeError('stubstage: the target must be a Playwright Page or a BrowserContext');
    const others = page ? [page.context()] : (target as BrowserContext).pages();
    if (taken(target) || others.some(taken)) {
      throw new Error('stubstage: this target (or a page or context it belongs to) already has a stage. The first one stays in place.');
    }
    // Claimed before the first wait, so a second call made at the same time is refused too.
    mark(target, true);
    try {
      const { warnings, log } = await install(target, await loadStage(options.file, options.scene));
      return { warnings, log };
    } catch (e) {
      mark(target, false);
      throw e;
    }
  };
}
