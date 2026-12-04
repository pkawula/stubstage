import { useEffect, useRef } from 'react';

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
      <h2 id="leave-title">Leave with unsaved changes?</h2>
      <p>This mock has changes that are not saved.</p>
      <div className="row">
        <button className="secondary" autoFocus onClick={onStay}>
          Stay
        </button>
        <button className="secondary" onClick={onDiscard}>
          Discard
        </button>
        <button onClick={onSave}>Save</button>
      </div>
    </dialog>
  );
}
