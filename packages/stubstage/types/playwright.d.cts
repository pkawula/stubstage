import type { BrowserContext, Page } from '@playwright/test';

export interface StubstageOptions {
  /** Path of a Stubstage mock file (made in the side panel). Relative to the working directory. */
  file: string;
  /** A scene of the file, by id or exact name: it is switched on and all other scenes off. */
  scene?: string;
}

/** One request of the log. No header or body values. */
export interface LogExportEntry {
  /** ISO 8601, UTC. */
  time: string;
  method: string;
  url: string;
  kind: 'fetch' | 'xhr' | 'eventsource' | 'websocket';
  who: 'mock' | 'real' | 'missed' | 'aborted';
  status?: number | undefined;
  mock?: { id: string; name?: string | undefined; cue?: number | undefined; cueType?: 'response' | 'fault' | 'real' | 'stream' | undefined } | undefined;
  scene?: { id: string; name: string } | undefined;
  reason?: string | undefined;
  frame?: string | undefined;
  notes?: string[] | undefined;
}

/** The log export of Stubstage (the same shape the side panel saves). */
export interface LogExport {
  format: 'stubstage-log';
  version: 1;
  exportedAt: string;
  source: { tool: 'extension' | 'cli'; version: string; page?: string | undefined };
  seen: number;
  dropped: number;
  filter: { text?: string | undefined; method?: string | undefined; who?: 'mock' | 'real' | 'missed' | 'aborted' | undefined } | null;
  entries: LogExportEntry[];
}

export interface Stage {
  /** The requests seen so far, oldest first. */
  log(): Promise<LogExport>;
  /** What cannot be done here: mocks skipped as a whole (as in the panel) and header changes the browser refuses. */
  warnings: string[];
}

/** Mocks the requests of a Playwright page or browser context with a Stubstage file. Applies from the next page load. */
export declare function stubstage(target: Page | BrowserContext, options: StubstageOptions): Promise<Stage>;
