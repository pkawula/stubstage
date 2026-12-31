import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MockDef } from '@stubstage/core/format';
import { stableJson } from '@stubstage/core/ai-payload';
import { cleanNote, standInMock, type Kind, type PendingPack } from '@stubstage/core/ai-scenarios';
import { discardPending } from '../../shared/ai-pending';
import { addThenClear, defaultTicks, formOf, marksOfScenario, mockOf, retryView, reviewView, saveScenario, scenesToAdd, ticksAfterApi, type Chip, type RowView } from '../../shared/ai-review-view';
import type { RunForm } from '../../shared/ai-run-view';
import type { KeptApi, KeptFiles } from '../../shared/api-check';
import type { J } from '../../shared/editor';
import type { LocalArea } from '../../shared/off';
import { nameOf } from '../../shared/ai-settings-view';
import { problemOf } from '../../shared/panel-view';
import type { Site } from '../../shared/site';
import { store, type StoreResult } from '../../shared/store';
import { text } from '../../shared/text/text';
import { checkText, couldNotSave, scenarioWords } from '../../shared/text/compose';
import { Confirm } from './Confirm';
import { AiErrorBox, type useConnection } from './AiParts';
import { AiNote } from './AiNote';
import { AiPreview } from './AiPreview';
import type { AiRunFlow } from './ai-run-flow';
import { Editor, type SetDraft } from './Editor';
import type { ReviewEdit } from './hooks';
import { useLanguage } from '../../shared/language-react';

const t = text.ai.gen.reviewScreen;
const local = () => browser.storage.local as unknown as LocalArea;
const toneClass = (c: Chip): string => (c.tone === 'ok' ? 'chip ok' : c.tone === 'bad' ? 'chip bad' : c.tone === 'warn' ? 'chip cue' : 'chip');

function Row({ row, ticked, onTick, onEdit }: { row: RowView; ticked: boolean; onTick: (on: boolean) => void; onEdit: () => void }) {
  const chip = useId();
  return (
    <li className="ai-row ai-review-row">
      <input type="checkbox" className="ai-tick" checked={ticked} aria-label={t.addLabel({ name: row.name })} aria-describedby={chip} onChange={(e) => onTick(e.currentTarget.checked)} />
      <strong className="grow">{row.name}</strong>
      <span id={chip} className={toneClass(row.chip)}>
        {row.chip.text}
      </span>
      <button type="button" className="link" data-edit={row.id} aria-label={t.editLabel({ name: row.name })} onClick={onEdit}>
        {t.edit}
      </button>
    </li>
  );
}

/**
 * Design AiDropped and AiEdit (#35): what the AI wrote and what it dropped, an edit of any kept scenario in the mock editor, and
 * the ones the user ticks becoming scenes. Nothing is written to the mocks until Add; an edit changes the pending pack only.
 */
