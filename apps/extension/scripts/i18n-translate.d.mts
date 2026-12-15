export interface Paths { locales: string; data: string; work: string; src: string }
export const defaultPaths: Paths;
export class UsageError extends Error {}
export const DEFAULT_BATCH_SIZE: number;
export const hashOf: (source: string) => string;
export function loadData(paths?: Paths): { glossary: { terms: { term: string; meaning: string }[]; dnt: string[]; notes: string[] }; limitKeys: Set<string> };
export function maxLengthOf(key: string, source: string, limitKeys: Set<string>): { chars: number; hard: boolean };
export function dntIn(source: string, dnt: string[]): string[];
export function rejectReason(input: { key: string; source: string; message: unknown; lang: string; en: Record<string, string>; dnt: string[]; limitKeys: Set<string> }): string | undefined;
export interface PrepareResult { lang: string; new: number; changed: number; flagged: number; removed: number; untracked: number; total: number; batches: number; files: string[] }
export function prepare(lang: string, options?: { paths?: Paths; batchSize?: number }): PrepareResult;
export function checkInput(lang: string, options?: { paths?: Paths; batchSize?: number }): { lang: string; total: number; packets: number; files: string[] };
export type Report =
  | { kind: 'translations'; lang: string; batch: string; written: string[]; rejected: { key: string; reason: string }[]; removed: string[]; termsStored: string[]; termsKept: { term: string; kept: string; offered: string }[]; status: string; machineSinceReview: string[] }
  | { kind: 'verdict'; lang: string; queued: { key: string; reason: string }[]; stillFlagged: { key: string; reason: string }[]; skipped: { key: string; reason: string }[]; checked: number };
export function apply(lang: string, file?: string, options?: { paths?: Paths }): Report;
export function markReviewed(lang: string, options?: { paths?: Paths }): { lang: string; status: string };
export function formatReport(report: Report): string;
export function formatPrepare(result: PrepareResult): string;
export function formatCheckInput(result: { lang: string; total: number; packets: number; files: string[] }): string;
export function main(argv: string[]): string;
export function usageIndex(src: string, enKeys: string[]): Record<string, string[]>;
export function adopt(lang: string, options?: { paths?: Paths }): { lang: string; adopted: string[] };
