import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../shared/theme.css';
import { popupState, popupView, removeSite, requestSite, type PopupState, type SiteApi } from '../../shared/site';

const api = browser as unknown as SiteApi;
type Outcome = Parameters<typeof popupView>[1];

/** Plain working controls until issue #14. */
function Popup() {
  const [windowId, setWindowId] = useState<number>();
  const [tab, setTab] = useState<{ id?: number; url?: string }>();
  const [state, setState] = useState<PopupState>();
  const [outcome, setOutcome] = useState<Outcome>();
  const refresh = (t: { id?: number; url?: string }) => void popupState(api, t).then(setState);
  useEffect(() => {
    void browser.windows.getCurrent().then((w) => setWindowId(w.id));
    void browser.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
      setTab({ id: t?.id, url: t?.url });
      refresh({ id: t?.id, url: t?.url });
    });
  }, []);
  // open() must be called straight from the click, so the window id is ready beforehand.
  const open = () => {
    if (windowId !== undefined) void browser.sidePanel.open({ windowId }).then(() => window.close());
  };
  // Nothing is awaited before the request: Chrome wants it straight from the click.
  const allow = () => {
    if (tab?.id === undefined) return;
    void requestSite(api, { id: tab.id, url: tab.url }).then((r) => {
      if (r !== 'granted') setOutcome(r);
      refresh(tab);
    });
  };
  const remove = async () => {
    if (state?.kind !== 'allowed') return;
    const r = await removeSite(api, state.site.pattern);
    setOutcome(r.ok ? 'removed' : { removeError: r.error });
    refresh(tab!);
  };
  const view = state && popupView(state, outcome);
  return (
    <main>
      <h1>Stubstage</h1>
      {view && (
        <>
          <p>
            {view.host && <strong>{view.host}</strong>} {view.text}
          </p>
          {view.button && (
            <button onClick={view.button.kind === 'allow' ? allow : () => void remove()} aria-label={view.button.label}>
              {view.button.text}
            </button>
          )}
          {view.settings && <p><a href="#" onClick={(e) => { e.preventDefault(); void browser.runtime.openOptionsPage(); }}>{view.settings}</a></p>}
          {view.error && <p role="alert">{view.error}</p>}
          {view.note && <p role="status">{view.note}</p>}
        </>
      )}
      <p><a href="#" onClick={(e) => { e.preventDefault(); void browser.runtime.openOptionsPage(); }}>Settings</a></p>
      <button onClick={open}>Open panel</button>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Popup />);
