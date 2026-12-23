export const EXTENSION: string;
export const SCALE: number;
export function demoData(flat: Record<string, string>): { version: 1; scenes: unknown[]; mocks: { id: string; name: string }[] };
export function startCapture(a: { register(close: () => Promise<unknown> | unknown): void; tmp(dir: string): void }): Promise<{
  captureLanguage(lang: string, flat: Record<string, string>): Promise<{ shots: Record<string, Buffer>; stale: string[] }>;
}>;
export function removeDir(dir: string): void;
