/// <reference types="cypress" />
import type { LogExport } from './log.cjs';

export type { LogExport, LogExportEntry } from './log.cjs';

export interface StubstageOptions {
  /** A scene of the file, by id or exact name: it is switched on and all other scenes off. */
  scene?: string;
}

export interface Stage {
  /** The requests seen so far in this test, oldest first. */
  log(): LogExport;
  /** What cannot be done here: mocks skipped as a whole, changes Cypress cannot make, pages that started too early. */
  warnings: string[];
}

declare global {
  // Cypress declares its commands this way.
  namespace Cypress {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars
    interface Chainable<Subject = any> {
      /**
       * Plays a Stubstage mock file (made in the side panel) in the pages loaded from now on: call it before `cy.visit`.
       * A relative path starts at the Cypress project folder.
       */
      stubstage(file: string, options?: StubstageOptions): Chainable<Stage>;
    }
  }
}
