/** One AST element of an ICU message (formatjs `MessageFormatElement`); the tests only read `type`, `value` and `options`. */
export type IcuElement = { type: number; value?: string; options?: Record<string, { value: IcuElement[] }>; children?: IcuElement[] };
export type ArgKind = 'plain' | 'number' | 'date' | 'plural' | 'select';
export type Args = Record<string, { kind: ArgKind; options?: string[] }>;

export const localesDir: string;
export const compiledDir: string;
export const wrapperFile: string;
export function parseMessage(message: string): IcuElement[];
export function flatten(tree: Record<string, unknown>, prefix?: string): Record<string, string>;
export function languageTags(dir: string): string[];
export function args(ast: IcuElement[], out?: Args): Args;
export function messageType(ast: IcuElement[]): string;
export function wrapperSource(enTree: Record<string, unknown>): string;
export function compileFlat(flat: Record<string, string>): Record<string, IcuElement[]>;
export function compileFile(file: string): Record<string, IcuElement[]>;
export const PSEUDO: string;
export function pseudoMessages(en: Record<string, string>): Record<string, string>;
export function shippedTags(tags: readonly string[], mode: string): string[];
export function compileAll(from?: string, out?: string, options?: { pseudo?: boolean }): string[];
export function writeWrapper(from?: string, to?: string): void;
export function checkLanguage(en: Record<string, string>, lang: Record<string, string>): { problems: { key: string; reason: string }[]; missing: number };
export const CHROME_LOCALES: readonly string[];
export const MANIFEST_LIMITS: Record<string, number>;
export function chromeLocale(tag: string): string | undefined;
export function checkManifestTexts(flat: Record<string, string>): { key: string; reason: string }[];
export function manifestMessages(flat: Record<string, string>): Record<string, { message: string }>;
export function writeChromeLocales(from: string | undefined, out: string): { written: string[]; skipped: string[] };
