import { useEffect, useRef } from 'react';
import { text as ui } from '../../shared/text/text';

/** Asks before something is deleted. A modal dialog: Escape cancels, and focus goes back to where it was. */
export function Confirm({ title, text, action, cancel, danger, onYes, onNo }: { title: string; text: string; action: string; /** The words of the way out, when "Cancel" says too little. */ cancel?: string; /** The action removes something: in red. */ danger?: boolean; onYes: () => void; onNo: () => void }) {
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
      <div className="row even">
        <button className="secondary" autoFocus onClick={onNo}>
          {cancel ?? ui.common.cancel}
        </button>
        <button className={danger ? 'danger solid' : undefined} onClick={onYes}>{action}</button>
      </div>
    </dialog>
  );
}
