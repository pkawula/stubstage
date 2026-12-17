import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// gh-58d2 AC-8: the stylesheet uses logical properties only (start/end, not left/right), so a right-to-left language mirrors by itself.
const css = readFileSync(fileURLToPath(new URL('./theme.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

interface Decl { selector: string; prop: string; value: string }

/** Every declaration with the selector of its rule. `@media` is looked through; `@keyframes <name>` is the selector of its steps; `@font-face` is skipped. */
function declarations(source: string, parent = ''): Decl[] {
  const out: Decl[] = [];
  let i = 0;
  let loose = '';
  while (i < source.length) {
    const open = source.indexOf('{', i);
    const semi = source.indexOf(';', i);
    if (open < 0 || (semi >= 0 && semi < open)) {
      // a declaration at this level (or the end)
      const end = semi < 0 ? source.length : semi;
      loose += source.slice(i, end) + ';';
      i = end + 1;
      continue;
    }
    const head = source.slice(i, open).replace(/\s+/g, ' ').trim();
    let depth = 1;
    let j = open + 1;
    while (j < source.length && depth > 0) {
      depth += source[j] === '{' ? 1 : source[j] === '}' ? -1 : 0;
      j++;
    }
    const inner = source.slice(open + 1, j - 1);
    if (head.startsWith('@font-face')) {
      // skipped
    } else if (head.startsWith('@media')) out.push(...declarations(inner, parent));
    else if (head.startsWith('@keyframes')) out.push(...declarations(inner, head));
    else if (parent.startsWith('@keyframes')) out.push(...rule(`${parent} ${head}`.trim(), inner));
    else out.push(...rule(head, inner));
    i = j;
  }
  if (parent === '' && loose.trim().replace(/;/g, '')) out.push(...rule('', loose));
  return out;
}
function rule(selector: string, body: string): Decl[] {
  return body.split(';').flatMap((part) => {
    const at = part.indexOf(':');
    if (at < 0) return [];
    const prop = part.slice(0, at).trim().toLowerCase();
    return prop && !prop.startsWith('--') ? [{ selector, prop, value: part.slice(at + 1).trim() }] : [];
  });
}

const sides = /\b(left|right)\b/;
const physical = (d: Decl): string | undefined => {
  const { prop, value } = d;
  if (/^(margin|padding)-(left|right)$/.test(prop)) return prop;
  if (/^border-(left|right)(-|$)/.test(prop)) return prop;
  if (/^(scroll-margin|scroll-padding)-(left|right)$/.test(prop)) return prop;
  if (prop === 'left' || prop === 'right') return `${prop}: offset`;
  if (prop === 'text-align' && /^(left|right)$/.test(value)) return `text-align: ${value}`;
  if (prop === 'float' && value !== 'none') return `float: ${value}`;
  if (prop === 'clear' && sides.test(value)) return `clear: ${value}`;
  if (prop === 'background-position' && sides.test(value)) return 'background-position';
  if (/translatex/i.test(value)) return 'translateX';
  // a four-value shorthand whose left and right differ (top right bottom left)
  if (/^(margin|padding|inset|border-width|border-color|border-style)$/.test(prop)) {
    const v = value.replace(/\([^)]*\)/g, (s) => s.replace(/\s+/g, '')).split(/\s+/);
    if (v.length === 4 && v[1] !== v[3]) return `${prop}: four values with different left and right`;
  }
  return undefined;
};

/** What stays physical, and why. Anything else outside `[dir='rtl']` is a bug. Each entry must still match (no stale entries). */
const ALLOWED: { selector: string; what: string; reason: string }[] = [
  { selector: 'select', what: 'background-position', reason: 'CSS has no logical keyword for a background position: the chevron sits at the right here and `[dir=rtl] select` moves it to the left' },
  { selector: '@keyframes ai-busy from', what: 'translateX', reason: 'a transform has no logical form: the bar moves left to right here and `@keyframes ai-busy-rtl` moves it the other way' },
  { selector: '@keyframes ai-busy to', what: 'translateX', reason: 'the other end of the same movement (see the entry above)' },
];

describe('the stylesheet uses logical properties only (gh-58d2 AC-8)', () => {
  const all = declarations(css);
  const isOverride = (d: Decl) => d.selector.startsWith("[dir='rtl']") || d.selector.startsWith('@keyframes ai-busy-rtl');
  const found = all.filter((d) => !isOverride(d)).flatMap((d) => (physical(d) ? [{ d, what: physical(d)! }] : []));
  const allowed = (f: { d: Decl; what: string }) => ALLOWED.some((a) => a.selector === f.d.selector && a.what === f.what);

  it('reads the whole stylesheet', () => {
    expect(all.length).toBeGreaterThan(500);
    expect(all.some((d) => d.selector === '.popup' && d.prop === 'width')).toBe(true);
    expect(all.some((d) => d.selector.startsWith('@keyframes ai-busy '))).toBe(true);
  });
  it('has no physical inline-direction property outside the allowlist', () => {
    expect(found.filter((f) => !allowed(f)).map((f) => `${f.d.selector} { ${f.d.prop}: ${f.d.value} }  (${f.what})`)).toEqual([]);
  });
  it('has no stale allowlist entry, and a reason for each', () => {
    for (const a of ALLOWED) {
      expect(a.reason.length, a.selector).toBeGreaterThan(20);
      expect(found.some((f) => f.d.selector === a.selector && f.what === a.what), `${a.selector} ${a.what}`).toBe(true);
    }
  });
  it('every allowlisted physical rule has its right-to-left override', () => {
    expect(all.some((d) => d.selector === "[dir='rtl'] select" && d.prop === 'background-position' && /^left\b/.test(d.value))).toBe(true);
    expect(all.some((d) => d.selector.startsWith('@keyframes ai-busy-rtl') && /translateX/.test(d.value))).toBe(true);
    expect(all.some((d) => d.selector === "[dir='rtl'] .ai-bar.busy > div" && d.prop === 'animation-name' && d.value === 'ai-busy-rtl')).toBe(true);
  });
  it('the detector sees each kind of physical property (so a pass means something)', () => {
    const sample = declarations(".a { margin-left: 1px; padding-right: 2px; border-left: 1px solid; border-right-color: red; left: 0; right: 0; text-align: left; float: right; background-position: left 1px top; transform: translateX(1px); padding: 1px 2px 3px 4px }");
    expect(sample.map(physical).filter(Boolean)).toHaveLength(11);
    expect(declarations('.a { margin: 0 -16px -16px; padding: 1px 2px; padding-inline: 1px 2px; text-align: start; inset-inline: 0 }').map(physical).filter(Boolean)).toEqual([]);
  });
});
