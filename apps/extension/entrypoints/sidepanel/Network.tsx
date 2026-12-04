import { useCallback, useEffect, useState } from 'react';
import { DATA_KEY, OFF_KEY } from '../../shared/keys';
import { NETWORK_HELP } from '../../shared/log-view';
import { NET_KEY } from '../../shared/net-sync';
import { allowTarget, NETWORK_WARNING, networkView, parseStatus, type NetView } from '../../shared/network-view';
import { parseOff } from '../../shared/off';
import { watchGrants } from '../../shared/site';
import { store } from '../../shared/store';

/** Redirects and header changes: mocks without a rule, clashes and missing access. */
export function Network() {
  const [view, setView] = useState<NetView>();
  const [refused, setRefused] = useState<string>();
  const load = useCallback(() => {
    void (async () => {
      const file = await store().read();
      if (!file.ok) return setView({ error: file.error.message, rows: [] });
      const [local, session, grants] = await Promise.all([browser.storage.local.get(OFF_KEY), browser.storage.session.get(NET_KEY), browser.permissions.getAll()]);
      setView(networkView(file.value, { origins: grants.origins ?? [], off: parseOff(local[OFF_KEY]) }, parseStatus(session[NET_KEY])));
    })().catch((e: unknown) => setView({ error: String(e), rows: [] }));
  }, []);
  useEffect(() => {
    load();
    const onChange = (changes: Record<string, unknown>) => (DATA_KEY in changes || OFF_KEY in changes || NET_KEY in changes) && load();
    browser.storage.onChanged.addListener(onChange);
    const stop = watchGrants(browser.permissions, load);
    return () => {
      browser.storage.onChanged.removeListener(onChange);
      stop();
    };
  }, [load]);
  const allow = async (pattern: string) => {
    const r = await allowTarget(browser as never, pattern);
    setRefused(r === 'granted' ? undefined : pattern);
    load();
  };
  if (!view || (view.rows.length === 0 && view.error === undefined)) return null;
  return (
    <section aria-labelledby="network-title" className="stack">
      <h2 id="network-title">Redirects and headers</h2>
      <p className="muted">{NETWORK_HELP}</p>
      <p className="notice">{NETWORK_WARNING}</p>
      {view.error !== undefined && <p role="alert" className="notice bad">{view.error}</p>}
      <ul className="plain">
        {view.rows.map((row) => (
          <li key={row.id} className="mock">
            <strong>{row.name}</strong>
            {row.lines.map((l) => (
              <p key={l}>{l}</p>
            ))}
            {row.clashes.map((c) => (
              <p key={c} role="note" className="notice">
                {c}
              </p>
            ))}
            {row.needs.map((n) => (
              <p key={n.pattern}>
                {n.text} <button className="secondary" onClick={() => void allow(n.pattern)}>{n.label}</button>
                {refused === n.pattern && <span role="alert"> Access was not given</span>}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
