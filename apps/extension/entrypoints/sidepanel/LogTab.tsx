import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MockDef, MockFile } from '@stubstage/core/format';
import type { Who } from '@stubstage/core';
import { store } from '../../shared/store';
import { emptyLog, MAX_ENTRIES, readLog, logKey, type LogRecord, type Stored } from '../../shared/request-log';
import { text } from '../../shared/text/text';
import { helpText, whoText } from '../../shared/text/compose';
import { createFromEntry, details, logExport, logFileName, logWarning, MAX_ROWS, NO_FILTER, answerOf, shortUrl, viewOf, warning, type LogFilter } from '../../shared/log-view';
import { OffSiteWarning } from '../../shared/Warning';
import { useLanguage } from '../../shared/language-react';
import { timeOfDay } from '../../shared/text/intl';
import { OpenIcon } from './icons';
import { MoreMenu } from './MoreMenu';
import { useSay } from './Toast';

const EMPTY = emptyLog();
/** A stable id for the warning of an entry (its key, made safe for an id). */
const warnIdOf = (k: string) => `logwarn-${k.replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.charCodeAt(0).toString(16)}`)}`;

/** The request log of the tab the panel follows. */
export function LogTab({ tabId, pageUrl, file, confirmed, onCreated }: { tabId: number | undefined; /** The address of the page the panel follows (for the export). */ pageUrl?: string | undefined; /** The saved mocks: entries of a mock that may send requests to another site show its warning. */ file: MockFile | undefined; /** The confirmed destinations, for the warning. */ confirmed: readonly string[]; /** A mock was made from an entry: the panel opens it in the editor. False when it could not (an unsaved draft is open). */ onCreated(mock: MockDef): boolean }) {
  const [loaded, setLoaded] = useState<{ tab: number; record: LogRecord }>();
  const record = loaded && loaded.tab === tabId ? loaded.record : EMPTY;
  const [filter, setFilter] = useState<LogFilter>(NO_FILTER);
  const say = useSay();
  // What was opened belongs to the tab it was for.
  const [picked, setPicked] = useState<{ tab: number | undefined; k: string }>();
  const open = picked && picked.tab === tabId ? picked.k : undefined;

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

  const language = useLanguage(); // the words of the rows follow the language
  const view = useMemo(() => (void language, viewOf(record, filter)), [record, filter, language]);

  const clear = () => {
    if (tabId !== undefined) void browser.runtime.sendMessage({ type: 'clearLog', tabId });
  };
  /** The export of what fits the filter (all of it, not only the rows drawn). */
  const exported = () => logExport(record, filter, file, { version: browser.runtime.getManifest().version, page: pageUrl }, Date.now());
  const copyJson = () => {
    const { text: json, count } = exported();
    navigator.clipboard.writeText(json).then(
      () => say.ok(text.log.jsonCopied({ n: count })),
      () => say.bad(text.log.copyFailed),
    );
  };
  const exportJson = () => {
    const now = Date.now();
    const href = URL.createObjectURL(new Blob([exported().text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = href;
    a.download = logFileName(now);
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  /** Entries whose mock is being saved: a second click on one of them does nothing. */
  const saving = useRef(new Set<string>());
  const create = async (entry: Stored) => {
    if (saving.current.has(entry.k)) return;
    saving.current.add(entry.k);
    try {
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
      if (r.ok) say.ok(r.message);
      else say.bad(text.panel.notSaved, r.errors.join(' '));
    } finally {
      saving.current.delete(entry.k);
    }
  };

  return (
    <div className="stack">
      <div className="log-head">
        <div className="gname">
          <h2>{text.log.heading}</h2>
          <p role="status" className="muted">
            {text.log.seen({ seen: view.seen, dropped: view.dropped })}
            {view.missed > 0 && <strong>{text.log.missedCount({ n: view.missed })}</strong>}
          </p>
        </div>
        <MoreMenu
          label={text.log.more}
          items={() => [
            { label: text.log.copyJson, off: view.state !== 'rows', onPick: copyJson },
            { label: text.log.exportJson, off: view.state !== 'rows', onPick: exportJson },
            { label: text.common.clear, off: view.state === 'empty', danger: true, onPick: clear },
          ]}
        />
      </div>
      <div className="filters">
        <input type="search" dir="auto" aria-label={text.log.filter} placeholder={text.log.filter} value={filter.text} onChange={(e) => setFilter({ ...filter, text: e.target.value })} />
        <div className="row pair">
          <select aria-label={text.common.method} value={filter.method} onChange={(e) => setFilter({ ...filter, method: e.target.value })}>
            <option value="">{text.mocks.anyMethod}</option>
            {view.methods.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <select aria-label={text.common.answeredBy} value={filter.who} onChange={(e) => setFilter({ ...filter, who: e.target.value as Who | '' })}>
            <option value="">{text.log.anyAnswer}</option>
            {(['mock', 'real', 'missed', 'aborted'] as Who[]).map((w) => (
              <option key={w} value={w}>
                {whoText(w)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {view.state === 'empty' && <p>{text.log.empty}</p>}
      {view.state === 'filtered' && <p>{text.log.filtered}</p>}
      {view.fit > view.rows.length && <p>{text.log.showing({ shown: view.rows.length, fit: view.fit })}</p>}
      <ul aria-label={text.log.requests} className="plain log">
        {view.rows.map((e) => {
          const warn = logWarning(e, file, confirmed);
          return (
          <li key={e.k} data-who={e.who}>
            <button className="logrow" aria-expanded={open === e.k} aria-describedby={warn ? warnIdOf(e.k) : undefined} onClick={() => setPicked(open === e.k ? undefined : { tab: tabId, k: e.k })}>
              <span className="grow">
                <span className="mono">
                  {e.method} {shortUrl(e.url, pageUrl)}
                </span>
                <span className={`chip ${e.who === 'mock' ? 'cue' : e.who === 'missed' ? 'bad' : ''}`}>{answerOf(e)}</span>
              </span>
              <span className="muted at">{timeOfDay(e.time)}</span>
              <OpenIcon open={open === e.k} />
            </button>
            {open === e.k && (
              <section aria-label={text.log.details} className="log-more">
                <dl>
                  {details(e).map(([label, value], i) => (
                    <div key={i}>
                      <dt>{label}</dt>
                      <dd className="mono">{value}</dd>
                    </div>
                  ))}
                </dl>
                <button
                  // One double click or one held Enter makes one mock: later clicks of the same series and key repeats are dropped.
                  onClick={(ev) => ev.detail <= 1 && void create(e)}
                  onKeyDown={(ev) => ev.key === 'Enter' && ev.repeat && ev.preventDefault()}
                >
                  {text.log.createMock}
                </button>
              </section>
            )}
            {(e.cueType === 'stream' || (e.notes?.length ?? 0) > 0) && (
              <ul aria-label={text.log.stepsPlayed} aria-live="polite" className="plain notes">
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
      <details>
        <summary>{text.log.help}</summary>
        {helpText(MAX_ENTRIES, MAX_ROWS).map((h, i) => (
          <p key={i}>{h}</p>
        ))}
      </details>
    </div>
  );
}
