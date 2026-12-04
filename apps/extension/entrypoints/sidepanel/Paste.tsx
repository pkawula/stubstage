import { useEffect, useRef, useState } from 'react';
import { readRecording, UNREADABLE, type Pasted } from '../../shared/paste';
import type { StreamKind } from '../../shared/stream-editor';

const HOW = { sse: 'read as an event stream (SSE)', lines: 'read as one message per line', har: 'read as WebSocket messages from a HAR entry' } as const;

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
  const steps = (n: number) => `${n} ${n === 1 ? 'step' : 'steps'}`;
  return (
    <dialog ref={ref} className="confirm paste" aria-labelledby="paste-title" onCancel={(e) => (e.preventDefault(), onCancel())}>
      <h2 id="paste-title">Paste a recorded stream</h2>
      <p>Paste event stream (SSE) text, one message per line, or WebSocket messages from a HAR file. The text stays in this panel.</p>
      <div className="field">
        <label htmlFor="paste-text">Recorded stream</label>
        <textarea id="paste-text" className="box" rows={9} spellCheck={false} autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {found && (
        <div role="status" className="notice ok">
          <strong>{steps(found.steps.length)} found</strong>
          <p>
            {found.messages} {found.messages === 1 ? 'message' : 'messages'}, {HOW[found.how]}.
            {found.how === 'har' ? ' Gaps between messages become waits.' : ' The text has no times, so there are no waits.'}
            {kind === 'fetch' && found.format ? ` The format becomes ${found.format === 'sse' ? 'SSE' : found.format === 'ndjson' ? 'NDJSON' : 'plain text'}.` : ''}
          </p>
        </div>
      )}
      {read && !read.ok && (
        <div role="alert" className="notice bad">
          <strong>{UNREADABLE}</strong>
          <p>{read.reason}</p>
        </div>
      )}
      {found && <p className="strong">{count === 0 ? 'The timeline is empty, so nothing is replaced.' : `This replaces the ${steps(count)} in the timeline.`}</p>}
      <div className="row">
        <button className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button disabled={!found} onClick={() => found && onApply(found)}>
          {found ? (count === 0 ? `Add ${steps(found.steps.length)}` : `Replace ${steps(count)}`) : 'Replace steps'}
        </button>
      </div>
    </dialog>
  );
}
