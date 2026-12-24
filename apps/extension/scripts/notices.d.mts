export type Package = { name: string; version: string; license?: string; dir: string };
export type Fallback = { name: string; version: string; url: string; file: string; text: string };
export type Entry = Package & { source?: string; files: { name: string; text: string }[] };
export type Bundle = Record<string, { type: string; modules?: Record<string, { renderedLength: number }>; originalFileNames?: readonly string[] }>;
export type Where = { root: string; repo: string };

export const NOTICES_FILE: string;
export const dataDir: string;
export function readExpected(dir?: string): string[];
export function readFallbacks(dir?: string): Fallback[];
export function createCollector(): { ids: Set<string>; add(bundle: Bundle, options?: { stylesOnly?: boolean }): void; plugin: { name: string; generateBundle(options: unknown, bundle: unknown): void } };
export function installed(name: string, from: string): string | undefined;
export function bundledPackages(ids: Iterable<string>, where: Where): Package[];
export function licenceTexts(packages: readonly Package[], fallbacks: readonly Fallback[]): Entry[];
export function noticesText(entries: readonly Entry[]): string;
export function parseNotices(text: string): { name: string; version: string; text: string }[];
export function checkExpected(packages: readonly { name: string }[], expected: readonly string[]): void;
export function buildNotices(ids: Iterable<string>, options: Where & { expected?: readonly string[]; fallbacks?: readonly Fallback[] }): string;
export function findInstalled(names: readonly string[], folders: readonly string[]): Map<string, Package[]>;
