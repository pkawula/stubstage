import type { BrowserContext, Page } from '@playwright/test';
import { encode } from '@stubstage/core';
import type { Stage, StubstageOptions } from '../types/playwright.cjs';
import { createTabCounters } from './counters';
import { loadStage } from './load';
import { createLogStore } from './log-store';
import { headerLimits, installNetwork, networkMocks } from './network';

/** The name the page script reports under. */
export const BINDING = '__stubstageRunner';
/** Set on a target that has a stage. A registered symbol, so the ESM and CommonJS copies of this package see each other's. */
const TAKEN = Symbol.for('stubstage.runner');

type Marked = { [TAKEN]?: boolean };
const taken = (target: object) => (target as Marked)[TAKEN] === true;
const mark = (target: object, value: boolean) => void ((target as Marked)[TAKEN] = value);

/** `pageScript` is the built page engine (`page.ts`), which reads `__STUBSTAGE_CONFIG__`. */
export function createStubstage(pageScript: string, version: string) {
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
      const { file, mocks, warnings } = await loadStage(options.file, options.scene);
      const log = createLogStore();
      const tick = createTabCounters();
      const counted = new Set(mocks.filter((m) => m.sequence?.count === 'tab').map((m) => m.id));
      await target.exposeBinding(BINDING, (source, kind: unknown, ...args: unknown[]) => {
        // Page code can call this with anything: nothing here may throw into the test process.
        if (kind === 'log') log.add(source.page, args[0], args[1], args[2]);
        else if (kind === 'tick') {
          const [mockId, key] = args;
          if (typeof mockId === 'string' && counted.has(mockId) && typeof key === 'string') return tick(source.page, mockId, key);
        }
        return null;
      });
      const changed = networkMocks(file);
      if (changed.length > 0) {
        const works = await installNetwork(target, file, (line) => void (warnings.includes(line) || warnings.push(line)));
        const missing = 'its redirect, query and header changes are not applied, they need a Chromium browser that Playwright controls';
        warnings.push(...changed.flatMap((m) => (works ? headerLimits(m) : [`Mock "${m.name}": ${missing}`])));
      }
      const config = JSON.stringify({ binding: BINDING, mocks: encode(mocks) });
      await target.addInitScript({ content: `(function (__STUBSTAGE_CONFIG__) {\n${pageScript}\n})(${config});` });
      return {
        warnings,
        log: async () => log.export(file, { version, page: page && /^https?:/.test(page.url()) ? page.url() : undefined }),
      };
    } catch (e) {
      mark(target, false);
      throw e;
    }
  };
}
