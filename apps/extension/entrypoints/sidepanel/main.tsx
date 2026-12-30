import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ImportTab } from './ImportTab';
import { AiPanel } from './AiGenerate';
import { useAiRun } from './ai-run-flow';
import { useImport } from './import-flow';
import { text } from '../../shared/text/text';
import { useConfirmed } from '../../shared/Warning';
import { isDirty, startMock, type J, type StartKind } from '../../shared/editor';
import { problemOf } from '../../shared/panel-view';
import type { FeedbackType, MockDef } from '@stubstage/core/format';
import type { StoreResult } from '../../shared/store';
import { Editor } from './Editor';
import { Feedback } from './Feedback';
import { Header } from './Header';
import { useApi, useData, useDraft, usePlayed, useReviewEdit, useSite, useTarget } from './hooks';
import { checksOfFiles } from '../../shared/api-keep';
import { NewMock } from './NewMock';
import { DoneBox } from './DoneBox';
import { ToastProvider, useSay } from './Toast';
import { LogTab } from './LogTab';
import { MocksTab } from './MocksTab';
import { RecordBanner, RecordScreen } from './RecordView';
import { useRecording } from './record-flow';
import { recordBlocked } from '../../shared/record-view';
import '../../shared/theme.css';
import { mount } from '../../shared/language-react';

type TabName = 'Mocks' | 'Log' | 'Import' | 'AI';
const TABS: readonly TabName[] = ['Mocks', 'Log', 'Import', 'AI'];

