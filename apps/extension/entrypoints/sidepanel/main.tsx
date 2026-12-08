import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ImportTab } from './ImportTab';
import { useImport } from './import-flow';
import { en } from '../../shared/text/en';
import { useConfirmed } from '../../shared/Warning';
import { isDirty, startMock, type J, type StartKind } from '../../shared/editor';
import { problemOf } from '../../shared/panel-view';
import type { MockDef } from '@stubstage/core/format';
import type { StoreResult } from '../../shared/store';
import { Editor } from './Editor';
import { Header } from './Header';
import { useApi, useData, useDraft, usePlayed, useSite, useTarget } from './hooks';
import { checksOfFiles } from '../../shared/api-keep';
import { NewMenu } from './NewMenu';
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
  const confirmed = useConfirmed();
  const [tab, setTab] = useState<TabName>('Mocks');
  const [query, setQuery] = useState('');
  const { draft, setDraft, kept } = useDraft();
  const played = usePlayed(target.tabId);
  const [back, setBack] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [note, setNote] = useState<{ tab: number | undefined; text: string }>();
  const tabs = useRef<HTMLDivElement>(null);
  // The import (a network log read in a worker, an API file, a mock file) stays here, so it goes on while another tab is shown.
  const imp = useImport(confirmed);

  const locked = data.status === 'problem' && data.problem.locked;
  const file = data.status === 'ready' ? data.file : undefined;
  // The kept API file (issue 26): every mock is checked when the list or the file changes.
  // Issue 25: an OpenAPI and an AsyncAPI file can be kept side by side; each mock is checked against the file of its kind.
  const apiFiles = useApi();
  const anyApi = !!(apiFiles.openapi || apiFiles.asyncapi);
  const checks = useMemo(() => (anyApi && file ? checksOfFiles(file.mocks, apiFiles) : undefined), [anyApi, apiFiles, file]);
  const api = useMemo(() => (anyApi && checks ? { files: apiFiles, checks } : undefined), [anyApi, apiFiles, checks]);

  /** Runs one save. A failure is shown in plain words; the saved data is never touched by a refused save. */
  const save = useCallback(
    async (run: () => Promise<StoreResult<unknown>>): Promise<boolean> => {
      try {
        const r = await run();
        setFailure(r.ok ? undefined : problemOf(r.error).text);
        // The list is read again before the editor moves its base, so it never sees its own save as a change made elsewhere.
        await reload();
        return r.ok;
      } catch (e) {
        setFailure(en.common.couldNotSave(e instanceof Error ? e.message : String(e)));
        return false;
      }
    },
    [reload],
  );
  const fileRef = useRef(file);
  useEffect(() => {
    fileRef.current = file;
  }, [file]);
  const edit = useCallback(
    (mock: MockDef) => setDraft({ id: mock.id, isNew: false, start: mock as unknown as J, mock: mock as unknown as J, view: 'form' }),
    [setDraft],
  );
  const onOpen = useCallback(
    (id: string) => {
      const mock = fileRef.current?.mocks.find((m) => m.id === id);
      if (mock) edit(mock);
    },
    [edit],
  );
  const onNew = useCallback(
    (kind: StartKind) => {
      const mock = startMock(kind, crypto.randomUUID()) as unknown as J;
      setDraft({ id: mock.id as string, isNew: true, start: mock, mock, view: 'form' });
    },
    [setDraft],
  );
  /** "Create mock" in the log: the new mock opens in the editor, unless unsaved changes are open there. */
  const onCreated = useCallback(
    (mock: MockDef) => {
      let opened = false;
      setDraft((old) => {
        if (old && isDirty(old)) return old;
        opened = true;
        return { id: mock.id, isNew: false, start: mock as unknown as J, mock: mock as unknown as J, view: 'form' };
      });
      if (opened) setTab('Mocks');
      return opened;
    },
    [setDraft],
  );
  const onRestored = useCallback(() => setBack(undefined), []);

  const restart = async () => {
    if (target.tabId === undefined) return;
    try {
      await browser.runtime.sendMessage({ type: 'restart', tabId: target.tabId });
      setNote({ tab: target.tabId, text: en.panel.restartedAll });
    } catch {
      setNote({ tab: target.tabId, text: en.panel.restartFailed });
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

  const footer = tab === 'Mocks' && !draft && file && (file.mocks.length > 0 || file.scenes.length > 0);

  return (
    <div className="panel">
      <Header target={target} state={site.state} refresh={site.refresh} />
      <div role="tablist" aria-label={en.panel.label} className="tabs" ref={tabs}>
        {TABS.map((t, i) => (
          <button key={t} role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls="tabpanel" tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)} onKeyDown={(e) => keys(e, i)}>
            {en.panel.tabs[t]}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="tabpanel" aria-labelledby={`tab-${tab}`} className="p-body">
        {tab === 'Mocks' && (
          <>
            {data.status === 'loading' && (
              <p role="status" className="muted">
                {en.panel.loading}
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
            {kept && (
              <p role="alert" className="notice bad">
                {kept}
              </p>
            )}
            {draft ? (
              <Editor
                draft={draft}
                setDraft={setDraft}
                file={file}
                locked={locked}
                tabId={target.tabId}
                played={played}
                save={save}
                confirmed={confirmed}
                files={apiFiles}
                onLeave={(to) => {
                  setBack(to);
                  setQuery('');
                }}
              />
            ) : data.status === 'loading' ? null : (
              <MocksTab file={file} locked={locked || !file} query={query} setQuery={setQuery} onOpen={onOpen} onNew={onNew} restore={back} onRestored={onRestored} save={save} confirmed={confirmed} api={api} />
            )}
            {note && note.tab === target.tabId && (
              <p role="status" className="notice ok">
                {note.text}
              </p>
            )}
          </>
        )}
        {tab === 'Log' && <LogTab tabId={target.tabId} file={file} onCreated={onCreated} />}
        {tab === 'Import' && (
          <ImportTab imp={imp} file={file} blocked={data.status === 'problem' ? data.problem.text : undefined} />
        )}
      </div>
      {footer && (
        <div className="p-foot">
          <button className="secondary" disabled={target.tabId === undefined} onClick={() => void restart()}>
            {en.panel.startAll}
          </button>
          <NewMenu up disabled={locked} onPick={onNew} />
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Panel />);
