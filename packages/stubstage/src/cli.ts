#!/usr/bin/env node
import { run } from './commands';
import { createStubstage } from './install';

// Both are filled in by `scripts/build.mjs`.
declare const __PAGE_SCRIPT__: string;
declare const __VERSION__: string;

// A reader that has gone away must not end a run before the log is written.
process.stdout.on('error', () => {});

void run(process.argv.slice(2), {
  stubstage: createStubstage(__PAGE_SCRIPT__, __VERSION__),
  version: __VERSION__,
  pageScript: __PAGE_SCRIPT__,
  print: (line) => void process.stdout.write(`${line}\n`),
}).then((code) => {
  process.exitCode = code;
  // A browser that did not close still holds the process. Leaving it makes Playwright kill that browser.
  setTimeout(() => process.exit(), 2000).unref();
});
