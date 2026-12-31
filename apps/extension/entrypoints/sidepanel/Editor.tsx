import { useEffect, useRef, useState } from 'react';
import type { MockDef, MockFile } from '@stubstage/core/format';
import { applyFix, type MockCheck, type Problem } from '@stubstage/core/check';
import type { Chip } from '../../shared/ai-review-view';
import { applyChoices, choose, kindOfMock, markOf, openProblems, type KeptFiles, type Mark } from '../../shared/api-check';
import { checkOne } from '../../shared/api-keep';
import { followCheck } from '../../shared/check-follow';
import { idOf } from './fields';
import { bodyMatchType, conflictOf, cuesOf, describe, getIn, isDirty, isRecord, keptBad, loaderErrors, parseText, pretty, saveErrors, withBad, withChoices, type Bad, type BodyMatch, type Draft, type FieldError, type J } from '../../shared/editor';
import { warnView } from '../../shared/network-view';
import { deepEqual, store, type StoreResult } from '../../shared/store';
import { text as ui } from '../../shared/text/text';
import { OffSiteWarning } from '../../shared/Warning';
import { CheckBox, type CheckMode } from './CheckBox';
import { Form } from './Form';
import { BackIcon } from './icons';
import { MoreMenu } from './MoreMenu';
import { useSay } from './Toast';
import { Leave } from './Leave';

/** The editor on a scenario of the AI review (#35): the scenario is saved into the pending pack, not into the mocks. */
export interface AiEditing {
  /** The chip of the scenario's row. */
  chip: Chip;
  /** "Save scenario", after the check (and "Save anyway"): the draft, the problems kept on purpose, and the check result (none without an API file). */
  save(mock: MockDef, marks: Mark[], result: MockCheck | undefined): Promise<StoreResult<unknown>>;
}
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
  /** The kept API files (issue 26; one per kind since issue 25): Save checks the draft against the one of its kind. */
  files?: KeptFiles;
  /** Stubstage is on for the page this panel follows (unknown: not said). */
  live?: boolean | undefined;
  /** The AI review's edit mode (#35). */
  ai?: AiEditing;
}

