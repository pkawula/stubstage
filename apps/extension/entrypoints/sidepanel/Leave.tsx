import { useEffect, useRef } from 'react';
import { text } from '../../shared/text/text';

/** Asked when the editor is left with unsaved changes: save, discard or stay. A modal dialog: Escape stays, and focus goes back to where it was. */
export function Leave({ onSave, onDiscard, onStay }: { onSave: () => void; onDiscard: () => void; onStay: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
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
    <dialog ref={ref} className="confirm" aria-labelledby="leave-title" onCancel={(e) => (e.preventDefault(), onStay())}>
      <h2 id="leave-title">{text.editor.leaveTitle}</h2>
      <p>{text.editor.leaveText}</p>
      <div className="row">
        <button className="secondary" autoFocus onClick={onStay}>
          {text.editor.stay}
        </button>
        <button className="secondary" onClick={onDiscard}>
          {text.ai.gen.reviewScreen.discardYes}
        </button>
        <button onClick={onSave}>{text.common.save}</button>
      </div>
    </dialog>
  );
}
