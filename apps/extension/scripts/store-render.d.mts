import type { Browser } from '@playwright/test';
import type { ImageDef, Overflow } from './store-assets-lib.mjs';
export const TEMPLATES: string;
export function fileFor(pathname: string): string | undefined;
export function openRenderer(): Promise<{ browser: Browser; close(): Promise<void> }>;
export function renderLanguage(a: { browser: Browser; lang: string; flat: Record<string, string>; captures: Record<string, Buffer>; images: ImageDef[]; overrides?: Record<string, string> }): Promise<{
  images: Record<string, Buffer>;
  overflows: Overflow[];
  missing: { lang: string; image: string; key: string }[];
  errors: string[];
}>;
