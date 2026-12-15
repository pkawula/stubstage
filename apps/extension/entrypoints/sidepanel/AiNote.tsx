import { useEffect, useId, useRef, useState } from 'react';
import { MAX_NOTE } from '@stubstage/core/ai-scenarios';
import { text } from '../../shared/text/text';

const t = text.ai.gen.reviewScreen;

/**
 * The optional note for a retry round (#109): a short wish about content or style ("shorter bodies"). A modal dialog like the preview:
 * Escape and Cancel go back to the review, Continue opens "What will be sent". The note is never stored.
 */
export function AiNote({ initial, onContinue, onCancel }: { initial: string; onContinue: (note: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const head = useId();
  const field = useId();
  const errId = useId();
  const [note, setNote] = useState(initial);
  const over = note.length > MAX_NOTE;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog ref={ref} className="confirm ai-note" aria-labelledby={head} onCancel={(e) => (e.preventDefault(), onCancel())}>
      <h2 id={head}>{t.noteLabel}</h2>
      <div className="field">
        <label htmlFor={field} className="muted hint">
          {t.noteHint}
        </label>
        <textarea id={field} dir="auto" className="box" rows={4} autoFocus value={note} aria-invalid={over ? true : undefined} aria-describedby={over ? errId : undefined} onChange={(e) => setNote(e.target.value)} />
        <span className={over ? 'err' : 'muted hint'} role="status" aria-live="polite">
          {t.noteCount({ n: note.length, max: MAX_NOTE })}
        </span>
        {over && (
          <span id={errId} className="err" role="alert">
            {t.noteTooLong({ max: MAX_NOTE })}
          </span>
        )}
      </div>
      <div className="row">
        <button className="secondary" onClick={onCancel}>
          {text.common.cancel}
        </button>
        <button disabled={over} onClick={() => onContinue(note)}>
          {t.noteContinue}
        </button>
      </div>
    </dialog>
  );
}
