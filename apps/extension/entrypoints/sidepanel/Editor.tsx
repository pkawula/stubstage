import { useEffect, useRef, useState } from 'react';
import type { MockDef, MockFile } from '@stubstage/core/format';
import { conflictOf, cuesOf, describe, isDirty, loaderErrors, parseText, pretty, saveErrors, type Draft, type FieldError, type J } from '../../shared/editor';
import { warnView } from '../../shared/network-view';
import { deepEqual, store, type StoreResult } from '../../shared/store';
import { OffSiteWarning } from '../../shared/Warning';
import { Form } from './Form';
import { Leave } from './Leave';

export type SetDraft = (next: Draft | undefined | ((old: Draft | undefined) => Draft | undefined)) => void;
interface Props {
  draft: Draft;
  setDraft: SetDraft;
  file: MockFile | undefined;
  /** Every save control is off (broken or newer data). */
  locked: boolean;
  tabId: number | undefined;
  /** The cue (from 1) that last answered in this tab. */
  played: { id: string; cue: number } | undefined;
  save(run: () => Promise<StoreResult<unknown>>): Promise<boolean>;
  /** The editor was left; `returnTo` is what had focus in the list ('new' or a mock id). */
  onLeave(returnTo: string): void;
  /** Confirmed destinations (gh-55). */
  confirmed: readonly string[];
}

