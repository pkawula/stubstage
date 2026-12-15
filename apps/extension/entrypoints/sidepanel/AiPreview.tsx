import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { buildAiPayload, type AiPayload, type AiSource } from '@stubstage/core/ai-payload';
import { buildPrompt, cleanNote, instructionsTokens, outputSchema, SCENARIO_SYSTEM, type Slot } from '@stubstage/core/ai-scenarios';
import type { LocalArea } from '../../shared/off';
import { readLeftOut, setLeftOut } from '../../shared/ai-left-out';
import { previewView, toggleLeftOut, type PreviewState } from '../../shared/ai-preview-view';
import { text } from '../../shared/text/text';

interface Props {
  /** The mock and, when one fits, the kept API file. */
  source: AiSource;
  /** The panel's site; undefined when Stubstage cannot run on the page (choices then last this run only). */
  site?: { pattern: string; host: string };
  area: LocalArea;
  /** The provider name for the wording ("Send to Anthropic"); none yet: "Send". */
  provider?: string;
  /** A scenario run (#34): the slots of its first call. No example values (the option is not shown), removed counts by kind, and the estimate with instructions. */
  forRun?: { slots: readonly Slot[]; /** A retry round's note (#109): in the estimate and shown with the payload. */ note?: string };
  onConfirm(payload: AiPayload): void;
  onCancel(): void;
}

/**
 * What will be sent to an AI (issue 33), before anything is sent. A modal dialog: Escape and Cancel always cancel, focus goes
 * back to where it was. Send hands over the payload shown, once. Nothing here makes a network request.
 */
export function AiPreview({ source, site, area, provider, forRun, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const sent = useRef(false);
  const head = useId();
  const [state, setState] = useState<PreviewState>(site ? { kind: 'loading' } : { kind: 'ready' });
  const [leftOut, setList] = useState<string[]>([]);
  // Off on every open.
  const [examples, setExamples] = useState(false);
  const pattern = site?.pattern;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (!pattern) return;
    let live = true;
    void readLeftOut(area, pattern).then((r) => {
      if (!live) return;
      if (r.ok) {
        setList(r.paths);
        setState({ kind: 'ready' });
      } else setState({ kind: 'read-error' });
    });
    return () => {
      live = false;
    };
  }, [area, pattern]);

  const build = useMemo(() => buildAiPayload(source, { examples, leftOut }), [source, examples, leftOut]);
  const run = useMemo(() => {
    if (!forRun) return undefined;
    const note = forRun.note === undefined ? '' : cleanNote(forRun.note);
    return { instructionsTokens: instructionsTokens(SCENARIO_SYSTEM, buildPrompt(build.text, forRun.slots, note ? { note } : {}), outputSchema()), ...(note ? { note } : {}) };
  }, [forRun, build.text]);
  const view = previewView(build, state, site, provider, run);

  const toggle = (path: string, out: boolean) => {
    setList((l) => toggleLeftOut(l, path, out));
    if (!pattern) return;
    void setLeftOut(area, pattern, path, out).then((r) => {
      if (!r.ok) setState({ kind: 'save-error', error: r.error });
    });
  };
  const send = () => {
    if (!view.canSend || sent.current) return;
    sent.current = true;
    onConfirm(build.payload);
  };

  return (
    <dialog ref={ref} className="confirm ai-preview" aria-labelledby={head} onCancel={(e) => (e.preventDefault(), onCancel())}>
      <h2 id={head}>{view.heading}</h2>
      <p className="mono-line">{view.forLine}</p>
      {view.note && <p className="muted">{view.note}</p>}
      {view.loading && <p role="status">{view.loading}</p>}
      {view.error && (
        <p role="alert" className="notice bad">
          {view.error}
        </p>
      )}
      {view.showPayload && (
        <>
          <fieldset className="ai-fields">
            <legend>{text.ai.fieldsLegend}</legend>
            {view.noFields && <p className="muted">{view.noFields}</p>}
            {view.fields.map((f) => (
              <label key={f.path} className="ai-field">
                <input type="checkbox" checked={f.checked} disabled={f.disabled} onChange={(e) => toggle(f.path, !e.currentTarget.checked)} />
                <span className={f.checked ? 'grow' : 'grow ai-out'}>
                  <span className="mono">{f.path}</span> {f.type}
                </span>
                {f.chip && <span className="chip">{f.chip}</span>}
              </label>
            ))}
          </fieldset>
          {!forRun && (
            <label className="ai-field">
              <input type="checkbox" checked={examples} onChange={(e) => setExamples(e.currentTarget.checked)} />
              <span className="grow">{text.ai.examples}</span>
            </label>
          )}
          <div className="ai-counts" role="status">
            <strong>{text.ai.removedTitle}</strong>
            <span>{view.removed}</span>
            <span>{view.leftOut}</span>
            <span>{view.tokens}</span>
          </div>
          <pre className="ai-payload mono" tabIndex={0} aria-label={text.ai.payloadLabel}>
            {view.text}
          </pre>
        </>
      )}
      <div className="row">
        <button className="secondary" autoFocus onClick={onCancel}>
          {text.common.cancel}
        </button>
        <button disabled={!view.canSend} onClick={send}>
          {view.sendLabel}
        </button>
      </div>
    </dialog>
  );
}
