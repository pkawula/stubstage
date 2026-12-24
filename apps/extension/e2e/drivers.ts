import { mkdirSync, writeFileSync } from 'node:fs';
import { buildLogExport, type LogExportEntry, type MockDef } from '@stubstage/core';
import { hasNetworkChange, networkReasons, offSiteOf, sensitiveHeadersOf } from '@stubstage/core/format';
import type { BrowserContext, Page, TestInfo, Worker } from '@playwright/test';
import { chromium } from '@playwright/test';
import { stubstage, type Stage } from 'stubstage/playwright';
import { expect, file, launch, registered, seed, stored, type MockData } from './fixtures';

// The two ways to run one shared case: the extension (mocks seeded in its storage) and the headless runner (a mock file).

export type Mode = 'extension' | 'headless';

export interface Driver {
  context: BrowserContext;
  /** Sets the mocks. Once, before the first page. */
  load(mocks: MockData[], scenes?: unknown[]): Promise<void>;
  /** The log entries of this page, once there are `count` of them. */
  log(page: Page, count: number): Promise<LogExportEntry[]>;
  close(): Promise<void>;
}

async function extensionDriver(): Promise<Driver> {
  const context = await launch('');
  const worker: Worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await expect.poll(() => registered(worker)).toBe(2);
  await expect.poll(() => worker.evaluate(async () => 'stubstage:live' in (await chrome.storage.local.get()))).toBe(true);
  return {
    context,
    async load(mocks, scenes = []) {
      const defs = mocks as unknown as MockDef[];
      // Every destination on another site is confirmed first (gh-55), as a user does in the panel.
      const confirmed = defs.flatMap((m) => [offSiteOf(m)?.key, sensitiveHeadersOf(m)?.key].flatMap((k) => (k === undefined ? [] : [`${m.id}|${k}`])));
      await worker.evaluate((c) => chrome.storage.local.set({ 'stubstage:confirmed': c }), confirmed);
      await seed(worker, file(mocks, scenes));
      if (!defs.some((m) => m.enabled && hasNetworkChange(m) && networkReasons(m).length === 0)) return;
      // Chrome has all rules of a file at once.
      await expect.poll(() => worker.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length)).toBeGreaterThan(0);
    },
    async log(page, count) {
      const tab = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)!.id!, page.url());
      const record = () => worker.evaluate(async (k) => (await chrome.storage.session.get(k))[k] as { seen: number; dropped: number; entries: never[] } | undefined, `stubstage:log:${tab}`);
      // Notes come after their entry, so wait for two reads that agree.
      let last = '';
      await expect
        .poll(async () => {
          const now = JSON.stringify(await record());
          const same = now === last;
          last = now;
          return same ? JSON.parse(now).entries.length : -1;
        }, { intervals: [300] })
        .toBe(count);
      const got = (await record())!;
      // As the panel builds an export: the kept entries and the saved file (for the scenes).
      return buildLogExport({ ...got, file: (await stored(worker)) as never, now: Date.now(), source: { tool: 'extension', version: '0' } }).entries;
    },
    close: () => context.close(),
  };
}

async function headlessDriver(info: TestInfo): Promise<Driver> {
  const browser = await chromium.launch();
  const context = await browser.newContext();
  let stage: Stage | undefined;
  return {
    context,
    async load(mocks, scenes = []) {
      mkdirSync(info.outputPath(), { recursive: true });
      const path = info.outputPath('mocks.stubstage.json');
      writeFileSync(path, JSON.stringify(file(mocks, scenes)));
      stage = await stubstage(context, { file: path });
    },
    async log(_page, count) {
      let last = '';
      await expect
        .poll(async () => {
          const entries = (await stage!.log()).entries;
          const now = JSON.stringify(entries);
          const same = now === last;
          last = now;
          return same ? entries.length : -1;
        }, { intervals: [300] })
        .toBe(count);
      return (await stage!.log()).entries;
    },
    close: () => browser.close(),
  };
}

export const openDriver = (mode: Mode, info: TestInfo): Promise<Driver> => (mode === 'extension' ? extensionDriver() : headlessDriver(info));
