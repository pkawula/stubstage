import { useEffect, useRef, useState } from 'react';
import { readRecording, type Pasted } from '../../shared/paste';
import { text as ui } from '../../shared/text/text';
import type { StreamKind } from '../../shared/stream-editor';

/** "Paste a recorded stream": a modal dialog. The text is read here and never leaves the panel; the timeline changes only on the button. Escape cancels, and focus goes back to where it was. */
export function PasteDialog({ kind, count, onApply, onCancel }: { kind: StreamKind; count: number; onApply(pasted: Pasted): void; onCancel(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  const read = text.trim() === '' ? undefined : readRecording(text, kind);
  const found = read?.ok ? read : undefined;
  return (
    <dialog ref={ref} className="confirm paste" aria-labelledby="paste-title" onCancel={(e) => (e.preventDefault(), onCancel())}>
      <h2 id="paste-title">{ui.common.pasteStream}</h2>
      <p>{ui.paste.intro}</p>
      <div className="field">
        <label htmlFor="paste-text">{ui.paste.label}</label>
        <textarea id="paste-text" dir="ltr" className="box" rows={9} spellCheck={false} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {found && (
        <div role="status" className="notice ok">
          <strong>{ui.paste.stepsFound({ n: found.steps.length })}</strong>
          <p>
            {ui.paste.messages({ n: found.messages, how: found.how })}
            {found.how === 'har' ? ui.paste.gaps : ui.paste.noTimes}
            {kind === 'fetch' && found.format ? ui.paste.format({ f: found.format }) : ''}
          </p>
        </div>
      )}
      {read && !read.ok && (
        <div role="alert" className="notice bad">
          <strong>{ui.paste.unreadable}</strong>
          <p>{read.reason}</p>
        </div>
      )}
      {found && <p className="strong">{count === 0 ? ui.paste.emptyTimeline : ui.paste.replaces({ n: count })}</p>}
      <div className="row">
        <button className="secondary" onClick={onCancel}>
          {ui.common.cancel}
        </button>
        <button disabled={!found} onClick={() => found && onApply(found)}>
          {found ? (count === 0 ? ui.paste.add({ n: found.steps.length }) : ui.paste.replace({ n: count })) : ui.paste.replaceIdle}
        </button>
      </div>
    </dialog>
  );
}
