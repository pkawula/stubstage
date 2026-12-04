import { useCallback, useRef, useState, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Share } from '../../shared/Share';
import { problemOf } from '../../shared/panel-view';
import type { StoreResult } from '../../shared/store';
import { Header } from './Header';
import { useData, useSite, useTarget } from './hooks';
import { LogTab } from './LogTab';
import { MocksTab } from './MocksTab';
import '../../shared/theme.css';

const TABS = ['Mocks', 'Log', 'Import'] as const;
type TabName = (typeof TABS)[number];

/** The side panel: the site of the active tab with its switch, then Mocks, Log and Import. */
function Panel() {
  const target = useTarget();
  const site = useSite(target);
  const { data, reload } = useData();
  const [tab, setTab] = useState<TabName>('Mocks');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<{ kind: 'mock'; id: string } | { kind: 'new' }>();
  const [failure, setFailure] = useState<string>();
  const [note, setNote] = useState<{ tab: number | undefined; text: string }>();
  const tabs = useRef<HTMLDivElement>(null);

  const locked = data.status === 'problem' && data.problem.locked;
  const file = data.status === 'ready' ? data.file : undefined;

  /** Runs one save. A failure is shown in plain words; the saved data is never touched by a refused save. */
  const save = useCallback(
    async (run: () => Promise<StoreResult<unknown>>): Promise<boolean> => {
      try {
        const r = await run();
        setFailure(r.ok ? undefined : problemOf(r.error).text);
        reload();
        return r.ok;
      } catch (e) {
        setFailure(`Could not save: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    },
    [reload],
  );
  const onOpen = useCallback((id: string) => setOpen({ kind: 'mock', id }), []);
  const onNew = useCallback(() => setOpen({ kind: 'new' }), []);

  const restart = async () => {
    if (target.tabId === undefined) return;
    try {
      await browser.runtime.sendMessage({ type: 'restart', tabId: target.tabId });
      setNote({ tab: target.tabId, text: 'Every mock starts from cue 1 again in this tab' });
    } catch {
      setNote({ tab: target.tabId, text: 'Could not restart the cues' });
    }
  };

  const keys = (e: KeyboardEvent, i: number) => {
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    const next = (to + TABS.length) % TABS.length;
    setTab(TABS[next]!);
    tabs.current?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
  };

  const opened = open?.kind === 'mock' ? file?.mocks.find((m) => m.id === open.id) : undefined;
  const footer = tab === 'Mocks' && !open && file && (file.mocks.length > 0 || file.scenes.length > 0);

  return (
    <div className="panel">
      <Header target={target} state={site.state} refresh={site.refresh} />
      <div role="tablist" aria-label="Panel" className="tabs" ref={tabs}>
        {TABS.map((t, i) => (
          <button key={t} role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls="tabpanel" tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)} onKeyDown={(e) => keys(e, i)}>
            {t}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="tabpanel" aria-labelledby={`tab-${tab}`} className="p-body">
        {tab === 'Mocks' && (
          <>
            {data.status === 'loading' && (
              <p role="status" className="muted">
                Loading mocks…
              </p>
            )}
            {data.status === 'problem' && (
              <p role="alert" className="notice bad">
                {data.problem.text}
              </p>
            )}
            {failure && (
              <p role="alert" className="notice bad">
                {failure}
              </p>
            )}
            {open ? (
              <section className="stack" aria-label="Mock">
                <h2>{open.kind === 'new' ? 'New mock' : (opened?.name ?? 'Mock')}</h2>
                {open.kind === 'new' ? <p>The editor for new mocks is not built yet.</p> : opened ? <pre className="code">{JSON.stringify(opened, null, 2)}</pre> : <p>This mock no longer exists.</p>}
                <button className="secondary" onClick={() => setOpen(undefined)}>
                  Back to the list
                </button>
              </section>
            ) : data.status === 'loading' ? null : (
              <MocksTab file={file} locked={locked || !file} query={query} setQuery={setQuery} onOpen={onOpen} onNew={onNew} save={save} />
            )}
            {note && note.tab === target.tabId && (
              <p role="status" className="notice ok">
                {note.text}
              </p>
            )}
          </>
        )}
        {tab === 'Log' && <LogTab tabId={target.tabId} />}
        {tab === 'Import' && <Share />}
      </div>
      {footer && (
        <div className="p-foot">
          <button className="secondary" disabled={target.tabId === undefined} onClick={() => void restart()}>
            Start all from cue 1
          </button>
          <button disabled={locked} onClick={onNew}>
            New mock
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Panel />);
