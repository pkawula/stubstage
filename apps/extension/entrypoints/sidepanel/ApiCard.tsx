import { useEffect, useId, useRef, useState } from 'react';
import type { MockCheck } from '@stubstage/core/check';
import type { MockDef } from '@stubstage/core/format';
import { MAX_IMPORT_BYTES } from '@stubstage/core/format';
import { readAsyncApi } from '@stubstage/core/asyncapi';
import { readOpenApi } from '@stubstage/core/openapi';
import { cardView, type ApiKind, type KeptApi } from '../../shared/api-check';
import { keptFrom, keptFromAsync } from '../../shared/api-keep';
import { explain, type Explained } from '../../shared/openapi-view';
import { store } from '../../shared/store';
import { text } from '../../shared/text/text';
import { couldNotSave } from '../../shared/text/compose';
import { Confirm } from './Confirm';
import { ExplainedBox } from './import-parts';

const ACCEPT = '.json,.yaml,.yml';
/** The time in the card moves on by itself. */
const MINUTE = 60_000;

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), MINUTE);
    return () => clearInterval(t);
  }, []);
  return now;
}

/**
 * The kept API file in the Mocks tab (issue 26, AC-11, AC-15, AC-16): name, when, how many mocks no longer match, "Changed",
 * "Replace file" and "Remove". `onRemoved`: where focus goes once the card is gone. One card per kind (issue 25): Replace and
 * Remove act on that kind only; `mocks` are the mocks of that kind.
 */
export function ApiCard({ kind, kept, mocks, checks, onRemoved }: { kind: ApiKind; kept: KeptApi; mocks: readonly MockDef[]; checks: ReadonlyMap<string, MockCheck>; onRemoved(): void }) {
  const now = useNow();
  const view = cardView(kept, mocks, checks, Math.max(now, kept.updated));
  const title = useId();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<Explained | string>();
  const [status, setStatus] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const replace = async (f: File | undefined) => {
    if (!f) return;
    setProblem(undefined);
    setStatus(undefined);
    const t = text.importErr;
    if (f.size > MAX_IMPORT_BYTES) return setProblem({ title: t.bigTitle({ text: false }), lines: [t.tooBigForApi], list: [], fix: t.bigFix({ text: false }) });
    setBusy(true);
    try {
      const body = await f.text();
      // Files on other sites are never loaded here: what they hold is not checked (the card says so).
      // Old marks and mocks are read under the store lock, so a mark saved meanwhile is kept.
      let w;
      if (kind === 'asyncapi') {
        const r = readAsyncApi(body);
        if (!r.ok) return setProblem(explain(r.errors, false));
        w = await store().keepApi((old, saved) => keptFromAsync(f.name, r.file, Date.now(), saved ?? mocks, old), kind);
      } else {
        const r = readOpenApi(body);
        if (!r.ok) return setProblem(explain(r.errors, false));
        w = await store().keepApi((old, saved) => keptFrom(f.name, r.file, Date.now(), saved ?? mocks, old), kind);
      }
      if (!w.ok) return setProblem(w.error.message);
      setStatus(text.check.keptFor({ name: f.name }));
    } catch (e) {
      setProblem(couldNotSave(e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setAsking(false);
    setProblem(undefined);
    const r = await store().removeApi(kind);
    if (!r.ok) return setProblem(r.error.message);
    onRemoved();
  };

  return (
    <>
      <section className="api-card" aria-labelledby={title}>
        <span className="api-head">
          <strong id={title}>{view.title}</strong>
          {view.changed > 0 && (
<span className="chip cue">{text.check.changed}</span>
          )}
        </span>
        <span>{view.line}</span>
        {view.notLoaded && <span className="muted hint">{view.notLoaded}</span>}
        <span className="api-actions">
          <label htmlFor={inputId} className="sr-only">
            {text.check.replaceInput}
          </label>
          <input
            ref={input}
            id={inputId}
            type="file"
            className="sr-only"
            tabIndex={-1}
            accept={ACCEPT}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void replace(f);
            }}
          />
          <button className="secondary" disabled={busy} onClick={() => input.current?.click()}>
            {text.check.replace}
          </button>
          <button className="secondary" disabled={busy} onClick={() => setAsking(true)}>
            {text.common.remove}
          </button>
        </span>
      </section>
      <p role="status" className="sr-only">
        {problem ? '' : (status ?? '')}
      </p>
      {problem &&
        (typeof problem === 'string' ? (
          <p role="alert" className="notice bad">
            {problem}
          </p>
        ) : (
          <ExplainedBox x={problem} />
        ))}
      {asking && <Confirm title={text.check.removeTitle({ name: kept.name })} text={text.check.removeText} action={text.common.remove} onYes={() => void remove()} onNo={() => setAsking(false)} />}
    </>
  );
}