/** The side panel: the site of the active tab with its switch, then Mocks, Log, Import and AI. */
function Panel() {
  const target = useTarget();
  const site = useSite(target);
  const { data, reload } = useData();
  const confirmed = useConfirmed();
  const [tab, setTab] = useState<TabName>('Mocks');
  const [query, setQuery] = useState('');
  const { draft, setDraft, kept } = useDraft();
  const reviewEdit = useReviewEdit();
  const played = usePlayed(target.tabId);
  const [back, setBack] = useState<string>();
  // "New mock" was pressed: the screen that asks what should happen, in place of the list.
  const [picking, setPicking] = useState(false);
  const say = useSay();
  const tabs = useRef<HTMLDivElement>(null);
  // The feedback form (#59) shows over the tabs; they stay mounted (hidden), so an open editor and its draft are untouched.
  const [feedback, setFeedback] = useState<FeedbackType>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const reportButton = useRef<HTMLButtonElement>(null);
  const feedbackButton = useRef<HTMLButtonElement>(null);
  // Each press of the bug button while the form is open: the form switches to Bug report, what is typed there stays.
  const [bugAsks, setBugAsks] = useState(0);
  const openFeedback = (type: FeedbackType, from: HTMLButtonElement | null) => {
    if (feedback) {
      if (type === 'bug') setBugAsks((n) => n + 1);
      return;
    }
    opener.current = from;
    setFeedback(type);
  };
  const closeFeedback = () => {
    setFeedback(undefined);
    requestAnimationFrame(() => opener.current?.focus());
  };
  // The import (a network log read in a worker, an API file, a mock file) stays here, so it goes on while another tab is shown.
  const importSite = site.state?.kind === 'allowed' || site.state?.kind === 'wider' ? site.state.site.pattern : undefined;
  const imp = useImport(confirmed, importSite);
  // An AI scenario run (#34) stays here too: it goes on while another tab is shown, and closing the panel cancels it.
  const ai = useAiRun();
  /** A recording stopped (#272): its screen takes the place of a mock with nothing unsaved; a mock with changes stays. */
  const showStopped = () => {
    setTab('Mocks');
    // Only with a clean mock open here: any write without one removes the kept draft, which may be another window's.
    if (draft && !isDirty(draft)) setDraft((old) => (old && isDirty(old) ? old : undefined));
  };
  // A recording of this panel's tab (#22): only in this panel's memory.
  const rec = useRecording(() => {
    // Stopped by itself: a dialog of the open mock, with what is typed there, stays too.
    if (tab === 'Mocks' && document.querySelector('.editor dialog[open]')) return;
    showStopped();
  });
  const recording = rec.phase.kind !== 'off';
  // Above a mock that stayed open: where the stopped recording is.
  const stopped = draft && (rec.phase.kind === 'pick' || rec.phase.kind === 'empty') ? rec.phase : undefined;
  const stoppedText = stopped && [stopped.full, stopped.kind === 'pick' ? text.record.ready({ back: text.editor.back }) : text.record.readyEmpty].filter(Boolean).join(' ');
  // What happened last (mocks made, tab closed) goes at the next move: another tab, or an editor.
  const { clearNote } = rec;
  useEffect(() => {
    if (tab !== 'Mocks' || draft) clearNote();
  }, [tab, draft, clearNote]);
  const blocked = recordBlocked(site.state);
  const record = {
    blocked,
    onStart: () => {
      const s = site.state;
      if (blocked || target.tabId === undefined || (s?.kind !== 'allowed' && s?.kind !== 'wider')) return;
      setPicking(false);
      rec.start(target.tabId, s.site.host, s.site.pattern);
    },
  };
  // A recording left (discarded, made into mocks, its tab closed): focus goes back to New mock.
  const wasRecording = useRef(false);
  useEffect(() => {
    if (wasRecording.current && !recording) setBack('new');
    wasRecording.current = recording;
  }, [recording]);

  const locked = data.status === 'problem' && data.problem.locked;
  const file = data.status === 'ready' ? data.file : undefined;
  // The kept API file (issue 26): every mock is checked when the list or the file changes.
  // Issue 25: an OpenAPI and an AsyncAPI file can be kept side by side; each mock is checked against the file of its kind.
  const apiFiles = useApi();
  const anyApi = !!(apiFiles.openapi || apiFiles.asyncapi);
  const checks = useMemo(() => (anyApi && file ? checksOfFiles(file.mocks, apiFiles) : undefined), [anyApi, apiFiles, file]);
  const api = useMemo(() => (anyApi && checks ? { files: apiFiles, checks } : undefined), [anyApi, apiFiles, checks]);

  /** Runs one save. A failure is said in plain words, in view at any scroll position; the saved data is never touched by a refused save. */
  const save = useCallback(
    async (run: () => Promise<StoreResult<unknown>>): Promise<boolean> => {
      try {
        const r = await run();
        if (r.ok) say.clearBad();
        else if (r.error.type === 'storage-full') say.bad(text.panel.notSavedFull, text.panel.notSavedFullHelp);
        else say.bad(text.panel.notSaved, problemOf(r.error).text);
        // The list is read again before the editor moves its base, so it never sees its own save as a change made elsewhere.
        await reload();
        return r.ok;
      } catch (e) {
        say.bad(text.panel.notSaved, e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [reload, say],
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
      setPicking(false);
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
      if (opened) {
        setPicking(false);
        setTab('Mocks');
      }
      return opened;
    },
    [setDraft],
  );
  const onRestored = useCallback(() => setBack(undefined), []);
  // The AI review added scenes (#35): the Mocks tab shows them, focus goes to the first new one, and the count is announced.
  const [announce, setAnnounce] = useState('');
  /** The list, with focus on this mock. An editor with changes stays open. */
  const showMock = useCallback(
    (id: string) => {
      void reload();
      setPicking(false);
      setDraft((old) => (old && isDirty(old) ? old : undefined));
      setTab('Mocks');
      setBack(id);
      setQuery('');
    },
    [reload, setDraft],
  );
  const onAdded = useCallback(
    (firstMock: string, scenes: number) => {
      showMock(firstMock);
      setAnnounce(text.ai.gen.reviewScreen.added({ n: scenes }));
    },
    [showMock],
  );

  const restart = async () => {
    if (target.tabId === undefined) return;
    try {
      await browser.runtime.sendMessage({ type: 'restart', tabId: target.tabId });
      say.ok(text.panel.restartedAll);
    } catch {
      say.bad(text.panel.restartFailed);
    }
  };

  const keys = (e: KeyboardEvent, i: number) => {
    // The arrow that points to the next tab follows the reading direction (right to left: ArrowLeft is next).
    const next = document.documentElement.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const back = document.documentElement.dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    const to = e.key === next ? i + 1 : e.key === back ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    const at = (to + TABS.length) % TABS.length;
    setTab(TABS[at]!);
    tabs.current?.querySelectorAll<HTMLElement>('[role=tab]')[at]?.focus();
  };

  const footer = tab === 'Mocks' && !draft && !recording && !picking && file && (file.mocks.length > 0 || file.scenes.length > 0);

  return (
    <div className="panel">
      <Header target={target} state={site.state} refresh={site.refresh} onReport={() => openFeedback('bug', reportButton.current)} reportRef={reportButton} />
      {feedback && (
        <div className="p-body">
          <Feedback start={feedback} bugAsks={bugAsks} file={file} tabId={target.tabId} onClose={closeFeedback} />
        </div>
      )}
      <div role="tablist" aria-label={text.panel.label} className="tabs" ref={tabs} hidden={!!feedback}>
        {TABS.map((t, i) => (
          <button key={t} role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls="tabpanel" tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)} onKeyDown={(e) => keys(e, i)}>
            {text.panel.tabs[t]}
          </button>
        ))}
      </div>
      {rec.phase.kind === 'on' && !feedback && (
        <RecordBanner
          host={rec.phase.host}
          startedAt={rec.phase.startedAt}
          onStop={() => {
            rec.stop();
            showStopped();
            // The Stop button is gone: a mock that stayed open gets focus on its heading (a closed one is not there).
            requestAnimationFrame(() => document.querySelector<HTMLElement>('.editor .ed-title h2')?.focus());
          }}
        />
      )}
      <div aria-live="polite" className="sr-only">
        {announce && <p role="status">{announce}</p>}
      </div>
      {/* Outside the tab's content, so it is in the page before its text and says it once, whichever tabs are shown after. */}
      <div aria-live="polite" className="sr-only">
        {stopped && <p role="status">{stoppedText}</p>}
      </div>
      <div role="tabpanel" id="tabpanel" aria-labelledby={`tab-${tab}`} className="p-body" hidden={!!feedback}>
        {tab === 'Mocks' && (
          <>
            {data.status === 'loading' && (
              <p role="status" className="muted">
                {text.panel.loading}
              </p>
            )}
            {data.status === 'problem' && (
              <p role="alert" className="notice bad">
                {data.problem.text}
              </p>
            )}
            {kept && (
              <p role="alert" className="notice bad">
                {kept}
              </p>
            )}
            {stopped && (
              <p className="notice cue" data-stopped>
                {stoppedText}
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
                live={site.state?.kind === 'allowed' || site.state?.kind === 'wider' ? !site.state.off : undefined}
                onLeave={(to) => {
                  setBack(to);
                  setQuery('');
                  rec.focusStopped();
                }}
              />
            ) : data.status === 'loading' ? null : recording ? (
              <RecordScreen rec={rec} />
            ) : picking && !locked && file ? (
              <NewMock
                onPick={onNew}
                record={record}
                onCancel={() => {
                  setPicking(false);
                  setBack('new');
                }}
              />
            ) : (
              <>
                {rec.note && <DoneBox done={rec.note} file={file} confirmed={confirmed} save={save} />}
                <MocksTab file={file} locked={locked || !file} query={query} setQuery={setQuery} onOpen={onOpen} onNew={() => setPicking(true)} restore={back} onRestored={onRestored} save={save} confirmed={confirmed} api={api} />
              </>
            )}
          </>
        )}
        {tab === 'Log' && <LogTab tabId={target.tabId} pageUrl={target.url} file={file} onCreated={onCreated} />}
        {tab === 'AI' && (
          <AiPanel flow={ai} review={reviewEdit} api={apiFiles.openapi} site={site.state && site.state.kind !== 'unsupported' && site.state.kind !== 'hidden' && site.state.kind !== 'none' && site.state.kind !== 'allow' ? site.state.site : undefined} onImport={() => setTab('Import')} onDone={() => setTab('Mocks')} onAdded={onAdded} />
        )}
        {tab === 'Import' && (
          <ImportTab imp={imp} file={file} blocked={data.status === 'problem' ? data.problem.text : undefined} confirmed={confirmed} save={save} onShow={showMock} />
        )}
      </div>
      {footer && (
        <div className="p-foot" hidden={!!feedback}>
          <button className="secondary" disabled={target.tabId === undefined} onClick={() => void restart()}>
            {text.panel.startAll}
          </button>
          <button data-new disabled={locked} onClick={() => setPicking(true)}>
            {text.common.newMock}
          </button>
        </div>
      )}
      <div className="p-more" hidden={!!feedback}>
        <button ref={feedbackButton} className="link" onClick={() => openFeedback('feedback', feedbackButton.current)}>
          {text.feedback.types.feedback}
        </button>
      </div>
    </div>
  );
}

mount(() => (
  <ToastProvider>
    <Panel />
  </ToastProvider>
));
