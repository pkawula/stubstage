import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { BrowserContext, Page } from '@playwright/test';
import { encode, type MockDef } from '@stubstage/core';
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
/** How long one open document may take to get new mocks. One that does not answer (a dialog is open) gets them later. */
const PUSH = 5000;

type Marked = { [TAKEN]?: boolean };
const taken = (target: object) => (target as Marked)[TAKEN] === true;
const mark = (target: object, value: boolean) => void ((target as Marked)[TAKEN] = value);

const MISSING = 'its redirect, query and header changes are not applied, they need a Chromium browser that Playwright controls';

/** Hands new mocks to one document. Runs in the page, also before the page script: whichever comes first makes the slot. */
function give([key, rev, mocks]: [string, number, string]): void {
  type Slot = { rev: number; mocks: string; apply?: () => void };
  let slot = (window as unknown as Record<string, Slot | undefined>)[key];
  if (!slot) Object.defineProperty(window, key, { value: (slot = { rev: 0, mocks: '' }) });
  if (rev <= slot.rev) return;
  slot.rev = rev;
  slot.mocks = mocks;
  slot.apply?.();
}

export interface Session extends Stage {
  store: ReturnType<typeof createLogStore>;
  /** Only with `live`: plays this file from the next request of every open document, and in every later one. */
  update(file: MockFile): Promise<void>;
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
    const warn = (line: string) => void (warnings.includes(line) || warnings.push(line));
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
    await target.exposeBinding(BINDING, (source, kind: unknown, ...args: unknown[]) => {
      // Page code can call this with anything: nothing here may throw into the test process.
      if (kind === 'log') log.add(source.page, args[0], args[1], args[2]);
      else if (kind === 'tick') {
        const [mockId, tab] = args;
        if (typeof mockId === 'string' && typeof tab === 'string' && counted.has(mockId)) return tick(source.page, mockId, tab, counted.get(mockId));
      } else if (kind === 'hello' && live) {
        // A document that started while the mocks were being changed.
        if (typeof args[0] === 'number' && args[0] < rev) return { rev, mocks: encode(playing) };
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
      for (const line of changed.flatMap((m) => (network ? headerLimits(m) : [`Mock "${m.name}": ${MISSING}`]))) warn(line);
    };
    await changeNetwork(file);
    const config = JSON.stringify({ binding: BINDING, mocks: encode(mocks), live: key });
    await target.addInitScript({ content: `(function (__STUBSTAGE_CONFIG__) {\n${pageScript}\n})(${config});` });
    let latest: { dispose(): Promise<void> } | undefined;

    return {
      warnings,
      store: log,
      log: async () => log.export(current, { version, page: page && /^https?:/.test(page.url()) ? page.url() : undefined }),
      async update(next) {
        if (!key) throw new Error('stubstage: this stage cannot change its mocks');
        const before = new Map(playing.map((m) => [m.id, m]));
        // A mock with the same content stays the same text, so the page keeps its counters.
        playing = pageMocks(next).map((m) => (isDeepStrictEqual(before.get(m.id), m) ? before.get(m.id)! : m));
        current = next;
        count();
        await changeNetwork(next);
        const args: [string, number, string] = [key, ++rev, encode(playing)];
        // For later documents first, then for the open ones.
        const added = await context.addInitScript(give, args);
        await latest?.dispose();
        latest = added;
        const frames = context.pages().flatMap((p) => p.frames());
        await Promise.all(
          frames.map(async (frame) => {
            let timer: NodeJS.Timeout | undefined;
            // A frame that is gone or loading anew gets them from the init script.
            await Promise.race([frame.evaluate(give, args).catch(() => {}), new Promise<void>((done) => (timer = setTimeout(done, PUSH)))]);
            clearTimeout(timer);
          }),
        );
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
