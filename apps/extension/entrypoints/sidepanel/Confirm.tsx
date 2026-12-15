import { useEffect, useRef } from 'react';
import { text as ui } from '../../shared/text/text';

/** Asks before something is deleted. A modal dialog: Escape cancels, and focus goes back to where it was. */
export function Confirm({ title, text, action, onYes, onNo }: { title: string; text: string; action: string; onYes: () => void; onNo: () => void }) {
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
    <dialog ref={ref} className="confirm" aria-labelledby="confirm-title" onCancel={(e) => (e.preventDefault(), onNo())}>
      <h2 id="confirm-title">{title}</h2>
      <p>{text}</p>
      <div className="row">
        <button className="secondary" autoFocus onClick={onNo}>
          {ui.common.cancel}
        </button>
        <button onClick={onYes}>{action}</button>
      </div>
    </dialog>
  );
}
