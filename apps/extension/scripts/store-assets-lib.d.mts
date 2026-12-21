export interface ImageDef { name: string; template: string; width: number; height: number }
export interface Box { key: string; scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number; height: number; lineHeight: number; maxLines?: number; left: number; top: number; right: number; bottom: number }
export interface Overflow { lang: string; image: string; key: string; reason: string }
export const IMAGES: ImageDef[];
export function keysOfTemplate(html: string): string[];
export function resolveCaptions(a: { flat: Record<string, string>; keys: string[]; overrides?: Record<string, string> }): { values: Record<string, string>; missing: string[] };
export function findOverflows(a: { lang: string; image: string; width: number; height: number; boxes: Box[] }): Overflow[];
export function pngInfo(buf: Buffer): { width: number; height: number; bitDepth: number; colorType: number; interlace: number };
export function pngProblems(buf: Buffer, width: number, height: number): string[];
export function toRgbPng(buf: Buffer): Buffer;
export function parseArgs(argv: string[]): { langs?: string[]; images?: string[]; out?: string; skipBuild: boolean; captions: Record<string, Record<string, string>> };
export function uploadChecklist(langs: readonly string[], out?: string): string;
export function unknownCaptionKeys(captions: Record<string, Record<string, string>>, keys: string[]): string[];
