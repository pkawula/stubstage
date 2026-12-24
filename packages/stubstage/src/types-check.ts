// Fails the typecheck when the published types (`types/`) drift from core's log export.
import type { LogExport as Core } from '@stubstage/core';
import type { LogExport as Published } from '../types/playwright.cjs';

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const sameLogExport: Same<Core, Published> = true;
