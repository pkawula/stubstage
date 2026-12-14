import { useState } from 'react';
import { Logo } from '../../shared/Logo';
import { setSiteOff } from '../../shared/off';
import { headerView, type HeaderState } from '../../shared/panel-view';
import { requestSite, type SiteApi } from '../../shared/site';
import { text } from '../../shared/text/text';
import type { Target } from './hooks';

const api = browser as unknown as SiteApi;

/** The site of the active tab and its on/off switch (the design, light and dark). */
export function Header({ target, state, refresh }: { target: Target; state: HeaderState | undefined; refresh: () => void }) {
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
