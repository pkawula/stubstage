import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { text as ui } from '../../shared/text/text';
import { CheckIcon, CloseIcon, WarnIcon } from './icons';

// What just happened, said where the user looks (#211): one message just above the bottom bar, at any scroll position.
// A good one goes by itself; a bad one stays until it is closed or a save works. Focus never moves.

/** How long a good message stays, when nobody points at it or has focus in it. */
const SHOWN_MS = 5000;

interface Message {
  id: number;
  kind: 'ok' | 'bad';
  title: string;
  text?: string | undefined;
}
export interface Say {
  ok(title: string, text?: string): void;
  bad(title: string, text?: string): void;
  /** A save worked without words of its own: a failure shown before is over. */
  clearBad(): void;
  /** What was said no longer holds (a save was stopped). */
  clear(): void;
}
const Say_ = createContext<Say>({ ok: () => {}, bad: () => {}, clearBad: () => {}, clear: () => {} });
export const useSay = (): Say => useContext(Say_);

/** Tells one message from the next, also when the words are the same. */
let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<Message>();
  const say = useMemo((): Say => {
    const show = (kind: Message['kind']) => (title: string, text?: string) => setMessage({ id: nextId++, kind, title, text });
    return { ok: show('ok'), bad: show('bad'), clearBad: () => setMessage((m) => (m?.kind === 'bad' ? undefined : m)), clear: () => setMessage(undefined) };
  }, []);
  const close = useCallback((id: number) => setMessage((m) => (m?.id === id ? undefined : m)), []);
  return (
    <Say_.Provider value={say}>
      {children}
      <Toast message={message} onClose={close} />
    </Say_.Provider>
  );
}

/** The top of the bar that sits at the bottom of the window (the list's, the editor's or an import's), else the bottom of the window. */
function floor(): number {
  let top = window.innerHeight;
  for (const bar of document.querySelectorAll('.p-foot, .bar')) {
    const r = bar.getBoundingClientRect();
    if (r.height > 0 && r.top < window.innerHeight && r.bottom > window.innerHeight / 2) top = Math.min(top, r.top);
  }
  return window.innerHeight - top;
}

function Toast({ message, onClose }: { message: Message | undefined; onClose(id: number): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const id = message?.id;
  const goes = message?.kind === 'ok' && !held;
  useEffect(() => {
    if (id === undefined || !goes) return;
    const t = setTimeout(() => onClose(id), SHOWN_MS);
    return () => clearTimeout(t);
  }, [id, goes, onClose]);

  // It follows the bar: the page scrolls to its end, the window changes, or another screen brings another bar.
  useLayoutEffect(() => {
    if (id === undefined) return;
    const place = () => box.current?.style.setProperty('--floor', `${floor()}px`);
    place();
    const seen = new MutationObserver(place);
    seen.observe(document.body, { childList: true, subtree: true });
    const sized = new ResizeObserver(place);
    sized.observe(document.body);
    window.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place);
    return () => {
      seen.disconnect();
      sized.disconnect();
      window.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [id]);

  // A bad message stays, so the page gets as much more room at its end: what is last can be scrolled clear of it (CSS, `.said-bad`).
  const stays = message?.kind === 'bad';
  useLayoutEffect(() => {
    const el = box.current;
    if (!stays || !el) return;
    const root = document.documentElement;
    const room = () => root.style.setProperty('--room', `${el.offsetHeight + 24}px`);
    room();
    root.classList.add('said-bad');
    const sized = new ResizeObserver(room);
    sized.observe(el);
    return () => {
      sized.disconnect();
      root.classList.remove('said-bad');
      root.style.removeProperty('--room');
    };
  }, [stays]);

  // Closed by hand: focus goes back to where it came from, not to the top of the page.
  const from = useRef<HTMLElement>(null);
  const close = () => {
    if (id === undefined) return;
    setHeld(false);
    onClose(id);
    if (from.current?.isConnected) from.current.focus();
  };
  const words = message && (
    <>
      <strong>{message.title}</strong>
      {message.text && <span>{message.text}</span>}
    </>
  );
  return (
    <div
      ref={box}
      className={message ? `toast on ${message.kind}` : 'toast'}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={(e) => {
        setHeld(true);
        if (e.relatedTarget instanceof HTMLElement) from.current = e.relatedTarget;
      }}
      onBlur={() => setHeld(false)}
    >
      {message && (message.kind === 'ok' ? <CheckIcon /> : <WarnIcon />)}
      {/* Always in the page, so a screen reader hears what comes into it. The key makes the same words, said again, heard again. */}
      <div aria-live="polite" className={message?.kind === 'ok' ? 'toast-text' : undefined}>
        {message?.kind === 'ok' && (
          <div key={message.id} role="status">
            {words}
          </div>
        )}
      </div>
      {message?.kind === 'bad' && (
        <div key={message.id} role="alert" className="toast-text">
          {words}
        </div>
      )}
      {message && (
        <button type="button" className="toast-close" aria-label={ui.common.closeMessage} onClick={close}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}
