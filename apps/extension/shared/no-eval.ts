export interface EvalFinding {
  kind: 'eval' | 'new Function' | 'Function(';
  /** Character offset in the scanned text. */
  at: number;
  /** A little text around it. */
  context: string;
}

const ctx = (text: string, at: number) => text.slice(Math.max(0, at - 30), at + 50).replace(/\s+/g, ' ');

/** Index after the `)` that closes the `(` at `open`, or -1. Does not understand strings; fine for minified library code. */
function closeParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Finds global `eval` and `Function` constructor use in built JavaScript.
 * Ignores methods named eval: `x.eval(...)` calls, `eval(args) {` definitions and `eval:` keys.
 */
export function findEval(text: string): EvalFinding[] {
  const out: EvalFinding[] = [];
  for (const m of text.matchAll(/(?<![\w$.])eval(?![\w$])/g)) {
    const at = m.index;
    let i = at + 4;
    while (/\s/.test(text[i] ?? '')) i++;
    if (text[i] === ':') continue; // object key
    if (text[i] === '(') {
      const end = closeParen(text, i);
      let j = end;
      while (end !== -1 && /\s/.test(text[j] ?? '')) j++;
      if (end !== -1 && text[j] === '{') continue; // method definition
    }
    out.push({ kind: 'eval', at, context: ctx(text, at) });
  }
  for (const m of text.matchAll(/(?<![\w$.])new\s+Function(?![\w$])/g)) out.push({ kind: 'new Function', at: m.index, context: ctx(text, m.index) });
  for (const m of text.matchAll(/(?<![\w$.])(?<!new\s+)Function\s*\(/g)) out.push({ kind: 'Function(', at: m.index, context: ctx(text, m.index) });
  return out;
}
