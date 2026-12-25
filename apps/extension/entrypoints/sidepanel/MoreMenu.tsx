import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { DotsIcon } from './icons';

export interface MoreItem {
  label: string;
  onPick(): void;
  /** Shown but off (the first item cannot move up). It keeps its place, so the menu never jumps. */
  off?: boolean;
  /** Removes something: in red, after a line. */
  danger?: boolean;
}

const ITEM_PX = 44;

/**
 * The "…" menu of a row or a heading. Arrows move, Escape closes, and focus goes back to the button. It opens upwards when there is no
 * room below. A list has hundreds of these, so a closed one is only its button: `items` is read when it opens.
 */
export function MoreMenu({ label, items, id, disabled }: { label: string; disabled?: boolean; items(): readonly MoreItem[]; /** `data-more`: how the panel finds the button again after a save. */ id?: string }) {
  const [open, setOpen] = useState<'down' | 'up'>();
  const button = useRef<HTMLButtonElement>(null);
  const toggle = () => {
    if (open) return setOpen(undefined);
    const r = button.current!.getBoundingClientRect();
    const needs = items().length * ITEM_PX + 40;
    const bar = document.querySelector('.p-foot, .bar')?.getBoundingClientRect();
    const bottom = Math.min(window.innerHeight, bar && bar.height > 0 ? bar.top : Infinity);
    setOpen(r.bottom + needs > bottom && r.top > needs ? 'up' : 'down');
  };
  return (
    <div className="more">
      <button ref={button} type="button" className="icon ghost" data-more={id} disabled={disabled} aria-haspopup="menu" aria-expanded={!!open} aria-label={label} title={label} onClick={toggle}>
        <DotsIcon />
      </button>
      {open && <Items label={label} items={items()} side={open} button={button} onClose={() => setOpen(undefined)} />}
    </div>
  );
}

function Items({ label, items, side, button, onClose }: { label: string; items: readonly MoreItem[]; side: 'down' | 'up'; button: RefObject<HTMLButtonElement | null>; onClose(): void }) {
  const list = useRef<HTMLDivElement>(null);
  const all = () => [...(list.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
  const shut = useRef(onClose);
  useEffect(() => {
    shut.current = onClose;
  });
  useEffect(() => {
    all()[0]?.focus();
    const away = (e: Event) => {
      if (!list.current?.parentElement?.contains(e.target as Node)) shut.current();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);
  const close = () => {
    onClose();
    button.current?.focus();
  };
  const keys = (e: KeyboardEvent) => {
    const els = all();
    const at = els.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? els.length - 1 : undefined;
    if (to !== undefined) {
      e.preventDefault();
      els[(to + els.length) % els.length]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') onClose();
  };
  return (
    <div ref={list} role="menu" aria-label={label} className={`more-menu ${side}`} onKeyDown={keys}>
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={item.danger ? 'danger-item' : undefined}
          aria-disabled={item.off ? true : undefined}
          onClick={() => {
            if (item.off) return;
            // Focus is back on the button first, so a dialog the item opens gives it back there.
            close();
            item.onPick();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
