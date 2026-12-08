import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { STARTS, type StartKind } from '../../shared/editor';
import { en } from '../../shared/text/en';

/** "New mock" with its five ways to start. A menu: arrows move, Escape closes, and focus goes back to the button. */
export function NewMenu({ disabled, onPick, up }: { disabled?: boolean; onPick(kind: StartKind): void; /** The menu opens above the button (a bar at the bottom). */ up?: boolean }) {
  const [open, setOpen] = useState(false);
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
        {en.common.newMock}
      </button>
      {open && (
        <div ref={list} role="menu" aria-label={en.common.newMock} className={`menu${up ? ' up' : ''}`} onKeyDown={keys}>
          {STARTS.map((s) => (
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
        </div>
      )}
    </div>
  );
}