export function AiReview({ pack, api, focus, flow, review, conn, site, onAdded, onRetry }: { pack: PendingPack; api: KeptApi | undefined; focus: boolean; flow: AiRunFlow; review: ReviewEdit; conn: ReturnType<typeof useConnection>; site?: Site; onAdded: (firstMock: string, scenes: number) => void; onRetry: (form: RunForm) => void }) {
  const language = useLanguage(); // the words of the view follow the language
  const view = useMemo(() => (void language, reviewView(pack, api)), [pack, api, language]);
  // A retry round replaces this screen with the progress screen: what was ticked comes back, and the new scenarios start ticked.
  const [memo] = useState(() => flow.ticks.read(pack.packId));
  const [ticks, setTicks] = useState<ReadonlySet<string>>(() => {
    const m = memo;
    if (!m) return new Set(defaultTicks(view));
    const known = new Set(m.known);
    return new Set([...m.ticked.filter((id) => view.rows.some((r) => r.id === id)), ...defaultTicks(view).filter((id) => !known.has(id))]);
  });
  // The open edit is held in the panel (#252). One of another pack never shows: scenario ids repeat.
  const { setEdit } = review;
  const draft = review.edit?.packId === pack.packId ? review.edit.draft : undefined;
  const setDraft: SetDraft = (next) =>
    setEdit((old) => {
      const mine = old?.packId === pack.packId ? old : undefined;
      if (typeof next !== 'function') return next ? { packId: pack.packId, draft: next } : mine ? undefined : old;
      const d = next(mine?.draft);
      return d === mine?.draft ? old : d && { packId: pack.packId, draft: d };
    });
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const touched = useRef(false);
  useEffect(() => {
    touched.current = memo?.touched ?? false;
  }, [memo]);
  const seenApi = useRef(api);
  const [asking, setAsking] = useState(false);
  // The retry round (#109): the note, then the preview of what is sent.
  const [step, setStep] = useState<'none' | 'note' | 'preview'>('none');
  const [note, setNote] = useState('');
  const retry = useMemo(() => (void language, retryView(pack, api, conn, flow.phase.kind === 'running')), [pack, api, conn, flow.phase.kind, language]);
  const source = useMemo(() => (retry.endpoint ? { mock: standInMock(retry.endpoint), endpoints: [retry.endpoint] } : undefined), [retry.endpoint]);
  const forRun = useMemo(() => ({ slots: retry.open, note }), [retry.open, note]);
  const why = useId();
  const back = useRef<string>(undefined);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) title.current?.focus();
  }, [focus]);
  // Back from the editor: focus goes to that row's Edit button.
  useEffect(() => {
    if (back.current === undefined || draft) return;
    document.querySelector<HTMLElement>(`[data-edit="${CSS.escape(back.current)}"]`)?.focus();
    back.current = undefined;
  }, [draft]);

  // The API file loads after the pack can show: when it first arrives, drifted rows are unticked unless the user already ticked.
  useEffect(() => {
    const first = seenApi.current === undefined && api !== undefined;
    seenApi.current = api;
    if (first) setTicks((old) => ticksAfterApi(old, touched.current, view));
  }, [api, view]);

  useEffect(() => {
    flow.ticks.write({ packId: pack.packId, ticked: [...ticks], known: view.rows.map((r) => r.id), touched: touched.current });
  }, [flow.ticks, pack.packId, ticks, view]);

  // Scenarios a retry round adds while the review is open (the pack arrives from storage after the round ends) start ticked.
  const known = useRef<Set<string>>(undefined);
  useEffect(() => {
    const seen = known.current ?? new Set(memo ? memo.known : view.rows.map((r) => r.id));
    const fresh = view.rows.filter((r) => !seen.has(r.id) && !r.drift).map((r) => r.id);
    known.current = new Set(view.rows.map((r) => r.id));
    if (fresh.length > 0) setTicks((old) => new Set([...old, ...fresh]));
  }, [view, memo]);

  const chosen = view.rows.filter((r) => ticks.has(r.id));
  const tick = (id: string, on: boolean) => {
    touched.current = true;
    setTicks((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const editing = draft ? pack.scenarios.find((s) => s.id === draft.id) : undefined;
  if (draft && editing) {
    const row = view.rows.find((r) => r.id === editing.id)!;
    const files: KeptFiles | undefined = api ? { openapi: { ...api, marks: marksOfScenario(editing, api) } } : undefined;
    return (
      <>
        {error && (
          <p role="alert" className="notice bad">
            {error}
          </p>
        )}
        {review.kept && (
          <p role="alert" className="notice bad">
            {review.kept}
          </p>
        )}
        <Editor
          draft={draft}
          setDraft={setDraft}
          file={undefined}
          locked={false}
          tabId={undefined}
          played={undefined}
          confirmed={[]}
          files={files}
          save={async (run) => {
            const r = await run();
            setError(r.ok ? undefined : problemOf(r.error).text);
            return r.ok;
          }}
          onLeave={(to) => {
            setError(undefined);
            back.current = to;
          }}
          ai={{
            chip: row.chip,
            save: async (mock: MockDef, marks, result): Promise<StoreResult<unknown>> => {
              const r = await saveScenario(local(), pack.packId, editing.id, draft.start, mock, marks, result);
              return r === 'saved' ? { ok: true, value: undefined } : { ok: false, error: { type: 'write-failed', message: r === 'failed' ? text.ai.gen.keepFailed : r === 'conflict' ? text.editor.conflict({ deleted: false }) : t.gone } };
            },
          }}
        />
      </>
    );
  }

  const add = async () => {
    if (busy || added || chosen.length === 0) return;
    setBusy(true);
    setError(undefined);
    const { file, marks } = scenesToAdd(pack, chosen.map((r) => r.id), api);
    let failure: StoreResult<unknown> | undefined;
    const out = await addThenClear(
      async () => {
        try {
          const r = await store().addScenes(file, marks);
          if (!r.ok) failure = r;
          return r;
        } catch (e) {
          failure = { ok: false, error: { type: 'write-failed', message: couldNotSave(e instanceof Error ? e.message : String(e)) } };
          return failure;
        }
      },
      () => discardPending(browser.storage.local),
    );
    if (out === 'failed') {
      setError(failure && !failure.ok ? problemOf(failure.error).text : undefined);
      setBusy(false);
      return;
    }
    if (out === 'stuck') {
      setAdded(true);
      setError(text.ai.gen.addedNotCleared);
      setBusy(false);
      return;
    }
    flow.clearNotice();
    onAdded(file.mocks[0]!.id, file.scenes.length);
  };
  const tryAgain = async () => {
    setAsking(false);
    if (!(await discardPending(browser.storage.local))) {
      setError(text.ai.gen.discardFailed);
      return;
    }
    flow.clearNotice();
    onRetry(formOf(pack));
  };

  return (
    <section className="flow ai" aria-labelledby="ai-h">
      <div className="stack">
        <h2 id="ai-h" ref={title} tabIndex={-1}>
          {view.title}
        </h2>
        {error && (
          <p role="alert" className="notice bad">
            {error}
          </p>
        )}
        {flow.notice?.review && flow.notice.error && <AiErrorBox error={flow.notice.error} provider={pack.provider} />}
        {flow.notice?.review && flow.notice.keep && (
          <p role="alert" className="notice bad">
            {text.ai.gen.keepFailed}
          </p>
        )}
        {view.rows.length > 0 && (
          <ul className="plain ai-rows">
            {view.rows.map((row) => (
              <Row
                key={row.id}
                row={row}
                ticked={ticks.has(row.id)}
                onTick={(on) => tick(row.id, on)}
                onEdit={() => {
                  const s = pack.scenarios.find((x) => x.id === row.id)!;
                  const mock = mockOf(s) as unknown as J;
                  setError(undefined);
                  setDraft({ id: s.id, isNew: false, start: mock, mock, view: 'form' });
                }}
              />
            ))}
          </ul>
        )}
        {view.dropped.length > 0 && (
          <details open className="ai-dropped">
            <summary>{t.dropped({ n: view.dropped.length })}</summary>
            <ul className="plain stack tight-s">
              {view.dropped.map((d) => (
                <li key={d.key} className="ai-box">
                  <span className="row">
                    <strong className="grow">{d.name}</strong>
                    <span className="chip bad">{text.ai.gen.chip.dropped}</span>
                  </span>
                  <span>
                    {d.before}{d.field && <span className="mono">{d.field}</span>}{d.after} {t.stillWrong}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {view.failed.length > 0 && (
          <details open className="ai-dropped">
            <summary>{t.notWritten({ n: view.failed.length })}</summary>
            <ul className="plain stack tight-s">
              {view.failed.map((f) => (
                <li key={f.key} className="ai-box">
                  <span className="row">
                    <strong className="grow">{f.name}</strong>
                    <span className="chip bad">{f.chip}</span>
                  </span>
                  <span>{f.reason}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {retry.open.length > 0 && (
          <div className="stack tight-s">
            <button type="button" className="secondary" disabled={busy || retry.disabled !== undefined} aria-describedby={retry.disabled ? why : undefined} onClick={() => setStep('note')}>
              {retry.label}
            </button>
            {retry.disabled && (
              <span id={why} className="muted hint">
                {retry.disabled}
              </span>
            )}
          </div>
        )}
        <p className="muted hint">{t.note}</p>
      </div>
      <div className="p-foot sheet-foot">
        <button type="button" className="secondary" disabled={busy} onClick={() => (pack.scenarios.length === 0 ? void tryAgain() : setAsking(true))}>
          {text.ai.tryAgain}
        </button>
        <button type="button" disabled={busy || added || chosen.length === 0} onClick={() => void add()}>
          {t.add({ n: chosen.length })}
        </button>
      </div>
      {step === 'note' && <AiNote initial={note} onCancel={() => (setStep('none'), setNote(''))} onContinue={(n) => (setNote(n), setStep('preview'))} />}
      {step === 'preview' && source && retry.endpoint && conn && (
        <AiPreview
          source={source}
          site={site}
          area={local()}
          provider={nameOf(pack.provider)}
          forRun={forRun}
          onCancel={() => (setStep('none'), setNote(''))}
          onConfirm={(payload) => {
            const endpoint = retry.endpoint!;
            const kinds = [...new Set(retry.open.map((s) => s.kind))] as Kind[];
            setStep('none');
            flow.startRound(
              pack,
              retry.open,
              {
                endpoint,
                kinds,
                count: retry.open.length,
                model: pack.model,
                provider: pack.provider,
                site: pack.site,
                apiName: pack.apiName,
                payloadText: stableJson(payload),
                text: checkText,
                words: scenarioWords,
                note: cleanNote(note),
                written: pack.scenarios.map((s) => ({ kind: s.kind, name: s.name, intent: s.intent })),
              },
              conn.provider,
            );
          }}
        />
      )}
      {asking && <Confirm title={t.discardTitle({ n: pack.scenarios.length })} text={t.discardText} action={t.discardYes} onYes={() => void tryAgain()} onNo={() => setAsking(false)} />}
    </section>
  );
}
