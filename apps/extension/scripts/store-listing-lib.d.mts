export const LANGS: readonly ['en', 'pl', 'de', 'es', 'ja'];
export const SUMMARY_MAX: number;
export function listingKeys(en: Record<string, string>): string[];
export function checkKeys(a: { flat: Record<string, string>; en: Record<string, string>; state?: { hashes?: Record<string, string> } | null }): { missing: string[]; stale: string[] };
export function buildListing(flat: Record<string, string>): string;
export function runListing(o: { langs?: readonly string[]; locales: string; state: string; out: string }): { code: number; errors: string[]; warnings: string[] };
