import { detectImport, type Detected } from '@stubstage/core/detect';
import type { MockFile } from '@stubstage/core/format';
import type { Problem } from './problem-text';
import { text as ui } from './text/text';
import { asyncName, openApiName } from './text/compose';

// The import screen (#28): what a text looks like, the paste chip, and the lines around an error. Pure, no browser calls.

/** Pasted text over this many bytes is not put in the text box; it shows as a card. */
export const PASTE_BOX_MAX = 1024 * 1024;

/** The size of a text in UTF-8 bytes (what a file of it would weigh). */
export const byteSize = (text: string): number => (text.length * 3 <= PASTE_BOX_MAX ? new TextEncoder().encode(text).length : new Blob([text]).size);

/** A file that is not text: NUL bytes, or many characters that did not decode. Looked at in the first 8 KB only. */
function binary(text: string): boolean {
  const head = text.slice(0, 8192);
  if (head.includes('\u0000')) return true;
  let bad = 0;
  for (let i = 0; i < head.length; i++) if (head.charCodeAt(i) === 0xfffd) bad++;
  return head.length > 0 && bad / head.length > 0.05;
}

/** `detectImport`, with a binary file read as unknown (not as broken YAML). */
export const detectText = (text: string): Detected => (binary(text) ? { kind: 'unknown' } : detectImport(text));

/** `3.1.0` → `3.1`. */
export const shortVersion = (v: string): string => v.split('.').slice(0, 2).join('.');

/** "OpenAPI 3.1", "HAR"…: what a text looks like, when it is a kind Stubstage knows. */
export function looksLike(d: Detected): string | undefined {
  switch (d.kind) {
    case 'openapi':
      return openApiName(d.swagger, shortVersion(d.version));
    case 'asyncapi':
      return asyncName(shortVersion(d.version));
    case 'har':
      return ui.importer.harName;
    case 'stubstage':
      return ui.importer.stubstageName;
    default:
      return undefined;
  }
}

export interface Chip {
  label: string;
  tone: 'ok' | 'bad' | 'plain';
}

/** The chip under the paste box. Nothing for empty text. */
export function chipOf(d: Detected): Chip | undefined {
  const t = ui.importer;
  switch (d.kind) {
    case 'empty':
      return undefined;
    case 'openapi':
      return { label: t.chipOpenApi({ name: looksLike(d)!, syntax: d.syntax }), tone: 'ok' };
    case 'har':
      return { label: t.chipHar({ syntax: d.syntax }), tone: 'ok' };
    case 'stubstage':
      return { label: t.chipStubstage({ syntax: d.syntax }), tone: 'ok' };
    case 'asyncapi':
      return { label: ui.importer.chipOpenApi({ name: looksLike(d)!, syntax: d.syntax }), tone: 'plain' };
    case 'fragment':
      return { label: t.chipPart, tone: 'bad' };
    case 'invalid':
      return { label: t.chipInvalid({ syntax: d.syntax }), tone: 'bad' };
    case 'unknown':
      return { label: t.chipUnknown, tone: 'bad' };
  }
}

const LINE = /\bline (\d+)\b/i;

/** The line of the one problem, from its path (`line 4, column 1`) or its values (a syntax problem knows its line). Undefined for several problems. */
export function errorLine(problems: readonly Problem[]): number | undefined {
  if (problems.length !== 1) return undefined;
  const p = problems[0]!;
  const m = LINE.exec(p.path);
  if (m) return Number(m[1]);
  return p.code === 'SYNTAX_AT' ? p.params.line : undefined;
}

export interface ExcerptLine {
  n: number;
  text: string;
  bad: boolean;
}

const WIDE = 120;

/** Up to 3 lines around `line` (1-based), the bad one marked. Tabs show as `→`; long lines are cut. */
export function excerpt(text: string, line: number): ExcerptLine[] {
  const out: ExcerptLine[] = [];
  let n = 1;
  let at = 0;
  while (n <= line + 1 && at <= text.length) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    if (n >= line - 1) {
      let s = text.slice(at, Math.min(end, at + WIDE * 2)).replace(/\r$/, '');
      s = s.replace(/\t/g, '→   ');
      if (s.length > WIDE) s = `${s.slice(0, WIDE)}…`;
      out.push({ n, text: s, bad: n === line });
    }
    if (end >= text.length) break;
    at = end + 1;
    n++;
  }
  return out.some((l) => l.bad) ? out : [];
}

/** A text field keeps its own paste: ⌘V there never reads the import. */
export const isTextField = (t: EventTarget | null): boolean => {
  const el = t as Element | null;
  return !!el && typeof el.closest === 'function' && !!el.closest('textarea, input, select, [contenteditable=""], [contenteditable="true"]');
};

/**
 * `incoming` with its scenes renamed so none takes a name already used (`existing`, or an earlier scene of `incoming`):
 * "Shop API" becomes "Shop API (2)", then "(3)"… Names are compared trimmed and case-sensitive (#92). Mocks are not moved.
 */
export function uniqueScenes<F extends Pick<MockFile, 'scenes'>>(incoming: F, existing: readonly { name: string }[]): F {
  const taken = new Set(existing.map((s) => s.name.trim()));
  const scenes = incoming.scenes.map((s) => {
    const base = s.name.trim();
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
    taken.add(name);
    return name === s.name ? s : { ...s, name };
  });
  return { ...incoming, scenes };
}
