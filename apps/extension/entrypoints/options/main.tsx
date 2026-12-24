import { DONATE_URL } from '@stubstage/core/donate-link';
import { useCallback, useEffect, useRef, useState } from 'react';
import '../../shared/theme.css';
import { mount } from '../../shared/language-react';
import { Logo } from '../../shared/Logo';
import { Share } from '../../shared/Share';
import { LanguagePicker } from './LanguagePicker';
import { text } from '../../shared/text/text';
import { listGrants, removeSite, watchGrants, type Grant, type SiteApi } from '../../shared/site';

const api = browser as unknown as SiteApi;
const EMPTY = '';

/** What Chrome has granted, and the sharing of mock files. */
function Settings() {
  const [grants, setGrants] = useState<Grant[]>();
  const [error, setError] = useState<string>();
  const [removed, setRemoved] = useState(false);
  /** Where focus goes once the list shows the change: a grant's origin, or EMPTY for the empty state. */
  const [focusKey, setFocusKey] = useState<string>();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const empty = useRef<HTMLDivElement>(null);
  const load = useCallback(() => void listGrants(api).then(setGrants, (e: unknown) => setError(String(e))), []);
  useEffect(() => {
    load();
    return watchGrants(browser.permissions, load);
  }, [load]);
  useEffect(() => {
    if (focusKey === undefined || !grants) return;
    const el = focusKey === EMPTY ? empty.current : buttons.current.get(focusKey);
    if (!el) return;
    el.focus();
    setFocusKey(undefined);
  }, [focusKey, grants]);
  const remove = async (g: Grant) => {
    const i = grants?.findIndex((x) => x.origin === g.origin) ?? -1;
    const near = grants?.[i + 1] ?? grants?.[i - 1];
    const r = await removeSite(api, g.origin);
    if (r.ok) {
      setError(undefined);
      setRemoved(true);
      setFocusKey(near?.origin ?? EMPTY);
    } else {
      setError(text.options.removeFailed({ label: g.label, error: r.error }));
      buttons.current.get(g.origin)?.focus();
    }
    load();
  };
  return (
    <main className="settings">
      <header>
        <Logo />
        <h1>{text.options.pageTitle}</h1>
      </header>
      <section aria-labelledby="sites-title" className="stack">
        <h2 id="sites-title">{text.options.title}</h2>
        {error && (
          <p role="alert" className="notice bad">
            {error}
          </p>
        )}
        {removed && (
          <p role="status" className="notice">
            {text.site.reloadNote}
          </p>
        )}
        {grants?.length === 0 && (
          <div className="empty" ref={empty} tabIndex={-1}>
            <h3>{text.options.none}</h3>
            <p className="muted">{text.options.noneHint}</p>
          </div>
        )}
        {grants && grants.length > 0 && (
          <ul className="plain sites">
            {grants.map((g) => (
              <li key={g.origin}>
                <span className="site-name">
                  <span className="host">{g.wide ? g.label : g.host}</span>
                  {!g.wide && <span className="chip">{g.origin.split(':')[0]}</span>}
                </span>
                <button
                  type="button"
                  className="secondary small"
                  aria-label={g.removeLabel}
                  ref={(el) => void (el ? buttons.current.set(g.origin, el) : buttons.current.delete(g.origin))}
                  onClick={() => void remove(g)}
                >
                  {text.common.remove}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Share />
      <LanguagePicker />
      <p>
        <a href={DONATE_URL} target="_blank" rel="noopener noreferrer" aria-label={`${text.options.donate} ${text.options.donateOpens}`}>
          {text.options.donate}
        </a>
      </p>
    </main>
  );
}

mount(Settings);
