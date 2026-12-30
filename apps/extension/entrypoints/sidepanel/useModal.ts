import { useEffect, useRef } from 'react';

// The second click of a double click must not press what appears in its place (#259, #260, #263, #264). When a series of clicks starts on a
// button, a later click of it counts only on that same button; else it is dropped. A `data-once` button takes only the first click, also on
// itself: for a save, and where React keeps the element for another action. A series that starts elsewhere is not touched.
// Later clicks are told by the browser's own count (`detail` > 1), so there is no waiting time, and keys (0) are never touched.

/** The button the running series started on; `null`: it started elsewhere. */
let pressed: Element | null = null;
/** It is a `data-once` button. Read at the first click: the mark can be gone after it. */
let once = false;

function dropRestOfSeries(e: MouseEvent) {
  if (e.detail <= 1) {
    if (e.type !== 'mousedown') return;
    pressed = (e.target as Element).closest('button');
    once = !!pressed?.closest('[data-once]');
  } else if (pressed && (once || (e.target as Element).closest('button') !== pressed)) {
    // The press too: it is what moves focus to a field and opens a select.
    e.preventDefault();
    e.stopPropagation();
  }
}
// On the window and in capture, so it runs before every handler; outside the life of any screen or dialog, which the first click can end.
for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'] as const) window.addEventListener(type, dropRestOfSeries, true);

/** For a `<dialog>` shown while mounted: opens it as a modal, and on close focus goes back to where it was. */
export function useModal() {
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
  return ref;
}
