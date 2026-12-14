// Speed check: does Stubstage (installed, site allowed, no mocks) slow a real app by more than 5%? Throwaway harness, no tests.
// `TARGET=chromium|brave|edge|chrome-store node speed.mjs`. Env: SPEED_N (30), SPEED_WARMUP (3), SPEED_FAIL_PCT (5), SPEED_APPS (e.g. vue,plain).
// Exit 0 = all apps within threshold, 1 = at least one over, 2 = could not measure (reason on one line).
// Imports targets.ts directly (Node type stripping).
import { lstatSync, mkdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { STORE_ID, TARGETS, launchTarget, storeProfile } from './targets.ts';
import { start } from './serve.mjs';

const EXTENSION = fileURLToPath(new URL('../../.output/chrome-mv3-e2e', import.meta.url));
const OUT = fileURLToPath(new URL('../../test-results/real-apps', import.meta.url));
const TITLE = 'Mocking HTTP in the browser';
const SITE = 'http://127.0.0.1/*';
const DATA_KEY = 'stubstage:data';
const OFF_KEY = 'stubstage:off';
const LIVE_KEY = 'stubstage:live';
const ALL_APPS = ['react', 'vue', 'angular', 'plain'];
const BLOCK = 5;
const READY_TIMEOUT = 30_000;

const num = (name, dflt) => {
  const v = process.env[name];
  if (v === undefined || v === '') return dflt;
  if (!Number.isFinite(Number(v))) throw new Fatal(`${name}="${v}" is not a number`);
  return Number(v);
};
class Fatal extends Error {}

const target = process.env.TARGET || 'chromium';
const N = num('SPEED_N', 30);
const WARMUP = num('SPEED_WARMUP', 3);
const THRESHOLD = num('SPEED_FAIL_PCT', 5);
const apps = (process.env.SPEED_APPS ? process.env.SPEED_APPS.split(',').map((a) => a.trim()) : ALL_APPS);
const unpacked = target !== 'chrome-store';

const open = new Set(); // everything to stop on exit: { close() }
let storeSnapshot; // chrome-store: stubstage:data / stubstage:off as found
const restoring = new Set(); // the store-restore browser (kept apart so cleanup() never closes it mid-restore)
async function closeAll(set) {
  for (const r of [...set]) await r.close().catch(() => {});
  set.clear();
}
const cleanup = () => closeAll(open);
let signalled = false;
// Playwright's own SIGINT/SIGTERM/SIGHUP handlers call process.exit(130) right after closing browsers, which would cut the
// store restore short. After a signal only exit() below (the real one) may end the process.
const exit = process.exit.bind(process);
process.exit = (code) => { if (!signalled) exit(code); };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (signalled) {
      // second signal: stop waiting, close whatever is still open (incl. the restore browser)
      Promise.all([closeAll(open), closeAll(restoring)]).finally(() => exit(130));
      return;
    }
    signalled = true;
    // first signal: close the arms, put the store profile back (once), exit
    cleanup().then(restoreOnce).catch((e) => console.error(`speed: ${String(e.message ?? e).split('\n')[0]}`)).finally(() => exit(130));
  });
}

// ---- stats
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const p90 = (a) => [...a].sort((x, y) => x - y)[Math.max(0, Math.ceil(a.length * 0.9) - 1)];
const pct = (without, withExt) => ((withExt - without) / without) * 100;
const r1 = (n) => Math.round(n * 10) / 10;

// ---- machine load
const cores = cpus().length;
const loadNow = () => loadavg()[0];
function loadCheck(label) {
  const load = loadNow();
  const noisy = load > 0.7 * cores;
  if (noisy) console.log(`WARNING: machine busy (load ${r1(load)} / ${cores} cores); results may be noisy [${label}]`);
  return { load: r1(load), noisy };
}

