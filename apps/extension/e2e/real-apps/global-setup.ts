// Runs once before the real-apps run: checks the target can run at all and records what it is (browser, extension, store keys).
import { lstatSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../fixtures';
import { Ext, type TargetInfo } from './harness';
import { STORE_ID, storeProfile, targetName } from './targets';

const LOAD_TIMEOUT = 30_000;

/** The profile's SingletonLock names the Chrome that holds it (`host-pid`). A lock whose process is gone is stale: not "in use". */
function profileInUse(profile: string): string | undefined {
  const lock = join(profile, 'SingletonLock');
  try {
    lstatSync(lock);
  } catch {
    return undefined;
  }
  const pid = Number(readlinkSync(lock).split('-').pop());
  try {
    process.kill(pid, 0);
    return `profile in use: ${lock} is held by process ${pid} (close that Chrome first; the lock is left alone)`;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM' ? `profile in use: ${lock} is held by process ${pid}` : undefined;
  }
}

export default async function globalSetup() {
  const target = targetName();
  const info: TargetInfo = { target, browser: '', extensionId: '', extensionName: '', extensionVersion: '' };
  if (target === 'chrome-store') {
    const busy = profileInUse(storeProfile());
    if (busy) throw new Error(busy);
  }
  const context = await launch('');
  try {
    const first = context.pages()[0] ?? (await context.newPage());
    const session = await context.newCDPSession(first);
    const version = await session.send('Browser.getVersion');
    info.browser = `${version.product} (${target})`;
    if (target === 'chrome-store') {
      info.extensionId = STORE_ID;
    } else {
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: LOAD_TIMEOUT }).catch(() => undefined));
      if (worker) info.extensionId = new URL(worker.url()).host;
      else if (target !== 'chromium') info.unsupported = `--load-extension ignored by ${version.product}: no extension service worker within ${LOAD_TIMEOUT / 1000} s`;
      else throw new Error(`the e2e extension did not start in Chromium within ${LOAD_TIMEOUT / 1000} s`);
    }
    if (!info.unsupported) {
      const ext = new Ext(context, info.extensionId);
      try {
        await ext.page();
      } catch (e) {
        throw new Error(`the extension page ${info.extensionId}/options.html did not open (${target === 'chrome-store' ? 'is the store build installed in the profile?' : 'extension not loaded'}): ${(e as Error).message}`);
      }
      const page = await ext.page();
      const manifest = await page.evaluate(() => chrome.runtime.getManifest());
      info.extensionName = manifest.name;
      info.extensionVersion = manifest.version;
      if (target === 'chrome-store') {
        const { data, off } = await ext.read();
        info.snapshot = { data, off };
      }
    }
  } finally {
    await context.close();
  }
  process.env.STUBSTAGE_TARGET_INFO = JSON.stringify(info);
  if (info.unsupported) {
    process.env.STUBSTAGE_UNSUPPORTED = info.unsupported;
    console.log(`\nTARGET ${target} UNSUPPORTED: ${info.unsupported}\n`);
  }
}
