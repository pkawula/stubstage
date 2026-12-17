import { text } from './text/text';

/** The title of an extension page in the current language, or `undefined` for a page that keeps its own (test bed, offscreen). Read when the language is applied. */
export function pageTitle(pathname: string): string | undefined {
  const page = pathname.split('/').pop();
  if (page === 'options.html') return text.options.pageTitle;
  if (page === 'popup.html' || page === 'sidepanel.html') return text.common.brand;
  return undefined;
}
