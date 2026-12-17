import { useState, type Ref } from 'react';
import { Logo } from '../../shared/Logo';
import { setSiteOff } from '../../shared/off';
import { headerView, type HeaderState } from '../../shared/panel-view';
import { requestSite, type SiteApi } from '../../shared/site';
import { text } from '../../shared/text/text';
import type { Target } from './hooks';

const api = browser as unknown as SiteApi;

/** A bug (outline), for the Report a bug button. */
function BugIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2l1.9 1.9M16 2l-1.9 1.9M9 7.1V6a3 3 0 0 1 6 0v1.1" />
      <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6zM12 20v-9" />
      <path d="M6.5 9C4.6 8.8 3 7.2 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4" />
    </svg>
  );
}

/** The site of the active tab, its on/off switch (the design, light and dark), and Report a bug (#59). */
export function Header({ target, state, refresh, onReport, reportRef }: { target: Target; state: HeaderState | undefined; refresh: () => void; onReport: () => void; reportRef?: Ref<HTMLButtonElement> }) {
  const [error, setError] = useState<{ for: string; text: string }>();
  const key = `${target.tabId}|${target.url}`;
  const mine = error?.for === key ? error.text : undefined;
  const view = state && headerView(state, mine);

  const toggle = async () => {
    if (state?.kind !== 'allowed' && state?.kind !== 'wider') return;
    const r = await setSiteOff(browser.storage.local, state.site.pattern, !state.off);
    setError(r.ok ? undefined : { for: key, text: r.error });
    refresh();
  };
  // Nothing is awaited before the request: Chrome wants it straight from the click.
  const allow = () => {
    if (target.tabId === undefined) return;
    void requestSite(api, { id: target.tabId, url: target.url }).then((r) => {
      setError(r === 'granted' ? undefined : { for: key, text: text.site.accessNotGiven });
      refresh();
    });
  };

  return (
    <header className="p-head">
      <div className="p-site">
        <Logo size={30} />
        <div className="grow">
          <strong className="host">{view?.host ?? text.common.brand}</strong>
          {view?.text && <div className="muted">{view.text}</div>}
        </div>
        {view?.switch && (
          <button role="switch" aria-checked={view.switch.on} aria-label={view.switch.label} className={`switch${view.switch.on ? ' on' : ''}`} onClick={() => void toggle()}>
            <span className="track" aria-hidden="true">
              <span className="knob" />
            </span>
            {view.switch.text}
          </button>
        )}
        <button ref={reportRef} className="secondary icon" aria-label={text.feedback.reportBug} title={text.feedback.reportBug} onClick={onReport}>
          <BugIcon />
        </button>
      </div>
      {view?.allow && (
        <button onClick={allow} aria-label={view.allow.label}>
          {view.allow.text}
        </button>
      )}
      {view?.error && (
        <p role="alert" className="notice bad">
          {view.error}
        </p>
      )}
    </header>
  );
}
