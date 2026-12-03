import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../shared/theme.css';
import { LIVE_KEY, OFF_KEY } from '../../shared/keys';
import { readOff, setSiteOff } from '../../shared/off';
import { mocksOn, openPanel, popupState, popupView, removeSite, requestSite, watchGrants, type Outcome, type PopupState, type SiteApi } from '../../shared/site';
import { readStats, statsKey, type Stats } from '../../shared/tab-stats';

const api = browser as unknown as SiteApi;
const TICK = 'M27 16H69A7 7 0 0 1 76 23V28H53A7 7 0 0 0 53 42H69A7 7 0 0 1 76 49V73A7 7 0 0 1 69 80H27A7 7 0 0 1 20 73V68H43A7 7 0 0 0 43 54H27A7 7 0 0 1 20 47V23A7 7 0 0 1 27 16Z';

/** The logo mark (brand/logo-mark.svg). */
const Logo = () => (
  <svg width="32" height="32" viewBox="0 0 96 96" role="img" aria-label="Stubstage logo" style={{ flex: 'none', display: 'block' }}>
    <rect width="96" height="96" rx="20" fill="#E5304F" />
    <path d={TICK} fill="#FFF1EC" />
  </svg>
);

interface Data { state: PopupState; mocksOn: number; stats: Stats }

/** The popup: what Stubstage does for this tab, and the one switch (the design, light and dark). */
function Popup() {
  const [windowId, setWindowId] = useState<number>();
  const [tab, setTab] = useState<{ id?: number; url?: string }>();
  const [data, setData] = useState<Data>();
  const [outcome, setOutcome] = useState<Outcome>();
  const [panelError, setPanelError] = useState<string>();

  const refresh = useCallback(async () => {
    const t = tab;
    if (!t) return;
    const off = await readOff(browser.storage.local);
    const state = await popupState(api, t, off);
    const live = (await browser.storage.local.get(LIVE_KEY).catch(() => ({} as Record<string, unknown>)))[LIVE_KEY];
    const stats = t.id === undefined ? undefined : await readStats(browser.storage.session, t.id).catch(() => undefined);
    setData({ state, mocksOn: mocksOn(live, t.url), stats: stats ?? { answered: 0, missed: 0, flag: false, docs: {}, retired: [] } });
  }, [tab]);

  useEffect(() => {
    // The window id is read now so that "Open panel" can call sidePanel.open straight from the click.
    void browser.windows.getCurrent().then((w) => setWindowId(w.id));
    // The test build can name the tab in the address (`?tab=`), because a test opens this page as a tab.
    const named = import.meta.env.MODE === 'e2e' ? new URLSearchParams(location.search).get('tab') : null;
    const found = named !== null ? browser.tabs.get(Number(named)) : browser.tabs.query({ active: true, currentWindow: true }).then(([t]) => t);
    // It can also name the address (`?url=`): Chrome shows a test no address of a site that is not allowed, which a real popup gets from activeTab.
    const url = import.meta.env.MODE === 'e2e' ? new URLSearchParams(location.search).get('url') : null;
    void found.then((t) => setTab({ id: t?.id, url: url ?? t?.url }));
  }, []);
  useEffect(() => {
    void Promise.resolve().then(refresh);
    const onChange = (changes: Record<string, unknown>) => {
      const id = tab?.id;
      if (OFF_KEY in changes || LIVE_KEY in changes || (id !== undefined && statsKey(id) in changes)) void refresh();
    };
    browser.storage.onChanged.addListener(onChange);
    const stop = watchGrants(browser.permissions as unknown as Parameters<typeof watchGrants>[0], () => void refresh());
    return () => {
      browser.storage.onChanged.removeListener(onChange);
      stop();
    };
  }, [tab, refresh]);

  // sidePanel.open is called synchronously from the click: nothing is awaited before it.
  const open = () => {
    void openPanel(browser as unknown as Parameters<typeof openPanel>[0], windowId).then((r) => {
      if (r.ok) window.close();
      else setPanelError(r.error);
    });
  };
  // Nothing is awaited before the request either: Chrome wants it straight from the click.
  const allow = () => {
    if (tab?.id === undefined) return;
    void requestSite(api, { id: tab.id, url: tab.url }).then((r) => {
      setOutcome(r === 'granted' ? undefined : r);
      void refresh();
    });
  };
  const toggle = async (off: boolean) => {
    if (data?.state.kind !== 'allowed' && data?.state.kind !== 'wider') return;
    const r = await setSiteOff(browser.storage.local, data.state.site.pattern, off);
    setOutcome(r.ok ? undefined : { error: r.error });
    void refresh();
  };
  const remove = async () => {
    if (data?.state.kind !== 'allowed') return;
    const r = await removeSite(api, data.state.site.pattern);
    setOutcome(r.ok ? 'removed' : { removeError: r.error });
    void refresh();
  };
  const settings = (e: { preventDefault(): void }) => {
    e.preventDefault();
    void browser.runtime.openOptionsPage();
  };

  const view = data && popupView(data.state, outcome, { mocksOn: data.mocksOn, answered: data.stats.answered, latest: data.stats.latest });
  const act = (kind: string) => (kind === 'allow' ? allow : kind === 'off' ? () => void toggle(true) : () => void toggle(false));
  return (
    <main className="popup">
      <header>
        <Logo />
        <span className="word">Stubstage</span>
      </header>
      {view && (
        <>
          <h1>{view.heading}</h1>
          {view.text && <p>{view.text}</p>}
          {view.cue && <div className="notice cue"><strong>{view.cue}</strong></div>}
          {view.note && <p role="status">{view.note}</p>}
          {view.error && <p role="alert" className="notice bad">{view.error}</p>}
        </>
      )}
      {panelError && <p role="alert" className="notice bad">{panelError}</p>}
      <div className="actions">
        {view?.button?.kind === 'allow' ? (
          <>
            <button onClick={act('allow')} aria-label={view.button.label}>
              {view.button.text}
            </button>
            <button className="secondary" onClick={open}>Open panel</button>
          </>
        ) : (
          <div className="row">
            {view?.button && (
              <button className="secondary" onClick={act(view.button.kind)} aria-label={view.button.label}>
                {view.button.text}
              </button>
            )}
            <button onClick={open}>Open panel</button>
          </div>
        )}
        {view?.remove && (
          <button className="quiet" onClick={() => void remove()} aria-label={view.remove.label}>
            {view.remove.text}
          </button>
        )}
        {view?.settings && (
          <a href="#" onClick={settings}>
            {view.settings}
          </a>
        )}
        <a href="#" onClick={settings}>Settings</a>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Popup />);
