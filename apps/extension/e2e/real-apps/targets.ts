// Browser targets of test:real-apps (env TARGET). Launching only; no test code. Throwaway test harness.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext } from '@playwright/test';

export type Target = 'chromium' | 'brave' | 'edge' | 'chrome-store';
export const TARGETS: readonly Target[] = ['chromium', 'brave', 'edge', 'chrome-store'];
export const STORE_ID = 'lcbebgocohhmkefplkbcjjfaghdekncp';

export function targetName(env: Record<string, string | undefined> = process.env): Target {
  const t = env.TARGET || 'chromium';
  if (!(TARGETS as readonly string[]).includes(t)) throw new Error(`TARGET "${t}" is not one of ${TARGETS.join(', ')}`);
  return t as Target;
}

export const storeProfile = () => {
  const dir = resolve(process.env.STUBSTAGE_CHROME_PROFILE || join(homedir(), 'Library/Application Support/stubstage-test-chrome'));
  const real = join(homedir(), 'Library/Application Support/Google/Chrome');
  if (dir === real || dir.startsWith(`${real}/`)) throw new Error(`STUBSTAGE_CHROME_PROFILE ${dir} is inside your real Chrome profile; use a dedicated directory`);
  return dir;
};

const PATHS = {
  brave: () => process.env.BRAVE_PATH || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  edge: () => process.env.EDGE_PATH || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
};

/** Playwright adds these; Chrome then drops the store extension (mock keychain) or never loads it. */
export const STORE_IGNORE_ARGS = ['--disable-extensions', '--disable-component-extensions-with-background-pages', '--use-mock-keychain', '--password-store=basic'];

/**
 * Brave never answers Playwright's launchPersistentContext (its first protocol calls hang, with or without extensions), so it
 * is started by hand on a fresh temp profile, with no startup window, and driven over CDP. The returned context's `close()` ends
 * the browser and deletes the profile, like a Playwright launch would.
 */
async function launchByHand(executablePath: string, extension: string | undefined): Promise<BrowserContext> {
  const profile = mkdtempSync(join(tmpdir(), 'stubstage-real-apps-'));
  const child = spawn(executablePath, [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--headless', '--no-startup-window', '--no-first-run', '--no-default-browser-check', ...(extension ? [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] : [])], { stdio: 'ignore' });
  const stop = () => {
    try {
      child.kill('SIGKILL');
    } catch {
      // gone
    }
    rmSync(profile, { recursive: true, force: true });
  };
  process.once('exit', stop);
  const gone = new Promise<void>((done) => child.once('exit', () => done()));
  const cleanup = async () => {
    process.off('exit', stop);
    child.kill('SIGTERM');
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
    stop();
    rmSync(profile, { recursive: true, force: true });
  };
  try {
    let port = '';
    for (let i = 0; i < 150 && !port; i++) {
      if (child.exitCode !== null) throw new Error(`${executablePath} exited at start (code ${child.exitCode})`);
      await new Promise((r) => setTimeout(r, 200));
      try {
        port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0] ?? '';
      } catch {
        // not written yet
      }
    }
    if (!port) throw new Error(`${executablePath} did not open a debugging port within 30 s`);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30_000 });
    const context = browser.contexts()[0]!;
    context.close = async () => {
      await browser.close().catch(() => {});
      await cleanup();
    };
    return context;
  } catch (e) {
    await cleanup();
    throw e;
  }
}

/**
 * Launches the target. Unpacked targets get a fresh temp profile (profile ''), the store target its dedicated profile.
 * `withExtension: false` (speed check only) launches the same browser with the same flags, minus the extension.
 */
export function launchTarget(target: string, profile: string, extension: string, withExtension = true): Promise<BrowserContext> {
  if (target === 'chrome-store') {
    return chromium.launchPersistentContext(storeProfile(), { channel: 'chrome', ignoreDefaultArgs: STORE_IGNORE_ARGS, ...(withExtension ? {} : { args: ['--disable-extensions'] }) });
  }
  if (target === 'brave') return launchByHand(PATHS.brave(), withExtension ? extension : undefined);
  if (target !== 'edge') throw new Error(`TARGET "${target}" is not one of ${TARGETS.join(', ')}`);
  return chromium.launchPersistentContext(profile, {
    executablePath: PATHS[target](),
    ignoreDefaultArgs: ['--disable-extensions'],
    ...(withExtension ? { args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] } : {}),
  });
}
