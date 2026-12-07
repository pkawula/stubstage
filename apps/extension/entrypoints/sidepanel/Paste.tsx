import { useEffect, useRef, useState } from 'react';
import { readRecording, type Pasted } from '../../shared/paste';
import { en } from '../../shared/text/en';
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
      <h2 id="paste-title">{en.paste.title}</h2>
      <p>{en.paste.intro}</p>
      <div className="field">
        <label htmlFor="paste-text">{en.paste.label}</label>
        <textarea id="paste-text" className="box" rows={9} spellCheck={false} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {found && (
        <div role="status" className="notice ok">
          <strong>{en.paste.stepsFound(found.steps.length)}</strong>
          <p>
            {en.paste.messages(found.messages, found.how)}
            {found.how === 'har' ? en.paste.gaps : en.paste.noTimes}
            {kind === 'fetch' && found.format ? en.paste.format(found.format) : ''}
          </p>
        </div>
      )}
      {read && !read.ok && (
        <div role="alert" className="notice bad">
          <strong>{en.paste.unreadable}</strong>
          <p>{read.reason}</p>
        </div>
      )}
      {found && <p className="strong">{count === 0 ? en.paste.emptyTimeline : en.paste.replaces(count)}</p>}
      <div className="row">
        <button className="secondary" onClick={onCancel}>
          {en.common.cancel}
        </button>
        <button disabled={!found} onClick={() => found && onApply(found)}>
          {found ? (count === 0 ? en.paste.add(found.steps.length) : en.paste.replace(count)) : en.paste.replaceIdle}
        </button>
      </div>
    </dialog>
  );
}
