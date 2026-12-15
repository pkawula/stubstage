/** Prefilled GitHub issue links (gh-58f). Nothing is sent: the person reads the issue on GitHub and submits it there. Pure, no browser APIs. */

/** The repository. The website keeps the same URL as its `SOURCE_URL` (a test compares them). */
export const REPO_URL = 'https://github.com/pkawula/stubstage';

const MAX = 64;
/** Encoded size cap per value, so a run of emoji cannot push the whole URL past what browsers and GitHub accept. */
const MAX_ENCODED = 120;
const PUBLIC_NOTE = 'This issue is public. Do not include personal or private data.';

/** A value for one line of the issue: control characters (newlines too) removed, trimmed, cut to 64 characters (and to a size once encoded). */
function clean(value: string): string {
  const flat = String(value).replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  let out = '';
  for (const ch of Array.from(flat).slice(0, MAX)) {
    if (encodeURIComponent(out + ch).length > MAX_ENCODED) break;
    out += ch;
  }
  return out.trim();
}

function link(title: string, lines: string[]): string {
  const query = new URLSearchParams({ title, body: lines.join('\n'), labels: 'language' });
  return `${REPO_URL}/issues/new?${query}`;
}

/** Link for "I want a language that is not there". Without `version` and `uiLanguage` (the website) the extension lines are left out. */
export function requestLanguageUrl(context?: { version: string; uiLanguage: string }): string {
  return link('Language request', [
    'Language I would like: ',
    '',
    ...(context ? [`Extension version: ${clean(context.version)}`, `Extension language: ${clean(context.uiLanguage)}`, ''] : []),
    '- [ ] I can help translate',
    '',
    PUBLIC_NOTE,
  ]);
}

/** Link for "this translation has a problem" in one language. */
export function translationProblemUrl(context: { language: string; version: string }): string {
  const language = clean(context.language);
  return link(`Translation problem: ${language}`, [
    `Language: ${language}`,
    `Extension version: ${clean(context.version)}`,
    '',
    'What is wrong (text and where you saw it):',
    '',
    '',
    '- [ ] I can help translate',
    '',
    PUBLIC_NOTE,
  ]);
}