/** The editor of one mock: the form or the JSON, with checks on save, a draft that survives, and care for changes made elsewhere. */
export function Editor({ draft, setDraft, file, locked, tabId, played, save, onLeave, confirmed, files, live, ai }: Props) {
  const scenes = file?.scenes ?? [];
  const [submitted, setSubmitted] = useState(false);
  // Held in the draft, so it survives a tab change and a reopen (#247).
  const bad = draft.bad ?? {};
  const say = useSay();
  const [blocked, setBlocked] = useState<string[]>();
  const [leaving, setLeaving] = useState(false);
  const [tick, setTick] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  // "Fill body" (issue 27): the seed starts at 1 each time the editor opens, and is never saved.
  const [seed, setSeed] = useState('1');
  const summary = useRef<HTMLDivElement>(null);

  // The editor starts at the top. Its focus must not scroll: a restored mock opens while Chrome's panel is still 0 px wide,
  // where the heading is far down (#269).
  useEffect(() => {
    window.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, []);
  const form = useRef<HTMLElement>(null);
  /** A mistake with no field of its own in the form (only the list above it can say it). */
  const [homeless, setHomeless] = useState(false);

  // Checks against the kept API file (issue 26). Marks made here are kept with the mock on save only (AC-14). Until then they
  // are choices in the draft, so they survive a tab change and a reopen (#257).
  // `confirm`: the box came from "Save and confirm" (gh-55), so its Save anyway also confirms that destination.
  const [check, setCheck] = useState<{ mode: CheckMode; mock: MockDef; result: MockCheck; confirm?: string[] }>();
  const [checkTick, setCheckTick] = useState(0);
  const checkRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const [backTick, setBackTick] = useState(0);
  useEffect(() => {
    if (backTick > 0) saveRef.current?.focus();
  }, [backTick]);
  // A WebSocket mock is checked against the AsyncAPI file, any other against the OpenAPI file (issue 25).
  const kept = files?.[kindOfMock(draft.mock as unknown as MockDef)];
  const savedMarks = kept?.marks.filter((m) => m.mock === draft.id) ?? [];
  const marks = applyChoices(savedMarks, draft.choices ?? []);
  /**
   * The marks a save writes with `mock`: the choices on the marks stored now, read anew (the panel may not have the API file
   * yet, and another window may have changed it). Undefined: there is no API file.
   */
  const marksNow = async (mock: MockDef): Promise<Mark[] | undefined> => {
    const api = await store().readApi(kindOfMock(mock));
    return api && applyChoices(api.marks.filter((m) => m.mock === draft.id), draft.choices ?? []);
  };
  /** As `marksNow`, for a save of this mock: without a choice it leaves the marks alone. */
  const marksToSave = async (mock: MockDef) => (draft.choices ? marksNow(mock) : undefined);
  // The type of the body condition the form shows (gh-51). Held, so typing does not change it; read anew after a JSON edit or a load.
  const [held, setHeld] = useState<{ id: string; type: BodyMatch }>();
  // A mistake of the "JSON body" box keeps its box, also when the last good JSON has the GraphQL shape.
  const bodyType = bodyMatchType(getIn(draft.mock, ['match', 'body']), bad['match.body.json'] ? 'json' : held?.id === draft.id ? held.type : undefined);
  const onBodyType = (type: BodyMatch) => setHeld({ id: draft.id, type });
  if (draft.view === 'form' && (held?.id !== draft.id || held.type !== bodyType)) onBodyType(bodyType);
  /** The type a save judges by: the JSON view has no picker. */
  const judged = draft.view === 'form' ? bodyType : undefined;
  const run = (mock: MockDef) => (kept && files ? checkOne(mock, files) : undefined);
  // A saved mock opened with problems shows them (once, as soon as the file is known); a new one only when it holds a choice.
  // With a choice and a value the check cannot read, the box waits until the mock is valid (#257).
  const [opened, setOpened] = useState(false);
  if (!opened && kept) {
    const mock = draft.mock as unknown as MockDef;
    const valid = saveErrors(draft.mock, scenes, draft.id).length === 0;
    if (valid || !draft.choices) {
      setOpened(true);
      const result = valid && (!draft.isNew || draft.choices) ? run(mock) : undefined;
      if (result && result.problems.length > 0) setCheck({ mode: 'open', mock, result });
    }
  }
  useEffect(() => {
    if (checkTick === 0) return;
    checkRef.current?.focus();
    checkRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [checkTick]);
  // The file was removed: no box.
  if (!kept && check) setCheck(undefined);

  const dirty = isDirty(draft);
  // What this editor is saving now: the saved file may show it before the draft moves its base, and that is not a change made elsewhere.
  const [saving, setSaving] = useState<J>();
  const found = conflictOf(file, draft);
  /** "Save as a new mock" is writing: a second click on it does nothing (#254). */
  const savingNew = useRef(false);
  const conflict = found === 'changed' && saving && deepEqual(file?.mocks.find((m) => m.id === draft.id), saving) ? 'none' : found;
  const json = draft.view === 'json';
  const text = draft.text ?? pretty(draft.mock);
  const parsed = json ? parseText(text) : undefined;
  const jsonProblem = parsed && !parsed.ok ? parsed.message : undefined;

  const mine = (d: Draft | undefined) => (d && d.id === draft.id ? d : undefined);
  const edit = (fn: (d: Draft) => Draft) => {
    setBlocked(undefined);
    setDraft((old) => (mine(old) ? fn(old!) : old));
  };
  /** The check box follows the cues of the draft as they become `mock` (#248). */
  const follow = (mock: J) => setCheck((old) => old && followCheck(old, draft.mock, mock));
  const change = (mock: J, reshape?: boolean) => {
    // A box that stays over a reshape keeps its mistake, also at a new cue number (#235).
    follow(mock);
    edit((d) => (reshape ? withBad({ ...d, mock }, keptBad(d.bad ?? {}, d.mock, mock)) : { ...d, mock }));
  };
  const setBad = (path: string, next: Bad | undefined) =>
    setDraft((old) => {
      const d = mine(old);
      if (!d) return old;
      const { [path]: was, ...others } = d.bad ?? {};
      if (was?.text === next?.text && was?.message === next?.message) return old;
      return withBad(d, next ? { ...d.bad, [path]: next } : others);
    });

  // A scenario in the AI review needs a name: its scene is named after it (#35).
  const noName: FieldError[] = ai && typeof draft.mock.name === 'string' && draft.mock.name.trim() === '' ? [{ path: 'name', message: ui.ai.gen.reviewScreen.nameNeeded }] : [];
  const errors: FieldError[] = submitted ? (jsonProblem ? [{ path: '', message: jsonProblem }] : [...saveErrors(draft.mock, scenes, draft.id, judged), ...noName]) : [];
  const broken: FieldError[] = Object.entries(bad).map(([path, b]) => ({ path, message: b.message }));
  const all = [...errors, ...broken];
  // A save was stopped: focus goes to the first field with a mistake (its fold is open by now), or to the list of them.
  const allRef = useRef(all);
  useEffect(() => {
    allRef.current = all;
  });
  useEffect(() => {
    if (tick === 0) return;
    const lost = allRef.current.some((e) => !document.getElementById(`${idOf(e.path.split('.'))}-err`));
    setHomeless(lost);
    const first = form.current?.querySelector<HTMLElement>('.form [aria-invalid="true"]');
    if (first && !lost) {
      first.focus();
      first.scrollIntoView?.({ block: 'center' });
    } else requestAnimationFrame(() => summary.current?.focus());
  }, [tick]);

  const toJson = () => {
    edit((d) => withBad({ ...d, view: 'json', text: pretty(d.mock) }, {}));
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
    if (p.ok && !deepEqual(p.value, draft.mock)) setHeld(undefined);
    if (p.ok) follow(p.value);
    edit((d) => ({ ...d, text: value, mock: p.ok ? p.value : d.mock }));
  };

  /** Says a save worked, and whether the mock answers now (#211). */
  const said = (title: string, mock: MockDef) => {
    const scene = scenes.find((s) => s.id === mock.sceneId);
    say.ok(title, !mock.enabled ? ui.editor.savedOff : scene?.enabled === false ? ui.mocks.sceneOff : live ? ui.editor.answersNext : undefined);
  };

  /** A save is running: a second one would write the same draft twice (#260). */
  const writing = useRef(false);

  /** Checks, then saves. True when saved. `anyway`: saves with problems against the API file left (AC-13). */
  const submit = async (anyway = false): Promise<boolean> => {
    if (writing.current) return false;
    setSubmitted(true);
    const problems = jsonProblem ? [jsonProblem] : [...saveErrors(draft.mock, scenes, draft.id, judged).map((e) => e.message), ...noName.map((e) => e.message), ...broken.map((e) => e.message)];
    if (problems.length > 0) {
      say.clear();
      setTick((n) => n + 1);
      return false;
    }
    const mock = draft.mock as unknown as MockDef;
    const result = run(mock);
    if (result && !anyway && openProblems(mock, result, marks).length > 0) {
      setCheck({ mode: 'save', mock, result });
      setCheckTick((n) => n + 1);
      return false;
    }
    const wasNew = draft.isNew;
    const start = draft.start as unknown as MockDef;
    setSaving(mock as unknown as J);
    writing.current = true;
    const ok = await save(async () => (ai ? ai.save(mock, marks, result) : wasNew ? store().createMock(mock, undefined, await marksToSave(mock)) : store().updateMock(start, mock, await marksToSave(mock))));
    writing.current = false;
    setSaving(undefined);
    if (ok && ai) {
      say.ok(ui.editor.saved({ name: mock.name }));
      done(draft.id);
      return true;
    }
    if (ok) {
      setSubmitted(false);
      said(ui.editor.saved({ name: mock.name }), mock);
      setDraft((old) => (old && old.id === draft.id ? withChoices({ ...old, isNew: false, start: mock as unknown as J }, []) : old));
      // Saved anyway: the problems stay in view, without Cancel / Save anyway.
      setCheck(result && result.problems.length > 0 ? { mode: 'open', mock, result } : undefined);
    }
    return ok;
  };

  /** A fix changes the draft and checks it again (AC-14). */
  const fix = (p: Problem) => {
    if (!check || !p.fix) return;
    // On the draft as it is now, so nothing typed since is lost.
    const base = draft.mock as unknown as MockDef;
    if (!base.sequence) return;
    const cues = base.sequence.cues.map((c, i) => (i === p.cue && c.type === 'response' ? { ...c, json: applyFix(c.json, p.fix!) } : c));
    const mock = { ...base, sequence: { ...base.sequence, cues } } as MockDef;
    let next: typeof check | undefined = check;
    try {
      const result = run(mock);
      if (result) next = { ...check, mock, result };
    } catch {
      // Another part of the draft cannot be checked (#253): only the fixed problem leaves the box.
      const problems = check.result.problems.filter((x) => x !== p);
      next = problems.length > 0 ? { ...check, result: { ...check.result, problems } } : undefined;
    }
    // The fix rewrites the body of a response cue only, and text typed over the old one goes.
    if (base.sequence.cues[p.cue]?.type === 'response') setBad(`sequence.cues.${p.cue}.json`, undefined);
    edit((d) => ({ ...d, mock: mock as unknown as J, ...(d.view === 'json' ? { text: pretty(mock as unknown as J) } : {}) }));
    setCheck(next);
    setCheckTick((n) => n + 1);
  };
  /** "Keep on purpose" (`keep`) or "Undo": a choice in the draft until it is saved. */
  const choice = (p: Problem, keep: boolean) => {
    if (!check) return;
    const m = markOf(check.mock, p);
    setDraft((old) => (mine(old) ? withChoices(old!, choose(old!.choices ?? [], m, keep, savedMarks)) : old));
    setCheckTick((n) => n + 1);
  };

  const saveAsNew = async () => {
    if (savingNew.current) return;
    const id = crypto.randomUUID();
    const mock = { ...draft.mock, id };
    setSubmitted(true);
    if (broken.length > 0 || saveErrors(mock, scenes, id, judged).length > 0) {
      say.clear();
      setTick((n) => n + 1);
      return;
    }
    const result = run(mock as unknown as MockDef);
    // The new mock gets every mark the box shows, under its own id; the old mock keeps its marks (#254).
    savingNew.current = true;
    setSaving(mock);
    const ok = await save(async () => store().createMock(mock as unknown as MockDef, undefined, (await marksNow(mock as unknown as MockDef))?.map((m) => ({ ...m, mock: id }))));
    setSaving(undefined);
    savingNew.current = false;
    if (ok) {
      setSubmitted(false);
      said(ui.editor.savedNew({ name: String((mock as J).name) }), mock as unknown as MockDef);
      setDraft((old) => (old && old.id === draft.id ? withBad({ id, isNew: false, start: mock, mock, view: old.view, ...(old.view === 'json' ? { text: pretty(mock) } : {}) }, old.bad ?? {}) : old));
      // The box is about the new mock from here on.
      setCheck(result && result.problems.length > 0 ? { mode: 'open', mock: mock as unknown as MockDef, result } : undefined);
    }
  };
  const loadSaved = () => {
    const saved = file?.mocks.find((m) => m.id === draft.id) as unknown as J | undefined;
    if (!saved) return;
    setSubmitted(false);
    setHeld(undefined);
    follow(saved);
    edit((d) => withBad({ ...d, start: saved, mock: saved, ...(d.view === 'json' ? { text: pretty(saved) } : {}) }, {}));
  };
  const restart = async () => {
    if (tabId === undefined) return;
    try {
      await browser.runtime.sendMessage({ type: 'restart', tabId, mock: draft.id });
      say.ok(ui.editor.restarted);
    } catch {
      say.bad(ui.panel.restartFailed);
    }
  };

  const hasStream = !ai && cuesOf(draft.mock).some((c) => isRecord(c) && c.type === 'stream');
  // "Play again" runs the saved mock: the restart message, then a reload of the tab so the stream starts from step 1.
  const playWhy = draft.isNew || dirty ? ui.editor.playAgainDirty : tabId === undefined ? ui.editor.playAgainNoTab : undefined;
  const playAgain = async () => {
    if (tabId === undefined) return;
    try {
      await browser.runtime.sendMessage({ type: 'restart', tabId, mock: draft.id });
      await browser.tabs.reload(tabId);
      say.ok(ui.editor.playAgainDone);
    } catch {
      say.bad(ui.editor.playAgainFailed);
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
  const warn = ai ? undefined : warnView(draft.mock as unknown as MockDef, confirmed);
  // An unsaved draft is saved and confirmed in one write (Amendment A2); a clean saved mock is confirmed and switched on.
  const unsaved = dirty || draft.isNew;
  const confirmProblems = warn && unsaved ? (jsonProblem ? [jsonProblem] : [...saveErrors(draft.mock, scenes, draft.id, judged), ...broken].map((e) => `${describe(e.path)}: ${e.message}`)) : [];
  /** `anyway`: saves with problems against the API file left, like Save anyway (AC-13). */
  const confirmTo = async (keys: string[], anyway = false) => {
    if (writing.current) return;
    // "Save anyway" comes here too: a broken box stops it like Save, and so does a draft Save refuses (#253).
    if (broken.length > 0 || (unsaved && (jsonProblem || saveErrors(draft.mock, scenes, draft.id, judged).length > 0))) {
      setSubmitted(true);
      say.clear();
      setTick((n) => n + 1);
      return;
    }
    const mock = { ...draft.mock, enabled: true } as unknown as MockDef;
    const start = draft.start as unknown as MockDef;
    // Saving here runs the same API check as Save: open problems show the box first (AC-13).
    const result = unsaved ? run(mock) : undefined;
    if (result && !anyway && openProblems(mock, result, marks).length > 0) {
      setCheck({ mode: 'save', mock, result, confirm: keys });
      setCheckTick((n) => n + 1);
      return;
    }
    let next: MockDef | undefined;
    setSaving(mock as unknown as J);
    writing.current = true;
    const ok = await save(async () => {
      const r = unsaved ? await store().saveAndConfirm(draft.isNew ? undefined : start, mock, keys, await marksToSave(mock)) : await store().confirm(draft.id, keys);
      if (r.ok) next = r.value;
      return r;
    });
    writing.current = false;
    setSaving(undefined);
    const done = next as unknown as J | undefined;
    if (ok && done) {
      setSubmitted(false);
      if (unsaved) said(ui.editor.saved({ name: next!.name }), next!);
      setDraft((old) => (old && old.id === draft.id ? withChoices({ ...old, isNew: false, start: done, mock: done, ...(old.view === 'json' ? { text: pretty(done) } : {}) }, []) : old));
      if (unsaved) {
        // Saved anyway: the problems stay in view, without Cancel / Save anyway.
        setCheck(result && result.problems.length > 0 ? { mode: 'open', mock: done as MockDef, result } : undefined);
      }
    }
  };
  const lastPlayed = !dirty && !draft.isNew && played?.id === draft.id ? played.cue : undefined;
  const name = typeof draft.mock.name === 'string' && draft.mock.name !== '' ? draft.mock.name : draft.isNew ? ui.common.newMock : ui.common.mock;

  // Announced when it comes, goes or names another site, also while typing in the form. In the JSON view it sits below the box, so it never moves the box while typing (#167).
  const warning = (
    <div aria-live="polite" data-once={unsaved || undefined}>
      {warn && (
        <OffSiteWarning
          id="editor-warn"
          warn={warn}
          onConfirm={locked || conflict !== 'none' ? undefined : () => void confirmTo(warn.keys)}
          {...(unsaved ? { button: warn.saveConfirm, problems: confirmProblems } : {})}
        />
      )}
    </div>
  );
  return (
    <section ref={form} className="stack editor" aria-label={ui.editor.label}>
      {ai && (
        <div>
          <button className="link back" onClick={leave}>
            {ui.ai.gen.reviewScreen.backToList}
          </button>
        </div>
      )}
      <div className="ed-head">
        {!ai && (
          <button type="button" className="icon ghost" aria-label={ui.ai.back} title={ui.ai.back} onClick={leave}>
            <BackIcon />
          </button>
        )}
        <div className="ed-title">
          <h2 ref={title} tabIndex={-1} className={ai ? 'sr-only' : undefined}>
            {ai ? ui.ai.gen.reviewScreen.editTitle({ name }) : draft.isNew ? ui.common.newMock : name}
          </h2>
          {/* It keeps its room when it is not shown, so what is below never moves (#167). */}
          <p role="status" className="status">
            <span className={dirty ? 'chip cue' : 'chip cue away'}>{ui.editor.unsaved}</span>
          </p>
        </div>
        {!ai && (
          <MoreMenu
            label={ui.common.more({ name })}
            items={() => [
              { label: json ? ui.editor.editAsForm : ui.editor.editAsJson, onPick: json ? toForm : toJson },
              ...(draft.isNew ? [] : [{ label: ui.editor.startFromCue, off: tabId === undefined, onPick: () => void restart() }]),
            ]}
          />
        )}
      </div>
      {conflict !== 'none' && (
        <div role="alert" className="notice bad">
          <p>{ui.editor.conflict({ deleted: conflict === 'deleted' })}</p>
          <div className="row">
            {conflict === 'changed' && (
              <button className="secondary" onClick={loadSaved}>
                {ui.editor.loadSaved}
              </button>
            )}
            <button className="secondary" disabled={locked} onClick={() => void saveAsNew()}>
              {ui.editor.saveAsNew}
            </button>
          </div>
        </div>
      )}
      {all.length > 0 && submitted && (json || homeless || all.length > 1) && (
        <div ref={summary} tabIndex={-1} className="notice bad" role="group" aria-labelledby="summary-h">
          <h3 id="summary-h">{ui.editor.stopsSave}</h3>
          <ul>
            {all.map((e, i) => (
              <li key={i}>
                {describe(e.path)}: {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {ai && (
        <div className="row wrap">
          {kept && <span className="chip">{ui.check.checkedAgainst({ name: kept.name })}</span>}
          <span className={`chip ${ai.chip.tone === 'ok' ? 'ok' : ai.chip.tone === 'bad' ? 'bad' : ai.chip.tone === 'warn' ? 'cue' : ''}`.trim()}>{ai.chip.text}</span>
        </div>
      )}
      {ai && (
        <div className="row">
          <button className="secondary" onClick={json ? toForm : toJson}>
            {json ? ui.editor.editAsForm : ui.editor.editAsJson}
          </button>
        </div>
      )}
      {blocked && (
        <div role="alert" className="notice bad">
          <p>{ui.editor.cannotShow}</p>
          <ul>
            {blocked.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      {!json && warning}
      {json ? (
        <div className="field">
          <label htmlFor="json-box">{ui.editor.asJson}</label>
          <textarea id="json-box" dir="ltr" className="box tall" spellCheck={false} value={text} aria-invalid={jsonProblem ? true : undefined} aria-describedby={[jsonProblem ? 'json-err' : '', warn ? 'editor-warn' : ''].join(' ').trim() || undefined} onChange={(e) => typeJson(e.target.value)} />
          {jsonProblem && (
            <p id="json-err" role="status" className="err">
              {jsonProblem}
            </p>
          )}
          {warning}
        </div>
      ) : (
        <Form bodyType={bodyType} onBodyType={onBodyType} hideScene={!!ai} fresh={draft.isNew} mock={draft.mock} change={change} errors={errors} bad={bad} setBad={setBad} scenes={scenes} played={lastPlayed} fill={kept ? { endpoints: kept.endpoints, seed, setSeed } : undefined} />
      )}
      {hasStream && (
        <div className="stack tight-s">
          <div>
            <button className="secondary" disabled={playWhy !== undefined} aria-describedby="pa-why" onClick={() => void playAgain()}>
              {ui.editor.playAgain}
            </button>
          </div>
          <p id="pa-why" className="muted hint">
            {playWhy ?? ui.editor.playAgainHint}
          </p>
        </div>
      )}
      {check && kept && (
        <CheckBox
          ref={checkRef}
          mode={check.mode}
          name={kept.name}
          mock={check.mock}
          result={check.result}
          marks={marks}
          busy={saving !== undefined}
          ai={!!ai}
          onFix={fix}
          onMark={(p) => choice(p, true)}
          onUndo={(p) => choice(p, false)}
          onCancel={() => {
            setCheck(undefined);
            setBackTick((n) => n + 1);
          }}
          onSave={(anyway) => void (check.confirm !== undefined ? confirmTo(check.confirm, anyway) : submit(anyway))}
        />
      )}
      {check?.mode !== 'save' && (
      <div className="row even bar">
        <button className="secondary" onClick={leave}>
          {draft.isNew || ai ? ui.common.cancel : ui.editor.back}
        </button>
        <button ref={saveRef} data-once disabled={locked || conflict !== 'none'} onClick={() => void submit()}>
          {ai ? ui.ai.gen.reviewScreen.save : ui.common.save}
        </button>
      </div>
      )}
      {leaving && (
        <Leave
          onStay={() => setLeaving(false)}
          onDiscard={() => {
            setLeaving(false);
            done(draft.isNew ? 'new' : draft.id);
          }}
          onSave={() => {
            setLeaving(false);
            void submit().then((ok) => ok && !ai && done(draft.id));
          }}
        />
      )}
    </section>
  );
}