// ---- launching (same function and flags in both arms; only the extension differs)
function launch(withExt) {
  if (target === 'chromium') {
    return chromium.launchPersistentContext('', {
      channel: 'chromium',
      ...(withExt ? { args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`] } : {}),
    });
  }
  return launchTarget(target, '', EXTENSION, withExt);
}

/** The profile's SingletonLock names the Chrome that holds it (`host-pid`); a stale lock is not "in use" (as global-setup.ts). */
function profileInUse(profile) {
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
    return e.code === 'EPERM' ? `profile in use: ${lock} is held by process ${pid}` : undefined;
  }
}

async function optionsPage(context, id) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html`);
  await page.waitForFunction(() => typeof chrome !== 'undefined' && !!chrome.storage?.local);
  return page;
}

/** Launches an arm. With the extension: waits until it runs, the site is allowed, and there are no mocks. */
async function openArm(app, withExt, info) {
  if (signalled) throw new Fatal('interrupted');
  const context = await launch(withExt);
  const handle = { close: () => context.close() };
  open.add(handle);
  if (signalled) { await cleanup(); throw new Fatal('interrupted'); }
  const arm = { context, close: async () => { open.delete(handle); await context.close().catch(() => {}); } };
  try {
    const page0 = context.pages()[0] ?? (await context.newPage());
    if (!info.browser) info.browser = `${(await (await context.newCDPSession(page0)).send('Browser.getVersion')).product} (${target})`;
    if (!withExt) return arm;
    let id = STORE_ID;
    if (unpacked) {
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 30_000 }).catch(() => undefined));
      if (!worker) throw new Fatal(`${target}/${app}: extension did not load (no service worker within 30 s)`);
      id = new URL(worker.url()).host;
    }
    let page;
    try {
      page = await optionsPage(context, id);
    } catch (e) {
      throw new Fatal(`${target}/${app}: extension page did not open (${unpacked ? 'extension not loaded' : 'is the store build installed in the profile?'}): ${String(e.message).split('\n')[0]}`);
    }
    await page.waitForFunction(async ([live, unp]) => {
      if (!(live in (await chrome.storage.local.get(live)))) return false;
      return !unp || (await chrome.scripting.getRegisteredContentScripts()).length === 2;
    }, [LIVE_KEY, unpacked], { timeout: 30_000 }).catch(() => { throw new Fatal(`${target}/${app}: extension did not finish starting within 30 s`); });
    const allowed = await page.waitForFunction((site) => chrome.permissions.contains({ origins: [site] }), SITE, { timeout: 10_000 }).then(() => true, () => false);
    if (!allowed) throw new Fatal(`${target}/${app}: site ${SITE} is not allowed for the extension (grant site access first)`);
    const manifest = await page.evaluate(() => chrome.runtime.getManifest());
    info.extensionName = manifest.name;
    info.extensionVersion = manifest.version;
    if (!unpacked) {
      const got = await page.evaluate(async ([d, o]) => { const g = await chrome.storage.local.get([d, o]); return { data: g[d], off: g[o] }; }, [DATA_KEY, OFF_KEY]);
      storeSnapshot ??= got;
    }
    // no mocks, site not off
    await page.evaluate(async ([d, o]) => {
      await chrome.storage.local.set({ [d]: { version: 1, mocks: [], scenes: [] } });
      await chrome.storage.local.remove(o);
    }, [DATA_KEY, OFF_KEY]);
    await page.waitForTimeout(300);
    await page.close();
    return arm;
  } catch (e) {
    await arm.close();
    throw e;
  }
}

const INIT = `(() => {
  if (window !== window.top) return;
  const T = ${JSON.stringify(TITLE)};
  let done = false;
  const check = () => {
    if (done) return;
    const b = document.body;
    if (b && b.textContent.includes(T) && b.innerText.includes(T)) { done = true; window.__ready = performance.now(); obs.disconnect(); }
  };
  const obs = new MutationObserver(check);
  obs.observe(document, { childList: true, subtree: true, characterData: true });
  document.addEventListener('DOMContentLoaded', check);
})();`;

/** One load: new page, cache off, navigate, wait for the seeded title. Returns ms (app-ready, loadEventEnd). */
async function load(arm, url, label) {
  const page = await arm.context.newPage();
  try {
    const cdp = await arm.context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.addInitScript(INIT);
    await page.goto(url, { waitUntil: 'load', timeout: READY_TIMEOUT });
    await page.waitForFunction(() => window.__ready !== undefined, null, { timeout: READY_TIMEOUT, polling: 20 }).catch(() => {
      throw new Fatal(`${label}: article list did not show within ${READY_TIMEOUT / 1000} s`);
    });
    const appReadyMs = await page.evaluate(() => window.__ready);
    await page.waitForFunction(() => performance.getEntriesByType('navigation')[0]?.loadEventEnd > 0, null, { timeout: READY_TIMEOUT, polling: 20 });
    const loadEventEndMs = await page.evaluate(() => performance.getEntriesByType('navigation')[0].loadEventEnd);
    return { appReadyMs: r1(appReadyMs), loadEventEndMs: r1(loadEventEndMs) };
  } finally {
    await page.close().catch(() => {});
  }
}

async function measureApp(app, info) {
  const server = await start(app);
  open.add(server);
  const samples = [];
  let seq = 0;
  const record = (arm, m) => samples.push({ arm, app, seq: seq++, ...m, at: new Date().toISOString() });
  const label = (arm) => `${target}/${app}/${arm}`;
  const pre = loadCheck(`${app} start`);
  try {
    if (unpacked) {
      const without = await openArm(app, false, info);
      const withExt = await openArm(app, true, info);
      try {
        for (let i = 0; i < WARMUP; i++) {
          await load(without, server.url, label('without'));
          await load(withExt, server.url, label('with'));
        }
        for (let i = 0; i < N; i++) {
          // alternate which arm goes first in each pair
          for (const name of i % 2 ? ['with', 'without'] : ['without', 'with']) {
            record(name, await load(name === 'with' ? withExt : without, server.url, label(name)));
          }
        }
      } finally {
        await withExt.close();
        await without.close();
      }
    } else {
      // one profile, one browser at a time: blocks of BLOCK loads per arm, relaunch per block
      const left = { without: N, with: N };
      const first = { without: true, with: true };
      while (left.without > 0 || left.with > 0) {
        for (const name of ['without', 'with']) {
          if (left[name] <= 0) continue;
          const arm = await openArm(app, name === 'with', info);
          try {
            const warm = first[name] ? WARMUP : 1;
            first[name] = false;
            for (let i = 0; i < warm; i++) await load(arm, server.url, label(name));
            const k = Math.min(BLOCK, left[name]);
            for (let i = 0; i < k; i++) record(name, await load(arm, server.url, label(name)));
            left[name] -= k;
          } finally {
            await arm.close();
          }
        }
      }
    }
  } finally {
    open.delete(server);
    await server.close().catch(() => {});
  }
  const post = { load: r1(loadNow()), noisy: loadNow() > 0.7 * cores };
  if (post.noisy) console.log(`WARNING: machine busy (load ${post.load} / ${cores} cores); results may be noisy [${app} end]`);
  const of = (arm, key) => samples.filter((s) => s.arm === arm).map((s) => s[key]);
  const stat = (key) => {
    const w = of('without', key);
    const x = of('with', key);
    return { without: { median: r1(median(w)), p90: r1(p90(w)) }, with: { median: r1(median(x)), p90: r1(p90(x)) }, diffPct: r1(pct(median(w), median(x))) };
  };
  const appReady = stat('appReadyMs');
  return {
    app,
    appReady,
    loadEventEnd: stat('loadEventEndMs'),
    verdict: pct(median(of('without', 'appReadyMs')), median(of('with', 'appReadyMs'))) > THRESHOLD ? 'FAIL' : 'PASS',
    noisy: pre.noisy || post.noisy,
    load: { before: pre.load, after: post.load, cores },
    samples,
  };
}

/** chrome-store: stubstage:data and stubstage:off back to what they were. */
async function restoreStore() {
  if (!storeSnapshot) return;
  let context;
  for (let i = 0; ; i++) {
    try {
      context = await launch(true);
      break;
    } catch (e) {
      // the arm that was just closed may still hold the profile lock for a moment
      if (i >= 20 || !/ProcessSingleton|already in use/.test(String(e.message))) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const handle = { close: () => context.close() };
  restoring.add(handle);
  try {
    const page = await optionsPage(context, STORE_ID);
    const now = await page.evaluate(async ([d, o, data, off]) => {
      if (data === undefined) await chrome.storage.local.remove(d); else await chrome.storage.local.set({ [d]: data });
      if (off === undefined) await chrome.storage.local.remove(o); else await chrome.storage.local.set({ [o]: off });
      const g = await chrome.storage.local.get([d, o]);
      return { data: g[d], off: g[o] };
    }, [DATA_KEY, OFF_KEY, storeSnapshot.data, storeSnapshot.off]);
    if (JSON.stringify(now.data) !== JSON.stringify(storeSnapshot.data) || JSON.stringify(now.off) !== JSON.stringify(storeSnapshot.off)) {
      throw new Fatal('could not restore stubstage:data / stubstage:off in the store profile');
    }
    console.log('store profile: stubstage:data and stubstage:off restored');
  } finally {
    restoring.delete(handle);
    await context.close().catch(() => {});
  }
}
let restored;
const restoreOnce = () => (restored ??= restoreStore());

const row = (r) => `${r.app.padEnd(8)} ${String(r.appReady.without.median).padStart(8)} ${String(r.appReady.with.median).padStart(8)} ${(`${r.appReady.diffPct > 0 ? '+' : ''}${r.appReady.diffPct}%`).padStart(8)} | p90 ${String(r.appReady.without.p90).padStart(7)} ${String(r.appReady.with.p90).padStart(7)} | load ${String(r.loadEventEnd.without.median).padStart(7)} ${String(r.loadEventEnd.with.median).padStart(7)} ${(`${r.loadEventEnd.diffPct > 0 ? '+' : ''}${r.loadEventEnd.diffPct}%`).padStart(8)} | ${r.verdict}${r.noisy ? ' (noisy)' : ''}`;
const HEAD = 'app      ready-wo ready-w  diff     | p90 wo   p90 w   | loadEventEnd wo/w   diff     | verdict';

function markdown(res) {
  const L = [];
  L.push(`# Speed check: ${res.target}`, '');
  L.push(`- Browser: ${res.browser}`, `- Extension: ${res.extensionName} ${res.extensionVersion} (${unpacked ? 'e2e build; its test-only hooks only bias toward slower, so a PASS is conservative' : 'store build'})`);
  L.push(`- N per arm per app: ${res.n}; warm-ups per arm: ${res.warmup}; threshold: ${res.thresholdPct}%`);
  L.push(`- Machine: ${res.machine.cores} cores, 1-min load at start ${res.machine.loadAtStart}${res.machine.noisyAtStart ? ' (busy)' : ''}`);
  L.push(`- Overall: **${res.overall}**`, '');
  L.push('| app | app-ready median ms (without / with) | p90 ms (without / with) | diff % | loadEventEnd median ms (without / with) | diff % | verdict | noisy |', '|---|---|---|---|---|---|---|---|');
  for (const r of res.apps) {
    L.push(`| ${r.app} | ${r.appReady.without.median} / ${r.appReady.with.median} | ${r.appReady.without.p90} / ${r.appReady.with.p90} | ${r.appReady.diffPct} | ${r.loadEventEnd.without.median} / ${r.loadEventEnd.with.median} | ${r.loadEventEnd.diffPct} | ${r.verdict} | ${r.noisy} (load ${r.load.before} -> ${r.load.after}) |`);
  }
  L.push('', 'Only app-ready medians decide the verdict; p90 and loadEventEnd are reported only.');
  return `${L.join('\n')}\n`;
}

async function main() {
  if (!TARGETS.includes(target)) throw new Fatal(`TARGET "${target}" is not one of ${TARGETS.join(', ')}`);
  for (const a of apps) if (!ALL_APPS.includes(a)) throw new Fatal(`SPEED_APPS: unknown app "${a}"`);
  if (!(N >= 1)) throw new Fatal('SPEED_N must be >= 1');
  if (!unpacked) {
    const busy = profileInUse(storeProfile());
    if (busy) throw new Fatal(`${target}: ${busy}`);
  }
  const start0 = loadCheck('start');
  const info = { browser: '', extensionName: '', extensionVersion: '' };
  const results = [];
  let failure;
  try {
    for (const app of ALL_APPS.filter((a) => apps.includes(a))) {
      console.log(`measuring ${target}/${app} (N=${N}, warm-up=${WARMUP})`);
      results.push(await measureApp(app, info));
    }
  } catch (e) {
    failure = e;
  }
  await cleanup();
  if (!unpacked) {
    try {
      await restoreOnce();
    } catch (e) {
      if (!failure) failure = e;
      else console.error(`speed: ${String(e.message ?? e).split('\n')[0]}`); // do not mask the original error
    }
  }
  if (failure) throw failure;
  const fail = results.some((r) => r.verdict === 'FAIL');
  const res = {
    target, ...info, n: N, warmup: WARMUP, thresholdPct: THRESHOLD,
    machine: { cores, loadAtStart: start0.load, noisyAtStart: start0.noisy },
    overall: fail ? 'FAIL' : 'PASS', apps: results,
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `speed-${target}.json`), `${JSON.stringify(res, null, 2)}\n`);
  writeFileSync(join(OUT, `speed-${target}.md`), markdown(res));
  console.log(`\n${target} ${info.browser} | ${info.extensionName} ${info.extensionVersion} | threshold ${THRESHOLD}%\n${HEAD}`);
  for (const r of results) console.log(row(r));
  console.log(`OVERALL ${res.overall}`);
  return fail ? 1 : 0;
}

main().then(
  async (code) => { await cleanup(); process.exit(code); },
  async (e) => {
    await cleanup();
    console.error(`speed: ${e instanceof Fatal ? e.message : String(e.message ?? e).split('\n')[0]}`);
    process.exit(2);
  },
);
