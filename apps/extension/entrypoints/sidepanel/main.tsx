import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { MockDef } from '@stubstage/core/format';
import type { Who } from '@stubstage/core';
import { store } from '../../shared/store';
import { emptyLog, readLog, logKey, type LogRecord, type Stored } from '../../shared/request-log';
import { createFromEntry, details, EMPTY_TEXT, FILTERED_TEXT, HELP, NO_FILTER, summary, viewOf, warning, WHO_TEXT, type LogFilter } from '../../shared/log-view';
import { Network } from './Network';
import '../../shared/theme.css';

/** The tab the log is for: the active tab. The test build can name one in the address (`?tab=`), because a test opens this page as a tab. */
async function currentTab(): Promise<number | undefined> {
  if (import.meta.env.MODE === 'e2e') {
    const named = new URLSearchParams(location.search).get('tab');
    if (named !== null) return Number(named);
  }
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

/** The request log of the current tab. Plain controls until issue #13 restyles it. */
function Log() {
  const [tabId, setTabId] = useState<number>();
  const [record, setRecord] = useState<LogRecord>(emptyLog());
  const [filter, setFilter] = useState<LogFilter>(NO_FILTER);
  // What was opened or answered belongs to the tab it was for.
  const [picked, setPicked] = useState<{ tab: number | undefined; k: string }>();
  const [answer, setAnswer] = useState<{ tab: number | undefined; ok: boolean; lines: string[] }>();
  const open = picked && picked.tab === tabId ? picked.k : undefined;
  const result = answer && answer.tab === tabId ? answer : undefined;

  useEffect(() => {
    const pick = () => void currentTab().then(setTabId);
    pick();
    browser.tabs.onActivated.addListener(pick);
    return () => browser.tabs.onActivated.removeListener(pick);
  }, []);
  const load = useCallback(() => {
    if (tabId === undefined) return;
    void readLog(browser.storage.session, tabId).then(setRecord, () => setRecord(emptyLog()));
  }, [tabId]);
  useEffect(() => {
    load();
    if (tabId === undefined) return;
    const onChange = (changes: Record<string, unknown>, area: string) => area === 'session' && logKey(tabId) in changes && load();
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, [load, tabId]);

  const view = useMemo(() => viewOf(record, filter), [record, filter]);
  const chosen = view.rows.find((e) => e.k === open);

  const clear = () => {
    if (tabId !== undefined) void browser.runtime.sendMessage({ type: 'clearLog', tabId });
  };
  const create = async (entry: Stored) => {
    const r = await createFromEntry((m: MockDef) => store().createMock(m), entry, crypto.randomUUID());
    setAnswer(r.ok ? { tab: tabId, ok: true, lines: [r.message] } : { tab: tabId, ok: false, lines: r.errors });
  };

  return (
    <main>
      <h1>Request log</h1>
      <p role="status">
        {view.seen} requests seen, {view.dropped} dropped
        {view.missed > 0 && <strong>, {view.missed} missed</strong>}
      </p>
      <p>
        <label>
          Filter{' '}
          <input type="search" value={filter.text} onChange={(e) => setFilter({ ...filter, text: e.target.value })} />
        </label>{' '}
        <label>
          Method{' '}
          <select value={filter.method} onChange={(e) => setFilter({ ...filter, method: e.target.value })}>
            <option value="">All</option>
            {view.methods.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>{' '}
        <label>
          Answered by{' '}
          <select value={filter.who} onChange={(e) => setFilter({ ...filter, who: e.target.value as Who | '' })}>
            <option value="">All</option>
            {(Object.keys(WHO_TEXT) as Who[]).map((w) => (
              <option key={w} value={w}>
                {WHO_TEXT[w]}
              </option>
            ))}
          </select>
        </label>{' '}
        <button onClick={clear}>Clear</button>
      </p>
      {view.state === 'empty' && <p>{EMPTY_TEXT}</p>}
      {view.state === 'filtered' && <p>{FILTERED_TEXT}</p>}
      {view.fit > view.rows.length && <p>Showing the newest {view.rows.length} of {view.fit}.</p>}
      <ul aria-label="Requests" style={{ listStyle: 'none', padding: 0 }}>
        {view.rows.map((e) => (
          <li key={e.k} data-who={e.who}>
            <button aria-expanded={open === e.k} onClick={() => setPicked(open === e.k ? undefined : { tab: tabId, k: e.k })} style={{ minHeight: 0, padding: '6px 10px', margin: '2px 0', textAlign: 'left' }}>
              {summary(e)}
            </button>
            {warning(e) && <span role="note"> {warning(e)}</span>}
          </li>
        ))}
      </ul>
      {chosen && (
        <section aria-label="Details">
          <h2>Details</h2>
          <dl>
            {details(chosen).map(([label, value], i) => (
              <div key={i}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <button onClick={() => void create(chosen)}>Create mock</button>
        </section>
      )}
      {result && (
        <div role={result.ok ? 'status' : 'alert'}>
          {result.lines.map((l, i) => (
            <p key={i}>{l}</p>
          ))}
        </div>
      )}
      <Network />
      <details>
        <summary>Help</summary>
        {HELP.map((h, i) => (
          <p key={i}>{h}</p>
        ))}
      </details>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Log />);
