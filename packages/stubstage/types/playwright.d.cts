import type { BrowserContext, Page } from '@playwright/test';
import type { LogExport } from './log.cjs';

export type { LogExport, LogExportEntry } from './log.cjs';

export interface StubstageOptions {
  /** Path of a Stubstage mock file (made in the side panel). Relative to the working directory. */
  file: string;
  /** A scene of the file, by id or exact name: it is switched on and all other scenes off. */
  scene?: string;
}

export interface Stage {
  /** The requests seen so far, oldest first. */
  log(): Promise<LogExport>;
  /** What cannot be done here: mocks skipped as a whole (as in the panel) and header changes the browser refuses. */
  warnings: string[];
}

/** Mocks the requests of a Playwright page or browser context with a Stubstage file. Applies from the next page load. */
export declare function stubstage(target: Page | BrowserContext, options: StubstageOptions): Promise<Stage>;
