// `stubstage/cypress`: registers `cy.stubstage`. Runs in the browser, in the frame of the spec: nothing of Node here.
import { encode } from '@stubstage/core';
import { tooBig } from '@stubstage/core/format';
// A short hash for the tab counters: the one of the extension.
import { hash } from '../../../apps/extension/shared/tab-counters';
import type { Stage, StubstageOptions } from '../types/cypress.cjs';
import { createLogStore } from './log-store';
import { report } from './report';
import { absolute, checked, loadedOf, notInCypress, tooLarge } from './stage-file';
import { createTabCounters } from './tally';

export type { LogExport, LogExportEntry, Stage, StubstageOptions } from '../types/cypress.cjs';

// Both are filled in by `scripts/bundle.mjs`.
declare const __PAGE_SCRIPT__: string;
declare const __VERSION__: string;

/** The name the page script reports under. */
const BINDING = '__stubstageRunner';
const LATE = 'A page ran its own scripts before the mocks were in place, so its first requests may have got real answers. Add a <head> tag to the page.';
const NO_EVAL =
  'stubstage: the Content Security Policy of the page does not allow eval, so the mocks cannot start. Cypress keeps that policy because of `experimentalCspAllowList`: take `default-src` and `script-src` out of it.';

type PageWindow = Record<string, unknown> & { eval(code: string): unknown };

/** The test that runs has a stage. */
let taken = false;
/** Switch off the mocks of pages that stay open for the next test (`testIsolation: false`). */
const stops: (() => void)[] = [];

// Also before a retry. The `window:before:load` listener of the test before is gone by then: Cypress removes it.
Cypress.on('test:before:run', () => {
  taken = false;
  for (const stop of stops.splice(0)) {
    try {
      stop();
    } catch {
      // The page is gone, or is another site now.
    }
  }
});

function play(text: string, path: string, scene: string | undefined): Stage {
  const { file, mocks, warnings: skipped } = loadedOf(checked(path, text), scene, path);
  const warnings: string[] = [];
  const warn = (line: string) => {
    if (warnings.includes(line)) return;
    warnings.push(line);
    Cypress.log({ name: 'stubstage', message: line, consoleProps: () => ({ warning: line }) });
  };
  for (const line of [...skipped, ...notInCypress(file)]) warn(line);

  const log = createLogStore();
  const tick = createTabCounters(hash);
  const counted = new Map(mocks.filter((m) => m.sequence?.count === 'tab').map((m) => [m.id, '']));
  /** Cypress has one page under test: its log and counters stay over reloads and navigations. */
  const page = {};
  let current: Cypress.AUTWindow | undefined;

  cy.on('window:before:load', (win) => {
    if (!/^https?:$/.test(win.location.protocol)) return;
    current = win;
    // Only Cypress' own script is there on a page with a `<head>`.
    if (win.document.scripts.length > 1) warn(LATE);
    const target = win as unknown as PageWindow;
    // A page that stays for the next test must be told to stop: the page script takes new mocks under `key`.
    const key = Cypress.config('testIsolation') ? undefined : `__stubstage_${crypto.getRandomValues(new Uint32Array(3)).join('')}`;
    const config = JSON.stringify({ binding: BINDING, mocks: encode(mocks), live: key ? { key, rev: 0 } : undefined });
    // There only while the page script starts, which keeps its own copy. It never rejects: that would fail the test.
    target[BINDING] = async (kind: unknown, ...args: unknown[]) => {
      try {
        return report(log, tick, counted, page, kind, args);
      } catch {
        return null;
      }
    };
    try {
      target.eval(`(function (__STUBSTAGE_CONFIG__) {\n${__PAGE_SCRIPT__}\n})(${config});`);
    } catch (e) {
      // Not `instanceof`: the error is one of the page's window.
      throw (e as Error).name === 'EvalError' ? new Error(NO_EVAL) : e;
    } finally {
      delete target[BINDING];
    }
    if (key) stops.push(() => void (target[key] as ((rev: number, mocks: string) => void) | undefined)?.(1, '[]'));
  });

  return {
    warnings,
    log: () => {
      let url: string | undefined;
      try {
        url = current?.location.href;
      } catch {
        // Another site.
      }
      return log.export(file, { version: __VERSION__, page: url && /^https?:/.test(url) ? url : undefined });
    },
  };
}

Cypress.Commands.add('stubstage', (file: string, options: StubstageOptions = {}) => {
  if (taken) throw new Error('stubstage: this test already has a stage. The first one stays in place.');
  const path = absolute(Cypress.config('projectRoot'), file);
  return cy.readFile<Uint8Array>(path, null).then((bytes) => {
    if (tooBig(bytes.byteLength)) throw tooLarge(path);
    // With the byte order mark, as Node reads it.
    const stage = play(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), path, options.scene);
    taken = true;
    return stage;
  });
});
