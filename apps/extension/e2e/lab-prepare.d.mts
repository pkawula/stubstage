export interface LabCase {
  id: string;
  section: string;
  title: string;
  path: string;
  mockFile: string;
  e2e: 'auto' | { manual: string };
}
export interface LabIndex { format: 1; labVersion: string; cases: LabCase[] }
export interface Paths { lock?: string; cache?: string }
export const LOCK: string;
export const CACHE: string;
export const INDEX_PATH: string;
export function readLock(file?: string): { repo: string; commit: string };
export function resolveLab(env?: Record<string, string | undefined>, paths?: Paths): { dir: string; pinned: boolean; repo: string | null; commit: string | null };
export function readIndex(dir: string): LabIndex;
export function prepareLab(opts?: {
  env?: Record<string, string | undefined>;
  run?: (cmd: string, args: string[], cwd: string) => void;
  log?: (line: string) => void;
  paths?: Paths;
}): { dir: string; index: LabIndex; line: string };
