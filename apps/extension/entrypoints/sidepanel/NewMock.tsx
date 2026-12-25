import { useEffect, useRef, type ReactNode } from 'react';
import { starts, type StartKind } from '../../shared/editor';
import { text } from '../../shared/text/text';
import { NextIcon } from './icons';

/** "Record this page" (#22): `blocked` says why it cannot start here. */
export interface RecordItem {
  blocked?: string;
  onStart(): void;
}

/** One way to start: what it does, and in a line below, what that means. */
function Way({ label, hint, off, dot, onClick }: { label: string; hint: ReactNode; off?: boolean; dot?: boolean; onClick(): void }) {
  return (
    // Still focusable when it cannot start, so its reason can be read.
    <button type="button" className={dot ? 'way record' : 'way'} aria-disabled={off ? true : undefined} onClick={() => !off && onClick()}>
      {dot && <span className="rec-dot" aria-hidden="true" />}
      <span className="grow">
        <strong>{label}</strong>
        <span className="muted">{hint}</span>
      </span>
      <NextIcon />
    </button>
  );
}

/** "New mock": a screen of its own that asks what should happen. Escape and Cancel go back to the list. */
export function NewMock({ onPick, onCancel, record }: { onPick(kind: StartKind): void; onCancel(): void; record: RecordItem }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <section
      className="stack flow new-mock"
      aria-labelledby="new-h"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <h2 id="new-h" ref={title} tabIndex={-1}>
        {text.editor.pickStart}
      </h2>
      <ul className="plain ways" aria-labelledby="new-h">
        {starts().map((s) => (
          <li key={s.kind}>
            <Way label={s.label} hint={s.hint} onClick={() => onPick(s.kind)} />
          </li>
        ))}
      </ul>
      <h3>{text.editor.orRecord}</h3>
      <Way dot label={text.record.start} hint={record.blocked ?? text.record.startHint} off={!!record.blocked} onClick={record.onStart} />
      <div className="p-foot sheet-foot">
        <button className="secondary" onClick={onCancel}>
          {text.common.cancel}
        </button>
      </div>
    </section>
  );
}
