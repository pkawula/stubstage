import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { starts, type StartKind } from '../../shared/editor';
import { text } from '../../shared/text/text';

/** "Record this page" (#22): `blocked` says why it cannot start here. */
export interface RecordItem {
  blocked?: string;
  onStart(): void;
}

/** "New mock" with its ways to start, and "Record this page". A menu: arrows move, Escape closes, and focus goes back to the button. */
export function NewMenu({ disabled, onPick, up, record }: { disabled?: boolean; onPick(kind: StartKind): void; /** The menu opens above the button (a bar at the bottom). */ up?: boolean; record?: RecordItem }) {
  const [open, setOpen] = useState(false);
  const why = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const items = () => [...(list.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];

  useEffect(() => {
    if (open) items()[0]?.focus();
  }, [open]);
  // A click or focus outside closes it.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const keys = (e: KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      all[e.key === 'Home' ? 0 : all.length - 1]?.focus();
    } else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div className="menu-wrap">
      <button ref={button} data-new aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {text.common.newMock}
      </button>
      {open && (
        <div ref={list} role="menu" aria-label={text.common.newMock} className={`menu${up ? ' up' : ''}`} onKeyDown={keys}>
          {starts().map((s) => (
            <button
              key={s.kind}
              role="menuitem"
              className="secondary"
              onClick={() => {
                setOpen(false);
                onPick(s.kind);
              }}
            >
              {s.label}
            </button>
          ))}
          {record && (
            <>
              <div role="separator" className="menu-sep" />
              {/* Still focusable when it cannot start, so its reason can be read. */}
              <button
                role="menuitem"
                className="secondary"
                aria-disabled={record.blocked ? true : undefined}
                aria-describedby={record.blocked ? why : undefined}
                onClick={() => {
                  if (record.blocked) return;
                  setOpen(false);
                  record.onStart();
                }}
              >
                {text.record.start}
              </button>
              {record.blocked && (
                <p id={why} className="muted hint menu-why">
                  {record.blocked}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