/** The editor of one mock: the form or the JSON, with checks on save, a draft that survives, and care for changes made elsewhere. */
export function Editor({ draft, setDraft, file, locked, tabId, played, save, onLeave, confirmed }: Props) {
  const scenes = file?.scenes ?? [];
  const [submitted, setSubmitted] = useState(false);
  const [bad, setBadState] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string>();
  const [blocked, setBlocked] = useState<string[]>();
  const [leaving, setLeaving] = useState(false);
  const [tick, setTick] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLDivElement>(null);

  useEffect(() => title.current?.focus(), []);
  useEffect(() => {
    if (tick > 0) summary.current?.focus();
  }, [tick]);

  const dirty = isDirty(draft);
  // What this editor is saving now: the saved file may show it before the draft moves its base, and that is not a change made elsewhere.
  const [saving, setSaving] = useState<J>();
  const found = conflictOf(file, draft);
  const conflict = found === 'changed' && saving && deepEqual(file?.mocks.find((m) => m.id === draft.id), saving) ? 'none' : found;
  const json = draft.view === 'json';
  const text = draft.text ?? pretty(draft.mock);
  const parsed = json ? parseText(text) : undefined;
  const jsonProblem = parsed && !parsed.ok ? parsed.message : undefined;

  const mine = (d: Draft | undefined) => (d && d.id === draft.id ? d : undefined);
  const edit = (fn: (d: Draft) => Draft) => {
    setNote(undefined);
    setBlocked(undefined);
    setDraft((old) => (mine(old) ? fn(old!) : old));
  };
  const change = (mock: J, reshape?: boolean) => {
    if (reshape) setBadState({});
    edit((d) => ({ ...d, mock }));
  };
  const setBad = (path: string, message: string | undefined) =>
    setBadState((old) => {
      if (message === undefined) {
        if (!(path in old)) return old;
        return Object.fromEntries(Object.entries(old).filter(([k]) => k !== path));
      }
      return old[path] === message ? old : { ...old, [path]: message };
    });

  const errors: FieldError[] = submitted ? (jsonProblem ? [{ path: '', message: jsonProblem }] : saveErrors(draft.mock, scenes, draft.id)) : [];
  const all = [...errors, ...Object.entries(bad).map(([path, message]) => ({ path, message }))];

  const toJson = () => {
    setBadState({});
    edit((d) => ({ ...d, view: 'json', text: pretty(d.mock) }));
  };
  const toForm = () => {
    if (jsonProblem) {
      setBlocked([jsonProblem]);
      return;
    }
    const problems = loaderErrors(draft.mock, scenes);
    if (problems.length > 0) {
      setBlocked(problems.map((e) => `${describe(e.path)}: ${e.message}`));
      return;
    }
    edit((d) => ({ ...d, view: 'form', text: undefined }));
  };
  const typeJson = (value: string) => {
    const p = parseText(value);
    edit((d) => ({ ...d, text: value, mock: p.ok ? p.value : d.mock }));
  };

  /** Checks, then saves. True when saved. */
  const submit = async (): Promise<boolean> => {
    setSubmitted(true);
    const problems = jsonProblem ? [jsonProblem] : [...saveErrors(draft.mock, scenes, draft.id).map((e) => e.message), ...Object.values(bad)];
    if (problems.length > 0) {
      setTick((n) => n + 1);
      return false;
    }
    const mock = draft.mock as unknown as MockDef;
    const wasNew = draft.isNew;
    const start = draft.start as unknown as MockDef;
    setSaving(mock as unknown as J);
    const ok = await save(() => (wasNew ? store().createMock(mock) : store().updateMock(start, mock)));
    setSaving(undefined);
    if (ok) {
      setSubmitted(false);
      setNote('Saved');
      setDraft((old) => (old && old.id === draft.id ? { ...old, isNew: false, start: mock as unknown as J } : old));
    }
    return ok;
  };

  const saveAsNew = async () => {
    const id = crypto.randomUUID();
    const mock = { ...draft.mock, id };
    setSubmitted(true);
    if (saveErrors(mock, scenes, id).length > 0) {
      setTick((n) => n + 1);
      return;
    }
    const ok = await save(() => store().createMock(mock as unknown as MockDef));
    if (ok) {
      setSubmitted(false);
      setNote('Saved as a new mock');
      setDraft((old) => (old && old.id === draft.id ? { id, isNew: false, start: mock, mock, view: old.view, ...(old.view === 'json' ? { text: pretty(mock) } : {}) } : old));
    }
  };
  const loadSaved = () => {
    const saved = file?.mocks.find((m) => m.id === draft.id) as unknown as J | undefined;
    if (!saved) return;
    setSubmitted(false);
    setBadState({});
    edit((d) => ({ ...d, start: saved, mock: saved, ...(d.view === 'json' ? { text: pretty(saved) } : {}) }));
  };
  const restart = async () => {
    if (tabId === undefined) return;
    try {
      await browser.runtime.sendMessage({ type: 'restart', tabId, mock: draft.id });
      setNote('This mock starts from cue 1 again in this tab');
    } catch {
      setNote('Could not restart the cues');
    }
  };

  const hasStream = cuesOf(draft.mock).some((c) => c.type === 'stream');
  // "Play again" runs the saved mock: the restart message, then a reload of the tab so the stream starts from step 1.
  const playWhy = draft.isNew || dirty ? 'Play again is off until you save your changes.' : tabId === undefined ? 'Play again is off: there is no page in this window to play on.' : undefined;
  const playAgain = async () => {
    if (tabId === undefined) return;
    try {
      await browser.runtime.sendMessage({ type: 'restart', tabId, mock: draft.id });
      await browser.tabs.reload(tabId);
      setNote('Restarted and reloaded the page: the stream plays from step 1');
    } catch {
      setNote('Could not play again');
    }
  };

  const leave = () => {
    if (dirty) setLeaving(true);
    else done(draft.isNew ? 'new' : draft.id);
  };
  const done = (returnTo: string) => {
    setDraft(undefined);
    onLeave(returnTo);
  };
  // Where the mock sends requests, as typed now (gh-55). Saving stays allowed: the mock then waits for the confirm.
  const warn = warnView(draft.mock as unknown as MockDef, confirmed);
  // An unsaved draft is saved and confirmed in one write (Amendment A2); a clean saved mock is confirmed and switched on.
  const unsaved = dirty || draft.isNew;
  const confirmProblems = warn && unsaved ? (jsonProblem ? [jsonProblem] : saveErrors(draft.mock, scenes, draft.id).map((e) => `${describe(e.path)}: ${e.message}`)) : [];
  const confirmTo = async (key: string) => {
    const mock = { ...draft.mock, enabled: true } as unknown as MockDef;
    const start = draft.start as unknown as MockDef;
    let next: MockDef | undefined;
    setSaving(mock as unknown as J);
    const ok = await save(async () => {
      const r = unsaved ? await store().saveAndConfirm(draft.isNew ? undefined : start, mock, key) : await store().confirm(draft.id, key);
      if (r.ok) next = r.value;
      return r;
    });
    setSaving(undefined);
    const done = next as unknown as J | undefined;
    if (ok && done) {
      setSubmitted(false);
      setNote(unsaved ? 'Saved' : undefined);
      setDraft((old) => (old && old.id === draft.id ? { ...old, isNew: false, start: done, mock: done, ...(old.view === 'json' ? { text: pretty(done) } : {}) } : old));
    }
  };
  const lastPlayed = !dirty && !draft.isNew && played?.id === draft.id ? played.cue : undefined;
  const name = typeof draft.mock.name === 'string' && draft.mock.name !== '' ? draft.mock.name : draft.isNew ? 'New mock' : 'Mock';

  return (
    <section className="stack editor" aria-label="Mock editor">
      <h2 ref={title} tabIndex={-1}>
        {draft.isNew ? 'New mock' : name}
      </h2>
      <p role="status" className="status">
        {dirty ? <span className="chip cue">Unsaved changes</span> : (note ?? '')}
      </p>
      {conflict !== 'none' && (
        <div role="alert" className="notice bad">
          <p>{conflict === 'deleted' ? 'This mock was deleted elsewhere.' : 'This mock changed elsewhere.'} Your draft is kept, and nothing was overwritten.</p>
          <div className="row">
            {conflict === 'changed' && (
              <button className="secondary" onClick={loadSaved}>
                Load the saved one
              </button>
            )}
            <button className="secondary" disabled={locked} onClick={() => void saveAsNew()}>
              Save as a new mock
            </button>
          </div>
        </div>
      )}
      {all.length > 0 && submitted && (
        <div ref={summary} tabIndex={-1} className="notice bad" role="group" aria-labelledby="summary-h">
          <h3 id="summary-h">These stop the save</h3>
          <ul>
            {all.map((e, i) => (
              <li key={i}>
                {describe(e.path)}: {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="row">
        <button className="secondary" onClick={json ? toForm : toJson}>
          {json ? 'Edit as form' : 'Edit as JSON'}
        </button>
        {!draft.isNew && (
          <button className="secondary" disabled={tabId === undefined} onClick={() => void restart()}>
            Start from cue 1
          </button>
        )}
      </div>
      {blocked && (
        <div role="alert" className="notice bad">
          <p>The form cannot show this mock yet. Fix this first:</p>
          <ul>
            {blocked.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      {/* Announced when it comes, goes or names another site, also while typing in the form. */}
      <div aria-live="polite">
        {warn && (
          <OffSiteWarning
            id="editor-warn"
            warn={warn}
            onConfirm={locked || conflict !== 'none' ? undefined : () => void confirmTo(warn.key)}
            {...(unsaved ? { button: warn.saveConfirm, problems: confirmProblems } : {})}
          />
        )}
      </div>
      {json ? (
        <div className="field">
          <label htmlFor="json-box">Mock as JSON</label>
          <textarea id="json-box" className="box tall" spellCheck={false} value={text} aria-invalid={jsonProblem ? true : undefined} aria-describedby={[jsonProblem ? 'json-err' : '', warn ? 'editor-warn' : ''].join(' ').trim() || undefined} onChange={(e) => typeJson(e.target.value)} />
          {jsonProblem && (
            <p id="json-err" role="status" className="err">
              {jsonProblem}
            </p>
          )}
        </div>
      ) : (
        <Form mock={draft.mock} change={change} errors={errors} bad={bad} setBad={setBad} scenes={scenes} played={lastPlayed} />
      )}
      {hasStream && (
        <p id="pa-why" className="muted hint">
          {playWhy ?? 'Play again restarts this mock in this tab and reloads the page, so the stream plays from step 1.'}
        </p>
      )}
      <div className="row bar">
        {hasStream && (
          <button className="secondary" disabled={playWhy !== undefined} aria-describedby="pa-why" onClick={() => void playAgain()}>
            Play again
          </button>
        )}
        <button disabled={locked || conflict !== 'none'} onClick={() => void submit()}>
          Save
        </button>
        <button className="secondary" onClick={leave}>
          {draft.isNew ? 'Cancel' : 'Back to the list'}
        </button>
      </div>
      {leaving && (
        <Leave
          onStay={() => setLeaving(false)}
          onDiscard={() => {
            setLeaving(false);
            done(draft.isNew ? 'new' : draft.id);
          }}
          onSave={() => {
            setLeaving(false);
            void submit().then((ok) => ok && done(draft.id));
          }}
        />
      )}
    </section>
  );
}
