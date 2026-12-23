import { createStubstage } from './install';

export type { LogExport, LogExportEntry, Stage, StubstageOptions } from '../types/playwright.cjs';

// Both are filled in by `scripts/build.mjs`.
declare const __PAGE_SCRIPT__: string;
declare const __VERSION__: string;

export const stubstage = createStubstage(__PAGE_SCRIPT__, __VERSION__);
