// Helpers for test:real-apps: the extension seen through its options page (works for every target, store build too).
import type { BrowserContext, Page } from '@playwright/test';
import { DATA_KEY } from '../fixtures';
import { STORE_ID, targetName } from './targets';

export const LIVE_KEY = 'stubstage:live';
export const OFF_KEY = 'stubstage:off';

/** What global-setup found out about the target (JSON in env STUBSTAGE_TARGET_INFO). */
export interface TargetInfo {
  target: string;
  browser: string;
  extensionId: string;
  extensionName: string;
  extensionVersion: string;
  /** Set when the browser did not load the unpacked build. */
  unsupported?: string;
  /** chrome-store: stubstage:data and stubstage:off as found before the run (undefined = key absent). */
  snapshot?: { data?: unknown; off?: unknown };
}
export const targetInfo = (): TargetInfo => JSON.parse(process.env.STUBSTAGE_TARGET_INFO ?? 'null') ?? { target: targetName(), browser: '', extensionId: STORE_ID, extensionName: '', extensionVersion: '' };

export const optionsUrl = (id: string) => `chrome-extension://${id}/options.html`;

export class Ext {
  private options: Page | undefined;
  constructor(private context: BrowserContext, readonly id: string) {}

  /** The options page: every storage and tab call goes through it, never through the worker (it may be idle). */
  async page(): Promise<Page> {
    if (this.options && !this.options.isClosed()) return this.options;
    const page = await this.context.newPage();
    await page.goto(optionsUrl(this.id));
    await page.waitForFunction(() => typeof chrome !== 'undefined' && !!chrome.storage?.local);
    this.options = page;
    return page;
  }

  /** Waits for the extension's start-up work: page copy made (and, on unpacked builds, both content scripts registered). */
  async ready(unpacked: boolean) {
    const page = await this.page();
    await page.waitForFunction(async ([key, unpackedBuild]) => {
      if (!(key as string in (await chrome.storage.local.get(key as string)))) return false;
      return !unpackedBuild || (await chrome.scripting.getRegisteredContentScripts()).length === 2;
    }, [LIVE_KEY, unpacked] as const, { timeout: 30_000 });
  }

  async read(): Promise<{ data: unknown; off: unknown }> {
    const page = await this.page();
    return page.evaluate(async ([d, o]) => {
      const got = await chrome.storage.local.get([d!, o!]);
      return { data: got[d!], off: got[o!] };
    }, [DATA_KEY, OFF_KEY]);
  }

  /** Writes stubstage:data and stubstage:off as another tool would (undefined = remove the key), then waits until the page copy follows. */
  async write(values: { data?: unknown; off?: unknown }, expect?: { present?: string[]; absent?: string[]; redirects?: number }) {
    const page = await this.page();
    await page.evaluate(async ([d, o, data, off]) => {
      if (data === undefined) await chrome.storage.local.remove(d as string);
      else await chrome.storage.local.set({ [d as string]: data });
      if (off === undefined) await chrome.storage.local.remove(o as string);
      else await chrome.storage.local.set({ [o as string]: off });
    }, [DATA_KEY, OFF_KEY, values.data, values.off] as const);
    if (!expect) return;
    await page.waitForFunction(async ([live, present, absent, rules]) => {
      const text = ((await chrome.storage.local.get(live as string))[live as string] as string | undefined) ?? '';
      if (!(present as string[]).every((id) => text.includes(JSON.stringify(id)))) return false;
      if ((absent as string[]).some((id) => text.includes(JSON.stringify(id)))) return false;
      return (await chrome.declarativeNetRequest.getDynamicRules()).filter((r) => r.action.type === 'redirect').length >= (rules as number);
    }, [LIVE_KEY, expect.present ?? [], expect.absent ?? [], expect.redirects ?? 0] as const, { timeout: 20_000 });
  }

  /** Number of dynamic redirect rules the extension holds now. */
  async redirectRules(): Promise<number> {
    const page = await this.page();
    return page.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).filter((r) => r.action.type === 'redirect').length);
  }

  /** The toolbar badge text of the tab showing `url` (empty string when none). */
  async badge(url: string): Promise<string> {
    const page = await this.page();
    return page.evaluate(async (u) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === u);
      return tab?.id === undefined ? '' : chrome.action.getBadgeText({ tabId: tab.id });
    }, url);
  }

  /** chrome-store: puts the two keys back to what they were before the run. */
  async restore(snapshot: NonNullable<TargetInfo['snapshot']>) {
    await this.write({ data: snapshot.data, off: snapshot.off });
    const now = await this.read();
    if (JSON.stringify(now.data) !== JSON.stringify(snapshot.data) || JSON.stringify(now.off) !== JSON.stringify(snapshot.off)) {
      throw new Error('could not restore stubstage:data / stubstage:off in the store profile');
    }
  }
}
