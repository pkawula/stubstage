// @ts-check
// The security headers every page of stubstage.com carries (F-08, #150): what `public/_headers` must say and what a response must have.
// Used by check-dist.mjs (the built file) and smoke.mjs (a running site).

/** CSP directives every page must have: [directive, parts that must be in its value, parts that must not be]. */
export const CSP_RULES = /** @type {[string, string[], string[]][]} */ ([
  ['default-src', ["'self'"], []],
  ['script-src', ["'self'", "'wasm-unsafe-eval'", 'https://static.cloudflareinsights.com'], []],
  ['style-src', ["'self'", "'unsafe-inline'"], []],
  ['connect-src', ['https://cloudflareinsights.com'], []],
  ['object-src', ["'none'"], []],
  ['base-uri', ["'self'"], []],
  ['form-action', ["'self'"], []],
  ['frame-ancestors', ["'none'"], []],
]);
/** The other headers: name (lower case) and the exact value. */
export const PLAIN_HEADERS = /** @type {[string, string][]} */ ([
  ['x-content-type-options', 'nosniff'],
  ['referrer-policy', 'strict-origin-when-cross-origin'],
  ['x-frame-options', 'DENY'],
]);

/** The directives of a CSP value: `{ 'script-src': ["'self'", ...] }`. */
export function parseCsp(/** @type {string} */ value) {
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const part of value.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name.toLowerCase()] = values;
  }
  return out;
}

/** Problems in a set of headers (`get`: a header's value or null), for the label `where`. */
export function headerProblems(/** @type {(name: string) => string | null} */ get, /** @type {string} */ where) {
  const problems = [];
  const csp = get('content-security-policy');
  if (csp === null) problems.push(`${where}: no Content-Security-Policy`);
  else {
    const dirs = parseCsp(csp);
    for (const [name, need, forbid] of CSP_RULES) {
      const got = dirs[name];
      if (!got) problems.push(`${where}: CSP has no ${name}`);
      else {
        for (const n of need) if (!got.includes(n)) problems.push(`${where}: CSP ${name} lacks ${n}`);
        for (const f of forbid) if (got.includes(f)) problems.push(`${where}: CSP ${name} has ${f}`);
      }
    }
    if (dirs['script-src']?.includes("'unsafe-inline'")) problems.push(`${where}: CSP script-src has 'unsafe-inline'`);
    if (dirs['script-src']?.includes("'unsafe-eval'")) problems.push(`${where}: CSP script-src has 'unsafe-eval'`);
  }
  for (const [name, value] of PLAIN_HEADERS) {
    const got = get(name);
    if (got === null) problems.push(`${where}: no ${name}`);
    else if (got.trim() !== value) problems.push(`${where}: ${name} is "${got}", want "${value}"`);
  }
  return problems;
}

/** The headers a `_headers` file gives to the rule `/*`: a lower-case name to value map. Undefined when it has no such rule. */
export function headersOfRule(/** @type {string} */ file, rule = '/*') {
  /** @type {Record<string, string> | undefined} */
  let out;
  let inRule = false;
  for (const raw of file.split(/\r?\n/)) {
    if (raw.trim() === '' || raw.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      inRule = raw.trim() === rule;
      if (inRule) out ??= {};
      continue;
    }
    const i = raw.indexOf(':');
    if (inRule && out && i > 0) out[raw.slice(0, i).trim().toLowerCase()] = raw.slice(i + 1).trim();
  }
  return out;
}

/** Problems in the text of a built `_headers` file (undefined: the file is missing). */
export function headersFileProblems(/** @type {string | undefined} */ file) {
  if (file === undefined) return ['dist/client/_headers is missing'];
  const rule = headersOfRule(file);
  if (!rule) return ['_headers has no rule for /*'];
  return headerProblems((n) => rule[n] ?? null, '_headers /*');
}
