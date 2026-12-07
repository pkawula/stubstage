import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MockDef, MockFile } from '@stubstage/core/format';
import type { Who } from '@stubstage/core';
import { store } from '../../shared/store';
import { emptyLog, MAX_ENTRIES, readLog, logKey, type LogRecord, type Stored } from '../../shared/request-log';
import { en } from '../../shared/text/en';
import { createFromEntry, details, logWarning, MAX_ROWS, NO_FILTER, summary, viewOf, warning, type LogFilter } from '../../shared/log-view';
import { OffSiteWarning } from '../../shared/Warning';

const EMPTY = emptyLog();
/** A stable id for the warning of an entry (its key, made safe for an id). */
const warnIdOf = (k: string) => `logwarn-${k.replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.charCodeAt(0).toString(16)}`)}`;

/** The request log of the tab the panel follows. */
export function LogTab({ tabId, file, onCreated }: { tabId: number | undefined; /** The saved mocks: entries of a mock that may send requests to another site show its warning. */ file: MockFile | undefined; /** A mock was made from an entry: the panel opens it in the editor. False when it could not (an unsaved draft is open). */ onCreated(mock: MockDef): boolean }) {
  const [loaded, setLoaded] = useState<{ tab: number; record: LogRecord }>();
  const record = loaded && loaded.tab === tabId ? loaded.record : EMPTY;
  const [filter, setFilter] = useState<LogFilter>(NO_FILTER);
  // What was opened or answered belongs to the tab it was for.
  const [picked, setPicked] = useState<{ tab: number | undefined; k: string }>();
  const [answer, setAnswer] = useState<{ tab: number | undefined; ok: boolean; lines: string[] }>();
  const open = picked && picked.tab === tabId ? picked.k : undefined;
  const result = answer && answer.tab === tabId ? answer : undefined;

  const load = useCallback(() => {
    if (tabId === undefined) return;
    void readLog(browser.storage.session, tabId).then((record) => setLoaded({ tab: tabId, record }), () => setLoaded({ tab: tabId, record: EMPTY }));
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
    let made: MockDef | undefined;
    const r = await createFromEntry(
      async (m: MockDef) => {
        const saved = await store().createMock(m);
        if (saved.ok) made = m;
        return saved;
      },
      entry,
      crypto.randomUUID(),
    );
    if (r.ok && made && onCreated(made)) return;
    setAnswer(r.ok ? { tab: tabId, ok: true, lines: [r.message] } : { tab: tabId, ok: false, lines: r.errors });
  };

  return (
    <div className="stack">
      <h2>{en.log.heading}</h2>
      <p role="status" className="muted">
        {en.log.seen(view.seen, view.dropped)}
        {view.missed > 0 && <strong>{en.log.missedCount(view.missed)}</strong>}
      </p>
      <div className="filters">
        <label>
          {en.log.filter}
          <input type="search" value={filter.text} onChange={(e) => setFilter({ ...filter, text: e.target.value })} />
        </label>
        <label>
          {en.common.method}
          <select value={filter.method} onChange={(e) => setFilter({ ...filter, method: e.target.value })}>
            <option value="">{en.common.all}</option>
            {view.methods.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          {en.common.answeredBy}
          <select value={filter.who} onChange={(e) => setFilter({ ...filter, who: e.target.value as Who | '' })}>
            <option value="">{en.common.all}</option>
            {(Object.keys(en.log.who) as Who[]).map((w) => (
              <option key={w} value={w}>
                {en.log.who[w]}
              </option>
            ))}
          </select>
        </label>
        <button className="secondary" onClick={clear}>
          {en.common.clear}
        </button>
      </div>
      {view.state === 'empty' && <p>{en.log.empty}</p>}
      {view.state === 'filtered' && <p>{en.log.filtered}</p>}
      {view.fit > view.rows.length && <p>{en.log.showing(view.rows.length, view.fit)}</p>}
      <ul aria-label={en.log.requests} className="plain log">
        {view.rows.map((e) => {
          const warn = logWarning(e, file);
          return (
          <li key={e.k} data-who={e.who}>
            <button className="logrow" aria-expanded={open === e.k} aria-describedby={warn ? warnIdOf(e.k) : undefined} onClick={() => setPicked(open === e.k ? undefined : { tab: tabId, k: e.k })}>
              <span className={`chip ${e.who === 'mock' ? 'cue' : e.who === 'missed' ? 'bad' : ''}`}>{en.log.who[e.who]}</span>
              <span className="mono">{summary(e)}</span>
            </button>
            {(e.cueType === 'stream' || (e.notes?.length ?? 0) > 0) && (
              <ul aria-label={en.log.stepsPlayed} aria-live="polite" className="plain notes">
                {e.notes?.map((note, i) => (
                  <li key={i} className={/^(… (1 more step|\d+ more steps)\. )?(Ended|Stays|Stopped)/.test(note) ? 'end' : undefined}>
                    {note}
                  </li>
                ))}
              </ul>
            )}
            {warning(e) && (
              <span role="note" className="notice bad">
                {warning(e)}
              </span>
            )}
            {warn && <OffSiteWarning id={warnIdOf(e.k)} warn={warn} />}
          </li>
          );
        })}
      </ul>
      {chosen && (
        <section aria-label={en.log.details} className="notice">
          <h3>{en.log.details}</h3>
          <dl>
            {details(chosen).map(([label, value], i) => (
              <div key={i}>
                <dt>{label}</dt>
                <dd className="mono">{value}</dd>
              </div>
            ))}
          </dl>
          <button onClick={() => void create(chosen)}>{en.log.createMock}</button>
        </section>
      )}
      {result && (
        <div role={result.ok ? 'status' : 'alert'} className={`notice ${result.ok ? 'ok' : 'bad'}`}>
          {result.lines.map((l, i) => (
            <p key={i}>{l}</p>
          ))}
        </div>
      )}
      <details>
        <summary>{en.log.help}</summary>
        {en.log.helpText(MAX_ENTRIES, MAX_ROWS).map((h, i) => (
          <p key={i}>{h}</p>
        ))}
      </details>
    </div>
  );
}
